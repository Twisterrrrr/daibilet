# DAIBILET API + DTO worker comparison

Schedule: ABBA (4 runs; 1 blocks).
Generated: 2026-12-05T21:17:09.833Z.

| Metric | Baseline median | Optimized median | Change | Unit |
|---|---:|---:|---:|---|
| Synchronized API + worker RSS pair indicator (not physical total) | 1294.1 | 1356.7 | 4.8% | MiB |
| Synchronized API + worker PSS pair indicator | 1106.8 | 1070.5 | -3.3% | MiB |
| Worker RSS peak | 323.3 | 351.9 | 8.8% | MiB |
| Worker PSS peak | 265.5 | 303.0 | 14.1% | MiB |
| Worker heapUsed peak | 92.9 | 101.1 | 8.8% | MiB |

Cgroup memory measurements were excluded as unverified for this preliminary run; raw synchronized values remain in each run. Cgroup working set is required for final operational acceptance.

## Worker stage memory profile

Sampled RSS and heapUsed peaks within completed worker stages; raw stage memory observations are retained in each run summary.

| Stage | Baseline RSS peak | Optimized RSS peak | Baseline heapUsed peak | Optimized heapUsed peak | Unit |
|---|---:|---:|---:|---:|---|
| adopt_memory_cache | 307.8 | 303.5 | 82.2 | 75.2 | MiB |
| collect_city_hubs | 281.8 | 283.4 | 53.2 | 53.5 | MiB |
| eventpage_slugs | 300.9 | 296.6 | 62.7 | 62.9 | MiB |
| group_dedupe_filter | 298.3 | 293.8 | 66.4 | 66.4 | MiB |
| map_catalog_rows | 297.9 | 293.9 | 66.3 | 66.5 | MiB |
| publish_catalog_read_model | 0.0 | 357.4 | 0.0 | 101.1 | MiB |
| ratings | 298.3 | 293.8 | 66.4 | 66.4 | MiB |
| serialize_indexes | 307.8 | 303.5 | 80.8 | 73.8 | MiB |
| sql_catalog_rows | 141.1 | 139.0 | 29.5 | 30.0 | MiB |
| sql_eventpage_indexability | 303.5 | 299.3 | 64.4 | 66.7 | MiB |
| sql_eventpage_peer_city_counts | 303.5 | 299.3 | 68.6 | 68.7 | MiB |
| sql_eventpage_slug_resolution | 301.0 | 296.8 | 68.3 | 68.3 | MiB |
| sql_pinned_event_ids | 205.3 | 204.3 | 40.5 | 41.0 | MiB |
| sql_review_aggregates_1 | 300.7 | 296.4 | 66.7 | 66.7 | MiB |
| sql_review_aggregates_2 | 300.7 | 296.4 | 65.6 | 65.1 | MiB |
| sql_review_aggregates_3 | 300.7 | 296.4 | 65.6 | 65.1 | MiB |
| sql_review_aggregates_4 | 300.7 | 296.4 | 59.7 | 59.9 | MiB |
| sql_review_aggregates_5 | 300.7 | 296.4 | 60.3 | 60.5 | MiB |
| sql_review_aggregates_6 | 300.8 | 296.5 | 60.9 | 61.2 | MiB |
| sql_review_aggregates_7 | 300.9 | 296.6 | 61.6 | 61.8 | MiB |
| sql_review_aggregates_8 | 300.9 | 296.6 | 62.1 | 62.3 | MiB |
| total | 141.0 | 139.0 | 29.5 | 30.0 | MiB |
| write_disk_snapshot | 356.5 | 357.4 | 111.0 | 101.1 | MiB |

## Per-block paired profile

| Block | Order | Baseline cgroup peak median | Optimized cgroup peak median | Change |
|---:|---|---:|---:|---:|
| 1 | ABBA | excluded | excluded | n/a |

## City read model cache observations

`cache.*Bytes` records serialized file-size accounting. RSS and V8 heap are sampled separately and are the relevant object-memory indicators. Optimized city-only probes must leave the full snapshot unloaded.

| Phase | Baseline snapshot loaded | Optimized snapshot loaded | Baseline heapUsed median | Optimized heapUsed median | Optimized serialized partition+facet bytes median | Unit |
|---|---|---|---:|---:|---:|---|
| sequential | true | false | 78.6 | 68.2 | 3.3 | MiB |
| parallel | true | false | 79.0 | 68.3 | 3.3 | MiB |

## Request and revision profile

Values are medians across runs for the HTTP p95 and serial rebuild completion time.

| Measure | Baseline | Optimized | Unit |
|---|---:|---:|---|
| /api/public/events p95 | 26.5 | 73.0 | ms |
| /api/public/events/profile-event-page-0 p95 | 32.0 | 11.0 | ms |
| /api/public/cities/novosibirsk p95 | 32.0 | 10.5 | ms |
| /api/public/venues p95 | 32.5 | 10.5 | ms |
| no-op revision end-to-end | 12987.0 | 13061.0 | ms |
| single-entity revision end-to-end | 12946.0 | 13148.0 | ms |

## Interpretation

A lower memory peak is a reduction; a negative percentage indicates lower optimized usage. Use per-block results and raw time series when deciding whether the change is repeatable. This report does not establish production OOM causality.
