# PR #84 - independent review and acceptance

Date: 2026-12-03  
Branch: `codex/product-registry-targeted-20261203`  
Scope: importer savepoint resilience, editorial source hash compatibility, row error classification, date-filter test determinism, and read-only registry/entity checks.

## Changes reviewed

Reviewed the complete PR diff, including inherited commits `e8251c37f` (editorial rewrite registry and transactional import) and `08ba9b5f2` (draft CANDIDATE EventPage routes). Those changes are within the original editorial registry scope; no unrelated production, payment, deployment, or legacy `apps/public` changes were found. This continuation changes importer transaction handling, hash compatibility, associated tests, CI wiring, and focused documentation only.

The Ticketscloud importer now restores `cityIdCache` to its pre-row snapshot after savepoint rollback. No other shared mutable per-row in-memory collections were found; row counters/rejects are aggregated only after success or explicit row rejection. Only explicit `CatalogRowError`/row-error classifications are isolated; database and unknown errors propagate. Partial snapshots are marked `FAILED`, never deactivate missing rows, and still must pass successful-row coverage. `externalId` is trimmed consistently for validation, writes, provider metadata, and coverage.

Editorial hashes now have an explicit v1 description-only and v2 title/description/age contract. Unversioned history is interpreted as v1: unavailable historical title/age values are not treated as proof of change, while an actual description change remains `NEEDS_REVIEW`. Accepted legacy batches archive and store canonical v2 hashes. `NEEDS_REVIEW` remains claimable and importable when its source snapshot is still current. Older batches without title/age provenance cannot validate changes to those fields; this limitation is documented.

Invalid numeric HTML entities are replaced safely. CRLF/LF and equivalent HTML formatting normalize consistently; content changes alter hashes while price and schedule changes do not. The `today` date-filter fixture now uses an explicit Europe/Moscow calendar date and does not alter catalog business logic.

## Verification results

Passed locally on the isolated acceptance dataset:

- `pnpm backend:typecheck`
- `pnpm web:typecheck`
- `pnpm backend:test:ts` - 316/316
- `pnpm web:test:ci` - 399/399
- `node --test apps/backend/src/editorial-text.test.js scripts/tc-import-resilience.test.cjs scripts/build-active-rewrites-register.test.mjs` - 20/20 (rerun during final review)
- `node scripts/test-tc-import-savepoint.integration.mjs` - passed against disposable PostgreSQL database `daibilet_tc_import_test_20261203`: rejected row created then rolled back a city; next row reused the city and persisted; FK/coverage valid; status `FAILED`; missing-row deactivation skipped.
- `node scripts/test-eventpage-editorial-import.integration.mjs` - passed against disposable PostgreSQL database `daibilet_editorial_test_20261202`: legacy v1 accepted and canonical v2 stored; changed source rejected; current `NEEDS_REVIEW` item accepted and audited.
- `pnpm web:build` - passed with 255/255 static pages using the local backend connected to isolated clone `daibilet_acceptance_20261203`.
- `TZ=UTC` and `TZ=Europe/Moscow` runs of `pnpm --filter @daibilet/backend exec tsx --test src/public-catalog-date-filter.test.ts` - 9/9 each.

GitHub Actions run [46977555332](https://github.com/Twisterrrrr/daibilet/actions/runs/46977555332) failed `sessionMatchesCatalogPresetDate: today preset` because its fixed UTC timestamp was already the next calendar day in Europe/Moscow. The old fixture used UTC day construction while the implementation's calendar preset is Moscow-local. This baseline failure was reproduced with the recorded timestamp; the corrected test passes in both zones. No catalog logic was changed.

At final-review rerun, the 20-test unit group passed. The two PostgreSQL integration commands could not be repeated from this worktree because the local PostgreSQL container no longer publishes host port 5434. Their prior isolated PostgreSQL runs passed as listed above; CI is configured to execute both against disposable PostgreSQL service databases on each PR run.

The workflow includes `editorial-text.test.js`, `tc-import-resilience.test.cjs`, the rewrite-register tests, and both PostgreSQL regression scripts. No checks were disabled or weakened. Full GitHub Actions run [46984114396](https://github.com/Twisterrrrr/daibilet/actions/runs/46984114396) passed on commit `527609919402bc3f601b5c13484818cb42a7e439`: `validate-build-test`, `buyer-ticket-mail-db-test`, and `catalog-postgres-integration` all succeeded. `workflow_dispatch` was enabled to make this full acceptance run explicitly triggerable for the PR branch.

## Read-only data checks

The available staging snapshot was queried read-only. The hash-contract dry-run sampled 50 eligible EventPages: old status counts `PENDING=48, BLOCKED=2`; new counts `PENDING=48, BLOCKED=2`; changed statuses `0`; false `NEEDS_REVIEW` transitions caused solely by the hash contract `0` (expected: 0). There were no active rewrite markers in the available sample, so this is a status-diff check rather than evidence about a production population of approved rewrites.

Entity Resolution remains **PENDING**. The isolated snapshot did not contain the required Harry Potter SPb combo/special-page records or Reptile Zoo records, and no fresh isolated export containing those records was available. No product links, slugs, canonical URLs, or SEO statuses were changed. Therefore the requested target-specific dry-run cannot be claimed complete.

## Release safeguards and remaining gates

No production sync, production database operation, SEO migration, deploy, merge, or automatic URL consolidation was performed. The current acceptance data and integration databases are disposable isolated copies. Re-run/inspect PR checks on the pushed head. Entity Resolution requires a fresh isolated sample with the named target records. Production release remains a separate owner-controlled decision.

## Acceptance status

- TC sync resilience: **PASS**
- Transactional integrity: **PASS**
- Editorial hash backward compatibility: **PASS**, with documented v1 title/age provenance limitation
- Rewrite registry: **PASS** (workflow tests and sample diff; active rewrite markers absent from sample)
- Entity Resolution: **PENDING** (target records absent from available sample)
- CI: **PASS** (run 46984114396; all three jobs green)
- Merge readiness: **NO GO** until CI is green and the required Entity Resolution dry-run is supplied/reviewed
- Production release readiness: **NO GO**; no production sync/SEO review or deploy was requested/performed
