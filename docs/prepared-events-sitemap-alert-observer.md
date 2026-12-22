# Events sitemap native alert observer (P1, separate from #199)

Independent Node 22 observer of the prepared bundle and systemd cycle, with optional passive nginx Events-sitemap 5xx scan. This PR does not alter producer timers, the snapshot lease, pointer, public routes, DB/API contracts, or CityFirst. It never requests public HTTP/XML, SQL, or API and never starts/stops the producer. The only network action is an explicitly enabled Telegram alert from the independently scheduled observer; no send in tests or inspect-only mode.

## Signals and durable delivery

- Validate exact published pointer, immutable manifest and XML SHA/size, scope, revisions, counts and lease; valid current or valid previous only. Alert WARNING for current <=15 min or previous fallback; CRITICAL only when neither is confirmed eligible after a coherent inspection. Permission/I/O/short read, inaccessible root, or pointer rotation is UNKNOWN; retain primary incident status. A rollback pointer with newer previous and retained watermark is valid. Never write to the bundle.
- Publisher lock older than five minutes: WARNING. Unreadable lock metadata is UNKNOWN for the lock signal. Never remove publisher lock.
- Bounded `systemctl show` checks cycle Result, exit code, state, start/end and timer trigger/enablement. Confirmed failed/disabled or >5min running: CRITICAL. Missed cycle >interval+5min: WARNING; >interval+15min: CRITICAL. Missing timestamps or inaccessible/malformed systemd state is UNKNOWN, not an escalation of an existing cycle incident. A stale generation despite successful service also warns. Current live interval is 10min; observer schedule 5min.
- Optional passive exact-path `/sitemaps/events.xml` or alias `/sitemaps/events` 5xx in the last complete 10-minute window with 60s flush lag. Read current and previous rotated access log, at most 2 MiB each, no live GET. Retain only count and status codes, not IP, query, user-agent, raw lines or personal content. Unreadable/truncated coverage is a warning and does NOT resolve prior 5xx incident. Enable log scan only after read-only permission/coverage verification; no blanket permission changes.
- Durable per-signal incident ID, single initial WARNING/CRITICAL, severity escalation and single RECOVERY only on an explicit positively verified healthy observation. Missing/null, disabled or incomplete source is unknown and never implies recovery; validation of existing state itself is pure and cannot transition an incident. A running cycle or success without a verified current generation is not recovery. A separate observation-quality incident warns when lease, lock or cycle cannot be verified, without changing the primary incident ID or severity; positive reading-quality evidence closes only that separate incident. Outbox persisted atomically before send, ack removed only after HTTP success and Telegram body `ok:true` + integer message_id. Retry same stable event ID and message on failed delivery; Telegram has no idempotency key, so a lost acknowledgment/crash after acceptance can cause at-least-once duplicate delivery of the same ID. No repeated messages after confirmed ack. Up to 10 queued transitions per run, bounded state/outbox. State directory outside bundle; OS flock single observer, releases on process exit. State is not deleted on rollback. No message on healthy first observation.
- The existing protected /opt/daibilet/.env is reused via systemd LoadCredential, parsed with Node 22 util.parseEnv; only TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID passed to the sender; no raw env logging, argv secrets, arbitrary destination, response bodies or raw transport error. The child systemctl receives only PATH/TZ/LC. Never print or copy values into repository/config. On delivery failure, retain outbox and generic journal error; next scheduled run retries. Initial delivered Telegram test was separate approved operation and is not repeated by this patch.

## Install (NOT performed by this PR)

Separate explicit owner GO after 24h protection window. Verify exact approved commit and peer review, service account read-only access to bundle and optional nginx log, existing protected Telegram source readable by systemd; verify installed Node22/flock and existing cycle service/timer names. Use a standalone immutable checkout/install at `/opt/daibilet-sitemap-alert/release`; do not replace the active /opt/daibilet-sitemap/release or application deployment. From the approved checkout, as operator:
```bash
# Validate files at reviewed exact SHA before copying. Use an explicit absolute checkout path.
test "$(git rev-parse HEAD)" = "<approved-alert-PR-SHA>"
node --test scripts/prepared-events-sitemap-alert.test.mjs
sudo install -d -m 0755 /opt/daibilet-sitemap-alert/release/scripts
sudo install -m 0644 scripts/prepared-events-sitemap-alert.mjs /opt/daibilet-sitemap-alert/release/scripts/prepared-events-sitemap-alert.mjs
sudo install -m 0644 deploy/systemd/daibilet-events-sitemap-alert-observer.service.example /etc/systemd/system/daibilet-events-sitemap-alert-observer.service
sudo install -m 0644 deploy/systemd/daibilet-events-sitemap-alert-observer.timer.example /etc/systemd/system/daibilet-events-sitemap-alert-observer.timer
# Create alert-observer.env from nonsecret template with EXACT verified active bundle root.
sudo install -m 0640 deploy/systemd/daibilet-events-sitemap-alert-observer.env.example /etc/daibilet-sitemap/alert-observer.env
# Edit only the placeholder bundle path; optional access log only if readable.
sudoedit /etc/daibilet-sitemap/alert-observer.env
sudo systemd-analyze verify /etc/systemd/system/daibilet-events-sitemap-alert-observer.{service,timer}
sudo systemctl daemon-reload
# Read-only inspect (no state, no Telegram, no HTTP/API request):
sudo -u deploy env DAIBILET_PREPARED_EVENTS_SITEMAP_DIR='<approved-bundle-dir>' DAIBILET_PREPARED_EVENTS_SITEMAP_SCOPE=msk-events-176 /usr/bin/node /opt/daibilet-sitemap-alert/release/scripts/prepared-events-sitemap-alert.mjs --inspect-only
# Only after separate activation GO; first run may legitimately emit alert if incident exists.
sudo systemctl enable --now daibilet-events-sitemap-alert-observer.timer
sudo systemctl list-timers --all daibilet-events-sitemap-alert-observer.timer
sudo journalctl -u daibilet-events-sitemap-alert-observer.service -n 20 --no-pager
```
Review inspect-only output: active expected current/watermark, positive lease, cycle success and optional passive coverage. If log permissions unavailable, leave optional scan disabled and document coverage gap; never chown/chmod serving artifacts or broaden log access. Test failed delivery/alert/recovery with mock fixture only unless owner explicitly approves synthetic send. Passive acceptance observes normal cycles and durable outbox. Rollback independently: `sudo systemctl disable --now daibilet-events-sitemap-alert-observer.timer`; if currently active, stop ONLY alert observer service. Retain private state for dedupe. No changes to producer timer, current/previous pointers, API, Web or nginx. Actual external alert delivery is not claimed until owner approves activation and has evidence.
