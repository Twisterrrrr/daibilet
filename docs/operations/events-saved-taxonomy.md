# Prepared event taxonomy rollout

Keep `DAIBILET_EVENTS_SAVED_TAXONOMY` off until acceptance. This switch belongs on
both the API and the DTO worker. Apply the additive database migration before
running the new code, including with the switch off. No URL, price, availability,
checkout, or landing rules are changed by the migration.

Use the reviewed-type writer for explicit approved types only. It writes the
subtype and preparation marker together; it refuses to overwrite a prepared
value. A prepared null is reserved for previously public unclassified legacy
events during migration; it is not a type a new event can publish with.
Candidate data and any exceptions stay outside the repository.

Before enabling saved mode on a production-sized staging copy:

1. Freeze one complete public catalog. Mark all previously public event member IDs,
   not just card representatives, and verify existing links and prices. Copy
   previously public taxonomy as-is. Resolve divergent per-card types before using
   any page-level default. Separately verify direct/legacy PDPs and search results:
   a catalog DTO alone is not a complete legacy-route allowlist.
2. Check that new unprepared records do not appear in catalog, search, and direct
   PDP. Review the importer and administrative publication paths that do not use
   the standard EventPage publish function. Preserve checkout and editor changes.
3. Build one saved-mode snapshot using the existing DTO worker, and compare list
   IDs, order, filters, counts, canonical URLs and public PDPs by ID against the
   same input. Do not auto-publish candidates. Verify cold and warm paths and
   rollback on staging. Switching back off must use a fresh legacy-mode build.

Do not enable the flag with an incomplete allowlist or mixed old/new snapshots.

## Stabilizing public catalog choices

Keep DAIBILET_CATALOG_STABLE_PUBLIC_CHOICES unset by default. For a paired Worker
test enable it in both arms and seed each isolated output with the same last
published snapshot before rebuilding. The flag requires a valid previous
snapshot and only breaks ties after existing availability, price, date and
title rules. It does not use checkout data, make payment requests, or publish
taxonomy candidates. Confirm URL, provider, slot, price, category and ordering
parity before considering rollout. A rebuild that loses its reference must
not publish a replacement; retain the previous snapshot.

## Legacy EventPage routes are a separate migration cohort

Catalogue snapshot members are not a complete list of published EventPages.
Before enabling saved taxonomy, inventory the separately published EventPage
routes, including merged Historical aliases, and export an explicit JSON
array of objects with slug and ownerId (the stable EventPage ID). Do not
generate permissions from title, supplier IDs, or slug guesses.

With the saved-taxonomy flag off, run from the backend package:
tsx scripts/preserve-legacy-event-routes.ts --check <manifest.json> <ISO cutoff>
The command confirms the live legacy lookup on the agreed isolated snapshot,
requires a direct stable-page binding or a pre-cutoff historical merge
binding to the supplied owner, and refuses subtype conflicts. On an isolated
copy, use --apply-legacy-proof to prepare only the verified primary IDs; the
transaction never overwrites a previously prepared type. No routes, publication
states or SEO flags are changed. Inventory completeness still requires a full
legacy route matrix (including direct slot URLs); a clean partial manifest is
not a release authorization.

## Prepare replacement representatives, not only today's cards

Do not infer preparation from membership. A missing evidence row is not a
verified null taxonomy. A card can keep its public identity and instead select
a different source Event after a session expires.

On an isolated recovery snapshot, set the saved-taxonomy flag to off and use
the same previous published snapshot and tie-break settings as the normal
catalogue rebuild. Run from the backend package:
`tsx scripts/export-legacy-event-taxonomy.ts --export-legacy-candidates`
This read-only export evaluates each eligible representative through the
legacy catalog mapper, with the same group context. The manifest explicitly
distinguishes verified nulls from absent candidates. Never convert absent
candidates into null markers or treat the export as editorial approval.
Backfill only reviewed IDs with proven prior null placeholders; do not
overwrite an intentional null, existing editorial type, or known prior type.
Keep an ID-level record of the old values and hold publication if any
representative's public category or other catalogue field differs. Continue
running that gate against newly eligible candidates before publishing.

