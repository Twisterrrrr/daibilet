# Media source registry (DAIBILET)

Registry of photo banks, archives and collections used to source editorial images for
city hubs, places, events and the journal. Core rule: **free access does not mean an
open license** - every candidate goes through the license matrix before it reaches a
page.

## Files

| File | What it holds |
|---|---|
| `data/media/media-source-registry.json` | 61 sources: license posture, API availability, cascade order, verification status |
| `data/media/license-policy.json` | Matrix rules: ALLOW / REVIEW / BLOCK / HOLD, commercial use, derivatives, attribution |
| `scripts/lib/media-source-registry.mjs` | Registry loader, cascade builder, `licenseDecision()` |
| `scripts/lib/open-photo-providers.mjs` | Parsers and URLs for PastVu, Library of Congress, Panoramax, Internet Archive, Flickr, Europeana, Pixabay |
| `scripts/find-open-photos.mjs` | CLI: cascade search, ranking, SOURCES.md credit lines |

Registry record fields: `source_id`, `source_name`, `source_url`, `source_type`,
`geographic_coverage`, `license_policy_url`, `allowed_licenses`, `commercial_use`,
`derivatives_allowed`, `attribution_required`, `api_available`, `api_url`,
`geo_search_available`, `bulk_access_allowed`, `priority`, `cascade_step`,
`automation`, `default_license_decision`, `verification_status`, `last_verified_at`,
`notes`.

## License matrix

| License | Commercial use | Decision |
|---|---|---|
| CC0 | yes | ALLOW |
| Public domain / PDM | yes, confirm the status | ALLOW |
| CC BY | yes, with attribution | ALLOW |
| CC BY-SA | yes, attribution + ShareAlike | ALLOW |
| Unsplash / Pexels / Pixabay licenses | yes, no resale of unmodified copies | ALLOW |
| CC BY-ND | yes, no adaptation | REVIEW |
| No known copyright restrictions | not guaranteed | REVIEW |
| GFDL | impractical (full text) | REVIEW |
| Etalab 2.0 (Panoramax instances) | yes, attribution | REVIEW |
| Own license of a stock / archive | depends | REVIEW |
| CC BY-NC, CC BY-NC-SA, CC BY-NC-ND | no | BLOCK |
| All rights reserved / fair use | no | BLOCK |
| Unknown / missing | not confirmed | HOLD |

Only `ALLOW` candidates are printed by default. `REVIEW` candidates appear with
`--include-review` and must be checked against the item page. `BLOCK` and `HOLD` are
dropped before ranking. Rules live in `data/media/license-policy.json`; order matters
(`nc`, `all-rights-reserved`, `fair-use`, `nd` run before the permissive rules).

## Cascade

The registry defines 6 steps; `scripts/find-open-photos.mjs` walks them in order and
stops as soon as `--enough` ALLOW candidates are collected (default 6):

1. **open_geographic** - Wikimedia Commons, Openverse, Flickr (P0), then Wikivoyage, Geograph, OSM Wiki, Mapillary, Panoramax.
2. **historical** - PastVu (P0 candidates), Flickr Commons, Europeana, Library of Congress, NYPL, Internet Archive, DPLA, Public Domain Review, Look and Learn, Prokudin-Gorsky (Commons).
3. **regional_ru** - kremlin.ru, Volgograd admin, Samara Super, Goskatalog, Presidential Library, Culture.RF, Sobory.ru, Hramy.ru, Arhnadzor, FleetPhoto, TransPhoto, Wikimapia, Russia in Photo. Always manual review, never auto-publish.
4. **museums** - Smithsonian, Met, Rijksmuseum, Getty, Cleveland, AIC, Paris Musees, Wellcome, DigitaltMuseum, Gallica.
5. **universal_stock** - Unsplash, Pexels, Pixabay, PxHere, Public Domain Pictures, Wikimedia Crowdsource, StockSnap, Rawpixel, Good Free Photos.
6. **niche_stock** - FreeRange, Burst, Kaboompics, Life of Pix, Picjumbo, Reshot, Gratisography, Skitterphoto, Public Domain Archive, ISO Republic, NegativeSpace.

