# Editorial rewrite follow-up 10 — production report

## Rewrite and publication

- 31 texts were imported through the transactional editorial importer; 31/31 passed its dry-run.
- The scoped publisher dry-run passed all 31 pages.
- All 31 are now `READY`, published and indexable. Live postflight confirmed the active rewrite marker, self-canonical, and the exact original EventPage–Event link set for every page.
- The first publisher apply had one transient failure; a fresh scoped apply published the remaining page. No routes, slugs, links, or source descriptions were changed.
- 69 other tasks in the claimed set were not imported.

## Registry snapshot

The production Rewrite Registry and candidate queue were refreshed at `2026-12-10T21:08:28Z`:

| Measure | Count |
| --- | ---: |
| EventPages | 9,372 |
| Active products | 4,695 |
| Active rewrite markers | 2,728 |
| Active rewrite markers on DRAFT/noindex | 0 |
| Pending active products | 2,616 |
| Eligible candidates | 1,360 |
| Excluded active pending candidates | 1,256 |
| Excluded for unresolved duplicate product | 1,081 |

## Candidate-selection defect found

The first-stage selector does not compare effective source-description hashes across different EventPages. It calculates each candidate's hash only after selecting the batch. Before selection, the duplicate guard relies mainly on explicit merge metadata and a normalized exact `title + city + venue` key; dates and times in titles therefore defeat the guard.

In the 100-task export, 10 cards fell into three groups with identical effective source hashes:

- six dated performances titled `Большой стендап` in Saint Petersburg;
- two dated `Музыкальное лото Вечер Игр` performances at Studio 46 in Moscow;
- two dated `Саша Малой | Проверочный стендап-концерт` performances in Saint Petersburg.

These 10 were held out of the 31 imported texts. Identical source text should trigger a pre-authoring identity review, not an automatic merge: verify organizer/program, venue, city, provider, and sessions; then author one shared text or attach sessions only when the product identity is confirmed.

The selector should be extended to compute effective source fingerprints before claim/export, strip date/time suffixes for candidate grouping, and assign a group-level review disposition before tasks are offered to the writer. The grouping must retain exact EventPage IDs and must not alter EventPage links by itself.

## Audit artifacts

- `eventpage-followup-10-index-preflight-2026-12-11.json`
- `eventpage-followup-10-publication-2026-12-11.json`

