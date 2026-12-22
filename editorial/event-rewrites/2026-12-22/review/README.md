# EventPage rewrite work

Working branch: `editorial/event-rewrite-work-2026-12-22`.

The source snapshot under `ready/` and its manifest remain immutable. Reviewed drafts are stored separately. `review/batch-001-review.jsonl` records all 10 items, their source text, rewritten text, source hash, independent QA result and source URLs. `ready/batch-001-reviewed.jsonl` contains only the 9? QA-passed items; HOLD items are excluded.

Rules: preserve itemId, eventPageId and sourceHash; do not alter facts, dates, duration, venue, inclusions or visit conditions; minimum two paragraphs and no shorter than the source; do not pad with generic claims; unresolved identity/source conflicts remain HOLD. No production, SEO, sitemap, import, or main-branch changes.
