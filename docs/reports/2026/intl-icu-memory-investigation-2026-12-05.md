# Intl/ICU memory investigation — 2026-12-05

> **Follow-up:** the bounded cache proposed below was implemented and merged as
> PR #97 (merge SHA `47c4261c8094cec4c3be47bb7df15beacb1454d6`). The current
> implementation A/B and full backend validation are in
> [the PR report](./intl-formatter-cache-pr-2026-12-05.md); preserved metric
> artifacts are under [artifacts](./artifacts/). The historical 2.48 GiB peak
> remains **ROOT CAUSE UNRESOLVED**.

## Conclusion

**Repeated `Intl.DateTimeFormat` construction is a confirmed, material memory and CPU contributor in the local DTO mapper replay.** With the same 3,593 SQL rows and fixed JavaScript time, a 64-entry bounded reuse cache produced byte-identical mapped DTOs while reducing formatter constructions from 7,866 to 99 across the mapper and edge cases. In three alternating A/B pairs, mean mapper RSS peak fell from 436.9 MiB to 256.3 MiB (−41.3%), mean PSS from 410.7 MiB to 233.1 MiB (−43.2%), and mean CPU time from 5.24 s to 3.84 s (−26.7%). HeapUsed after forced GC was effectively unchanged at 57.3 MiB in both versions; external and arrayBuffers after GC were also the same. The RSS/PSS difference persisted after GC and was concentrated in anonymous/private-dirty pages.

This confirms that formatter churn can account for roughly 180 MiB of local mapper RSS/PSS at this input scale. **It does not explain the historical 2.48 GiB worker peak.** The incident peak was about 2.3 GiB above heapUsed, while this A/B delta is about 0.18 GiB. The historical executable is not cryptographically established, the incident SQL rows were not retained, and this experiment did not reproduce the incident-sized RSS anomaly.

No business logic, grouping, production, or staging was changed. The cache was a temporary bounded experimental variant only.

## Scope and source versions

