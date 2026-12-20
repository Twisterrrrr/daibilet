# Editorial rewrite workflow (Ticketscloud / shared EventPage catalog)

This directory remains the provider-local home for Ticketscloud editorial work,
as required by the repository conventions. The generated register covers every
canonical `EventPage`, regardless of provider, so Teplohod and manually managed
products linked to the same catalog are represented too. Do not create a second
rewrite register elsewhere.

## Sources of truth

- Production catalog database: current EventPage ↔ Event links, source text,
  cities, categories, providers, sessions, offers and lifecycle/indexability.
- `EventPage.content.activeEditorialText`: backward-compatible proof that a
  rewrite is active. Existing markers map to `APPROVED`; if an older marker
  lacks its source hash, the row is marked `LEGACY_UNVERIFIED` without changing
  its approved state.
- Full originals and rewritten texts stay in the database and in temporary
  work batches. The main register contains hashes and counts only.

## Generated runtime files

`scripts/build-active-rewrites-register.mjs` atomically regenerates:

- `rewrite-register.json` — one compact entry per `EventPage`, with all linked
  `sourceEventIds` in an array;
- `rewrite-queue.csv` — a derived queue, never an independent source of truth;
- `snapshots/register-*.json.gz` — compressed point-in-time exports;
- `batches/rewrite-batch-*.json` — only when an editor explicitly exports a
  batch; these contain source text and are ignored by Git;
- `work/rewrite-claims.json` — short-lived leases for `IN_PROGRESS` rows.

Set `DAIBILET_EDITORIAL_DATA_DIR` to a persistent directory outside the public
checkout on a server. The local default is this directory. Generated registers,
queues, full-text batches, snapshots and claim files are ignored by Git.

## Status and product fields

`rewriteStatus` is one of `PENDING`, `IN_PROGRESS`, `APPROVED`,
`NEEDS_REVIEW`, or `BLOCKED`. Product availability, page lifecycle, indexing,
grouping and archival are separate fields. An inactive product can remain
`PENDING`, but is omitted from the active rewrite queue. Event records that do
not yet belong to an EventPage are counted separately and are never rewritten
as if they were canonical products.

`isActive` requires either an upcoming non-cancelled session with an active
offer or a currently valid open-date product with an active offer.
`activeSlots` counts only upcoming dated sessions meeting that rule. A price,
offer or session-date change does not affect `sourceHash`. Content hash
contract v2 uses normalized effective title, description, and age limit
(`EventOverride` title/description when present, otherwise the source Event
fields). HTML/whitespace formatting is normalized. Adding price, inventory,
session schedule, timestamps, or unordered ticket options does not trigger a
rewrite. Adding another linked Event with the same canonical source fields
does not trigger a rewrite. For v2 approvals, a substantive title,
description, or age-limit change sets `sourceHashStatus=SOURCE_CHANGED` and
`rewriteStatus=NEEDS_REVIEW`. V1 approvals can detect description changes only;
their missing title/age history is not treated as evidence of a change.

`sourceHashVersion=1` is the historical description-only hash; missing version
metadata on existing approvals is interpreted as v1. The registry compares
those approvals against the current normalized description only. This avoids
claiming that the title or age limit changed when their historical values were
not stored, while still detecting a real description change. V1 batches must
contain one distinct description and are checked against that description.
They cannot attest what the original title or age limit was; after acceptance,
the importer archives current source facts and writes the canonical v2 hash.

New register exports and batches set `sourceHashVersion=2` and use the
normalized effective title, description, and age limit. The importer rechecks
that canonical value transactionally before writing and records the version
beside the new hash. A stale source description is rejected even for a v1
batch.

`NEEDS_REVIEW` remains in the review queue and can be selected into an editor
batch. The batch carries the observed approved hash/version; the importer only
replaces the current approved text if that marker is unchanged, then records a
new v2 hash and an audit revision. A changed marker or a stale source batch is
rejected.

Quality/uniqueness scores, model, rule version and rewrite date are read from
the active marker. They remain `null` for historical rewrites where no evidence
was recorded; the generator does not invent missing scores. New approved
imports should store these compact metadata fields and the original
`sourceHash` in `activeEditorialText`.

