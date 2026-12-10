# Production rollout: 790 rewrite package — 10 December 2026

Checked production database daibilet at 2026-12-10T12:27:51.499Z; registry generated 2026-12-10T12:28:15.760Z. No application deploy was performed.

## Result

- 25 unique rewrites imported and published in three batches (5 + 10 + 10). All importer and publisher dry-runs passed; all 25 apply operations succeeded.
- All 25 pages verified as HTTP 200, index/follow, self-canonical, rewrite text present, and included in the events sitemap. IndexNow was queued for all 25.
- One candidate, “Новогодняя битва на диване” (c0d550b1-3d50-45a7-8d1e-1db93265fc01), remains HOLD because its effective source hash changed after review; it was not imported.
- Four stale Nginx cache entries for Natry were purged by exact URL cache key; the fresh response was rechecked.

## Package cross-check

| Metric | Count |
|---|---:|
| Package EventPages matched to production | 790 / 790 |
| Active rewrite markers in package | 25 |
| Published and indexable with rewrite | 25 |
| No active rewrite marker | 765 |
| Active products without rewrite | 752 |
| Eligible for rewrite in current registry | 742 |

An unmarked record is not automatically ready to publish; catalog eligibility and editorial review remain separate.

## Current production registry

- EventPages: 9372; active products: 4756.
- Active rewrite markers: 2356; approved: 2345; pending active products: 3057.
- Eligible candidates: 1784; blocked: 620; needs review: 11.
- Eligibility exclusions: 1273: 180 conflicting effective source descriptions; 1098 unresolved duplicate products; 10 related pages already rewritten.

## Audit files

- [Production result JSON](eventpage-rewrite-790-production-result-2026-12-10.json)
- [Per-page CSV](eventpage-rewrite-790-production-result-2026-12-10.csv)
- [First accepted batch](eventpage-rewrite-790-first-accepted-batch-2026-12-10.json)
- [Follow-up batch 1](eventpage-rewrite-790-followup-accepted-batch-2026-12-10.json)
- [Follow-up batch 2](eventpage-rewrite-790-followup-2-accepted-batch-2026-12-10.json)
- [HOLD record](eventpage-rewrite-790-followup-2-hold-2026-12-10.json)