- Incident source: `87305d394725b2f387d42a4563730c115ed8b69b` (PR #74 merge, 2 Dec 2026).
- Current project production mainline fetched from `origin/feat/next-monorepo`: `e831c6df107cef7875b62357a9048a3c4567f87e` (4 Dec 2026).
- The five requested source files have no diff between those commits. The findings below therefore apply to both checked versions.
- The literal `origin/main` ref is an older branch (`6c5db41fc8d28444fee6d211347b9b6ca9585af6`) and does not contain these backend source files; this report uses the project’s documented production branch `feat/next-monorepo` as mainline.
- Local runtime: Linux Docker, Node 22.23.1, tsx 4.23.0, esbuild 0.28.1, Prisma 7.8.0, disposable PostgreSQL 17.10 restored from the 2 Dec 13:02 backup.
- Database had 176,574 Events, 178,018 EventSessions, 471,026 EventOffers, 5,958 Venues, and 452 Cities. The local query at replay time returned 3,593 mapper rows; final rebuilt catalog contained 3,572 items.
- The backup is not the incident-time database image. The full worker run is a local normal rebuild; A/B mapper children consumed the exact same in-memory JSON serialization of those SQL rows and used a fixed JavaScript clock of `2026-12-04T23:28:00.000Z`. The OS/system clocks were not changed.

## Call-site audit and reachability

| File / location | Call | Reachable from `mapGroupedPublicSession`? | Finding |
|---|---|---:|---|
| `catalog-taxonomy.ts:158-194` (`scoreFamilyAudience`) | `new Intl.DateTimeFormat` for local-hour/daytime scoring | Yes, through `resolveCatalogLists` at line 114, called by the mapper. | Hot uncached call. It formats each candidate slot until a daytime match is found. |
| `catalog-taxonomy.ts:198-205` (`hasWeekendSession`) | `new Intl.DateTimeFormat` for weekday | Yes, through `resolveCatalogLists`, unless `weekendSessionConfirmed === true` short-circuits it. | Hot uncached call. It tests the upcoming slots and primary start. |
| `landing-rules.ts:742`, `944-968` | `matchingLandingSlugs` → `matchesLandingSchedule` → `moscowHour`; constructs `Intl.DateTimeFormat` with `Europe/Moscow`. | Yes, called at mapper line 316. | Hot uncached call for matched rules that have schedule constraints. Only 23 formatter constructions occurred in this replay. |
| `public-catalog.mapper.ts:611-626` | Existing bounded formatter cache (`INTL_FORMATTER_CACHE_MAX = 128`) around `new Intl.DateTimeFormat`. | Yes. | Already reused and bounded; not the repeated-construction defect. It created 68 formatter instances in the full rebuild. |
| `public-datetime.ts:12-35, 57-73` | Existing bounded 128-entry formatter cache. | No direct call from this mapper path. Mapper imports only `normalizeStartsAt` and `parseSessionStartsAt` from this module; its date/time labels and bucket use its own cached functions in `public-catalog.mapper.ts:630-660`. | Already cached; do not attribute its separate `timeBucket` helper to this mapper. |
| `city-timezone.js:91-103` | `resolveCityTimeZone` static city/region lookup. | Yes. | No Intl formatter construction. |
| `city-timezone.js:77-80` | `localeCompare(..., 'ru')` while sorting static city/region timezone maps for SQL expression generation. | No, not per mapped row. The SQL builder is used while constructing the catalog query. | Bounded setup/query construction work, not a repeated mapper call. No `Intl.Collator` was found. |
| `city-timezone.js:106-159` | `Intl.DateTimeFormat` in `getLocalDateParts`, weekend, hour, and offset helpers. | No from `mapGroupedPublicSession`. These functions serve date-filter/event DTO paths; `resolveCityTimeZone` itself does not call them. | Other uncached call sites exist, but they are outside the requested mapper call graph. |
| `landing-rules.ts:663-705` | `isLandingOffSeason` constructs a Moscow formatter. | No. `matchingLandingSlugs` evaluates match/schedule rules and does not call `isLandingOffSeason`. | Not part of the mapper hotspot measured here. |

Across the five requested files, no `Intl.Collator`, `toLocaleDateString`, `toLocaleTimeString`, or `toLocaleString` call was found. `catalog-taxonomy.ts:257` does use `toLocaleLowerCase('ru')` in text normalization; that separate string-case path was not changed or isolated by this DateTimeFormat experiment.

The transitive source scan also found `public-destination.ts:261` creating a formatter in `buildCityHubSeoTitle`; that function is not called by the mapper (the mapper uses only the module's destination lookup predicates). `public-catalog-grouping.ts` has `localeCompare` in its later regroup/sort stage, after `mapGroupedPublicSession`; it is outside the mapper A/B stage and was not counted as a formatter construction. No additional DateTimeFormat, Collator, or requested locale-formatting calls were found in the mapper's directly imported helper modules.

## Full rebuild formatter counts

One full local worker rebuild was instrumented at the formatter-construction call sites. Diagnostics recorded only function labels, locale/options/time-zone keys, counts, stage metrics, and memory values; no source row values were written to diagnostic logs.

| Function | Constructor attempts / created | Unique locale/options/timeZone combinations |
|---|---:|---:|
| `public-catalog.mapper.getIntlFormatter` | 68 | 68 |
| `catalog-taxonomy.scoreFamilyAudience.daytime` | 1,721 | 13 |
| `catalog-taxonomy.hasWeekendSession.weekday` | 5,920 | 17 |
| `landing-rules.moscowHour` | 23 | 1 |
| **Total** | **7,732** | **99** |

For the full rebuild, `sql_catalog_rows` returned 3,593 rows. `map_catalog_rows` took 4.405 s and reported sampled stage peak RSS 531.2 MiB, heapUsed 119.0 MiB, external 9.2 MiB, arrayBuffers 2.1 MiB, and CPU 4.437 user / 0.395 system seconds. Whole worker rebuild duration was 16.422 s; its sampled peak was 671.5 MiB RSS and 172.8 MiB heapUsed. An independent 100 ms in-process sample around the run reported peak RSS 716.3 MiB, PSS 699.7 MiB, Anonymous/Private_Dirty 660.8 MiB, heapUsed 189.2 MiB and heapTotal 224.2 MiB at that RSS sample. Differences reflect separate sampling points and metric snapshots, not conflicting definitions of a single exact peak.

The 45 mapper chunks contained 80 rows each except the last. In an exact-row direct mapper pass, baseline formatter creation per chunk was min 93, median 160, p95 250, max 327; total 7,717 for the row loop. The remaining 149 constructions in the A/B child counts came from the 85 edge-case rows described below. In the bounded-cache pass, 99 formatter instances were created total for the row loop, with max 24 new instances in any chunk and median zero.

## Isolated A/B method

- A used the exact source call behavior: each uncached taxonomy/landing call constructed a new formatter; the already-existing mapper-local 128-entry cache remained unchanged.
- B routed the confirmed uncached hot call sites through a 64-entry LRU keyed by locale and formatter options (including `timeZone`). This was a temporary benchmark-only helper; the existing mapper cache remained unchanged.
- For each of three alternating pairs, a single local worker run captured rows once; the A and B child processes then consumed the same input payload from stdin, not a saved SQL-row fixture. JSON input stayed in process/pipe memory only and was not logged.
- Both A and B used the same frozen JavaScript instant (`2026-12-04T23:28:00.000Z`) for slot filtering and date-dependent mapper computations. Database rows and SQL output were not changed between the pair; the database query was not rerun for A/B.
- Order was A-B, B-A, A-B. Each version ran in a fresh child process with the same Node/runtime/loader and input. The cache capacity was fixed at 64 entries; it did not grow without bound.
- A and B returned 3,593 mapped DTOs per run. Their serialized DTO SHA-256 was identical across all six runs. An additional 85 synthetic edge DTOs also had identical hashes and passed field-by-field assertions for UTC `startsAt`, local date/time labels, and time bucket.

### Three paired runs

| Metric | A: no added reuse, mean (range) | B: 64-entry LRU, mean (range) | Change |
|---|---:|---:|---:|
| Mapper elapsed | 4.874 s (4.802-4.936) | 3.495 s (3.459-3.550) | −28.3% |
| CPU user + system | 5.237 s (5.088-5.448) | 3.838 s (3.798-3.902) | −26.7% |
| Formatter constructions | 7,866 | 99 | −98.7% |
| Formatter calls | 7,866 | 7,866 | Same calls; 7,767 cache hits in B |
| Peak RSS | 436.9 MiB (435.0-439.4) | 256.3 MiB (255.1-257.4) | −41.3% |
| Peak PSS | 410.7 MiB (409.0-413.3) | 233.1 MiB (231.8-234.2) | −43.2% |
| Peak Anonymous / Private_Dirty | 383.8 MiB (382.1-386.3) | 209.3 MiB (207.9-210.6) | −45.5% |
| PSS after forced GC | 410.7 MiB | 210.3 MiB (207.5-212.3) | −48.8% |
| HeapUsed after forced GC | 57.33 MiB | 57.35 MiB | No material change |
| HeapTotal after forced GC | 95.52 MiB | 93.77 MiB | −1.8% |
| External / arrayBuffers after forced GC | 33.13 / 30.73 MiB | 33.13 / 30.73 MiB | No change |
| GC events / accumulated duration | 86 / 134.7 ms | 86 / 115.0 ms | −14.6% duration |

The peak heap fields are values observed at the sample with peak RSS, not independent maxima of every metric. After-GC measurements are separate samples. Across both versions, RSS/PSS remained much higher than heapUsed after GC, but the gap was substantially smaller in B. The resident-page reduction is predominantly anonymous/private dirty; this is consistent with less native/runtime page retention from formatter churn, but the experiment did not instrument allocations inside ICU or the system allocator, so it does not prove that every saved page was owned by ICU.

### Semantic coverage

The replay exercised 17 actual time zones: `Asia/Barnaul`, `Asia/Irkutsk`, `Asia/Kamchatka`, `Asia/Krasnoyarsk`, `Asia/Novokuznetsk`, `Asia/Novosibirsk`, `Asia/Omsk`, `Asia/Sakhalin`, `Asia/Vladivostok`, `Asia/Yakutsk`, `Asia/Yekaterinburg`, `Europe/Astrakhan`, `Europe/Kaliningrad`, `Europe/Kirov`, `Europe/Moscow`, `Europe/Samara`, `Europe/Saratov`.

Real-row outputs covered all four time buckets (64 night, 181 morning, 515 day, 2,833 evening), 1,971 rows with weekend classification, and 3,235 rows with landing slugs. Edge cases tested five fixed UTC starts per zone, including paired instants around local midnight, weekday daytime, weekday evening, and Saturday. All 85 outputs preserved UTC instants and matched independently computed local date, local time, and bucket. Local-midnight crossing was exercised in `Europe/Moscow` and `Europe/Kirov`. The full DTO hash equality also covers landing classification and taxonomy for the actual row set.

## Interpretation

The experiment **confirms** repeated formatter creation as a real avoidable contributor to the local mapper's resident memory and CPU. A bounded cache reduced approximately 180.6 MiB RSS peak and 177.7 MiB PSS peak on this 3.6k-row replay without changing output. The near-identical post-GC heapUsed and external/arrayBuffers values show that the saving is not explained by a smaller retained JavaScript DTO graph.

The experiment does **not** identify the exact allocation owner as ICU: RSS/PSS and anonymous/private-dirty are OS accounting categories, not allocator attribution. It also does not reproduce the 2 Dec incident. The local backup replay's inputs, time window, and runtime host state are not identical to the failed run. The observed ~0.18 GiB cache effect is much smaller than the failed run's approximately 2.3 GiB RSS-minus-heap gap. Do not close the historical OOM investigation on this result.

## Minimal implementation candidate, if approved separately

The smallest targeted change is a shared bounded formatter helper for the two uncached `catalog-taxonomy.ts` call sites and `landing-rules.ts:958-967`, with a fixed cap (64 is enough for the measured sequence; 128 would retain all 99 combinations seen across the whole rebuild). Keep all locales, options, IANA zones, formatting methods, date inputs, and rule evaluation unchanged. The mapper's existing cache and non-mapper city-timezone utilities need no change for this finding.

Before adopting that change, run the normal backend test suite and a fresh parity check in an isolated local environment. The current experiment already established exact full-output hash parity on the restored fixture plus explicit date-boundary checks, but it was a profiling prototype, not a production code patch. No code change is included here.

## Artifacts and limitations

Raw diagnostics were originally collected in `D:\coding_scratch\2026-12-05\intl-investigation` and sanitized metric logs/summaries are now archived in `./artifacts/`:

- `intl-repeat.log` — one instrumented full local worker rebuild; JSONL stage events and aggregate counts only, no source rows.
- `intl-repeat-summary.json` — aggregate full-rebuild and six child A/B run results; DTO content is represented only by SHA-256 hashes and counts.
- `intl-driver.mjs`, `intl-map-child.mjs` — temporary local harness scripts; the mapper child receives rows through stdin and emits summaries only.
- `source-instrumentation.patch` — temporary source instrumentation diff, with no business-logic changes.

The local worker wrote a normal snapshot inside the disposable container during its rebuild; the diagnostic log does not contain row contents. The snapshot was not copied into this report or retained as a reported artifact. The exact 2 Dec 15:27 SQL rows remain unavailable. The local database clock was 5 Dec during the rebuild; the A/B mapper clock was explicitly frozen inside each child process. No system clock was changed.
