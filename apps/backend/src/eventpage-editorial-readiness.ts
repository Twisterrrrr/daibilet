/**
 * EventPage editorial readiness (pure, side-effect free).
 *
 * Editorial readiness = main editorial text is present AND the structured
 * "Практическая информация" block is present and valid. The block check is
 * delegated to checkEventPagePracticalInfoReadiness (separate from the main
 * description, see eventpage-practical-info.ts).
 */

import { plainReadinessTextLength } from './eventpage-auto-publish-gate.js';
import {
  checkEventPagePracticalInfoReadiness,
  type PracticalInfoReadiness,
} from './eventpage-practical-info.js';

export const EDITORIAL_MIN_MAIN_TEXT_LENGTH = 120;

export interface EventPageEditorialReadinessInput {
  content?: unknown;
  summary?: string | null;
}

export interface EventPageEditorialReadinessResult {
  ready: boolean;
  mainTextLength: number;
  missing: string[];
  issues: Array<{ code: string; label: string }>;
  practicalInfo: PracticalInfoReadiness;
}

function sectionText(section: unknown): string {
  if (!section || typeof section !== 'object') return '';
  const s = section as { body?: unknown; items?: unknown };
  const parts: string[] = [];
  if (s.body) parts.push(String(s.body));
  const items = Array.isArray(s.items) ? s.items : [];
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const it = item as { title?: unknown; description?: unknown };
    if (it.title) parts.push(String(it.title));
    if (it.description) parts.push(String(it.description));
  }
  return parts.join(' ');
}

export function checkEventPageEditorialReadiness(input: EventPageEditorialReadinessInput): EventPageEditorialReadinessResult {
  const content = (input?.content && typeof input.content === 'object' && !Array.isArray(input.content)
    ? input.content
    : {}) as Record<string, unknown>;
  const sections = Array.isArray(content.sections) ? content.sections : [];
  // Main description excludes the practical-info section: it is a separate structured block.
  const mainParts: string[] = [String(input?.summary ?? '')];
  for (const section of sections) {
    const kind = String((section as { kind?: unknown } | null)?.kind ?? '').trim().toLowerCase();
    if (kind === 'practical-info') continue;
    mainParts.push(sectionText(section));
  }
  const mainTextLength = plainReadinessTextLength(mainParts.join(' '));

  const missing: string[] = [];
  const issues: Array<{ code: string; label: string }> = [];
  if (mainTextLength < EDITORIAL_MIN_MAIN_TEXT_LENGTH) {
    missing.push('main_text');
    issues.push({ code: 'WEAK_DESCRIPTION', label: 'слабое описание' });
  }
  const practicalInfo = checkEventPagePracticalInfoReadiness(content);
  if (!practicalInfo.ready) {
    missing.push('practical_information');
    const codes = practicalInfo.issues.length ? practicalInfo.issues : ['MISSING_PRACTICAL_INFORMATION'];
    for (const code of codes) {
      issues.push({ code, label: 'нет подтверждённого блока «Практическая информация»' });
    }
  }

  return { ready: missing.length === 0, mainTextLength, missing, issues, practicalInfo };
}
