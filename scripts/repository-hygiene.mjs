import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const policy = JSON.parse(readFileSync(new URL('../.github/repository-hygiene.json', import.meta.url)));
const hash = /^[a-f0-9]{40}$/;
const token = /(?:^|[._ -])(?:task[-_ ]?tracker|todo|roadmap)(?=$|[._ -])|^(?:(?:agent|dev|project|task)[._ -])?status(?=$|[._ -])/i;
const docsExt = /\.(?:mdx?|txt|rst|adoc|csv|json|ya?ml|xlsx?)$/i;
const credential = /^(?:\.env(?:[._-]|$)|id_(?:rsa|ed25519|ecdsa)(?:\.pub)?$)|\.(?:pem|pfx|p12|key)$/i;
const tempDir = /^(?:_?scratch|_?tmp|_?temp|node_modules|\.next|\.turbo|__pycache__|coverage|artifacts?|dumps?|playwright-report|test-results|audit-results)$/i;
const tempName = /(?:\.(?:logs?|dump|bak|old|backup|prof|cpuprofile|heapsnapshot|tmp|swp|swo|part)(?:[._-]|$)|~$|^(?:tmp|temp|scratch|draft|prompt|test-run|session|benchmark-results|audit-results|agent-handoff|task-report)[-_]|(?:^|[._ -])(?:backup|copy|final(?:-final)?)(?=$|[._ -]))/i;
const date = /(?:^|[^0-9])20[0-9]{2}[-_.]?(?:0[1-9]|1[0-2])[-_.]?(?:0[1-9]|[12][0-9]|3[01])(?:[^0-9]|$)/;
const artifact = /(?:^|[._ -])(?:reports?|audits?|exports?|dumps?|snapshots?|benchmark-results|выгрузка|аудит|отч[её]т)(?=$|[._ -])/iu;
const localCache = /^(?:node_modules|\.next|\.turbo|\.pnpm-store|\.cache|__pycache__|dist|build|coverage|\.git|\.worktrees)$/i;

