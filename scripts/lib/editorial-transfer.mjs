import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { measureEditorialUniqueness } from './editorial-uniqueness.mjs';

const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));
const parseJsonl = (text) => text.split(/\r?\n/u).filter((line) => line.trim()).map((line, index) => {
  try { return { value: JSON.parse(line), line: index + 1 }; }
  catch (error) { return { error: `line ${index + 1}: ${error.message}`, line: index + 1 }; }
});

export function readEditorialTransfer(directory) {
  const tasksBytes = readFileSync(`${directory}/tasks.jsonl`);
  const manifest = readJson(`${directory}/manifest.json`);
  const ready = readFileSync(`${directory}/READY`, 'utf8').trim().split(/\r?\n/u);
  if (manifest.schemaVersion !== 1 || !manifest.batchId) throw new Error('Unsupported or incomplete task manifest');
  const tasksHash = sha256(tasksBytes);
  if (manifest.tasksSha256 !== tasksHash || ready[0] !== manifest.batchId || ready[1] !== tasksHash) throw new Error('Task package checksum or READY marker mismatch');
  const parsedTasks = parseJsonl(tasksBytes.toString('utf8'));
  if (parsedTasks.some((line) => line.error)) throw new Error('Task JSONL contains invalid JSON');
  const tasks = parsedTasks.map((line) => line.value);
  const ids = tasks.map((task) => task.jobId);
  if (tasks.length !== manifest.taskCount || JSON.stringify(ids) !== JSON.stringify(manifest.jobIds) || new Set(ids).size !== ids.length) {
    throw new Error('Task count or ordered job ID list does not match manifest');
  }
  for (const task of tasks) {
    if (task.schemaVersion !== 1 || task.batchId !== manifest.batchId || task.entityType !== 'EVENT_PAGE'
      || !task.jobId || !task.eventPageId || !task.sourceHash || !Array.isArray(task.sourceEventIds)
      || !['REWRITE', 'ENRICH', 'GENERATE', 'REVISE'].includes(task.mode)
      || !Number.isInteger(task.attempt) || task.attempt < 1 || task.attempt > 3) throw new Error(`Invalid task identity/shape: ${task.jobId || 'unknown'}`);
  }
  const resultsBytes = readFileSync(`${directory}/results.jsonl`);
  const resultsManifest = readJson(`${directory}/results-manifest.json`);
  const resultsReady = readFileSync(`${directory}/RESULTS_READY`, 'utf8').trim().split(/\r?\n/u);
  const resultsHash = sha256(resultsBytes);
  if (resultsManifest.schemaVersion !== 1 || resultsManifest.batchId !== manifest.batchId
    || resultsManifest.resultsSha256 !== resultsHash || resultsReady[0] !== manifest.batchId || resultsReady[1] !== resultsHash) {
    throw new Error('Result package checksum, batch ID or READY marker mismatch');
  }
  const parsedResults = parseJsonl(resultsBytes.toString('utf8'));
  if (parsedResults.length !== resultsManifest.resultCount) throw new Error('Result count does not match manifest');
  const taskIdSet = new Set(ids);
  const completed = resultsManifest.completedJobIds || [];
  const unfinished = resultsManifest.unfinishedJobIds || [];
  if (!Array.isArray(completed) || !Array.isArray(unfinished)
    || [...completed, ...unfinished].some((id) => !taskIdSet.has(id))
    || new Set([...completed, ...unfinished]).size !== completed.length + unfinished.length) {
    throw new Error('Completed/unfinished job IDs are invalid or overlap');
  }
  if (completed.length + unfinished.length !== ids.length) throw new Error('Completed and unfinished jobs do not cover the task set');
  return { manifest, resultsManifest, tasks, parsedResults };
}

