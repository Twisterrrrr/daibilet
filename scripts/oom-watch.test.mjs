import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const repoRoot = fileURLToPath(new URL('../', import.meta.url));
const watcher = join(repoRoot, 'deploy/scripts/oom-watch.sh');

function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'daibilet-oom-watch-'));
  const bin = join(root, 'bin');
  const proc = join(root, 'proc');
  const cgroups = join(root, 'cgroups');
  const logDir = join(root, 'logs');
  mkdirSync(bin, { recursive: true });
  mkdirSync(join(proc, 'pressure'), { recursive: true });
  writeFileSync(join(proc, 'meminfo'), 'MemAvailable: 1000000 kB\nSwapTotal: 2097152 kB\nSwapFree: 100000 kB\n');
  writeFileSync(join(proc, 'vmstat'), 'pswpin 10\npswpout 20\n');
  writeFileSync(join(proc, 'loadavg'), '1.00 0.50 0.25 1/100 123\n');
  for (const name of ['memory', 'cpu', 'io']) {
    writeFileSync(join(proc, 'pressure', name), 'some avg10=0.1 avg60=0.2 avg300=0.3 total=1\nfull avg10=0.0 avg60=0.0 avg300=0.0 total=0\n');
  }
  for (const unit of ['daibilet-api', 'daibilet-web', 'daibilet-api-staging', 'daibilet-web-staging', 'daibilet-catalog-dto-rebuild']) {
    const dir = join(cgroups, unit);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'memory.stat'), 'anon 100000\nfile 20000\n');
    writeFileSync(join(dir, 'memory.events'), 'low 0\nhigh 3\nmax 0\noom 0\noom_kill 0\n');
    writeFileSync(join(dir, 'memory.pressure'), 'some avg10=0.0 avg60=0.0 avg300=0.0 total=0\nfull avg10=0.0 avg60=0.0 avg300=0.0 total=0\n');
  }
  const shims = {
    systemctl: `#!/usr/bin/env bash
unit=""
for arg in "$@"; do unit="$arg"; done
state=active
[[ "$unit" == daibilet-catalog-dto-rebuild ]] && state=inactive
pid=0
[[ "$unit" == daibilet-api ]] && pid=1234
echo "ActiveState=$state"
echo "MainPID=$pid"
echo "ControlGroup=/$unit"
echo "MemoryCurrent=100000000"
echo "MemoryPeak=120000000"
echo "MemoryHigh=150000000"
echo "MemoryMax=200000000"
echo "MemorySwapCurrent=0"
`,
    ps: '#!/usr/bin/env bash\nprintf "321000\\n"\n',
    docker: '#!/usr/bin/env bash\necho "docker=pg mem=100MiB / 8GiB cpu=1.0%"\n',
    timeout: '#!/usr/bin/env bash\nshift; exec "$@"\n',
    vmstat: '#!/usr/bin/env bash\necho "r b swpd free buff cache si so bi bo in cs us sy id wa st gu"\necho "0 0 0 100 0 0 0 0 0 0 0 0 1 1 98 0 0 0"\n',
    journalctl: '#!/usr/bin/env bash\nexit 1\n',
    grep: '#!/usr/bin/env bash\nexec /usr/bin/grep "$@"\n',
  };
  for (const [name, content] of Object.entries(shims)) {
    const path = join(bin, name);
    writeFileSync(path, content);
    chmodSync(path, 0o755);
  }
  const env = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH}`,
    LOG_DIR: logDir,
    OOM_WATCH_PROC_ROOT: proc,
    OOM_WATCH_CGROUP_ROOT: cgroups,
    OOM_WATCH_MAX_LOG_BYTES: '1024',
  };
  return {
    root, logDir, env,
    run(args = []) { return spawnSync('bash', [watcher, ...args], { encoding: 'utf8', env, timeout: 10_000 }); },
    cleanup() { rmSync(root, { recursive: true, force: true }); },
  };
}

test('one-shot snapshot captures service cgroup, host pressure, swap counters and rotates bounded logs', () => {
  const f = fixture();
  try {
    mkdirSync(f.logDir, { recursive: true });
    writeFileSync(join(f.logDir, 'oom-watch.log'), 'old'.repeat(400));
    const result = f.run();
    assert.equal(result.status, 0, result.stderr);
    const log = readFileSync(join(f.logDir, 'oom-watch.log'), 'utf8');
    assert.match(log, /pswpin_pages=10 pswpout_pages=20/);
    assert.match(log, /psi_memory=.*psi_cpu=.*psi_io=/);
    assert.match(log, /iowait_pct=0/);
    assert.match(log, /daibilet-api\[state=active,pid=1234,rss_kb=321000,cur=100000000/);
    assert.match(log, /anon=100000,file=20000,events=low 0,high 3,/);
    assert.match(log, /docker=pg/);
    assert.ok(existsSync(join(f.logDir, 'oom-watch.log.1')));
    assert.match(readFileSync(join(f.logDir, 'oom-watch-alerts.log'), 'utf8'), /swap_used=1950Mi>350Mi/);
  } finally { f.cleanup(); }
});

test('30 second investigation mode accepts a bounded single-sample window', () => {
  const f = fixture();
  try {
    const result = f.run(['--watch', '30', '30']);
    assert.equal(result.status, 0, result.stderr);
    assert.match(readFileSync(join(f.logDir, 'oom-watch.log'), 'utf8'), /=== /);
  } finally { f.cleanup(); }
});

test('watch mode rejects unbounded or unsupported intervals', () => {
  const f = fixture();
  try {
    const result = f.run(['--watch', '5', '999999']);
    assert.equal(result.status, 2);
  } finally { f.cleanup(); }
});
