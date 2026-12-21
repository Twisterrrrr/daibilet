/**
 * Read-only dry-run evaluator for the EventPage Auto-Publish Gate (v2).
 *
 * Input : CSV export of DRAFT candidates (prod snapshot, read-only) + original
 *         registry CSV from PR #190.
 * Output: v2 decisions per candidate, confusion matrix vs the original registry,
 *         a stratified 50-candidate manual-review sample and summary counts.
 *
 * This script never writes to any database or production API.
 *
 * Run: node apps/backend/node_modules/tsx/dist/cli.mjs scripts/eventpage-auto-publish-gate-dry-run.ts \
 *        <eval-export.csv> <registry-v1.csv> <out-dir>
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  evaluateEventPageAutoPublishGate,
  plainReadinessTextLength,
  type EventPageContentOrigin,
  type EventPageGateEvent,
} from '../apps/backend/src/eventpage-auto-publish-gate.js';

type Row = Record<string, string>;

function parseCsv(text: string): Row[] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cur = '';
  let inQ = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQ) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cur += '"';
          i += 1;
        } else inQ = false;
      } else cur += ch;
    } else if (ch === '"') inQ = true;
    else if (ch === ',') {
      row.push(cur);
      cur = '';
    } else if (ch === '\n') {
      row.push(cur);
      cur = '';
      rows.push(row);
      row = [];
    } else if (ch !== '\r') cur += ch;
  }
  if (cur.length || row.length) {
    row.push(cur);
    rows.push(row);
  }
  const header = rows.shift()!.map((h) => h.replace(/^\uFEFF/, ''));
  return rows.filter((r) => r.length > 1).map((r) => Object.fromEntries(header.map((h, i) => [h, r[i] ?? ''])));
}

function csvEscape(value: unknown): string {
  const s = String(value ?? '');
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function contentText(content: unknown): string {
  const c = (content && typeof content === 'object' ? content : {}) as { sections?: unknown };
  const sections = Array.isArray(c.sections) ? c.sections : [];
  const parts: string[] = [];
  for (const section of sections) {
    const s = (section && typeof section === 'object' ? section : {}) as { body?: unknown; items?: unknown };
    if (s.body) parts.push(String(s.body));
    const items = Array.isArray(s.items) ? s.items : [];
    for (const item of items) {
      const it = (item && typeof item === 'object' ? item : {}) as { title?: unknown; description?: unknown };
      if (it.title) parts.push(String(it.title));
      if (it.description) parts.push(String(it.description));
    }
  }
  return parts.join(' ');
}

function hasEditorialRewrite(content: unknown): boolean {
  const c = (content && typeof content === 'object' ? content : {}) as { activeEditorialText?: { status?: string } };
  return c.activeEditorialText?.status === 'ACTIVE_EDITORIAL_REWRITE';
}

export interface DryRunSummary {
  total: number;
  byDecision: Record<string, number>;
  byExclusion: Record<string, number>;
  byReason: Record<string, number>;
  textOrigin: Record<string, number>;
  fillActions: Record<string, number>;
  confusion: Record<string, Record<string, number>>;
  changed: number;
  falsePassCandidates: number;
  falseExcludeCandidates: number;
}

export function evaluateRows(
  exportRows: Row[],
  registryRows: Row[],
  membersRows: Row[] = [],
): { results: Row[]; summary: DryRunSummary } {
  const registryById = new Map(registryRows.map((r) => [r.candidate_id, r]));
  const membersByPage = new Map<string, Array<Record<string, unknown>>>();
  for (const row of membersRows) {
    try {
      membersByPage.set(row.page_id, JSON.parse(row.events || '[]') as Array<Record<string, unknown>>);
    } catch {
      /* ignore malformed member row */
    }
  }
  const results: Row[] = [];
  const summary: DryRunSummary = {
    total: 0,
    byDecision: {},
    byExclusion: {},
    byReason: {},
    textOrigin: {},
    fillActions: {},
    confusion: {},
    changed: 0,
    falsePassCandidates: 0,
    falseExcludeCandidates: 0,
  };

  for (const ex of exportRows) {
    const id = ex.id;
    const memberEvents = membersByPage.get(id);
    const sourceEvents = memberEvents && memberEvents.length
      ? memberEvents
      : (JSON.parse(ex.events || '[]') as Array<Record<string, unknown>>);
    const events = sourceEvents.map(
      (ev) =>
        ({
          id: String(ev.id ?? ''),
          status: ev.status,
          kind: ev.kind,
          title: ev.title,
          hasCategory: ev.hasCategory === true,
          hasSubcategory: ev.hasSubcategory === true,
          hasImage: ev.hasImage === true,
          city: ev.city,
          venue: ev.venue,
          descriptionLength: Number(ev.descriptionLength ?? 0),
          ...(typeof ev.futureSellable === 'number' ? { futureSellable: ev.futureSellable } : {}),
          ...(typeof ev.future === 'number' ? { future: ev.future } : {}),
          ...(typeof ev.offers === 'number' ? { activeOffers: ev.offers } : {}),
        }) as EventPageGateEvent,
    );
    const summaryText = String(ex.summary ?? '');
    const content = (() => {
      try {
        return JSON.parse(ex.content || '{}');
      } catch {
        return {};
      }
    })();
    const cText = contentText(content);
    const textLength = plainReadinessTextLength(summaryText) + plainReadinessTextLength(cText);
    const origin: EventPageContentOrigin = hasEditorialRewrite(content)
      ? 'EDITORIAL'
      : textLength > 0
        ? 'SOURCE'
        : 'NONE';

    const result = evaluateEventPageAutoPublishGate({
      page: { summary: summaryText, contentText: cText, origin },
      linkedEvents: events,
      sessionsFutureSellable: Number(ex.future_sellable || 0),
      sessionsFuture: Number(ex.future || 0),
      activeOffers: Number(ex.offers || 0),
      duplicate: {
        groupPages: Number(ex.dup_pages || 1),
        groupHasIndexablePage: ex.dup_indexable === 't' || ex.dup_indexable === 'true',
      },
    });

    const old = registryById.get(id);
    const oldDecision = old?.decision || 'MISSING';

    summary.total += 1;
    summary.byDecision[result.decision] = (summary.byDecision[result.decision] || 0) + 1;
    summary.textOrigin[origin] = (summary.textOrigin[origin] || 0) + 1;
    summary.fillActions[result.text.fill.action] = (summary.fillActions[result.text.fill.action] || 0) + 1;
    if (result.exclusion) summary.byExclusion[result.exclusion] = (summary.byExclusion[result.exclusion] || 0) + 1;
    for (const r of result.reasons) summary.byReason[r.code] = (summary.byReason[r.code] || 0) + 1;
    summary.confusion[oldDecision] = summary.confusion[oldDecision] || {};
    summary.confusion[oldDecision][result.decision] = (summary.confusion[oldDecision][result.decision] || 0) + 1;
    if (oldDecision !== result.decision) summary.changed += 1;
    if (result.decision === 'PASS' && oldDecision !== 'PASS') summary.falsePassCandidates += 1;
    if (result.decision === 'EXCLUDE' && oldDecision !== 'EXCLUDE') summary.falseExcludeCandidates += 1;

    results.push({
      candidate_id: id,
      candidate_slug: ex.slug,
      old_decision: oldDecision,
      old_reasons: old?.reasons || '',
      decision: result.decision,
      exclusion: result.exclusion || '',
      reasons: result.reasons.map((r) => r.code).join('+'),
      reason_details: result.reasons
        .map((r) => (r.eventIds && r.eventIds.length ? `${r.code}[${r.eventIds.join('|')}]` : r.code))
        .join('+'),
      prior_origin: origin,
      page_text_len: String(result.text.pageTextLength),
      source_text_len: String(result.text.sourceTextLength),
      effective_text_len: String(result.text.effectiveTextLength),
      fill_action: result.text.fill.action,
      fill_summary_len: result.text.fill.summary ? String(result.text.fill.summary.length) : '',
      fill_source_event: result.text.fill.provenance?.eventId || '',
      publish_eligible: result.publishEligible ? 'true' : 'false',
      linked_events: String(events.length),
      future_sellable: ex.future_sellable,
      offers: ex.offers,
      city: old?.city || '',
      venue: old?.venue || '',
      event_status: old?.event_status || '',
      source: ex.sources || old?.source || '',
      event_title: old?.event_title || '',
    });
  }
  return { results, summary };
}


