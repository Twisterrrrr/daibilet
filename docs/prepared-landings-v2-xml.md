# Prepared Landings v2 XML (stacked on #180)

This extends the file serving primitives of #180 only. It does not alter
the v2 provider group (New Year, concerts and family), URL rules, seasonal
visibility, order, or lastmods. Legacy remains separate. By default both
remain stock runtime builders.

v2 requires its own DAIBILET_PREPARED_LANDINGS_V2_SITEMAP_DIR,
DAIBILET_PREPARED_LANDINGS_V2_SITEMAP_AUTHORITY and
DAIBILET_PREPARED_LANDINGS_V2_SITEMAP_SCOPE. Use an independently accepted
receipt with chunk landings-v2. Its original .xml and extensionless aliases
must be captured against the same frozen generation for that chunk. Pass
landings-v2 as the final positional argument to the staging command.
Legacy and v2 receipts are not interchangeable even if scope labels match.
Do not enable v2 using legacy result counts or fallback. A bad install
returns 503/no-store. Unset only the v2 opt-in to restore its stock route;
legacy's opt-in and authority are unaffected.

The Dec 20 archived v2 map had 74 unique URLs, 10,438 bytes, zero lastmods
and an HTTP response time of 9.456 s on that fixed offline runtime.
A targeted isolated route/reader replay confirmed byte equality for both
aliases when v2 is enabled and v2 fallback when disabled, with legacy
authority unable to supply v2. No new compiled Next/edge or live speed
verified. The full exact runtime and independent source-generation
acceptance are still required before enabling.