function git(...args) {
  return execFileSync('git', ['--no-optional-locks', ...args], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
}
const list = (...args) => git(...args).split('\0').filter(Boolean);
const display = (p) => JSON.stringify(p);
function isProtected(p) {
  return /(^|\/)(?:agents\.md|codeowners|\.gitignore|\.cursorrules|\.cursorignore|\.gitattributes|\.gitmodules|\.repository-hygiene(?:\.[^/]+)?)(?:$|\/)/i.test(p) ||
    /(?:^|\/)\.cursor\/rules\//i.test(p) || /^\.github(?:\/|$)/i.test(p) ||
    /^scripts\/(?:repository-hygiene(?:[.-]|$)|pre-commit(?:[.-]|$))/i.test(p);
}
function exceptionalName(parts, existing = new Set()) {
  const name = parts.at(-1);
  return parts.slice(0, -1).some((s) => tempDir.test(s) || (date.test(s) && artifact.test(s))) ||
    tempName.test(name) || (/([._-])v[0-9]+(?=\.[^.]+$)/i.test(name) && existing.has(parts.slice(0, -1).concat(name.replace(/([._-])v[0-9]+(?=\.[^.]+$)/i, '')).join('/'))) || (parts.some((s) => date.test(s)) && parts.some((s) => artifact.test(s)));
}
function portable(parts) {
  return parts.every((s) => s && s !== '.' && s !== '..' && !/[\x00-\x1f\x7f\\:<>|?*"]|[ .]$/u.test(s) &&
    !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(s));
}
function allowedType(p, parts) {
  if (parts.length === 1) return policy.rootFiles.includes(p);
  const configured = policy.roots[parts[0]];
  if (!Object.hasOwn(policy.roots, parts[0])) return false;
  if (policy.fileExceptions.includes(p)) return true;
  return configured.includes('*') || configured.some((ext) => parts.at(-1).toLowerCase().endsWith(ext));
}

export function audit({ existing, changes, approved = false }) {
  const dirs = new Set(), seen = new Set(existing), errors = [];
  for (const p of existing) {
    const parts = p.split('/');
    for (let i = 1; i < parts.length; i++) dirs.add(parts.slice(0, i).join('/'));
  }
  for (const {path: p, status} of changes) {
    const parts = p.split('/'), name = parts.at(-1);
    const fail = (reason) => errors.push({ path: p, reason });
    if (!portable(parts)) fail('non-portable path');
    if (isProtected(p) && !approved) fail('protected path requires independently verified owner review for this exact head');
    if (status === 'D') continue;
    if (credential.test(name) && !policy.templateExceptions.includes(p)) fail('credential-like path must not be tracked');
    const isNew = !seen.has(p);
    if (exceptionalName(parts, seen)) fail('temporary, dated output or backup belongs outside the repository');
    if (token.test(name) && docsExt.test(name) && !policy.registryExceptions.includes(p)) fail('duplicate task registry is not allowed');
    if (isNew && !allowedType(p, parts) && !approved) fail('path or file type is outside the approved layout');
    if (isNew && !approved) {
      const missing = parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join('/')).find((dir) => !dirs.has(dir));
      if (missing) fail('new directory requires independently verified owner review for this exact head: ' + display(missing));
    }
  }
  return errors;
}

export function statusContext(baseRef) {
  return Object.hasOwn(policy.baseStatusContexts, baseRef) ? policy.baseStatusContexts[baseRef] : null;
}

export function verifiedApproval({reviews, authorId, allowedReviewerIds, head}) {
  const latest = new Map();
  for (const review of reviews) {
    const id = review.user?.id;
    if (!allowedReviewerIds.includes(id) || id === authorId || review.user?.type !== 'User') continue;
    if (!['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'].includes(review.state)) continue;
    if (!latest.has(id) || review.id > latest.get(id).id) latest.set(id, review);
  }
  return [...latest.values()].some((review) => review.state === 'APPROVED' && review.commit_id === head);
}

function output(errors) {
  for (const {path, reason} of errors) console.error(display(path) + ': ' + reason);
  console.log('Repository hygiene: ' + (errors.length ? 'FAIL (' + errors.length + ')' : 'PASS'));
  return errors.length === 0;
}

function changesFromGit(args) {
  const rows = list('diff', ...args, '--no-renames', '--name-status', '-z', '--');
  if (rows.length % 2 !== 0) throw new Error('unexpected Git diff');
  const changes = [];
  for (let i = 0; i < rows.length; i += 2) {
    if (!/^[ADMT]$/.test(rows[i])) throw new Error('unmerged or unsupported Git status: ' + rows[i]);
    changes.push({status: rows[i], path: rows[i + 1]});
  }
  return changes;
}
const existingAt = (ref) => list('ls-tree', '-r', '--name-only', '-z', ref);

function auditLocal(root) {
  const tracked = new Set(list('ls-files', '-z'));
  const findings = [];
  function walk(folder) {
    for (const entry of readdirSync(folder, {withFileTypes: true})) {
      const full = resolve(folder, entry.name);
      const p = relative(root, full).split('\\').join('/');
      const parts = p.split('/');
      if (entry.isSymbolicLink() || localCache.test(entry.name) || credential.test(entry.name) || p === 'var/cache') continue;
      if (entry.isDirectory()) {
        if (exceptionalName([...parts, '_']) && ![...tracked].some((file) => file.startsWith(p + '/'))) {
          findings.push({path: p, reason: 'untracked temporary directory'});
        } else walk(full);
      } else if (!tracked.has(p) && (exceptionalName(parts, tracked) || (token.test(entry.name) && docsExt.test(entry.name)))) {
        findings.push({path: p, reason: 'untracked or ignored temporary file or task registry'});
      }
    }
  }
  walk(root);
  return findings;
}

async function hosted() {
  // This code runs from GitHub's default-branch workflow_run checkout.
  // The ingress signal requests evaluation, never supplies results or code.
  if (process.env.GITHUB_EVENT_NAME !== 'workflow_run') throw new Error('unsupported GitHub event');
  const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8'));
  const run = event.workflow_run;
  const repository = process.env.GITHUB_REPOSITORY;
  const trustedSha = process.env.GITHUB_SHA;
  if (!repository || repository.toLowerCase() !== policy.repository.toLowerCase() ||
      event.repository?.full_name?.toLowerCase() !== repository.toLowerCase() ||
      event.repository?.owner?.id !== 59615636 ||
      !hash.test(trustedSha) || git('rev-parse', 'HEAD').trim() !== trustedSha ||
      event.action !== 'completed' || run?.event !== 'pull_request' || run.status !== 'completed' ||
      !Number.isSafeInteger(run.id) || !Number.isSafeInteger(run.workflow_id) ||
      !hash.test(run.head_sha) || !Number.isSafeInteger(run.head_repository?.id) ||
      typeof run.head_repository?.owner?.login !== 'string' || typeof run.head_branch !== 'string' ||
      (run.repository?.id != null && run.repository.id !== event.repository.id)) {
    throw new Error('unexpected repository, completed ingress metadata or trusted checkout');
  }
  const baseEndpoint = '/repos/' + repository;
  const ghToken = process.env.GH_TOKEN;
  if (!ghToken) throw new Error('missing scoped GitHub token');

  async function api(path, options = {}) {
    const response = await fetch('https://api.github.com' + path, {
      ...options, redirect: 'error', signal: AbortSignal.timeout(15000),
      headers: { Accept: 'application/vnd.github+json', Authorization: 'Bearer ' + ghToken, 'X-GitHub-Api-Version': '2022-11-28', 'Content-Type': 'application/json' },
    });
    if (!response.ok) throw new Error('GitHub API returned ' + response.status);
    const more = (response.headers.get('link') ?? '').includes('rel="next"');
    return { json: await response.json(), more };
  }
  async function pages(endpoint, max = 30) {
    const result = [];
    for (let page = 1; page <= max; page++) {
      const {json, more} = await api(endpoint + (endpoint.includes('?') ? '&' : '?') + 'per_page=100&page=' + page);
      if (!Array.isArray(json)) throw new Error('unexpected API list');
      result.push(...json);
      if (!more) return result;
    }
    throw new Error('GitHub API page limit exceeded; split the PR');
  }
  const ingressFile = 'repository-hygiene-ingress.yml';
  const {json: ingress} = await api(baseEndpoint + '/actions/workflows/' + ingressFile);
  if (ingress.id !== run.workflow_id || ingress.path !== '.github/workflows/' + ingressFile) {
    throw new Error('the signal did not come from the canonical ingress workflow');
  }
  const branch = 'feat/next-monorepo';
  const associated = [...new Set((Array.isArray(run.pull_requests) ? run.pull_requests : [])
    .map((link) => link.number).filter((n) => Number.isSafeInteger(n) && n > 0))];
  const prs = associated.length ? await Promise.all(associated.map(async (n) => (await api(baseEndpoint + '/pulls/' + n)).json))
    : await pages(baseEndpoint + '/pulls?state=open&base=' + encodeURIComponent(branch) +
      '&head=' + encodeURIComponent(run.head_repository.owner.login + ':' + run.head_branch));
  const matches = prs.filter((candidate) => {
    const links = Array.isArray(run.pull_requests) ? run.pull_requests : [];
    const linkedToExactHead = links.some((link) =>
      link.number === candidate.number && link.head?.sha === candidate.head?.sha &&
      link.head?.repo?.id === candidate.head?.repo?.id && link.base?.repo?.id === event.repository.id);
    return candidate.state === 'open' && candidate.base?.ref === branch &&
      candidate.base.repo?.id === event.repository.id && hash.test(candidate.base.sha) &&
      hash.test(candidate.head?.sha) && candidate.head.repo?.id === run.head_repository.id &&
      candidate.head.ref === run.head_branch &&
      (candidate.head.sha === run.head_sha || (linkedToExactHead && candidate.merge_commit_sha === run.head_sha));
  });
  if (matches.length !== 1) throw new Error('ingress does not identify one current exact-head pull request');
  const pr = matches[0];
  const prEndpoint = baseEndpoint + '/pulls/' + pr.number;
  const head = pr.head.sha, base = pr.base.sha;
  const context = statusContext(pr.base.ref);
  if (context !== 'repository-hygiene') throw new Error('unexpected canonical commit status context');
  const status = (state, description) => api(baseEndpoint + '/statuses/' + head, {
    method: 'POST', body: JSON.stringify({state, description, context}),
  });
  await status('pending', 'Checking this exact pull request head');
  try {
    const verify = (current) => {
      if (current.state !== 'open' || current.head?.sha !== head || current.base?.sha !== base || current.base?.ref !== pr.base.ref ||
          current.head?.repo?.id !== run.head_repository.id || current.head?.ref !== run.head_branch || current.user?.id !== pr.user?.id || !Number.isSafeInteger(current.changed_files) || current.changed_files > 3000) {
        throw new Error('PR moved or exceeds GitHub diff limits; reopen or split');
      }
    };
    const {json: current} = await api(prEndpoint);
    verify(current);
    const files = await pages(prEndpoint + '/files');
    if (files.length !== current.changed_files || new Set(files.map((f) => f.filename)).size !== files.length) {
      throw new Error('incomplete or duplicate GitHub file list');
    }
    const changes = files.flatMap((f) => {
      const status = {added:'A', deleted:'D', removed:'D', modified:'M', changed:'T'}[f.status];
      if (f.status === 'renamed' && typeof f.previous_filename === 'string') {
        return [{path: f.previous_filename, status: 'D'}, {path: f.filename, status: 'A'}];
      }
      if (typeof status !== 'string' || typeof f.filename !== 'string') throw new Error('unknown changed-path format');
      return [{path: f.filename, status}];
    });
    const ownerId = event.repository.owner?.id;
    if (ownerId !== 59615636) throw new Error('unresolved immutable GitHub owner ID');
    // Fetch the validated canonical base as Git objects only; never check it out.
    if (base !== trustedSha) git('fetch', '--no-tags', '--depth=1', 'https://github.com/' + policy.repository + '.git', base);
    const currentTree = existingAt(base);
    let errors = audit({existing: currentTree, changes});
    if (errors.some((row) => row.reason.includes('owner review') || row.reason.includes('approved layout'))) {
      const reviews = await pages(prEndpoint + '/reviews');
      if (verifiedApproval({reviews, authorId: pr.user.id, allowedReviewerIds: [ownerId, ...policy.delegatedHumanReviewerIds], head})) {
        errors = audit({existing: currentTree, changes, approved: true});
      }
    }
    verify((await api(prEndpoint)).json);
    const passed = output(errors);
    await status(passed ? 'success' : 'failure', passed ? 'Trusted base policy passed' : 'Repository hygiene policy violation');
    return passed;
  } catch (error) {
    await status('error', 'Unable to validate this exact pull request head');
    throw error;
  }
}

async function main(args) {
  if (args.length === 1 && args[0] === '--github') return hosted();
  if (args.length === 1 && args[0] === '--local') return output(auditLocal(git('rev-parse', '--show-toplevel').trim()));
  if (args.length === 1 && args[0] === '--staged') {
    return output(audit({existing: existingAt('HEAD'), changes: changesFromGit(['--cached','HEAD'])}));
  }
  if (args.length === 3 && args[0] === '--range' && hash.test(args[1]) && hash.test(args[2])) {
    return output(audit({existing: existingAt(args[1]), changes: changesFromGit([git('merge-base', args[1], args[2]).trim(),args[2]])}));
  }
  throw new Error('usage: --github | --staged | --local | --range <base SHA> <head SHA>');
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { if (!(await main(process.argv.slice(2)))) process.exitCode = 1; }
  catch (error) { console.error('Repository hygiene: ' + error.message); process.exitCode = 2; }
}
