/**
 * Daibilet Media Registry helpers: source registry, license policy and the
 * cascade plan used by scripts/find-open-photos.mjs.
 *
 * Data lives in data/media/*.json so it can be edited without touching code:
 *   - media-source-registry.json: 61 sources with license posture and cascade order
 *   - license-policy.json: ALLOW / REVIEW / BLOCK / HOLD rules
 *
 * Rule of the registry: free access does not mean an open license. A source
 * marked REVIEW (PastVu, Flickr Commons, Russian regional sites) may only be
 * published after a human checks the item page.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const REGISTRY_PATH = path.resolve(__dirname, '../../data/media/media-source-registry.json');
export const POLICY_PATH = path.resolve(__dirname, '../../data/media/license-policy.json');

let cachedRegistry = null;
let cachedPolicy = null;

/** Load data/media/media-source-registry.json (cached per process). */
export function loadSourceRegistry(file = REGISTRY_PATH) {
  if (file === REGISTRY_PATH && cachedRegistry) return cachedRegistry;
  const registry = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (file === REGISTRY_PATH) cachedRegistry = registry;
  return registry;
}

/** Load data/media/license-policy.json (cached per process). */
export function loadLicensePolicy(file = POLICY_PATH) {
  if (file === POLICY_PATH && cachedPolicy) return cachedPolicy;
  const policy = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (file === POLICY_PATH) cachedPolicy = policy;
  return policy;
}

/** Look up one source by id; undefined when the registry has no such source. */
export function getSource(sourceId, registry = loadSourceRegistry()) {
  return (registry.sources || []).find((source) => source.source_id === sourceId);
}

/** Filter sources by any subset of fields: type, priority, automation, step. */
export function listSources(filter = {}, registry = loadSourceRegistry()) {
  const { source_type, priority, automation, cascade_step, verification_status } = filter;
  return (registry.sources || []).filter((source) => {
    if (source_type && source.source_type !== source_type) return false;
    if (priority && source.priority !== priority) return false;
    if (automation && source.automation !== automation) return false;
    if (cascade_step && source.cascade_step !== cascade_step) return false;
    if (verification_status && source.verification_status !== verification_status) return false;
    return true;
  });
}

/**
 * Cascade steps in registry order, each with resolved source objects.
 * Steps without source_ids are skipped.
 */
export function buildCascade(registry = loadSourceRegistry()) {
  return (registry.cascade || [])
    .map((step) => ({
      step: step.step,
      id: step.id,
      label: step.label,
      sources: (step.source_ids || [])
        .map((id) => getSource(id, registry))
        .filter(Boolean),
    }))
    .filter((step) => step.sources.length);
}

/** Source ids that are referenced in cascade steps but missing from sources. */
export function findRegistryGaps(registry = loadSourceRegistry()) {
  const ids = new Set((registry.sources || []).map((source) => source.source_id));
  const referenced = (registry.cascade || []).flatMap((step) => step.source_ids || []);
  const missingFromSources = referenced.filter((id) => !ids.has(id));
  const notInCascade = [...ids].filter((id) => !referenced.includes(id));
  return { missingFromSources, notInCascade };
}

/* ------------------------------------------------------------------ */
/* License matrix: ALLOW / REVIEW / BLOCK / HOLD                       */
/* ------------------------------------------------------------------ */

/** Lowercase, collapse punctuation to single spaces: "CC BY-SA 4.0" -> "cc by sa 4 0". */
export function normalizeLicenseInput(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export const LICENSE_DECISIONS = ['ALLOW', 'REVIEW', 'BLOCK', 'HOLD'];

function decisionResult(decision, rule = {}) {
  return {
    decision,
    rule_id: rule.id || 'unknown',
    commercial_use: rule.commercial_use || (decision === 'ALLOW' ? 'allowed' : 'review'),
    derivatives_allowed: rule.derivatives_allowed || (decision === 'ALLOW' ? 'allowed' : 'review'),
    attribution_required: rule.attribution_required || 'depends',
    reason: rule.reason || 'License is unknown or missing - confirm before publishing',
  };
}

/**
 * Classify a raw license label or code with the policy rules.
 * Order matters: restrictive rules (NC, ND, all rights reserved) run first.
 * Returns { decision, rule_id, commercial_use, derivatives_allowed,
 * attribution_required, reason }.
 */
export function licenseDecision(value, policy = loadLicensePolicy()) {
  const raw = normalizeLicenseInput(value);
  const aliases = (policy.unknown_license_aliases || []).map(normalizeLicenseInput);
  if (!raw || aliases.includes(raw)) {
    return decisionResult(policy.default_decision || 'HOLD', {
      id: 'unknown',
      reason: 'License is unknown or missing - confirm before publishing',
    });
  }
  for (const rule of policy.rules || []) {
    for (const pattern of rule.match || []) {
      let regex;
      try {
        regex = new RegExp(pattern);
      } catch {
        continue;
      }
      if (regex.test(raw)) return decisionResult(rule.decision || 'HOLD', rule);
    }
  }
  return decisionResult(policy.default_decision || 'HOLD', {
    id: 'unmatched',
    reason: `No policy rule matched "${value}" - confirm license before publishing`,
  });
}
