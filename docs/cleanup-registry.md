# Cleanup registry

Temporary paths from the Intl formatter cache closeout. Do not remove until
repository artifacts are verified and no active task/worktree uses the path.

| Path | Contents / state | Follow-up |
|---|---|---|
| `D:\coding_scratch\2026-12-05\intl-formatter-cache` | Active Codex worktree, currently on local `codex/intl-cache-closeout-20261205`; contains documentation closeout edits after PR #97 merge | Retain until documentation closeout is committed or handed back; then remove worktree through Git worktree tooling if no longer needed |
| `D:\coding_scratch\2026-12-05\intl-cache-linux-bench` | Temporary repository copy used for an attempted Linux replay; dependency install could not proceed offline. No database or production credentials were copied intentionally | Remove after checking the copy is not in use. Recursive deletion was blocked by automatic safety review; do not retry without resolving that gate |
| `D:\coding_scratch\2026-12-05\intl-investigation\intl-driver-pr.mjs` | Temporary adapted driver created for the implemented-cache replay | Remove after confirming sanitized summary below is sufficient |
| `D:\coding_scratch\2026-12-05\intl-investigation\intl-driver-pr-win.mjs` | Temporary Windows adaptation of the existing forensic driver | Remove after confirming sanitized summary below is sufficient |
| `D:\coding_scratch\2026-12-05\intl-investigation\intl-map-child-win.mjs` | Temporary Windows child mapper for the A/B replay | Remove after confirming sanitized summary below is sufficient |
| `D:\coding_scratch\2026-12-05\intl-investigation\intl-cache-pr-win.log` | Full local benchmark log; aggregate stage events and hashes only, no SQL row payload; archived at `docs/reports/2026/artifacts/intl-formatter-cache-ab.log` | Scratch duplicate eligible for cleanup after confirming repository copy |
| `D:\coding_scratch\2026-12-05\intl-investigation\intl-cache-pr-result.json` | Sanitized aggregate mapper A/B summary; archived at `docs/reports/2026/artifacts/intl-formatter-cache-ab-summary.json` | Scratch duplicate eligible for cleanup after confirming repository copy |
| `D:\coding_scratch\2026-12-05\intl-investigation\intl-repeat.log` and `intl-repeat-summary.json` | Earlier Linux baseline A/B metric log and aggregate summary; archived under `docs/reports/2026/artifacts/intl-formatter-cache-linux-baseline-ab.*` | Scratch duplicates eligible for cleanup after confirming repository copies |
| `D:\coding_scratch\2026-12-05\intl-cache-pr-body.md` | Temporary PR description body | Eligible for cleanup; PR description is stored on GitHub |
| `D:\coding_scratch\2026-12-05\intl-formatter-cache\backend-test.log`, `backend-test-isolated.log`, `parity-*.log` | Ignored local validation outputs, including fixture mismatch diagnostics; durable pass/fail summaries are in the PR report | Eligible for cleanup after review; automatic safety review blocked the direct file deletion attempt |
| `codex-intl-cache-pr-pg` Docker container | Disposable PostgreSQL restored from the local 2 Dec backup | Removed after validation; no further action |
| `D:\coding_scratch\2026-12-05\dto-worker-memory-forensics` | Pre-existing user forensic worktree | User-owned context; retain and do not remove as part of this cleanup |

Durable reports and sanitized summaries now live under `docs/reports/2026/`.
