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

## Production registry snapshot follow-up (2026-12-03)

After the preceding sparse-clone check, a fresh read-only export became available at `D:\coding\daibilet\data\ticketscloud\editorial\rewrite-register.json`, generated `2026-12-02T22:25:31Z` and checked against production at `22:25:10Z`. The production import report is `D:\coding\daibilet-editorial-release\data\ticketscloud\editorial\reports\production-apply-103-2026-12-03.md`. The live register export remains outside Git. This inspection read the files only; it did not connect to or modify production.

The report records 103 imported rewrites (99 newly reviewed plus 4 prior texts), 39 holds (28 source changed/conflicting, 7 EventPage/Event relations changed, 4 unresolved duplicates), 206 audit revisions, and post-import verification of 103/103 marker/hash/link sets. It reports the pages remained DRAFT/noindex/unpublished with routes and links unchanged. The refreshed registry contains 8,528 rows, 2,115 APPROVED active rewrite markers, and 1,963 eligible candidates.

### Historical hash comparison

The register uses schemaVersion 1 and has no `sourceHashVersion` field on any of its 8,528 rows. The production release code computes the current source hash from description-only text (v1). Within the 2,115 approved markers:

| Records | Stored historical hash | Current v1 comparison | Current v2 comparison | Status before → compatible status | Source-change result |
|---|---|---|---|---|---|
| 103 newly imported/hash-bearing rows | Hash present, version absent; inferred v1 from the import code | Stored `rewriteSourceHash` equals exported current `sourceHash` for 103/103 | Cannot recompute from this export; raw title/ageLimit fields are absent | APPROVED/MATCH → APPROVED/MATCH | 0 description-hash changes detected |
| 2,012 older active rewrites | No stored rewrite hash or version; `LEGACY_UNVERIFIED` | Current hash alone cannot establish historical equality | Cannot recompute; source title/ageLimit fields are absent | APPROVED/LEGACY_UNVERIFIED → APPROVED/LEGACY_UNVERIFIED | Unknown; no historical hash to compare |

The version-aware fallback therefore produces **0 false `NEEDS_REVIEW` transitions** across the available approved register: the 103 v1 hashes remain matches, while the 2,012 hashless markers remain explicitly unverified. This does not establish that the hashless group has no real source changes. A v2 hash diff for the production cohort is still unavailable because this export contains neither title/ageLimit inputs nor a v2 hash. The production report confirms each page's source was archived, but the old import contract archived description-only source data; this remains a documented v1 provenance limitation. Historical rewrite compatibility is **PENDING** full v2/source comparison, with the observed false-transition count at 0.

### Entity Resolution candidates from the refreshed register

The fresh register includes EventPage IDs, slugs, statuses, canonicalPath, and internal `sourceEventIds`, but no provider external ID/metaExternalId, individual Event titles, venue/organizer facts, offers, or session dates. These are candidate groups only; no merges or URL changes were made.

