import assert from 'node:assert/strict';
import test from 'node:test';

import { checkEventPageEditorialReadiness } from './eventpage-editorial-readiness.js';
import { evaluateEventPageAutoPublishGate } from './eventpage-auto-publish-gate.js';
import { PRACTICAL_INFO_BLOCK_KEY, PRACTICAL_INFO_VERSION } from './eventpage-practical-info.js';

const LONG_TEXT = 'Подробный редакционный текст о событии с фактами о программе и площадке. '.repeat(8);

const VALID_BLOCK = {
  version: PRACTICAL_INFO_VERSION,
  title: 'Практическая информация',
  fields: [{ key: 'address', label: 'Адрес', value: 'ул. Театральная, 1', source: 'VENUE' }],
  editorial: false,
  source: 'SOURCE',
};

function content(overrides: Record<string, unknown> = {}) {
  return {
    sections: [
      { id: 'about', kind: 'about', title: 'О событии', body: LONG_TEXT, items: [] },
      { id: 'practical-info', kind: 'practical-info', title: 'Практическая информация', body: 'устаревший текстовый блок', items: [] },
    ],
    [PRACTICAL_INFO_BLOCK_KEY]: VALID_BLOCK,
    ...overrides,
  };
}

test('editorial readiness: main text + valid practical information block is ready', () => {
  const result = checkEventPageEditorialReadiness({ content: content(), summary: null });
  assert.equal(result.ready, true);
  assert.deepEqual(result.missing, []);
  assert.equal(result.practicalInfo.ready, true);
  assert.ok(result.mainTextLength >= 120);
});

test('editorial readiness: missing main text is reported separately from the block', () => {
  const result = checkEventPageEditorialReadiness({
    content: content({ sections: [{ id: 'about', kind: 'about', body: 'коротко', items: [] }] }),
  });
  assert.equal(result.ready, false);
  assert.ok(result.missing.includes('main_text'));
  assert.equal(result.missing.includes('practical_information'), false);
  assert.ok(result.issues.some((i) => i.code === 'WEAK_DESCRIPTION'));
});

test('editorial readiness: missing structured block blocks readiness even with strong text', () => {
  const result = checkEventPageEditorialReadiness({ content: content({ [PRACTICAL_INFO_BLOCK_KEY]: undefined }) });
  assert.equal(result.ready, false);
  assert.deepEqual(result.missing, ['practical_information']);
  assert.ok(result.issues.some((i) => i.code === 'MISSING_PRACTICAL_INFO'));
});

test('editorial readiness: practical-info section body is not counted as main text', () => {
  const result = checkEventPageEditorialReadiness({
    content: {
      sections: [
        { id: 'about', kind: 'about', body: 'коротко', items: [] },
        { id: 'practical-info', kind: 'practical-info', body: LONG_TEXT, items: [] },
      ],
    },
  });
  assert.ok(result.missing.includes('main_text'));
  assert.ok(result.mainTextLength < 120);
});

test('editorial readiness: legacy empty practical-info section is flagged', () => {
  const result = checkEventPageEditorialReadiness({
    content: {
      sections: [
        { id: 'about', kind: 'about', body: LONG_TEXT, items: [] },
        { id: 'practical-info', kind: 'practical-info', title: 'Практическая информация', body: '', items: [] },
      ],
    },
  });
  assert.equal(result.ready, false);
  assert.ok(result.practicalInfo.issues.includes('LEGACY_PRACTICAL_SECTION_EMPTY'));
  assert.ok(result.issues.some((i) => i.code === 'LEGACY_PRACTICAL_SECTION_EMPTY'));
});

test('gate integration: practical information is advisory, not a publication blocker', () => {
  const gateInput = (practicalInfo: { ready: boolean } | null) => ({
    page: { summary: LONG_TEXT.slice(0, 200), contentText: '', origin: 'SOURCE' as const },
    linkedEvents: [{
      id: 'evt-1', status: 'READY', kind: 'SINGLE', title: 'Шоу', hasCategory: true, hasSubcategory: true, hasImage: true,
      city: 'Москва', venue: 'Дом культуры', descriptionLength: 400,
    }],
    sessionsFutureSellable: 2,
    sessionsFuture: 2,
    activeOffers: 1,
    duplicate: { groupPages: 1, groupHasIndexablePage: false },
    ...(practicalInfo ? { practicalInfo } : {}),
  });

  const withoutBlockInfo = evaluateEventPageAutoPublishGate(gateInput(null));
  assert.equal(withoutBlockInfo.decision, 'PASS');

  const blockMissing = evaluateEventPageAutoPublishGate(gateInput({ ready: false }));
  assert.equal(blockMissing.decision, 'PASS');
  assert.ok(blockMissing.warnings.some((r) => r.code === 'MISSING_PRACTICAL_INFORMATION'));
  assert.equal(blockMissing.reasons.length, 0);

  const blockReady = evaluateEventPageAutoPublishGate(gateInput({ ready: true }));
  assert.equal(blockReady.decision, 'PASS');
  assert.equal(blockReady.warnings.some((r) => r.code === 'MISSING_PRACTICAL_INFORMATION'), false);
});
