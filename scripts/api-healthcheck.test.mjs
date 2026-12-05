import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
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
  const mainPidFile = join(root, 'main-pid');
  const diagnosticsTimeoutCalls = join(root, 'diagnostics-timeout-calls');
  const restartState = join(root, 'last-restart');
  const deployLock = join(appDir, 'var', 'lock', 'daibilet-web-deploy.lock');
  const cgroupRoot = join(root, 'cgroup');
  const cgroupDir = join(cgroupRoot, 'daibilet-api-test');
  mkdirSync(bin, { recursive: true });
  mkdirSync(join(appDir, 'var', 'lock'), { recursive: true });
  mkdirSync(cgroupDir, { recursive: true });
  writeFileSync(join(cgroupDir, 'memory.current'), '1800000000');
  writeFileSync(join(cgroupDir, 'memory.peak'), '1900000000');
  writeFileSync(join(cgroupDir, 'memory.high'), '1887436800');
  writeFileSync(join(cgroupDir, 'memory.max'), '2147483648');
  writeFileSync(join(cgroupDir, 'memory.swap.current'), '536870912');
  writeFileSync(join(cgroupDir, 'memory.swap.max'), '536870912');
  writeFileSync(join(cgroupDir, 'memory.events'), 'low 0\nhigh 2\nmax 1\noom 0\noom_kill 0\n');
  writeFileSync(join(cgroupDir, 'memory.stat'), 'anon 1700000000\nfile 1000\n');
  writeFileSync(join(cgroupDir, 'memory.pressure'), 'some avg10=0.00 avg60=0.00 avg300=0.00 total=0\nfull avg10=0.00 avg60=0.00 avg300=0.00 total=0\n');
  writeFileSync(join(cgroupDir, 'memory.pressure'), 'some avg10=0.00 avg60=0.00 avg300=0.00 total=0\nfull avg10=0.00 avg60=0.00 avg300=0.00 total=0\n');
  writeFileSync(join(cgroupDir, 'cgroup.procs'), '4242\n');
  writeFileSync(mainPidFile, '4242');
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
status="\${response%% *}"
if [[ "$status" =~ ^[45][0-9][0-9]$ ]]; then exit 22; fi
`,
    systemctl: `#!/usr/bin/env bash
if [[ "$1" == show ]]; then
  if [[ "$*" == *ControlGroup* ]]; then printf '/daibilet-api-test\\n'; else cat "$MAIN_PID_FILE"; printf '\\n'; fi
  exit 0
fi
if [[ "$1" == kill || "$1" == reset-failed || "$1" == start || "$1" == restart ]] \
  && /usr/bin/flock -n "$DEPLOY_LOCK" -c true; then
  printf 'deploy lock was not held during %s\\n' "$1" >> "$SYSTEMCTL_ACTIONS"
fi
if [[ "$1" == kill ]] && ! grep -Eq 'RECOVERY diagnostics' "$HEALTH_LOG"; then
  printf 'diagnostics missing before kill\\n' >> "$SYSTEMCTL_ACTIONS"
fi
printf '%s\\n' "$*" >> "$SYSTEMCTL_ACTIONS"
`,
    timeout: `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$DIAGNOSTICS_TIMEOUT_CALLS"
while [[ "$1" == --* ]]; do shift; done
shift # duration
if [[ "\${DIAGNOSTICS_TIMEOUT_MODE:-}" == fail && "$*" == *--diagnostics-only* ]]; then exit 124; fi
"$@"
status=$?
if [[ "\${DIAGNOSTICS_TIMEOUT_MODE:-}" == pid-change && "$*" == *--diagnostics-only* ]]; then printf '4343' > "$MAIN_PID_FILE"; fi
exit "$status"
`,
    ps: `#!/usr/bin/env bash
printf '%s\\n' "\${PROCESS_AGE:-120}"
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
    PATH: `${bin}:${process.env.PATH}`,
    APP_DIR: appDir,
    DAIBILET_API_HEALTH_URL: 'http://127.0.0.1:39999/api/health',
    DAIBILET_API_HEALTH_LOG: join(root, 'health.log'),
    DAIBILET_API_CGROUP_ROOT: cgroupRoot,
    DAIBILET_API_SERVICE: 'daibilet-api-test',
    DAIBILET_API_HEALTH_CONFIRM_DELAY_SEC: '0',
    DAIBILET_API_HEALTH_RESTART_STATE: restartState,
    DAIBILET_API_HEALTH_LOCK: join(root, 'api-health.lock'),
    DAIBILET_API_DEPLOY_LOCK: deployLock,
    CURL_COUNT: calls,
    CURL_RESPONSES: responseFile,
    SYSTEMCTL_ACTIONS: actions,
    MAIN_PID_FILE: mainPidFile,
    DIAGNOSTICS_TIMEOUT_CALLS: diagnosticsTimeoutCalls,
    HEALTH_LOG: join(root, 'health.log'),
    DEPLOY_LOCK: deployLock,
    ...options.env,
  };

  return {
    root,
    appDir,
    calls,
    actions,
    restartState,
    deployLock,
    env,
    run() {
      return spawnSync('bash', [healthcheck], { encoding: 'utf8', env, timeout: 10_000 });
    },
    cleanup() { rmSync(root, { recursive: true, force: true }); },
  };
}

function actionsOf(f) {
  return existsSync(f.actions) ? readFileSync(f.actions, 'utf8').trim().split('\n').filter(Boolean) : [];
}

