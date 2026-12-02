import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const repoRoot = fileURLToPath(new URL('../', import.meta.url));
const healthcheck = join(repoRoot, 'deploy/cron/api-healthcheck.sh');

function fixture(responses, options = {}) {
  const root = mkdtempSync(join(tmpdir(), 'daibilet-api-health-'));
  const bin = join(root, 'bin');
  const appDir = join(root, 'app');
  const calls = join(root, 'curl-count');
  const actions = join(root, 'systemctl-actions');
  const responseFile = join(root, 'responses');
  const restartState = join(root, 'last-restart');
  mkdirSync(bin, { recursive: true });
  mkdirSync(join(appDir, 'var', 'lock'), { recursive: true });
  writeFileSync(responseFile, `${responses.join('\n')}\n`);

  const shims = {
    curl: `#!/usr/bin/env bash
n=0
[[ -f "$CURL_COUNT" ]] && n=$(cat "$CURL_COUNT")
n=$((n + 1))
printf '%s' "$n" > "$CURL_COUNT"
response=$(sed -n "\${n}p" "$CURL_RESPONSES")
if [[ "$response" == fail ]]; then exit 7; fi
printf '%s\\n' "$response"
`,
    systemctl: `#!/usr/bin/env bash
if [[ "$1" == show ]]; then printf '4242\\n'; exit 0; fi
printf '%s\\n' "$*" >> "$SYSTEMCTL_ACTIONS"
`,
    ps: `#!/usr/bin/env bash
printf '%s\\n' "\${PROCESS_AGE:-120}"
`,
    flock: `#!/usr/bin/env bash
[[ "\${FLOCK_BUSY:-0}" == 1 ]] && exit 1
exit 0
`,
    sleep: '#!/usr/bin/env bash\nexit 0\n',
    logger: '#!/usr/bin/env bash\nexit 0\n',
  };
  for (const [name, content] of Object.entries(shims)) {
    const path = join(bin, name);
    writeFileSync(path, content);
    chmodSync(path, 0o755);
  }

  const env = {
    ...process.env,
    PATH: `${bin}${process.platform === 'win32' ? ';' : ':'}${process.env.PATH}`,
    APP_DIR: appDir,
    DAIBILET_API_HEALTH_URL: 'http://127.0.0.1:39999/api/health',
    DAIBILET_API_HEALTH_LOG: join(root, 'health.log'),
    DAIBILET_API_SERVICE: 'daibilet-api-test',
    DAIBILET_API_HEALTH_CONFIRM_DELAY_SEC: '0',
    DAIBILET_API_HEALTH_RESTART_STATE: restartState,
    CURL_COUNT: calls,
    CURL_RESPONSES: responseFile,
    SYSTEMCTL_ACTIONS: actions,
    ...options.env,
  };

  return {
    root,
    appDir,
    calls,
    actions,
    restartState,
    run() {
      return spawnSync('bash', [healthcheck], { encoding: 'utf8', env, timeout: 10_000 });
    },
    cleanup() { rmSync(root, { recursive: true, force: true }); },
  };
}

function actionsOf(f) {
  return existsSync(f.actions) ? readFileSync(f.actions, 'utf8').trim().split('\n').filter(Boolean) : [];
}

test('one failed liveness probe followed by a healthy confirmation does not restart API', () => {
  const f = fixture(['fail', '0.001']);
  try {
    const result = f.run();
    assert.equal(result.status, 0, result.stderr);
    assert.equal(readFileSync(f.calls, 'utf8'), '2');
    assert.deepEqual(actionsOf(f), []);
    assert.match(readFileSync(join(f.root, 'health.log'), 'utf8'), /retry healthy/);
  } finally { f.cleanup(); }
});

test('two consecutive failed liveness probes trigger exactly one restart', () => {
  const f = fixture(['fail', 'fail']);
  try {
    const result = f.run();
    assert.equal(result.status, 0, result.stderr);
    assert.equal(readFileSync(f.calls, 'utf8'), '2');
    assert.deepEqual(actionsOf(f), ['kill -s SIGKILL daibilet-api-test', 'reset-failed daibilet-api-test', 'start daibilet-api-test']);
    assert.match(readFileSync(f.restartState, 'utf8'), /^\d+$/);
  } finally { f.cleanup(); }
});

test('freshly started API is protected by the cold-start grace period', () => {
  const f = fixture(['fail', 'fail'], { env: { PROCESS_AGE: '20' } });
  try {
    const result = f.run();
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(actionsOf(f), []);
    assert.match(readFileSync(join(f.root, 'health.log'), 'utf8'), /cold-start grace/);
  } finally { f.cleanup(); }
});

test('API healthcheck recognizes the deploy marker shared with web deployment', () => {
  const f = fixture(['fail', 'fail']);
  const marker = join(f.appDir, 'var', 'lock', 'daibilet-web-deploy.active');
  try {
    writeFileSync(marker, 'deploy in progress');
    const result = f.run();
    assert.equal(result.status, 0, result.stderr);
    assert.equal(existsSync(f.calls), false, 'probe should be skipped during deployment');
    assert.deepEqual(actionsOf(f), []);
    assert.match(readFileSync(join(f.root, 'health.log'), 'utf8'), /deploy active/);
  } finally { f.cleanup(); }
});

test('an active deploy flock protects a deploy whose marker exceeded its TTL', () => {
  const f = fixture(['fail', 'fail'], { env: { FLOCK_BUSY: '1' } });
  const marker = join(f.appDir, 'var', 'lock', 'daibilet-web-deploy.active');
  const lock = join(f.appDir, 'var', 'lock', 'daibilet-web-deploy.lock');
  try {
    writeFileSync(marker, 'long deploy');
    writeFileSync(lock, '');
    const old = new Date(Date.now() - 60 * 60 * 1000);
    utimesSync(marker, old, old);
    const result = f.run();
    assert.equal(result.status, 0, result.stderr);
    assert.equal(existsSync(f.calls), false, 'probe should be skipped while deploy lock is held');
    assert.deepEqual(actionsOf(f), []);
    assert.match(readFileSync(join(f.root, 'health.log'), 'utf8'), /deploy lock active/);
  } finally { f.cleanup(); }
});

test('restart cooldown prevents a repeated kill after an unsuccessful recovery', () => {
  const f = fixture(['fail', 'fail']);
  try {
    writeFileSync(f.restartState, String(Math.floor(Date.now() / 1000)));
    const result = f.run();
    assert.equal(result.status, 0, result.stderr);
    assert.equal(readFileSync(f.calls, 'utf8'), '2');
    assert.deepEqual(actionsOf(f), []);
    assert.match(readFileSync(join(f.root, 'health.log'), 'utf8'), /restart cooldown active/);
  } finally { f.cleanup(); }
});
