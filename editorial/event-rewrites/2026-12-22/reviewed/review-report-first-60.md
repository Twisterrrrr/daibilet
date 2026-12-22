# DAIBILET EventPage rewrite review — first 60 pilot drafts

Date: 2026-12-22  
Source package: `EDITORIAL.REWRITE-BATCHES`  
Snapshot: epoch `572`  
Working branch: `editorial/event-rewrite-batches-2026-12-22`

## Result

The first 60 pilot drafts were independently checked against the corresponding READY source records. They are stored in 12 reviewed JSONL files, five records per file.

| Status | Count | Treatment |
|---|---:|---|
| PASS | 55 | Included in the import-preparation package |
| HOLD | 4 | Excluded from import; no padding or unsupported facts |
| LINK_EXISTING | 1 | Excluded from import; link to an existing canonical event page |
| Total | 60 | All source records accounted for |

QA scores for PASS records: 93–97/100. Every record retains its original `itemId`, `eventPageId`, `sourceHash`, and complete `sourceEventIds` array. Validation against the two source READY batches found 60/60 item IDs, 0 duplicate item IDs, 0 source-hash mismatches, 55 unique importable EventPage IDs, and 68 unique Event IDs.

## Critical corrections

- «Александрия», 21–22 June: corrected duration to **300 minutes**, not four hours.
- «Монаший колодец»: corrected duration to **150 minutes**, not 160.
- «Рок-хиты MTV», St Petersburg New Year edition: corrected venue to **club-restaurant «Дуглас»**, not Money Honey.
- Kept other similarly named «Рок-хиты MTV» editions distinct: «Зодчий», Money Honey, «Дуглас», and Vyborg «Зона Байк» are not interchangeable.
- «Ленинградашоу» / «Невский проспект»: restored the source's **more than 500** performances and **8+ years**, not 700+.
- «Сальери. Исповедь»: retained the source's 60-minute duration, 16+ and post-performance conversation.
- Shared source hash for the two «Б.А.У.» city editions reuses one city-neutral master text; city/date/venue stay in each EventPage's structured fields.

## Exclusions

### HOLD — 4

1. «Новогоднее комбо “Все включено”» — source only lists the ticket bundle components; insufficient verified material for the importer’s minimum text shape.
2. «Новогоднее комбо 2» — same limitation.
3. «Новогоднее комбо 1» — same limitation.
4. «Императрица» — the draft imported route, duration and onboard details from a page not proven to describe this exact provider event. The source only confirms alcohol rules and advance vessel arrival.

These records remain unchanged in the reviewed batches and are not part of the importable array.

### LINK_EXISTING — 1

«1 этап РКС — эксклюзивные опции» is an add-on, not a standalone event. It is marked to link to the main EventPage `acd10b6f-fc95-4ed7-bc00-8d125a479eab`. No separate editorial description is imported for the add-on.

## Import preparation

Prepared file:

`editorial/event-rewrites/2026-12-22/import/importable-batch-first-60.json`

- 55 importable records only.
- Source hash contract: v1, matching the epoch-572 snapshot's description-only hashes.
- Each importable record has `eventPageId`, canonical `/events/<slug>`, all `sourceEventIds`, original `sourceHash`, `activeEditorialText`, and `qualityScore`.
- The 4 HOLD and 1 LINK_EXISTING records are listed under `excluded`, not under `importable`.
- Import text was checked against the importer contract: at least two substantial paragraphs (80+ characters each), no internal `EventPage` term, no score below 90, no duplicate page or Event IDs.

The importer is `scripts/apply-eventpage-editorial-batch.mjs`; it is dry-run by default. The prepared dry-run command is:

```bash
node scripts/apply-eventpage-editorial-batch.mjs --input=editorial/event-rewrites/2026-12-22/import/importable-batch-first-60.json
```

The dry-run has **not** been executed: no production database tunnel or disposable editorial test database was available in this review. The import package is prepared, not authorized.

## Required checks before any production import

1. Run the command above as a read-only dry-run against the current database. The importer must confirm all 55 EventPages, current source hashes, full EventPage↔Event ID mappings, DRAFT/noindex state, canonical candidate routes, saleable offers/sessions, and absence of unresolved duplicate/merge conflicts.
2. Run `scripts/test-eventpage-editorial-import.integration.mjs` only against a disposable database named `daibilet_editorial_test*`.
3. After an explicitly authorized import, verify each EventPage remains DRAFT, noindex, unpublished, with unchanged slug/canonical and unchanged EventPage↔Event links. Confirm source archive and two revision records per page.
4. Rebuild the active Rewrite Registry read-only. The 55 imported records should become APPROVED with matching source hashes; HOLD and LINK_EXISTING exclusions must not be represented as imported rewrites.
5. Compare all sitemap outputs before/after. These DRAFT/noindex pages must not be newly added to XML; verify URL count and URL set remain consistent.
6. Recheck public EventPage HTML, canonical and robots directives for a sample and then the complete 55-page set. No page should become indexable or published as a side effect of editorial import.

## Safety boundary

No production import, publish, SEO change, sitemap change, route change, EventPage↔Event relink, merge, or deployment was performed. A separate explicit GO from the owner is required before any production write.