async function holdLock(path) {
  const ready = `${path}.ready`;
  const holder = spawn('/usr/bin/flock', ['-n', path, '-c', 'echo held > "$LOCK_READY"; exec sleep 30'], {
    stdio: 'ignore',
    env: { ...process.env, LOCK_READY: ready },
  });
  const deadline = Date.now() + 3000;
  while (!existsSync(ready) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  if (!existsSync(ready)) {
    holder.kill('SIGKILL');
    throw new Error(`timed out acquiring fixture lock: ${path}`);
  }
  return {
    async release() {
      const exited = new Promise((resolve) => holder.once('exit', resolve));
      holder.kill('SIGKILL');
      await exited;
    },
  };
}

test('one failed liveness probe followed by a healthy confirmation does not restart API', () => {
  const f = fixture(['fail', '200 0.001']);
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
    assert.doesNotMatch(readFileSync(f.actions, 'utf8'), /deploy lock was not held/);
    assert.doesNotMatch(readFileSync(f.actions, 'utf8'), /diagnostics missing/);
    assert.match(readFileSync(f.restartState, 'utf8'), /^\d+$/);
    assert.match(readFileSync(join(f.root, 'health.log'), 'utf8'), /cgroup_current=1800000000/);
    assert.match(readFileSync(join(f.root, 'health.log'), 'utf8'), /cgroup_psi=some avg10=0.00/);
    assert.match(readFileSync(join(f.root, 'health.log'), 'utf8'), /host_swap_counters=/);
    assert.match(readFileSync(join(f.root, 'health.log'), 'utf8'), /PROBE failure: first_http=na first_ttfb=na first_curl=7; retry_http=na retry_ttfb=na retry_curl=7 confirmed_pid=4242/);
    assert.match(readFileSync(join(f.root, 'health.log'), 'utf8'), /cgroup_swap=536870912\/536870912/);
    assert.match(readFileSync(join(f.root, 'health.log'), 'utf8'), /memory_events=low 0,high 2,max 1,oom 0,oom_kill 0,/);
  } finally { f.cleanup(); }
});

test('canonical cron does not wrap the script in its own single-flight lock', () => {
  const crontab = readFileSync(join(repoRoot, 'deploy/cron/daibilet-tasks'), 'utf8');
  const apiEntries = crontab.split('\n').filter((line) => line.includes('api-healthcheck.sh') && !line.trim().startsWith('#'));
  assert.equal(apiEntries.length, 1, 'API healthcheck must have exactly one cron entry');
  assert.doesNotMatch(apiEntries[0], /flock\s+-n\s+\/var\/lock\/daibilet-api-health\.lock/);
});

test('fast HTTP 500 followed by HTTP 200 does not restart API', () => {
  const f = fixture(['500 0.001', '200 0.001']);
  try {
    const result = f.run();
    assert.equal(result.status, 0, result.stderr);
    assert.equal(readFileSync(f.calls, 'utf8'), '2');
    assert.deepEqual(actionsOf(f), []);
    assert.match(readFileSync(join(f.root, 'health.log'), 'utf8'), /retry healthy/);
  } finally { f.cleanup(); }
});

test('two fast HTTP 503 responses trigger recovery despite low TTFB', () => {
  const f = fixture(['503 0.001', '503 0.002']);
  try {
    const result = f.run();
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(actionsOf(f).slice(0, 1), ['kill -s SIGKILL daibilet-api-test']);
  } finally { f.cleanup(); }
});

test('diagnostics timeout is bounded and does not prevent recovery', () => {
  const f = fixture(['fail', 'fail'], { env: { DIAGNOSTICS_TIMEOUT_MODE: 'fail', DAIBILET_API_DIAGNOSTICS_TIMEOUT_SEC: '2' } });
  try {
    const result = f.run();
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(actionsOf(f).slice(0, 1), ['kill -s SIGKILL daibilet-api-test']);
    const log = readFileSync(join(f.root, 'health.log'), 'utf8');
    assert.match(log, /RECOVERY diagnostics unavailable/);
    assert.match(log, /first_http=na first_ttfb=na first_curl=7; retry_http=na retry_ttfb=na retry_curl=7/);
    assert.match(readFileSync(join(f.root, 'diagnostics-timeout-calls'), 'utf8'), /2s/);
  } finally { f.cleanup(); }
});

test('PID change after failed-probe confirmation prevents killing the replacement process', () => {
  const f = fixture(['fail', 'fail'], { env: { DIAGNOSTICS_TIMEOUT_MODE: 'pid-change' } });
  try {
    const result = f.run();
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(actionsOf(f), []);
    assert.match(readFileSync(join(f.root, 'health.log'), 'utf8'), /MainPID changed after failed-probe confirmation/);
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

test('an active deploy flock protects recovery even after its marker exceeded TTL', async () => {
  const f = fixture(['fail', 'fail']);
  const marker = join(f.appDir, 'var', 'lock', 'daibilet-web-deploy.active');
  let held;
  try {
    writeFileSync(marker, 'long deploy');
    const old = new Date(Date.now() - 60 * 60 * 1000);
    utimesSync(marker, old, old);
    held = await holdLock(f.deployLock);
    const result = f.run();
    assert.equal(result.status, 0, result.stderr);
    assert.equal(readFileSync(f.calls, 'utf8'), '2');
    assert.deepEqual(actionsOf(f), []);
    assert.match(readFileSync(join(f.root, 'health.log'), 'utf8'), /deploy lock active/);
  } finally { await held?.release(); f.cleanup(); }
});

test('a concurrent healthcheck instance exits without probing or recovering', async () => {
  const f = fixture(['fail', 'fail']);
  let held;
  try {
    held = await holdLock(join(f.root, 'api-health.lock'));
    const result = f.run();
    assert.equal(result.status, 0, result.stderr);
    assert.equal(existsSync(f.calls), false);
    assert.deepEqual(actionsOf(f), []);
    assert.match(readFileSync(join(f.root, 'health.log'), 'utf8'), /another API healthcheck instance/);
  } finally { await held?.release(); f.cleanup(); }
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
