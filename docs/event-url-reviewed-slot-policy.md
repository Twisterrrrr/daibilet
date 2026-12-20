# Event URL review gate (P1 mechanism only)

Public page publication, search indexability and URL migration are distinct. An editorial edit or new DTO epoch must not be treated as URL approval. The opt-in policy in this patch requires a trusted per-URL decision, captured previous canonical and robots state, and an independently verified matching event/offer/widget/physical session/date/price/currency/tariff before considering a migration. If the target is draft, noindex, unrelated or can't reproduce buyer selection, preserve the previous URL and robots. A no-upcoming evergreen page is not gone.

Compatibility: no caller supplies the new record. Existing slot quarantines, robots, canonicals, redirects, sitemap, editorial writers, purchase paths and configuration remain untouched. There is no endpoint, migration, feature flag, public DTO input, or backfill. Proposed 301/404/410 decisions are tested but not wired. The mechanism does not inspect or activate the three pilot URLs. Do not derive a review from READY, a text update, a cache epoch, double-noindex reports, or a query parameter.

Before enabling a separately reviewed exact-path pilot:
- Persist or otherwise independently provide a reviewed decision and previous state for each precisely named source URL. Prove bulk rewrite, publication/republication/unpublication, DTO generation changes and Web restart cannot alter that decision.
- On the production-shaped isolated test, verify actual same product and physical session including date/price/widget and tariff. Prove actual buyer selection after canonical/redirect; identical text or provider ID is not enough.
- Use the same decision for metadata, routing, and sitemap. A retained previously indexable 200 stays eligible; noindex/terminal/redirect sources do not become sitemap entries; include eligible 200 targets. Audit real cold/warm/restart behavior and leave unknown/unreviewed otherwise compatible.
- Rollback only the precise path's reviewed operation while keeping recorded prior canonical and robots and prior sitemap membership. No broad reset or migration based on text. For this PR alone, no production config exists to roll back; reverting the code/tests restores the old unused surface.

Tests run in the standard Web CI list. They cover exact legacy compatibility and the pure review gate, not live publishing, real widgets or sitemap.
