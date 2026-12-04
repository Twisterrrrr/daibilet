import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareEditorialImports } from './editorial-transfer.mjs';

function fixture(overrides = {}) {
  const task = {
    schemaVersion: 1, batchId: 'batch-1', jobId: 'job-1', entityType: 'EVENT_PAGE',
    eventPageId: 'page-1', sourceEventIds: ['event-1'], sourceHash: 'hash-1', mode: 'REWRITE', attempt: 1, priorReview: null,
    url: '/events/sample', sourceDescriptions: [{ sourceEventIds: ['event-1'], text: 'Исходный текст описания события' }],
    authorPromptVersion: 'ci-author-v1', editorPromptVersion: 'ci-editor-v1',
  };
  const editorialText = 'В Петербурге состоится камерный концерт, посвященный музыке русских композиторов. Программа объединит произведения разных периодов и позволит услышать знакомые сочинения в исполнении ансамбля.';
  const result = {
    schemaVersion: 1, batchId: 'batch-1', jobId: 'job-1', eventPageId: 'page-1', sourceHash: 'hash-1',
    attempts: 1, authorPromptVersion: 'ci-author-v1', editorPromptVersion: 'ci-editor-v1',
    editorialText, reviewDecision: 'APPROVED', criticalErrors: [],
    factExtraction: {}, sources: [],
    qualityScoreBreakdown: { factualAccuracy: 25, routingCompleteness: 20, visitorValue: 15, structure: 10, styleSeo: 10 },
    ...overrides,
  };
  return {
    manifest: { batchId: 'batch-1' }, resultsManifest: { completedJobIds: ['job-1'], unfinishedJobIds: [] },
    tasks: [task], parsedResults: [{ value: result, line: 1 }],
  };
}

test('prepares a valid independently approved result and recalculates uniqueness points', () => {
  const result = prepareEditorialImports(fixture());
  assert.equal(result.errors.length, 0);
  assert.equal(result.importable.length, 1);
  assert.equal(result.importable[0].uniquenessScore, 100);
  assert.equal(result.importable[0].qualityScore, 100);
});

test('a stale source hash is rejected without suppressing other records', () => {
  const transfer = fixture({ sourceHash: 'old-hash' });
  const second = fixture();
  second.tasks[0] = { ...second.tasks[0], jobId: 'job-2', eventPageId: 'page-2' };
  second.parsedResults[0].value = {
    ...second.parsedResults[0].value, jobId: 'job-2', eventPageId: 'page-2',
    editorialText: 'В зале пройдет выставка современной графики, где представлены работы художников из разных регионов. Экспозиция включает несколько тематических разделов и знакомит посетителей с техниками печати, историей мастерских и развитием визуальной культуры в двадцать первом веке.',
  };
  transfer.tasks.push(second.tasks[0]);
  transfer.parsedResults.push(second.parsedResults[0]);
  transfer.resultsManifest.completedJobIds.push('job-2');
  const result = prepareEditorialImports(transfer);
  assert.equal(result.importable.length, 1);
  assert.equal(result.importable[0].jobId, 'job-2');
  assert.match(result.errors[0].error, /identity or sourceHash mismatch/u);
});

test('an exact source copy receives no uniqueness points and cannot meet the gate', () => {
  const transfer = fixture();
  const longCopy = 'Это исходное описание содержит проверенные сведения о событии и его программе. '.repeat(3).trim();
  transfer.tasks[0].sourceDescriptions[0].text = longCopy;
  transfer.parsedResults[0].value.editorialText = longCopy;
  const result = prepareEditorialImports(transfer);
  assert.equal(result.importable.length, 0);
  assert.equal(result.errors[0].error, 'quality total below threshold (calculated 80)');
});

test('a revision outcome is retained for another attempt and the third attempt escalates', () => {
  const transfer = fixture({ reviewDecision: 'REVISE', feedback: ['Добавить понятную практическую информацию'] });
  let result = prepareEditorialImports(transfer);
  assert.equal(result.outcomes[0].status, 'PENDING');
  assert.equal(result.outcomes[0].feedback[0], 'Добавить понятную практическую информацию');
  transfer.tasks[0].attempt = 3;
  transfer.parsedResults[0].value.attempts = 3;
  result = prepareEditorialImports(transfer);
  assert.equal(result.outcomes[0].status, 'NEEDS_REVIEW');
});

test('an approved result must use the attempt number in the claimed task', () => {
  const result = prepareEditorialImports(fixture({ attempts: 2 }));
  assert.equal(result.importable.length, 0);
  assert.match(result.errors[0].error, /attempt does not match/u);
});