Isolated acceptance (2026-12-15 07:35:19.387 UTC fixed cutoff): the export
evaluated 34,457 candidates (28,887 typed; 5,570 verified nulls), including all
nine eligible members of the group affected by representative turnover.
The same 3,865 ordered full catalogue entries, 34,410 represented Event IDs,
36,047 represented slots and all indexes were identical with the flag off/on
after applying the QA-only placeholder correction and ID-verified route
manifest. The complete A/B JSON shared SHA-256
`b858df2fd580e70ba2790c5fefd4e8646d772f838c5f32afb4c17ea2dbc05735`.
HTTP returned the same owner, status, canonical, noindex, taxonomy and
session IDs with the flag off/on/off for 48 restored routes (24 merged aliases
and 24 direct EventPage anchors) and 18 control routes. This does not prove
the complete legacy slot map and does not authorize a production release.
## Separate release: continuous preparation, cutover and rollback

Both provider ingesters prepare all successfully imported source Event IDs in
the same transaction as their source rows, before any warm/revalidation and
regardless of current representative rank. A recognised stored primary from
TicketsCloud or one unambiguous explicit source taxonomy is accepted. Headline
heuristics, unsupported labels and conflicting source labels do not mark an
Event prepared. Teplohod's fallback category is not evidence. An existing
preparation marker is never overwritten by a sync, even if it intentionally
stores a null legacy classification. Compare `eventTaxonomy.prepared`,
`kept` and `pending` in SourceSyncRun; the pending set stays unpublished in
saved mode until confirmed. Editors use the existing
`save-reviewed-event-catalog-type.ts` command; `--replace-reviewed-type`
requires the exact prior subtype (or literal `null` for a verified legacy null).

1. Preserve the current binary SHA, configuration, last accepted DTO file
   (including SHA-256), and backup/restore proof. Pause TC and Teplohod full,
   targeted and API/admin/automatic syncs; wait for in-flight writers and DTO
   rebuilds to finish. Pause manual EventPage publication. Do not enable
   shadow writing while serving unrestricted legacy reads with new imports.
2. With `DAIBILET_EVENTS_SAVED_TAXONOMY=0`, apply the existing additive Prisma
   migration only. Produce the legacy candidates, exact reviewed public IDs
   (a JSON string array after verified ended-member exclusions), and the
   separately approved historical-route manifest. Run
   `backfill-legacy-event-taxonomy.ts --check <evidence> <reviewed-ids>`
   followed by `--apply-verified-legacy` only for the approved manifest.
   Apply the separate route check/approved manifest. The backfill is
   idempotent, never overwrites known types and rejects missing evidence.
   Do not combine this onboarding with new route layouts or redirects.
3. Rebuild a candidate DTO to an alternate path with saved mode enabled.
   Require exact ID/order/category/offer parity for the agreed catalog,
   disposition for all indexed old routes in release scope, and HTTP parity
   for 48 preserved routes plus controls. Smoke search, PDP, sitemap and
   checkout entry/basket without starting external payment. Require one
   real-provider sync rehearsal on an isolated backup before production.
4. Enable `DAIBILET_EVENTS_SAVED_TAXONOMY=1` consistently on API, DTO
   publisher, publication-admin process and all importer entry points;
   switch to the validated snapshot, restart/invalidate stale process caches,
   then resume imports and publication. `DAIBILET_EVENTS_PREPARE_ON_SYNC=1`
   may be used only during isolated shadow testing, not to resume production
   ingestion while unrestricted legacy reads are serving. Watch at least one
   full and one targeted update with ID/type/offer and representative rollover
   checks before admitting further work into this release.
5. For rollout emergency, pause ingestion/publication, restore the previous
   accepted DTO atomically, and restart readers in temporary
   `DAIBILET_EVENTS_SAVED_TAXONOMY=rollback` if legacy classification is
   needed. This retains the prepared visibility/publish gate for list,
   search and PDP, so pending imports do not appear; keep the new writers and
   additive schema. Validate historic routes and checkout entry before
   resuming. Do not set unrestricted `0` after cutover against a live DB
   with pending additions. Restore a verified pre-cutover snapshot only if a
   separate, owner-approved recovery requires it. Retire the legacy
   classifier/rollback value, shadow flag and migration-only scripts after
   formal cutover acceptance and the observation window, not in this release.