| Target | Fresh register evidence | Candidate / ambiguity |
|---|---|---|
| Harry Potter museum, St Petersburg | `muzei-garri-pottera-sankt-peterburg`: one READY EventPage with 6 linked internal Events; no canonicalPath value in this export | Likely the existing museum product page/variant group. The export does not identify which internal Events correspond to Combo 1-7 or the special page, and does not include offer composition or provider IDs. |
| Harry Potter musical show, St Petersburg | Five same-title Planetarium EventPages; two have 1 and 4 linked Events, three have none | Duplicate-shell candidates within one program; keep separate from the museum page because the program differs. External identity and route ownership are absent. |
| Harry Potter New Year show, St Petersburg | Two READY same-title pages with one linked Event each | Possible duplicate, but dates, source IDs, and program equality are unavailable. Ambiguous; no merge. |
| New Year combos, St Petersburg | Three distinct groups (Combo 1, Combo 2, All Inclusive), each has 18 linked internal Events on its base page plus 17 empty DRAFT suffix pages; 54 rows total | The three named offers remain distinct. Empty suffix pages are duplicate-shell candidates; route ownership and source identity are unavailable. |
| Reptile Zoo, Himki | 58 rows: base page has 58 linked Events; 57 suffix pages have no linked Event | Likely duplicate-shell cluster around one existing page; dates/offers and external IDs are absent. |
| Reptile Zoo, Novosibirsk | 52 rows: base page has 52 linked Events; 51 suffix pages have no linked Event | Likely duplicate-shell cluster; source/event composition is not available. |
| Reptile Zoo, St Petersburg / Grand Canyon | 49 rows: one READY page has 49 linked Events, 47 empty suffix rows are BLOCKED, and one empty READY/APPROVED row remains; only the linked page has a canonicalPath value | High-priority duplicate/route ambiguity. The actual CANDIDATE/HISTORICAL route set and provider links are not in the export. |
| Reptile Zoo, Nakhodka | 31 rows, each linked to one internal Event; all are BLOCKED | Candidate that dates were imported as separate Events rather than sessions, but source IDs, conditions, and schedules are needed to confirm. |
| Reptile Zoo, Mirny | 17 rows: base page has 17 linked Events; 16 suffix pages have no linked Event | Likely duplicate-shell cluster; source identity and routes are unavailable. |

Across these Zoo groups the register has 207 EventPage rows, 35 nonempty pages, and 207 internal Event links. These figures identify where source-level inspection is needed but cannot prove equality of external IDs, metaExternalIds, sessions, or offers. Entity Resolution remains **PENDING**, with concrete candidate and ambiguity groups now recorded instead of “no targets found.”

## Mergeability follow-up

After `git fetch origin`, the branch was refreshed again against current `feat/next-monorepo`, including PR #100 and #103 (both are already in the base). The merge completed without conflicts. The PR diff was rechecked against that base; the original Tasktracker changes remain intact. Fresh CI on the updated merge commit is the remaining code acceptance gate.

## Release safeguards and remaining gates

No production sync, production database operation, SEO migration, deploy, PR merge, or automatic URL consolidation was performed. The current acceptance data and integration databases are disposable isolated copies. Entity Resolution requires a fresh isolated sample with the named target records and source hash fields. Production release remains a separate owner-controlled decision.

## Acceptance status

### Code acceptance

- TC sync resilience: **PASS**
- Transactional integrity: **PASS**
- Versioned rewrite hash contract and legacy-safe status computation: **PASS**
- Rewrite registry generation: **PASS**; hashless historical markers remain `LEGACY_UNVERIFIED` and are not written back to EventPage records
- Explicit editorial batch application: **PASS**; import defaults to dry-run and requires `--apply` to write
- Compatibility with current `feat/next-monorepo`, including #100 and #103: **PASS**, merged without conflict
- Fresh CI on the updated PR head: **PASS** ([run 47572654855](https://github.com/Twisterrrrr/daibilet/actions/runs/47572654855), all three jobs green)

### Data acceptance

- Historical Rewrite Audit: **PENDING** full v2/source comparison (103/103 stored v1 hashes match; 2,012 hashless markers remain `LEGACY_UNVERIFIED`; false contract-only transitions: 0)
- Entity Resolution: **PENDING** (candidate groups found in the 2026-12-02 register; provider/meta IDs and session/offer detail are missing)
- Neither pending data task is a prerequisite for code merge: catalog sync does not automatically rewrite approved EventPage editorial text, active markers, or stored hashes. It may update source Event fields as part of its normal importer behavior; the generator only recalculates registry output, and hashless historical markers remain explicitly unverified. These audits remain separate and no production sync or data migration is performed.

### Release

- Merge readiness: **GO** for code; Historical Rewrite Audit and Entity Resolution remain separate pending data tasks
- Production release readiness: **NO GO**; no production sync/SEO review or deploy was requested/performed
