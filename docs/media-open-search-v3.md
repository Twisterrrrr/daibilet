# MEDIA.OPEN-SEARCH.V3

Batch search for the DAIBILET Media Registry (Places PDP). It reuses the PR #227/#228
CLI instead of a separate service, needs no mandatory API keys, and never publishes a
photo by itself.

## Independent statuses

Every candidate carries four independent verdicts:

| Field | Values | Meaning |
|---|---|---|
| `license_decision` | ALLOW / REVIEW / BLOCK / HOLD | Legal pre-suitability only (matrix in `data/media/license-policy.json`) |
| `identity_status` | MATCH / PROBABLE / UNKNOWN / MISMATCH | MATCH only from structured evidence (Wikidata P18 image or Commons category bound to the item); text/geo similarity is PROBABLE at best |
| `quality_status` | PASS / REVIEW / FAIL | Profile gate (size, orientation, aspect, historical marking, unknown dimensions) |
| `publication_status` | READY_FOR_QA / ACCEPTED / REVIEW / HOLD / REJECTED | READY_FOR_QA = ALLOW + MATCH + PASS (automatic recommendation for visual acceptance). ACCEPTED is assigned only from an external QA decision (`qa_decision`), never automatically |

Stock banks (Unsplash, Pexels, Pixabay) are never a photo of a concrete place:
they get `identity_status = MISMATCH` and `publication_status = REJECTED` for PDP
unless `--include-stock` is passed (then they stay MISMATCH as topic illustrations).

## Profiles

| Profile | Min size | Orientation | Aspect | Historical | Unknown size |
|---|---|---|---|---|---|
| `hero` | 1200x630 | landscape | 1.5-2.0 | reject | REVIEW (never PASS) |
| `gallery` | 1000x600 | any | - | REVIEW | REVIEW |
| `article` | 800x0 | any | - | allow | REVIEW |
| `historical` | 600x0 | any | - | require | REVIEW |
| `card` | 600x0 | landscape | 1.2-2.2 | REVIEW | REVIEW |

A historical photo (PastVu, LoC or explicit flag) cannot represent the current look of
a place: `hero` rejects it, `gallery`/`card` require explicit marking, `historical`
requires it.

## Query generation

`buildPlaceQueries()` builds, from structured PDP fields only:

- `name` (ru), `name_city`;
- `translit`, `translit_city` (cyrillic -> latin table);
- `alias`, `alias_city` from `aliases[]`;
- `historical`, `historical_city` from `historicalNames[]`;
- `english` from `englishName` (only when present - never invented);
- `name_type` from placeType/placeSubtype.

Each query carries `script: cyrillic | latin`; cyrillic providers (Commons) take the
first cyrillic query, latin-only providers (LoC, Archive, AIC, Cleveland, Wellcome,
Flickr, Europeana, stock, Openverse fallback) take the first latin query.

## Cascade

`CASCADE` order: wikidata_identity -> commons_structured (Commons + Openverse) ->
historical_archives (PastVu, LoC, Internet Archive, Panoramax) -> museums
(AIC, Cleveland, Wellcome - only for `placeType = MUSEUM`) -> keyed_geographic
(Flickr, Europeana) -> stock (off by default).

The cascade stops when `--enough` READY_FOR_QA candidates are collected (default 3), not
when a count of legally usable photos is reached. A profile no longer gates
orientation for every slot.

New structured sources (verified 2026-12-24, no key):

- **Wikidata**: `wbsearchentities` + `wbgetentities` (P18 image, P373 Commons
  category, P625 coordinates). Coordinates farther than 25 km from the PDP are
  rejected (namesake guard). P18 gives `identity_status = MATCH`.
- **Commons category members** (`generator=categorymembers`) for the resolved item.
- **Art Institute of Chicago**, **Cleveland Museum of Art**, **Wellcome Collection**
  (no key).
