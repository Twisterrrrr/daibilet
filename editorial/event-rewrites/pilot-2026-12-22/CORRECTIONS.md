# Corrected EventPage rewrite pilot (001-180)

This branch adds a corrected consolidated pilot file while leaving all original batch files and the source snapshot unchanged.

- `corrected-pilot-001-180.jsonl`: 180 corrected records.
- Statuses preserved: 135 `draft_for_independent_qa`, 45 HOLD.
- 34 schedule-conflict records remain HOLD; their conflicting timetable comparisons are removed from public `description` and retained in `factCheckNotes`.
- Four source `city` values restored from the immutable source queue. Do not normalize these values as editorial copy.
- `itemId`, `eventPageId`, `sourceHash`, and `editorialStatus` are preserved.

## Editorial fixes

1. Removed editorial/QA metadata from public descriptions, including `EventPage` references, source-comparison notes, cross-card warnings, and generic editor instructions.
2. Shortened repeated New Year combo descriptions (items 2-4).
3. Replaced repetitive 4n Way city descriptions (items 135-140) with concise copy containing only verified local date, venue, address, time, duration where available, and age restriction.
4. Reworked B.A.У. Tomsk and Novosibirsk: shared verified tour facts retained; each page has its own date, venue, and city-specific details.
5. Removed repeated text in item 128; corrected special case copy remains grounded in source facts.
6. Preserved critical corrections: Alexandria 300 minutes (21-22 June); Rock Hits MTV on Douglas (14 January); Monastery Well remains HOLD because of the 150/160-minute conflict.

## QA and release boundary

The 135 drafts are still pending independent QA. No 90+ scores are asserted. The 45 HOLD records remain HOLD; schedule conflicts are QA/schedule work, not an instruction to close EventPage or change indexing. No import, production, sitemap, SEO, or main-branch change is authorized by this branch.
