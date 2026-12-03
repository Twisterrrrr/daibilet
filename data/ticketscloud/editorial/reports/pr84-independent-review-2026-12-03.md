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

## Final data acceptance follow-up (2026-12-03)

Read-only inspection was repeated against local isolated PostgreSQL databases `daibilet_staging`, `daibilet_acceptance_20261203`, and `daibilet_baseline`. All three contain the same sparse sample: 50 EventPages, 8,762 Events, and 0 current `ACTIVE_EDITORIAL_REWRITE` markers. Current EventPage/Event/source/session queries found 0 target rows matching the Harry Potter museum/combo, New Year combo, or Reptile Zoo criteria. A broader New Year keyword search returned 11 unrelated holiday-show rows; none matched a combo. There are 580 source-link rows without `metaExternalId` across the full isolated EventSourceLink table, and 0 target rows among them. No candidate merge row was available to inspect for EventPage/Event/source IDs, sessions, slug, or canonical.

The latest checked-in historical active-rewrite index is `all-active-eventpage-rewrites-production-2026-11-26.json` (`checkedAt=2026-11-26T07:34:10Z`): 19,269 event rows across 1,973 EventPages. This archival index contains active-marker status and identifiers/titles only; it has no stored source hash, hash version, source description, or provider/metaExternalId payload. It is not a fresh data snapshot and cannot be used for the requested per-record old-v1/current-v1/current-v2 comparison. The three fresh local clones contain no active markers. Therefore the historical rewrite table/diff has 0 eligible rows from the fresh clones; real source-change count and contract-only false transition count are **not measurable (N/A), not verified as zero**. Historical rewrite compatibility remains **PENDING** until an isolated fresh export includes marker hash/version and corresponding source fields. No EventPage text, marker, or database rows were changed.

The exact target-specific entity table from the available fresh sample contains no rows:

| Candidate group | EventPage/Event/source/session rows | Assessment |
|---|---:|---|
| Harry Potter museum, combo 1-7, special page | 0 | No current candidate/ambiguity can be assessed |
| New Year combos | 0 | 11 generic holiday-show matches are not combo candidates |
| Reptile Zoo, all represented cities | 0 | No current candidate/ambiguity can be assessed |
| Target candidates without `metaExternalId` | 0 | 580 missing-meta rows exist globally, none match target criteria |

Entity Resolution remains **PENDING**; no links, slugs, canonical paths, or SEO statuses were changed.

## Mergeability follow-up

After `git fetch origin`, `origin/feat/next-monorepo` had advanced by two commits (`9bd0fd7e1` PR #83 documentation and `644581b8e` PR #85 CI/deploy workflow) beyond the PR's previous base. GitHub reported `mergeable=CONFLICTING`. A no-write merge-tree identified exactly two conflicts: `apps/backend/src/public-catalog-date-filter.test.ts` and `docs/Tasktracker.md`. Resolution retains the base branch's Moscow-local date fixture, both Tasktracker entries (RSC audit and PR #84), and the base branch's workflow/docs changes. No files from parallel work were discarded. Conflict-resolution merge commit `432bf7cd0` was pushed without force-push. GitHub now reports `mergeable=MERGEABLE`; `mergeStateStatus=UNSTABLE` while final checks were running. Full CI run [47036546552](https://github.com/Twisterrrrr/daibilet/actions/runs/47036546552) passed on that commit, all three jobs green.

## Release safeguards and remaining gates

No production sync, production database operation, SEO migration, deploy, PR merge, or automatic URL consolidation was performed. The current acceptance data and integration databases are disposable isolated copies. Entity Resolution requires a fresh isolated sample with the named target records and source hash fields. Production release remains a separate owner-controlled decision.

## Acceptance status

- TC sync resilience: **PASS**
- Transactional integrity: **PASS**
- Editorial hash backward compatibility: **PENDING** (no current active markers in fresh clones; latest available archive lacks stored/current hashes and source text)
- Rewrite registry: **PASS** (workflow tests and sample diff; active rewrite markers absent from sample)
- Entity Resolution: **PENDING** (target records absent from available sample)
- CI: **PASS** (run 46984114396; all three jobs green)
- Merge conflicts: **NONE** (base integration commit `432bf7cd0`; GitHub `mergeable=MERGEABLE`)
- Merge readiness: **NO GO** until fresh rewrite/Entity Resolution samples are supplied and reviewed
- Production release readiness: **NO GO**; no production sync/SEO review or deploy was requested/performed