- Disabled on purpose: **Met** search API (HTTP 410 Gone), **Geograph** (key),
  **Smithsonian / DigitaltMuseum / NYPL / Rijksmuseum / DPLA / Mapillary** (keys).

## Batch mode

```powershell
# one PDP
node scripts/media-search-v3.mjs --pdp pdp:f0a4a114f539113085b3 --profile hero

# city, queue, input files (JSON / JSONL / CSV)
node scripts/media-search-v3.mjs --city Владивосток --profile gallery --limit 20
node scripts/media-search-v3.mjs --queue review --limit 50 --resume
node scripts/media-search-v3.mjs --input pilot.json --dry-run
node scripts/media-search-v3.mjs --input places.csv --report out/report.md --out out/results.json
```

Flags: `--profile`, `--threshold` (identity relevance, default 40), `--enough`
(ACCEPTED stop, default 3), `--include-stock`, `--providers`, `--max-queries`,
`--state`, `--cache-dir`, `--resume`, `--force`, `--dry-run`, `--out`, `--report`,
`--contact-sheets`, `--sources-md`.

Idempotency: state keeps processed places, candidates and operator decisions. A
re-run merges new candidates into the state entry (`mergeCandidates`) and never
resets `operator_decision`; `--resume` skips places already in the state; raw PDP
files are read-only.

## Cache and resilience

- Persistent local JSON cache: `var/media-cache/http/<sha1(url)>.json` (gitignored),
  TTL 7 days; hits are reported per provider.
- `var/media-cache/v3-state.json` is the default checkpoint (override with `--state`).
- Per-provider limits (`PROVIDER_LIMITS`): `maxConcurrent` and `minIntervalMs`,
  conservative on purpose (Openverse 1 req / 1.5 s, PastVu 1 / 1 s, ...).
- `fetchJsonWithRetry`: retries 429/5xx/network, honours `Retry-After` (seconds or
  HTTP date), exponential backoff, no retry on other 4xx.
- Circuit breaker: provider is disabled for 10 minutes after 2 consecutive failures;
  snapshot is written to the report.
- Empty result (200, zero items) is counted as `no_results`, distinct from `errors`.
- Openverse is capped at 4 requests per run (anonymous limit is 10 searches/day).
- Missing API keys skip only the keyed providers; the rest of the cascade runs.

## Dedupe

`dedupeKeys()` uses `original_id`, normalized landing URL, normalized file URL,
`sha256` and `phash` when a local file was inspected. Title+size is used only as a
secondary signal together with the same author. `mergeCandidates()` keeps every
discovery source in `found_by[]` and keeps the earliest structured identity hint.

## Attribution and provenance

Each candidate keeps: author, title, original id, landing URL, original file URL,
license label + version + URL, checked date, license evidence URL, transformations,
restrictions, `link_basis` (why the photo is linked to the PDP) and `found_by`.
`formatSourcesFromMetadata()` builds SOURCES.md bullet lines from these records
(`--sources-md <file>`).

Nothing in the pipeline downloads, converts or publishes a photo automatically.

## Tests

```powershell
node --test scripts/lib/media-v3-core.test.mjs scripts/lib/media-v3-net.test.mjs `
  scripts/lib/media-v3-batch.test.mjs scripts/lib/media-source-registry.test.mjs `
  scripts/lib/open-photo-providers.test.mjs scripts/lib/open-photo-search.test.mjs
```

65 tests cover: statuses and gates (ALLOW/REVIEW/BLOCK/HOLD, MATCH/PROBABLE/UNKNOWN/
MISMATCH, profiles, publication), query generation, transcription, dedupe keys,
attribution/SOURCES.md, cache hits/TTL, backoff/Retry-After, circuit breaker,
JSON/JSONL/CSV input, resume/state and operator-decision preservation.

## Pilot

