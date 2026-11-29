# Postgres backup and restore runbook

Date: 2026-11-29

## Scope

MSK catalog production host `201.24.125.184` only.
**Never** restore a dump into prod `daibilet-tours-postgres` / `:5437`.
Restore drills use isolated staging Postgres on `127.0.0.1:5438`.

## Scripts (repo)

| Script | Purpose |
|--------|---------|
| [deploy/cron/postgres-backup.sh](../../deploy/cron/postgres-backup.sh) | Daily `pg_dump` (custom format), verify, retention |
| [deploy/cron/check-postgres-backup-health.sh](../../deploy/cron/check-postgres-backup-health.sh) | Verify latest archive freshness/integrity; report restore-drill age |
| [deploy/scripts/postgres-restore-drill.sh](../../deploy/scripts/postgres-restore-drill.sh) | Restore latest dump → staging + count parity |
| [deploy/scripts/install-postgres-backup-cron.sh](../../deploy/scripts/install-postgres-backup-cron.sh) | One-time install `/etc/cron.d/daibilet-postgres-backup` |
| [deploy/scripts/restore-staging-db.sh](../../deploy/scripts/restore-staging-db.sh) | Full prod→staging when `/opt/daibilet-staging` exists |

## Production state

- Postgres: Docker `daibilet-tours-postgres`, port `5437`, DB/user `daibilet`.
- Backups dir: `/var/backups/daibilet/postgres/`.
- Verification state: `/var/lib/daibilet/postgres-backup/` (root-only, mode `0700`).
- Staging drill DB: Docker `daibilet-staging-postgres`, port `5438`, DB `daibilet_staging`.
- Staging password: `/opt/daibilet/var/secrets/staging-postgres.password` (auto-created on first drill).

## One-time install (MSK, root)

```bash
cd /opt/daibilet
git pull origin feat/next-monorepo
sudo bash deploy/scripts/install-postgres-backup-cron.sh
```

## Manual backup now

```bash
sudo env APP_DIR=/opt/daibilet /bin/bash \
  /opt/daibilet/deploy/cron/postgres-backup.sh --retention-dry-run
sudo env APP_DIR=/opt/daibilet PG_BACKUP_KEEP_DAILY=1000 PG_BACKUP_KEEP_WEEKLY=1000 \
  /bin/bash /opt/daibilet/deploy/cron/postgres-backup.sh
readlink -f /var/backups/daibilet/postgres/LATEST.dump
find /var/backups/daibilet/postgres -maxdepth 1 -type f -name 'daibilet-*.dump' -printf '%TY-%Tm-%Td %TH:%TM %s %p\n' | sort
```

Current production DB allocation was about **3.4 GB** on 2026-11-29; the
existing custom dump is about **134 MiB**. A full restore needs space close to
the allocated database size plus temporary/archive overhead, so check `df`
before each drill.

Before promotion, the host-side archive is copied back into the Postgres
container and its custom-format TOC is checked. The script writes an atomic
`<archive>.verified` sidecar with filename, byte size, SHA-256 and verification
time, then atomically swaps `LATEST.dump`. If dump creation, validation, or
sidecar writing fails, the previous pointer remains. A shared `flock` prevents
overlapping backup and restore-drill operations.

Retention defaults: **7 canonical daily dumps** (`daibilet-YYYYMMDDTHHMMSSZ.dump`)
+ **4 weekly markers** (symlinks whose archive targets are protected from daily
pruning). Manually named, staging and incident dumps are excluded from automatic
retention. Before any production run that could prune files, inspect the
read-only candidate list:

```bash
sudo env APP_DIR=/opt/daibilet /bin/bash \
  /opt/daibilet/deploy/cron/postgres-backup.sh --retention-dry-run
```

## Restore drill (safe)

Does **not** stop prod API. Creates/uses staging container only. For a fresh
production restore drill, use a dedicated project, container, database, network
and loopback port. This leaves the existing `deploy_daibilet-staging-postgres-data`
volume untouched. Keep the dedicated restore volume after the drill; do not
remove it as part of backup recovery:

```bash
cd /opt/daibilet
sudo env CONFIRM=restore-drill \
  STAGING_COMPOSE_PROJECT=daibilet-backup-drill-20261129 \
  STAGING_PG_CONTAINER=daibilet-backup-drill-postgres \
  STAGING_DB_NAME=daibilet_backup_drill_20261129 \
  STAGING_DB_PORT=5439 \
  STAGING_DOCKER_NETWORK=daibilet-backup-drill-net \
  /bin/bash deploy/scripts/postgres-restore-drill.sh
awk '/DRILL OK/ { line = $0 } END { print line }' /var/log/daibilet/postgres-restore-drill.log
```

Success line: `DRILL OK` and matching `events,venues,orders` vs prod.

Optional explicit dump:

```bash
sudo CONFIRM=restore-drill DUMP=/var/backups/daibilet/postgres/daibilet-20260830T120000Z.dump \
  deploy/scripts/postgres-restore-drill.sh
```

## Cron

File: `/etc/cron.d/daibilet-postgres-backup` — daily **04:35 UTC**, invoked via
`/bin/bash` so the cron job does not depend on the tracked executable bit.
A monitor runs every 15 minutes and checks the latest archive against its
stored filename, size, SHA-256 and age (24-hour limit). This is the sole
critical indicator. The latest restore drill is shown as informational
`FRESH`, `STALE` or `NOT_CHECKED` status. Backup failures are written to the
monitor log and system journal at `daemon.crit`; identical alerts are
rate-limited to one notification every six hours per failure type while the
problem persists. The cron entry sends the throttled stderr notification to
root mail when local cron mail delivery is configured.

Logs: `/var/log/daibilet/postgres-backup.log` and
`/var/log/daibilet/postgres-backup-monitor.log`.

## Smoke after drill

```bash
docker exec daibilet-staging-postgres psql -U daibilet -d daibilet_staging -c \
  'SELECT (SELECT count(*)::int FROM "Event") AS events,
          (SELECT count(*)::int FROM "Venue") AS venues,
          (SELECT count(*)::int FROM "ExternalOrder") AS orders;'
```

Prod health (unchanged):

```bash
curl -fsS http://127.0.0.1:4000/api/health
curl -fsS http://127.0.0.1:4000/api/public/stats
```

## RPO / RTO (target)

| Metric | Target | Current after install |
|--------|--------|------------------------|
| RPO | ≤ 24h | Daily 04:35 UTC dump; monitor threshold 24h |
| RTO | ≤ 2h staging smoke | Drill script ~5–15 min |
| Retention | 7d + 4w | Script defaults |

Off-host copy (Timeweb Object Storage / second VM) — follow-up, not blocking drill.

## Timeweb VM snapshots

Optional layer: whole-disk autobackup in Timeweb panel (billed per **80 GB disk**, not used %).
Complements but does not replace logical `pg_dump` (granular restore, staging parity).

## Checklist closeout

After first successful backup + drill on MSK, update:

- [production-readiness-checklist.md](./production-readiness-checklist.md) §7
- [Tasktracker.md](../Tasktracker.md) `PROD.POSTGRES-BACKUP`

Record in Diary: dump filename, size, drill timestamp, prod/staging counts.
