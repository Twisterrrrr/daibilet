# Content Intelligence transfer contract v1

This is a file-transfer contract for the existing EventPage editorial registry. The database remains authoritative; JSONL, manifests and CSV are transport or audit artifacts. It does not create a second registry or authorize publishing.

## Package layout

Each batch is stored in its own directory:

```text
<batchId>/
  tasks.jsonl
  manifest.json
  READY
  results.jsonl
  results-manifest.json
  RESULTS_READY
```

Writers create each file through a temporary sibling and atomic rename. `READY` is written last. A consumer ignores a package without its readiness marker and rejects checksum or count mismatches. Tasks are reserved by the existing expiring registry lease.

## Task record

One JSON object per line, UTF-8, schema version `1`:

```json
{
  "schemaVersion": 1,
  "batchId": "uuid",
  "jobId": "uuid",
  "entityType": "EVENT_PAGE",
  "eventPageId": "page-id",
  "productId": null,
  "sourceEventIds": ["event-id"],
  "sourceHash": "sha256-hex",
  "mode": "REWRITE",
  "attempt": 1,
  "priorReview": null,
  "city": ["Санкт-Петербург"],
  "title": "Название карточки",
  "slug": "sample-event",
  "url": "/events/sample-event",
  "sourceDescriptions": [{"sourceEventIds":["event-id"],"sourceHash":"sha256-hex","text":"Исходный текст"}],
  "facts": {},
  "sources": [],
  "rulesVersion": "eventpage-editorial-v1",
  "authorPromptVersion": "ci-author-v1",
  "editorPromptVersion": "ci-editor-v1"
}
```

`mode` is one of `REWRITE`, `ENRICH`, `GENERATE`, `REVISE`. `attempt` is the reserved substantive attempt number (1-3) and the result must echo it as `attempts`. `priorReview` carries previous editor feedback when present. A `REVISE` result below attempt 3 re-enters the pending queue; attempt 3 escalates to human review. `facts` and `sources` contain only verified supplied facts and provenance. Current EventPage exports may include per-Event title/type, city, category, age limit, venue/address, open-date validity, durations from valid future sessions, verified session departure places, and provider source references. Source IDs, page ID, source hash, URL and job ID are required. `productId` may be null for current EventPage products.

## Research and evidence

Use supplier/catalog facts and verified related entities first. For enrichment, prefer official organizer, venue, artist, museum or theatre sites. Kultura.RF, Wikidata and reputable media are secondary references when official material is unavailable. Each external `sources` item must contain an HTTP `url`, ISO `retrievedAt`, short `excerpt` and the fact `scope`. Conflicting evidence or insufficient support yields `NEEDS_REVIEW`. Venue facts do not establish the program of a specific event. Do not copy source prose. Extract facts into the existing catalog fields where appropriate, but never overwrite price, schedule, age, cancellation or other structured/commercial data automatically from a model result. Preserve unslotted conditions in the evidence archive and flag the gap.

`manifest.json` records `schemaVersion`, `batchId`, generation timestamp, task count, ordered job IDs, SHA-256 of exact `tasks.jsonl` bytes, rules/prompt versions and lease ID. `READY` contains the batch ID and task-file digest. The exporter defaults to 25 tasks; `--batch=N` can select up to 300. A manifest-backed daily export cap defaults to 1,000 jobs per UTC day; an explicit `--daily-limit=N` or `DAIBILET_EDITORIAL_DAILY_LIMIT` may raise it to 2,000 when authorized by the owner. The default remains 1,000.

## Result record

One JSON object per line:

```json
{
  "schemaVersion": 1,
  "batchId": "uuid",
  "jobId": "uuid",
  "eventPageId": "page-id",
  "sourceHash": "sha256-hex",
  "attempts": 1,
  "model": "model-name",
  "authorPromptVersion": "ci-author-v1",
  "editorPromptVersion": "ci-editor-v1",
  "editorialText": "Готовый текст",
  "practicalInformation": "",
  "factExtraction": {},
  "sources": [],
  "reviewDecision": "APPROVED",
  "qualityScoreBreakdown": {"factualAccuracy":24,"routingCompleteness":18,"visitorValue":14,"structure":9,"styleSeo":8},
  "criticalErrors": [],
  "createdAt": "2026-12-03T00:00:00.000Z"
}
```

The editor decision is `APPROVED`, `REVISE`, `NEEDS_REVIEW` or `REJECTED`. Non-approved outcomes are retained on the private EventPage review marker, with feedback and errors, for the next queue pass. The importer accepts only `APPROVED`, a calculated quality score of 90 or higher, an empty `criticalErrors` list, and a locally verified uniqueness measurement. The five human-rated breakdown parts must be within their maxima; the uniqueness part is calculated by the importer from the local score and has a maximum of 20 points. The importer calculates and reports the total; the worker must not invent it. External uniqueness can be `NOT_CHECKED` and is never implied by the local score. A maximum of three substantive attempts is allowed.

The current local comparison corpus is the task's source descriptions and other completed results in the same batch. This is reproducible but does not cover all historical catalog content; a broader corpus audit remains required before claiming catalog-wide uniqueness.

`results-manifest.json` includes batch ID, count, ordered job IDs, exact JSONL SHA-256, completed and unfinished job IDs, and generation timestamp. `RESULTS_READY` is written last.

## Import guarantees

The importer verifies package checksums, task membership, page/job identity, active registry lease, source hash, attempt count, decision and scores before invoking the existing serializable EventPage import. Export and import must use the same `DAIBILET_EDITORIAL_DATA_DIR` so they see the same lease file. Source text is rechecked against the live catalog in that transaction. Results are independent: invalid records are reported and do not suppress otherwise valid records. A repeated job with the same page and source hash is an idempotent no-op after live source verification. Apply releases the lease after writing the machine-readable report; a late result from that package is then rejected. Importing an approved draft never publishes it and never changes status, URL, canonical, indexability, sitemap or event links.

`factExtraction` and source references are retained in the existing private active editorial marker for audit; they do not write into commercial or structured catalog fields. The source evidence and result package remain the detailed archive.

The production database is never attached to the local worker. Review begins in `REVIEW`; there is no automatic publication mode in this contract.