Pilot artifacts: `docs/reports/2026/media-open-search-v3-pilot-2026-12-24/`
(`pilot-input.json`, `report.md`, `report.summary.json`, `contact-sheets.html`,
`SOURCES.generated.md`). Contact sheets are an internal acceptance artifact, not a
publication. Mass run over all 2 607 PDP is intentionally not started before DOT/GPT
visual acceptance.

### Pilot run 2026-12-24 (first pass, QA_PENDING)

Selection: 50 PDP, 27 cities (big/mid/small), types: MUSEUM 10, MONUMENT 8,
ARCHITECTURE 8, NATURE 8 (parks), URBAN 8 (embankments), RELIGION 5, TRANSPORT 3.
Run: `--profile gallery --threshold 40 --enough 3 --providers wikidata,commons,pastvu,archive`.

| Metric | Value |
|---|---|
| places | 50 |
| queries generated | 242 |
| raw candidates | 1234 |
| stored candidates (deduped, above threshold) | 289 |
| duplicates removed | 964 |
| Wikidata items resolved | 17 |
| elapsed | 282 s |
| license | ALLOW 800, REVIEW 420, HOLD 7 |
| identity | MATCH 242, PROBABLE 26, UNKNOWN 959 |
| publication | ACCEPTED 197, REVIEW 44, REJECTED 48 |
| cache | hits 45, writes 204 |

Per provider: wikidata 65 requests (11 cache hits, 33 places with no item), commons
82 requests (21 cache hits, 566 candidates, 197 ACCEPTED), pastvu 28 requests (420
REVIEW candidates), archive 29 requests (0 candidates, 35 empty results - the query
is too generic for Russian places).

Notes on this pass:

- Openverse was disabled after HTTP 429 with a day-long `Retry-After`: the retry
  helper now caps the wait (`maxRetryAfterMs`), the provider is skipped when the
  daily quota is exhausted. It is still queried by default in the cascade.
- Loc, Panoramax, AIC, Cleveland and Wellcome ran on the first PDPs with the full
  cascade before the run was narrowed to the core provider set for speed.
- ACCEPTED here means "ready for visual acceptance" (ALLOW + identity MATCH from
  Wikidata P18 / Commons category + quality PASS); nothing was published.
- The full `results.json` (3.9 MB) is generated locally by the same command and is
  not committed; the summary, report and contact sheets are in the folder above.

### QA-FIX 2026-12-24 (READY_FOR_QA semantics)

- `publication_status` values: `READY_FOR_QA` (automatic: ALLOW + MATCH + PASS),
  `ACCEPTED` (only from an external `qa_decision`), `REVIEW`, `HOLD`, `REJECTED`.
- Commons category is a strong signal (`PROBABLE`, 70) and never `MATCH`.
- Wikidata QID binding is verified (`verifyWikidataBinding`): coordinates <= 25 km,
  name match (label ru/en/alias), human/organization/work instance types rejected.
- Funnel with one denominator per stage and separate provider counters
  (`calls`, `http_requests`, `cache_hits`, `candidates_emitted`,
  `places_with_result`, `zero_calls`, `errors`): see `report.md` / QA report.
- Recalculated pilot (50 PDP): 15 PDP with READY_FOR_QA, 12 REVIEW only, 23 without
  usable candidates; 215 ALLOW+PASS candidates (15 MATCH + 198 PROBABLE + 2 UNKNOWN);
  modern 23 PDP / 262 candidates, historical 6 / 8; 27 cities, 7 types.
- Full cascade was run only for the 23 PDP without usable candidates (owner decision):
  716 emissions -> 704 unique -> 2 kept, still 0 READY_FOR_QA/REVIEW.
- QA pack for independent acceptance lives outside the repository:
  `D:\coding\daibilet-media-v3-qa\pilot-1-final\` (results, recalc, funnel, coverage,
  decisions.csv/json, contact-sheets.html grouped by PDP with address/coords/id/
  source/license/basis, previews, manifest.sha256).