Priority is deterministic: `P1` for products added by the latest successful
catalog sync, open-date products, or products with at least seven days of
scheduled runway; `P2` for active products with nearer sessions; `P3` for
inactive products. Date/price-only changes never change rewrite status.

## Commands

```powershell
# Rebuild the register and derived queue from a read-only production snapshot
node scripts/build-active-rewrites-register.mjs

# Inspect counts without writing files
node scripts/build-active-rewrites-register.mjs --dry-run

# Export and claim up to 30 active pending products
node scripts/build-active-rewrites-register.mjs --batch=30 --claim --agent=codex

# Release a claim after the batch has been imported or returned for revision
node scripts/build-active-rewrites-register.mjs --release-claim=<claimId>
```

Claims are local leases with a 48-hour expiry. A process lock prevents two
exporters from claiming the same pages concurrently. Batch limits are 200.

The generator uses a `REPEATABLE READ READ ONLY` transaction and verifies the
database identity before exporting. It does not write to the database. Syncs
and successful EventPage admin edits schedule a rebuild; import scripts that
write directly to the database must run this generator after their transaction.

## Existing files and migration

Historical dated files already referenced by reports and one-off scripts remain
in their original provider folders for now. `reports/editorial-file-inventory-*.csv`
indexes those legacy assets and classifies batches, source archives, audits and
production snapshots. New batches and snapshots use the layout above; moving
legacy files requires updating their historical path references and is not done
silently.

## Current review package

The 311-item independent review package is grouped under
`batches/review-import-311-2026-12-02/`. Its source batches and full-text JSON
remain unchanged and are excluded from public Git. The human-readable review
report is kept separately at
`reports/review-import-311-2026-12-02/eventpage-review-311-report-2026-12-02.md`.
The package's dry-run plan is not an import authorization: production remains
unchanged until the owner reviews and approves the results.

`reports/editorial-file-inventory-2026-12-02.csv` is the file-level index of
legacy provider files and current editorial packages. Runtime registry exports,
queues, claims and generated snapshots are intentionally excluded from that
static inventory.

## Batch preflight, content-only import and profiling

The shared import path is `importAdminEventPageEditorialBatch` in the backend.
It uses a serializable transaction, one bulk preflight, a content-only update,
and bulk revision inserts. It archives each effective source without marking
it as editorial content and stores the rewrite as the active editorial text.
It rechecks current links, source hashes, saleability, canonical state,
duplicate/merge conflicts, and active related rewrites. It never changes URLs,
EventPage ↔ Event links, status, canonical, or indexability. The CLI is dry-run
by default; writing to production requires an explicit `--allow-production`
flag. That flag is not authorization to publish or index a page.

Products with several linked Event IDs are supported when their effective
source descriptions agree after editorial normalization. The import archives
the source description for every linked ID; a changed link set or conflicting
source blocks the whole transaction. This supports series and same-product
slots without treating each slot as a separate editorial page.

Run the integration test only against a disposable PostgreSQL database named
`daibilet_editorial_test*`:

```powershell
$env:EVENTPAGE_EDITORIAL_TEST_DATABASE_URL = '<disposable PostgreSQL URL>'
node scripts/test-eventpage-editorial-import.integration.mjs
```

Run the read-only query profile with `EVENT_MAP_DATABASE_URL` pointed at a
read-only production tunnel:

```powershell
node scripts/profile-active-rewrites-registry.mjs
node scripts/build-active-rewrites-register.mjs --profile-batch=100
```

Both profiling paths use a 25-second SQL statement timeout. The registry
profile reports PostgreSQL execution/buffer plans separately from client
elapsed time; query timings report round trips and transferred row counts.
The direct candidate profile does not export or claim a batch and makes no
filesystem or database writes.

The EventPage importer is the first entity adapter in a reusable editorial
infrastructure layer: queue leases, source snapshots, revision history,
transactional import, and audit metadata should be shared if Places or journal
content is added later. Their candidate rules and editorial validation remain
entity-specific; do not create parallel registries or assume EventPage rules
apply unchanged.
