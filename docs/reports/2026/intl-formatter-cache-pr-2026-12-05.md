# Intl formatter cache change — local validation

## Scope

This PR routes only three confirmed mapper hot paths through a shared LRU cache capped at 64 `Intl.DateTimeFormat` instances:

- `catalog-taxonomy.ts`: daytime scoring in `scoreFamilyAudience`;
- `catalog-taxonomy.ts`: weekday checks in `hasWeekendSession`;
- `landing-rules.ts`: Moscow-hour extraction in `moscowHour`.

The existing caches in `public-catalog.mapper.ts` and `public-datetime.ts` are unchanged. `city-timezone.js`, DTO grouping, SQL, snapshot adoption, and rebuild coordination are outside scope.

Cache keys encode the locale and sorted option name/value pairs with JSON, including `timeZone`. Cache hits promote entries to most-recently-used; overflow evicts the least-recently-used entry. No formatter contents or catalog records are logged.

## Semantic and unit coverage

Regression tests cover formatter reuse regardless of option property order, the 64-entry bound and LRU eviction, different locales/options/time zones, collision resistance, local midnight transitions, and weekday classification across UTC midnight. Taxonomy and landing tests exercise the call sites across Moscow's UTC date boundary.

Targeted test command passed: 41 tests, 0 failures. Backend typecheck passed. After restoring and migrating the isolated backup, the full backend test suite passed: 330 tests, 0 failures.

## Full backend suite

The first full backend run completed 330 tests: 326 passed and 4 failed because it had no current local database schema (two connection errors, then missing `EventPage` and `Venue.editorialTitle`). After restoring the local backup and applying the repository's migrations to that disposable database, the same full suite passed: 330 passed, 0 failed.

## Existing parity scripts

Parity was run against a disposable local PostgreSQL 17.10 restored from the 2 Dec backup, after `prisma migrate deploy` reported no pending migrations. No production or staging URLs were set. The 8-second cold-build wait was raised to 120 seconds for the process only; no repository or database configuration was changed.

Observed so far:

- catalog parity: failed on baseline data mismatch (`total`: typed 3,537 vs legacy 3,550);
- event parity: failed because the chosen backup sample had no corresponding legacy event (`legacy event` was null);
- city parity: failed on legacy/typed category-count mismatch for Moscow;
- venue parity: both catalog cases passed (2,906 institution venues and 1,657 location venues; 500 with images in each selected page), but page parity stopped because the backup had only one of the two required `CANDIDATE`/`NONE` venue samples;
- destination parity within `next:parity`: passed (102 destinations); the script then failed on the same legacy/typed catalog total mismatch (3,537 vs 3,550);
- admin-events parity: passed all list cases and event detail;
- admin-orders parity: passed all four list cases.

These are parity/data-age results from the restored backup and should not be attributed to the formatter cache. The HTTP portion of `next:parity` is skipped unless both local endpoint variables are provided; no external endpoint was configured.

## Memory evidence and limits

### A/B on the implemented cache

The existing forensic driver was reused with the exact mapper rows captured from a full local rebuild. It ran in fresh processes, in A-B-B-A-A-B order, with the same 3,593 SQL rows and a fixed JavaScript time (`2026-12-04T23:28:00.000Z`). A constructs a fresh formatter at each targeted call; B runs the production `BoundedIntlDateTimeFormatCache` at 64 entries. The driver kept row contents in memory/pipe only and logged aggregate counters and hashes.

| Measure | A: no reuse, mean of 3 | B: production cache, mean of 3 | Change |
|---|---:|---:|---:|
| Formatter creations | 7,798 | 31 | −99.6% |
| Cache hits | 0 | 7,767 | — |
| Mapper elapsed | 4.614 s | 3.646 s | −21.0% |
| CPU user + system | 5.099 s | 4.146 s | −18.7% |
| Sampled RSS peak | 396.2 MiB | 230.4 MiB | −41.8% |
| HeapUsed after forced GC | 58.81 MiB | 58.82 MiB | No material change |

All six mapped DTO output SHA-256 hashes matched, all six edge DTO hashes matched, and row/mapped counts were identical. The A/B also exercised 85 fixed time-boundary edge DTOs. The cache remained under its fixed 64-entry cap; no evictions occurred for this fixture. This run was on workstation Node 22.20.0. Windows does not expose Linux PSS through the same `/proc/smaps_rollup` interface, so PSS was not measured in this repeat. The prior Linux experiment using the same bounded LRU design measured mean PSS 410.7 MiB → 233.1 MiB; treat that as corroborating algorithm evidence, not a PSS measurement of this exact implementation run.

The full optimized worker rebuild in the same fixture returned 3,593 SQL rows, created 31 targeted formatters across 7,734 calls and 31 unique combinations, took 15.44 s, and had sampled process RSS peak 446.2 MiB. The paired A/B compares the complete mapped DTO set on identical captured rows, but does not rerun all later worker stages (review aggregates, indexing, and snapshot publication) in baseline mode. Thus the mapper-level before/after is established; an end-to-end worker snapshot publication A/B remains an additional validation if required.

**Historical 2.48 GiB RSS peak: ROOT CAUSE UNRESOLVED.** The measured local formatter effect is material but does not establish the cause of the historical incident.

## Runtime and fixture

Local workstation Node.js 22.20.0 and pnpm 11.7.0. The isolated PostgreSQL container was `codex-intl-cache-pr-pg`, bound only to `127.0.0.1:55435`, restored from the existing local 2 Dec dump. The backup contained 176,574 Events, 178,018 EventSessions, and 471,026 EventOffers. No production or staging services were contacted or changed.

Sanitized aggregate result summaries and raw metric logs are preserved in [current A/B JSON](./artifacts/intl-formatter-cache-ab-summary.json), [current A/B log](./artifacts/intl-formatter-cache-ab.log), [earlier Linux baseline JSON](./artifacts/intl-formatter-cache-linux-baseline-ab-summary.json), and [earlier Linux baseline log](./artifacts/intl-formatter-cache-linux-baseline-ab.log). The full targeted investigation is preserved in [Intl/ICU memory investigation](./intl-icu-memory-investigation-2026-12-05.md). These artifacts contain metric records and hashes, not source rows.
