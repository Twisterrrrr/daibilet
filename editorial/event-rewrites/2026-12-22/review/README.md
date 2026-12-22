# EventPage rewrite work

Working branch: `editorial/event-rewrite-work-2026-12-22`.

The source snapshot under `ready/` and its manifest remain immutable. Reviewed drafts are stored separately.

- `review/batch-001-review.jsonl`: first 10 source items, source text, rewritten text, source hash and QA results.
- `ready/batch-001-reviewed.jsonl`: 9 QA-passed items from the first 10; one venue identity conflict remains HOLD.
- `review/batch-001-items-011-020-review.jsonl`: source items 11-20 with independent QA notes.
- `ready/batch-001-items-011-020-reviewed.jsonl`: 10 QA-passed items from source items 11-20.
- `review/batch-001-items-021-030-review.jsonl`: source items 21-30 with independent QA notes.
- `ready/batch-001-items-021-030-reviewed.jsonl`: 10 QA-passed items from source items 21-30.

Rules: preserve itemId, eventPageId and sourceHash; do not alter facts, dates, duration, venue, inclusions or visit conditions; minimum two paragraphs and no shorter than the source; do not pad with generic claims; unresolved identity/source conflicts remain HOLD. No production, SEO, sitemap, import, or main-branch changes.