const OUT_COLS = [
  'candidate_id', 'candidate_slug', 'old_decision', 'old_reasons', 'decision', 'exclusion', 'reasons', 'reason_details',
  'prior_origin', 'page_text_len', 'source_text_len', 'effective_text_len', 'fill_action', 'fill_summary_len',
  'fill_source_event', 'publish_eligible', 'linked_events', 'future_sellable', 'offers', 'city', 'venue',
  'event_status', 'source', 'event_title',
];

function writeCsv(path: string, rows: Row[]): void {
  const lines = [OUT_COLS.join(',')];
  for (const r of rows) lines.push(OUT_COLS.map((c) => csvEscape(r[c])).join(','));
  writeFileSync(path, `${lines.join('\n')}\n`, 'utf8');
}

function stratifiedPick(results: Row[], filter: (r: Row) => boolean, n: number): Row[] {
  const pool = results.filter(filter).sort((a, b) => a.candidate_id.localeCompare(b.candidate_id));
  if (pool.length <= n) return pool;
  const step = Math.max(1, Math.floor(pool.length / n));
  return pool.filter((_, i) => i % step === 0).slice(0, n);
}

function main(): void {
  const [exportPath, registryPath, outDir, membersPath] = process.argv.slice(2);
  if (!exportPath || !registryPath || !outDir) {
    console.error('usage: dry-run <eval-export.csv> <registry-v1.csv> <out-dir> [members.csv]');
    process.exit(2);
  }
  const exportRows = parseCsv(readFileSync(exportPath, 'utf8'));
  const registryRows = parseCsv(readFileSync(registryPath, 'utf8'));
  const membersRows = membersPath ? parseCsv(readFileSync(membersPath, 'utf8')) : [];
  const { results, summary } = evaluateRows(exportRows, registryRows, membersRows);
  writeCsv(join(outDir, 'eventpage-candidates-v2-2026-12-22.csv'), results);

  const sample = [
    ...stratifiedPick(results, (r) => r.decision === 'PASS' && r.old_decision === 'PASS', 17),
    ...stratifiedPick(results, (r) => r.decision === 'PASS' && r.old_decision !== 'PASS', 5),
    ...stratifiedPick(results, (r) => r.decision === 'HOLD', 15),
    ...stratifiedPick(results, (r) => r.decision === 'EXCLUDE' && r.exclusion === 'recomputable', 8),
    ...stratifiedPick(results, (r) => r.decision === 'EXCLUDE' && r.exclusion === 'terminal', 7),
  ].slice(0, 50);
  writeCsv(join(outDir, 'eventpage-candidates-manual-sample-50-2026-12-22.csv'), sample);

  const changed = results.filter((r) => r.old_decision !== r.decision);
  const changedByReason: Record<string, number> = {};
  for (const r of changed) {
    const key = `${r.old_decision}->${r.decision}:${r.reasons || 'none'}`;
    changedByReason[key] = (changedByReason[key] || 0) + 1;
  }
  const out = {
    summary,
    sampleSize: sample.length,
    changedByReason,
    changedExamples: changed.slice(0, 40),
  };
  writeFileSync(join(outDir, 'eventpage-candidates-dry-run-summary-2026-12-22.json'), JSON.stringify(out, null, 2), 'utf8');
  console.log(JSON.stringify({ ...summary, changedByReason }, null, 2));
  console.log(`v2 rows: ${results.length}, sample: ${sample.length}, changed: ${changed.length}`);
}

const isMain = process.argv[1] && /eventpage-auto-publish-gate-dry-run/.test(process.argv[1]);
if (isMain) main();