Sources without an API (or without a configured key) are printed as `Manual next` and
`Skipped (no API key)`; they are never silently searched.

## Providers implemented in code

| Provider key | Registry source | Key | Geo | Default decision |
|---|---|---|---|---|
| `commons` | `wikimedia_commons` | none | yes | ALLOW (NC/ND filtered) |
| `openverse` | `openverse` | `OPENVERSE_TOKEN` optional | yes | ALLOW |
| `flickr` | `flickr` | `FLICKR_API_KEY` | yes | ALLOW (license ids 4,5,9,10) |
| `pastvu` | `pastvu` | none | only | REVIEW (candidates) |
| `loc` | `library_of_congress` | none | no | REVIEW |
| `panoramax` | `panoramax` | none | only | REVIEW |
| `archive` | `internet_archive` | none | no | REVIEW / ALLOW when licenseurl is CC |
| `europeana` | `europeana` | `EUROPEANA_API_KEY` | no | ALLOW (reusability=open) |
| `pixabay` | `pixabay` | `PIXABAY_API_KEY` | no | ALLOW |
| `unsplash` | `unsplash` | `UNSPLASH_ACCESS_KEY` | no | ALLOW |
| `pexels` | `pexels` | `PEXELS_API_KEY` | no | ALLOW |

Anon Openverse limit is 10 searches per day (check `x-ratelimit-*` headers).
`FLICKR_API_KEY`, `EUROPEANA_API_KEY`, `MAPILLARY_TOKEN`, `DPLA_API_KEY`,
`SMITHSONIAN_API_KEY`, `RIJKS_API_KEY` are free but require registration.

## Commands

```powershell
# registry table (61 sources)
pnpm media:sources

# cascade: Commons -> Openverse -> Flickr -> PastVu -> ... stops at 6 ALLOW
pnpm images:find-open "Ульяновск набережная Волги" --lat 54.3178 --lon 48.4031

# historical candidates (PastVu, Library of Congress, Panoramax, Internet Archive)
node scripts/find-open-photos.mjs "Уфа" --lat 54.7351 --lon 55.9587 --include-review --limit 10

# fixed provider list instead of the cascade
node scripts/find-open-photos.mjs "Ufa" --provider commons,loc,archive --include-review

# SOURCES.md credit lines for the chosen candidates
node scripts/find-open-photos.mjs "Казань Кремль" --sources-md --slug kazan-kreml
```

## How to add a source

1. Add a record to `data/media/media-source-registry.json` and list its `source_id`
   in the right `cascade` step.
2. If the source has an API: add URL builder and parser to
   `scripts/lib/open-photo-providers.mjs`, register the pair in `SOURCE_TO_PROVIDER`
   (and `PROVIDER_ENV_KEYS` / `GEO_ONLY_PROVIDERS` when needed), and wire the
   provider in `scripts/find-open-photos.mjs`.
3. Keep manual sources out of `SOURCE_TO_PROVIDER` - they stay visible in
   `Manual next`.
4. Run `node --test scripts/lib/media-source-registry.test.mjs scripts/lib/open-photo-providers.test.mjs`.

## Verification snapshot (2026-12-24)

- Verified without keys during this pass: Wikimedia Commons (text + geosearch),
  Openverse, PastVu `photo.giveNearestPhotos`, Library of Congress JSON, Panoramax
  `/api/search`, Internet Archive `advancedsearch`.
- Confirmed key-gated: Europeana (401 without `wskey`), Flickr (`Invalid API Key`),
  Smithsonian, DPLA, Rijksmuseum, Mapillary.
- `verification_status`: `verified` (API checked), `documented` (license terms known
  from public docs), `unverified` (Russian regional sources - manual check required).

## Limits of the tool

- Search and ranking only: downloading, visual verification and `-card` / `-thumb`
  sidecars stay manual (`scripts/compress-card-images.mjs`).
- PastVu photos are candidates: rights belong to uploaders, so they are REVIEW and
  never auto-published.
- Dimensions are unknown for several archives (PastVu, LoC, Panoramax, IA, Flickr
  search): such candidates are not dropped by `--min-width` and show `?x?`.
- The cascade stops early on purpose: Wikimedia Commons usually fills the quota for
  Russian cities before stock banks are queried.