Local release-candidate evidence: fresh PostgreSQL with 66 migrations,
synthetic fixtures through the actual TicketsCloud shared importer and
Teplohod fixture CLI, two prepared/ two pending TC products, prepared successor
after provider removal, editor priority on repeat sync, offer/slug identity,
and import rollback after a forced transaction finalization error. Teplohod
explicit type, pending result, preserved repeat type/slug and removed offer
were independently checked. The fixed-time 3,865-card recovery replay stayed
byte-identical. The temporary rollback mode preserved the response contract on
all 48 historical URLs and 18 controls; synthetic HTTP verified the original
classification returned for prepared PDPs but pending PDPs stayed 404. Actual
venue route-stop and nearby Event queries keep prepared links and exclude
pending links both in saved mode and rollback. This did not contact suppliers, execute payments, alter
production, or accept the unseen remainder of the historical URL inventory.
### #136 expanded historical ownership gate (recovery snapshot)

The saved-read flag and emergency rollback both enforce the prepared marker.
On the fixed recovery snapshot, all 392 supported published merge aliases
returned 200 before enabling the gate. 211 aliases (141 indexable) across
16 exact published owners, and every one of 214 separately audited indexable
published anchors without a prepared primary, instead returned 404 in both
new modes. Do not infer historical coverage from the catalog card count.

The repair manifest was built only from exact verified published owners:
211 merge aliases and 223 stable anchors, including both affected Web 301
destinations with a proven owner. It did not contain standalone supplier-slot
guesses. The existing one-time procedure prepared 223 unique primary Event
IDs in one Serializable transaction on a second disposable clone seeded with
the prior 34,490 markers. It changes only the stored preparation marker and
reviewed legacy subtype, preserving publication state, URL bindings, content,
commercial fields and pre-existing approved taxonomy. The exported receipt
hashes the actual (route, owner, anchor, source Event, alias kind, subtype)
binding. Keep the exact separately reviewed manifest and receipt with
deployment evidence; never infer additions from an HTTP 200 alone.

The remaining historical corpus is not a release pass. In particular there
are direct old source slots which lost 200 while associated with a stable
published owner; owner identity does not by itself establish the requested
source Event. Some stored route kinds are not supported merge aliases, and
several entries are unpublished or lack a primary link. Require separate exact
source Event ID proof before considering any direct-slot migration. Keep
unproven routes unresolved and do not introduce new redirect mappings.
Repair replay: all 434/434 verified URLs returned HTTP 200 in OFF, saved-read
ON and emergency rollback with the same canonical/noindex, subtype, linked
session IDs, editorial content and commercial payload digests. The frozen
3,865-card catalogue file after this repair had the original SHA-256
`b858df2fd580e70ba2790c5feFD4e8646d772f838c5f32afb4c17ea2dbc05735`
(34,410 represented Event IDs and 36,047 slots). This passes the tested repair
cohort, not the release gate for all legacy source URLs. A separate reviewed
noindex-only cohort was derived from exact published owner and primary Event
ID: 1,156 losses in both saved and emergency modes, nine already covered in
this repair, leaving 1,147 distinct same-owner anchors for their own replay.

## Temporary commercial peer preservation

The additive `EventPage.legacyCommercialEventIds` column defaults to an empty
list. It is not a second taxonomy source, and it does not grant direct or
catalog discovery. Only a currently published owner can use its own reviewed
IDs, and each ID must still satisfy the existing linked, merge-peer, or
TicketsCloud meta relationship and normal saleability checks. The requested
primary event must always pass the normal readiness rule. Unprepared peers
without frozen proof stay private in both saved and emergency modes.

Build a deterministic manifest from an exact legacy-OFF replay compared to its
previously accepted evidence: key by owner ID and canonical slug, deduplicate
aliases, and record the old group members lost under the readiness gate.
Check old public offer IDs against EventOffer ownership, and reject any offer
whose owner did not appear in that same page's original relation evidence.
Validate the published owner, both IDs, and cutoff on the target snapshot in
one transaction. Never populate from names, inferred similarity, newer rows,
or by updating Event readiness. Persist the manifest SHA and before/after
commercial and catalog parity; a route-only 200 pass is insufficient.

Do not promote a later linked Event when the original first purchase option
fails eligibility. Rollout and rollback use the same scoped readiness gate.
For technical rollback leave the additive column in place while reverting the
reader. Remove the bridge only after proving each remaining scoped allowance
is unnecessary in saved and emergency modes, then stop reading the column in
code before dropping it in a later migration.
