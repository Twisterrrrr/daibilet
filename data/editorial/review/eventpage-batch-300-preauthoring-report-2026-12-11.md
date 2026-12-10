# Rewrite candidate batch 300 — pre-authoring screen

## Batch

- Production claim: `105261f0-7f68-42a9-8e75-6ee87cbdc7bf`.
- Exported: 300 EventPages from the live eligible pool of 1,360.
- Daily limit: 1,000; 200 counted as exported today after replacing an unused 100-item claim.
- No text from this batch has been imported or published.

## Identity screen before writing

The reusable audit `scripts/audit-rewrite-batch-identity.mjs` compared the claimed set with the production rewrite register, the 790-package editorial decisions, and the current effective-source hashes. The first screen alone flagged 110 pages; the archive comparison raised the full hold set to **194/300**.

Identity signals overlap:

- 14 groups (57 cards) share an exact effective source-description hash inside this batch.
- 45 cards share an exact source hash with another active rewritten EventPage.
- 21 groups match on normalized programme title, city, and venue.
- 6 title groups appear across cities and need a TourGroup / shared-program check.
- 111 pages match an EventPage ID in the 790-package review: 50 `HOLD`, 34 `NOT_STANDALONE`, 8 `REVISE`, and 19 `PREFLIGHT_CANDIDATE`.
- Of the 19 preflight candidates, 16 still have the exact current source hash and an archived draft to review for reuse; 3 have changed sources and need a fresh text.
- The union of identity/archive holds is 194 cards. Remaining work is 16 archived drafts for editorial review plus 90 new texts for editorial review. Neither group is yet approved for import.

The repeated sets include the `Большой стендап` and `Музыкальное лото` date series. They remain separate EventPages in the source data. The audit flags them for review only and does not merge pages or change links.

## Why the previous first-stage selector missed these

The candidate query primarily recognizes explicit merge/tour metadata and exact title, city, and venue duplicates. Session dates embedded in titles prevent exact title matches. Effective source hashes are attached after selection, so the selector cannot compare descriptions across EventPages before exporting a batch. A candidate can also lack a `TourGroup` link even when an active rewritten page describes the same programme in another city. The selector also does not consult the prior 790-package editorial dispositions before exporting.

The new audit is a pre-writing gate and accepts an optional `--archive-json=<790-package.json>` input. A longer-term fix should move group fingerprinting and archive dispositions into candidate selection and expose grouped identities before claim/export. Any match stays a review signal; it must not rewrite EventPage links automatically.

## Files

- `105261f0-7f68-42a9-8e75-6ee87cbdc7bf-preauthoring-identity.csv` — per-page reasons and matching-page examples.
- `scripts/audit-rewrite-batch-identity.mjs` — repeatable pre-authoring identity screen.