export function prepareEditorialImports(transfer) {
  const taskById = new Map(transfer.tasks.map((task) => [task.jobId, task]));
  const completedJobIds = new Set(transfer.resultsManifest.completedJobIds || []);
  const resultsById = new Map();
  const duplicateJobIds = new Set();
  const errors = [];
  const observedResultIds = new Set(transfer.parsedResults.filter((row) => row.value?.jobId).map((row) => row.value.jobId));
  for (const jobId of transfer.resultsManifest.completedJobIds || []) {
    if (!observedResultIds.has(jobId)) errors.push({ jobId, error: 'manifest marks job complete but results.jsonl has no record' });
  }
  for (const row of transfer.parsedResults) {
    if (row.error) { errors.push({ line: row.line, error: row.error }); continue; }
    const result = row.value;
    const task = taskById.get(result?.jobId);
    if (result?.jobId && !completedJobIds.has(result.jobId)) {
      errors.push({ line: row.line, jobId: result.jobId, error: 'result jobId is not listed as completed in the manifest' }); continue;
    }
    if (!task || result.batchId !== transfer.manifest.batchId) {
      errors.push({ line: row.line, jobId: result?.jobId ?? null, error: 'result is not a member of this batch' }); continue;
    }
    if (resultsById.has(result.jobId)) {
      errors.push({ line: row.line, jobId: result.jobId, error: 'duplicate result jobId' });
      resultsById.delete(result.jobId);
      duplicateJobIds.add(result.jobId);
      continue;
    }
    if (duplicateJobIds.has(result.jobId)) continue;
    resultsById.set(result.jobId, { result, task, line: row.line });
  }
  const importable = [];
  const outcomes = [];
  for (const { result, task, line } of resultsById.values()) {
    const fail = (error) => errors.push({ line, jobId: result.jobId, error });
    if (result.schemaVersion !== 1 || result.eventPageId !== task.eventPageId || result.sourceHash !== task.sourceHash) { fail('result identity or sourceHash mismatch'); continue; }
    if (result.authorPromptVersion !== task.authorPromptVersion || result.editorPromptVersion !== task.editorPromptVersion) { fail('prompt version mismatch'); continue; }
    if (!Number.isInteger(result.attempts) || result.attempts !== task.attempt) { fail('result attempt does not match the reserved task attempt'); continue; }
    const decision = ['APPROVED', 'REVISE', 'NEEDS_REVIEW', 'REJECTED'].includes(result.reviewDecision) ? result.reviewDecision : null;
    if (!decision) { fail('result reviewDecision is invalid'); continue; }
    if (decision !== 'APPROVED') {
      const status = decision === 'REVISE' && result.attempts < 3 ? 'PENDING'
        : decision === 'REVISE' ? 'NEEDS_REVIEW' : decision;
      outcomes.push({ jobId: task.jobId, eventPageId: task.eventPageId, slug: task.url,
        sourceHash: task.sourceHash, sourceEventIds: task.sourceEventIds, status,
        attempts: result.attempts, reviewDecision: decision, feedback: result.feedback || [],
        errors: result.criticalErrors || [], model: result.model || null,
        authorPromptVersion: result.authorPromptVersion, editorPromptVersion: result.editorPromptVersion,
      });
      continue;
    }
    if (!Array.isArray(result.criticalErrors) || result.criticalErrors.length) {
      outcomes.push({ jobId: task.jobId, eventPageId: task.eventPageId, slug: task.url,
        sourceHash: task.sourceHash, sourceEventIds: task.sourceEventIds, status: 'NEEDS_REVIEW',
        attempts: result.attempts, reviewDecision: 'NEEDS_REVIEW', feedback: result.feedback || [],
        errors: result.criticalErrors, model: result.model || null,
        authorPromptVersion: result.authorPromptVersion, editorPromptVersion: result.editorPromptVersion,
      });
      fail('approved result has critical errors'); continue;
    }
    if (typeof result.editorialText !== 'string' || result.editorialText.trim().length < 160) { fail('editorialText is missing or too short'); continue; }
    if (!result.factExtraction || typeof result.factExtraction !== 'object' || Array.isArray(result.factExtraction)
      || !Array.isArray(result.sources || [])
      || JSON.stringify({ facts: result.factExtraction, sources: result.sources || [] }).length > 25_000) {
      fail('fact extraction/source evidence must be an object/array within 25 KB'); continue;
    }
    const invalidSource = (result.sources || []).find((source) => {
      if (!source || typeof source !== 'object' || typeof source.url !== 'string'
        || !/^https?:\/\//iu.test(source.url) || typeof source.retrievedAt !== 'string'
        || Number.isNaN(new Date(source.retrievedAt).getTime()) || typeof source.excerpt !== 'string'
        || !source.excerpt.trim() || typeof source.scope !== 'string' || !source.scope.trim()) return true;
      return false;
    });
    if (invalidSource) { fail('each external source needs an HTTP URL, retrieval timestamp, excerpt and fact scope'); continue; }
    const dimensions = result.qualityScoreBreakdown || {};
    const specs = [['factualAccuracy', 25], ['routingCompleteness', 20], ['visitorValue', 15], ['structure', 10], ['styleSeo', 10]];
    if (specs.some(([key, maximum]) => !Number.isFinite(dimensions[key]) || dimensions[key] < 0 || dimensions[key] > maximum)) {
      outcomes.push({ jobId: task.jobId, eventPageId: task.eventPageId, slug: task.url,
        sourceHash: task.sourceHash, sourceEventIds: task.sourceEventIds, status: 'NEEDS_REVIEW',
        attempts: result.attempts, reviewDecision: 'NEEDS_REVIEW', feedback: result.feedback || [],
        errors: ['invalid_quality_score_breakdown'], model: result.model || null,
        authorPromptVersion: result.authorPromptVersion, editorPromptVersion: result.editorPromptVersion,
      });
      fail('qualityScoreBreakdown has invalid human-rated dimensions'); continue;
    }
    const otherTexts = [...resultsById.values()].filter((other) => other.task.jobId !== task.jobId).map((other) => other.result.editorialText).filter((text) => typeof text === 'string');
    const sourceTexts = (task.sourceDescriptions || []).map((source) => source.text).filter((text) => typeof text === 'string');
    const uniqueness = measureEditorialUniqueness(result.editorialText, [...sourceTexts, ...otherTexts]);
    if (uniqueness.status !== 'CHECKED') { fail('local uniqueness could not be measured'); continue; }
    const uniquenessPoints = Math.round(uniqueness.score * 0.2);
    const qualityScore = specs.reduce((sum, [key]) => sum + dimensions[key], uniquenessPoints);
    if (qualityScore < 90) {
      outcomes.push({ jobId: task.jobId, eventPageId: task.eventPageId, slug: task.url,
        sourceHash: task.sourceHash, sourceEventIds: task.sourceEventIds, status: 'NEEDS_REVIEW',
        attempts: result.attempts, reviewDecision: 'NEEDS_REVIEW', feedback: result.feedback || [],
        errors: [`quality_total_below_threshold:${qualityScore}`], model: result.model || null,
        authorPromptVersion: result.authorPromptVersion, editorPromptVersion: result.editorPromptVersion,
      });
      fail(`quality total below threshold (calculated ${qualityScore})`); continue;
    }
    const sourceEventIds = [...new Set((task.sourceDescriptions || []).flatMap((source) => source.sourceEventIds || []))].sort();
    if (!sourceEventIds.length || sourceEventIds.some((id) => !task.sourceEventIds.includes(id))
      || task.sourceEventIds.some((id) => !sourceEventIds.includes(id))) { fail('source event ID set mismatch'); continue; }
    importable.push({
      jobId: task.jobId, eventPageId: task.eventPageId, slug: task.url,
      sourceHash: task.sourceHash, sourceEventIds, activeEditorialText: result.editorialText.trim(),
      practicalInformation: result.practicalInformation || '', qualityScore, qualityScoreBreakdown: { ...dimensions, uniqueness: uniquenessPoints },
      factExtraction: result.factExtraction, sourceReferences: result.sources || [],
      uniquenessScore: uniqueness.score, model: result.model || null, attempts: result.attempts,
      authorPromptVersion: result.authorPromptVersion, editorPromptVersion: result.editorPromptVersion,
      promptVersion: `${result.authorPromptVersion}+${result.editorPromptVersion}`,
      reviewDecision: result.reviewDecision,
    });
  }
  return { importable, outcomes, errors, unfinishedJobIds: transfer.resultsManifest.unfinishedJobIds || [] };
}
