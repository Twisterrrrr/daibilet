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
