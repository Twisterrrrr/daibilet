# Postgres backup and restore runbook

Date: 2026-12-02

## Scope

MSK catalog production host `201.24.125.184` only.
**Never** restore a dump into prod `daibilet-tours-postgres` / `:5437`.
Restore drills use the dedicated `daibilet-backup-drill-postgres` container on `127.0.0.1:5439`, with project/volume `daibilet-backup-drill-20261129`. The shared staging volume `deploy_daibilet-staging-postgres-data` is preserved and must not be used for restore drills.

## Scripts (repo)

| Script | Purpose |
|--------|---------|
| [deploy/cron/postgres-backup.sh](../../deploy/cron/postgres-backup.sh) | Daily `pg_dump` (custom format), verify, retention |
| [deploy/cron/check-postgres-backup-health.sh](../../deploy/cron/check-postgres-backup-health.sh) | Check verified archive freshness and integrity |
| [deploy/scripts/postgres-restore-drill.sh](../../deploy/scripts/postgres-restore-drill.sh) | Restore latest dump → staging + count parity |
| [deploy/scripts/install-postgres-backup-cron.sh](../../deploy/scripts/install-postgres-backup-cron.sh) | One-time install `/etc/cron.d/daibilet-postgres-backup` |
| [deploy/scripts/restore-staging-db.sh](../../deploy/scripts/restore-staging-db.sh) | Full prod→staging when `/opt/daibilet-staging` exists |

## Production state

- Postgres: Docker `daibilet-tours-postgres`, port `5437`, DB/user `daibilet`.
- Restore drill: Docker `daibilet-backup-drill-postgres`, port `5439`, DB `daibilet_backup_drill_20261129`, in a separate dedicated volume.
- The shared staging database and volume remain untouched.
- Backups dir: `/var/backups/daibilet/postgres/`.

- Drill credential file: `/opt/daibilet/var/secrets/staging-postgres.password` (created only if the isolated container must be initialized).

## One-time install (MSK, root)

The installer validates the cron file's final LF, line endings, schedule fields,
root user, backup script syntax, and installed `root:root 0644` permissions before
reporting success. Run `--check` for the same preflight without installing:

```bash
cd /opt/daibilet
git pull origin feat/next-monorepo
sudo APP_DIR=/opt/daibilet /bin/bash deploy/scripts/install-postgres-backup-cron.sh --check
```

Install only after preflight succeeds:

```bash
sudo bash deploy/scripts/install-postgres-backup-cron.sh
```

## Backup safety and publication

The backup job takes an exclusive `flock` covering dump creation, archive validation,
`LATEST.dump` publication, and retention. A restore drill takes a shared lock and
will not start while a backup is active.

The job validates the custom-format archive with `pg_restore --list`, then records
the saved file's byte size and SHA-256 in a sibling `.verified` marker. It atomically
switches `LATEST.dump` only after those checks pass. Retention only considers
canonical daily names (`daibilet-YYYYMMDDTHHMMSSZ.dump`) and ISO-week marker names;
manual, staging, and incident archives are not candidates.

Preview retention before the first production run:

```bash
sudo APP_DIR=/opt/daibilet /bin/bash /opt/daibilet/deploy/cron/postgres-backup.sh --retention-dry-run
```

Review every listed candidate. The dry run must not remove files or change
`LATEST.dump`.

## Manual backup now

```bash
sudo APP_DIR=/opt/daibilet /bin/bash /opt/daibilet/deploy/cron/postgres-backup.sh
readlink -f /var/backups/daibilet/postgres/LATEST.dump
find /var/backups/daibilet/postgres -maxdepth 1 -type f -name 'daibilet-*.dump' -printf '%TY-%Tm-%Td %TH:%TM %s %p\n' | sort
cat "$(readlink -f /var/backups/daibilet/postgres/LATEST.dump).verified"
```

Expected dump size: tens to low hundreds of MB (DB ~2.3G on disk includes indexes/WAL overhead; logical dump is smaller).

Retention defaults: **7 daily** + **4 weekly** markers (symlinks).

## Restore drill (safe)

Does **not** stop prod API. Creates/uses staging container only.

```bash
cd /opt/daibilet
sudo CONFIRM=restore-drill deploy/scripts/postgres-restore-drill.sh
awk '/DRILL OK/ { line = $0 } END { print line }' /var/log/daibilet/postgres-restore-drill.log
```

Success line: `DRILL OK` and matching `events,venues,orders` vs prod.

Optional explicit dump:

```bash
sudo CONFIRM=restore-drill DUMP=/var/backups/daibilet/postgres/daibilet-20260830T120000Z.dump \
  deploy/scripts/postgres-restore-drill.sh
```

## Cron and monitoring

File: `/etc/cron.d/daibilet-postgres-backup` — backup daily **04:35 UTC**;
health check every **15 minutes**.
Log: `/var/log/daibilet/postgres-backup.log`.

The health check verifies that `LATEST.dump` resolves inside the backup directory,
the `.verified` marker names the same archive, its recorded size still matches,
and the last verified backup is no older than 24 hours. The SHA-256 is computed
once when the backup is created; the 15-minute monitor does not reread the full
archive. The restore drill checks the saved archive's size and SHA-256 against
its marker, then checks its PostgreSQL archive format before staging is reset.
It restores only after those checks, then compares table counts. The monitor
emits a rate-limited critical log/email on failure. Restore-drill age is
reported separately and does not make a fresh backup appear stale.

```bash
sudo /bin/bash /opt/daibilet/deploy/cron/check-postgres-backup-health.sh
```

## Smoke after drill

```bash
docker exec daibilet-backup-drill-postgres psql -U daibilet -d daibilet_backup_drill_20261129 -c \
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

| Metric | Target | Implemented behavior; production verification required |
|--------|--------|------------------------|
| RPO | ≤ 24h | Daily 04:35 UTC dump; monitor the age of the last verified archive |
| RTO | ≤ 2h staging smoke | Restore drill is designed to run against isolated staging |
| Retention | 7d + 4w | Exact daily/weekly filename allowlist; review dry-run before first run |

Off-host copy (Timeweb Object Storage / second VM) — follow-up, not blocking drill.

## Timeweb VM snapshots

Optional layer: whole-disk autobackup in Timeweb panel (billed per **80 GB disk**, not used %).
Complements but does not replace logical `pg_dump` (granular restore, staging parity).

## Checklist closeout

After first successful backup + drill on MSK, update:

- [production-readiness-checklist.md](./production-readiness-checklist.md) §7
- [Tasktracker.md](../Tasktracker.md) `PROD.POSTGRES-BACKUP`

Record in Diary: dump filename, size, drill timestamp, prod/staging counts.
