'use strict';
/**
 * Controlled tests for linux/atmos-files-standalone/upstream-watch.
 * All git remotes are local bare repositories under a temporary directory,
 * GitHub/curl/systemd/notify commands are fakes on PATH, and no checkout or
 * real remote is touched.
 */
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.join(__dirname, '..', 'atmos-files-standalone', 'upstream-watch');
const script = path.join(root, 'atmos-upstream-watch');
const installer = path.join(root, 'install.sh');

function runGit(cwd, args, env = {}) {
  const out = spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', ...env },
    timeout: 30000,
  });
  assert.strictEqual(out.status, 0, `git ${args.join(' ')}\n${out.stderr}`);
  return out.stdout.trim();
}

function writeJson(file, value) {
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

function readLines(file) {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
}

function remoteSha(repo, branch) {
  return runGit(repo, ['rev-parse', `refs/heads/${branch}`]);
}

function makeWorld() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atmos-upstream-watch-'));
  const home = path.join(dir, 'home');
  const data = path.join(dir, 'data');
  const configHome = path.join(dir, 'config');
  const bin = path.join(dir, 'bin');
  const fixtures = path.join(dir, 'fixtures');
  const logs = path.join(dir, 'logs');
  const origin = path.join(dir, 'origin.git');
  const upstream = path.join(dir, 'upstream.git');
  const seed = path.join(dir, 'seed');
  for (const d of [home, data, configHome, bin, fixtures, logs]) fs.mkdirSync(d, { recursive: true });
  fs.mkdirSync(seed, { recursive: true });
  runGit(dir, ['init', '-q', '--bare', origin]);
  runGit(dir, ['init', '-q', '--bare', upstream]);

  const gitConfig = path.join(dir, 'gitconfig');
  fs.writeFileSync(gitConfig, [
    '[user]',
    '\tname = Test User',
    '\temail = test@example.invalid',
    `[url "file://${origin}"]`,
    '\tinsteadOf = https://github.com/emoculan/atmos-desktop.git',
    `[url "file://${upstream}"]`,
    '\tinsteadOf = https://github.com/samsaraserenade/atmos-desktop.git',
    '[init]',
    '\tdefaultBranch = desktop',
    '',
  ].join('\n'));
  const seedEnv = { GIT_CONFIG_GLOBAL: gitConfig };
  runGit(seed, ['init', '-q', '-b', 'desktop'], seedEnv);
  runGit(seed, ['config', 'core.hooksPath', '/dev/null'], seedEnv);
  runGit(seed, ['config', 'user.name', 'Test User'], seedEnv);
  runGit(seed, ['config', 'user.email', 'test@example.invalid'], seedEnv);
  fs.writeFileSync(path.join(seed, 'README.md'), '# seed\n');
  fs.writeFileSync(path.join(seed, 'shared.txt'), 'base\n');
  runGit(seed, ['add', '.'], seedEnv);
  runGit(seed, ['commit', '-qm', 'base'], seedEnv);
  const baseSha = runGit(seed, ['rev-parse', 'HEAD'], seedEnv);

  runGit(seed, ['checkout', '-qb', 'feat/atmos-files'], seedEnv);
  fs.writeFileSync(path.join(seed, 'dev-only.txt'), 'dev\n');
  fs.writeFileSync(path.join(seed, 'shared.txt'), 'dev-change\n');
  runGit(seed, ['add', '.'], seedEnv);
  runGit(seed, ['commit', '-qm', 'dev change'], seedEnv);
  const devSha = runGit(seed, ['rev-parse', 'HEAD'], seedEnv);
  runGit(seed, ['push', '-q', origin, 'feat/atmos-files'], seedEnv);

  runGit(seed, ['checkout', '-q', 'desktop'], seedEnv);
  runGit(seed, ['push', '-q', origin, 'desktop'], seedEnv);
  runGit(seed, ['push', '-q', upstream, `${baseSha}:refs/heads/desktop`], seedEnv);

  fs.writeFileSync(path.join(seed, 'upstream-only.txt'), 'upstream\n');
  runGit(seed, ['add', '.'], seedEnv);
  runGit(seed, ['commit', '-qm', 'upstream one'], seedEnv);
  fs.writeFileSync(path.join(seed, 'shared.txt'), 'upstream-change\n');
  runGit(seed, ['add', '.'], seedEnv);
  runGit(seed, ['commit', '-qm', 'upstream two'], seedEnv);
  const upstreamSha = runGit(seed, ['rev-parse', 'HEAD'], seedEnv);
  runGit(seed, ['push', '-q', upstream, 'desktop'], seedEnv);

  const prHead1 = '1'.repeat(40);
  const prHead2 = '2'.repeat(40);
  const publishUpstream = signedChannel(path.join(home, '.local/lib/atmos-upstream-watch'), fixtures, false);
  publishUpstream('2.0.26');
  writeJson(path.join(fixtures, 'prs.json'), [{
    number: 1,
    title: 'First test PR',
    state: 'open',
    draft: false,
    merged_at: null,
    merge_commit_sha: null,
    updated_at: '2026-12-26T10:00:00Z',
    comments: 1,
    review_comments: 1,
    head: { sha: prHead1 },
    base: { ref: 'desktop' },
    html_url: 'https://github.com/emoculan/atmos-desktop/pull/1',
    user: { login: 'emoculan' },
  }]);
  writeJson(path.join(fixtures, 'pr-1-comments.json'), [{
    id: 101, user: { login: 'reviewer' }, created_at: '2026-12-26T09:00:00Z',
    updated_at: '2026-12-26T09:00:00Z', body: 'existing comment',
  }]);
  writeJson(path.join(fixtures, 'pr-1-review-comments.json'), [{
    id: 301, user: { login: 'reviewer' }, created_at: '2026-12-26T09:05:00Z',
    updated_at: '2026-12-26T09:05:00Z', path: 'shared.txt', body: 'existing line note',
  }]);
  writeJson(path.join(fixtures, 'pr-1-reviews.json'), [{
    id: 201, user: { login: 'reviewer' }, state: 'COMMENTED',
    submitted_at: '2026-12-26T09:10:00Z', body: 'existing review',
  }]);
  writeJson(path.join(fixtures, `commit-${prHead1}-status.json`), {
    state: 'success', statuses: [{ state: 'success' }],
  });
  writeJson(path.join(fixtures, `commit-${prHead1}-check-runs.json`), [
    { total_count: 2, check_runs: [{ status: 'completed', conclusion: 'success' }] },
    { total_count: 2, check_runs: [{ status: 'completed', conclusion: 'success' }] },
  ]);

  const fakeGh = `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
if (process.env.FAKE_GH_FAIL === '1') {
  console.error('gh: fake failure');
  process.exit(1);
}
const endpoint = args.find(arg => arg.includes('repos/')) || '';
let file = null;
let match;
if (/\\/pulls\\?/.test(endpoint)) file = 'prs.json';
else if (endpoint.includes('/actions/workflows/atmos-files.yml/runs?')) file = 'runs.json';
else if (endpoint.includes('/issues?')) file = 'issues.json';
else if ((match = endpoint.match(/issues\\/(\\d+)\\/comments/))) file = 'pr-' + match[1] + '-comments.json';
else if ((match = endpoint.match(/pulls\\/(\\d+)\\/comments/))) file = 'pr-' + match[1] + '-review-comments.json';
else if ((match = endpoint.match(/pulls\\/(\\d+)\\/reviews/))) file = 'pr-' + match[1] + '-reviews.json';
else if ((match = endpoint.match(/commits\\/([0-9a-f]+)\\/status/))) file = 'commit-' + match[1] + '-status.json';
else if ((match = endpoint.match(/commits\\/([0-9a-f]+)\\/check-runs/))) file = 'commit-' + match[1] + '-check-runs.json';
if (!file) { console.error('fake gh: unknown endpoint ' + endpoint); process.exit(2); }
const full = path.join(process.env.FAKE_GH_DIR, file);
if (file === 'issues.json' && endpoint.includes('state=open')) {
  const pages = JSON.parse(fs.readFileSync(full, 'utf8'));
  process.stdout.write(JSON.stringify(pages.map(page => page.filter(i => i.state === 'open'))));
}
else if (fs.existsSync(full)) process.stdout.write(fs.readFileSync(full, 'utf8'));
else if (file.endsWith('-comments.json') || file.endsWith('-reviews.json')) process.stdout.write('[]');
else if (file.endsWith('-status.json')) process.stdout.write('{"state":"pending","statuses":[]}');
else if (file.endsWith('-check-runs.json')) process.stdout.write('[{"total_count":0,"check_runs":[]}]');
else { console.error('fake gh: missing fixture ' + file); process.exit(2); }
`;
  fs.writeFileSync(path.join(bin, 'gh'), fakeGh, { mode: 0o755 });

  fs.writeFileSync(path.join(bin, 'curl'), `#!/usr/bin/env bash
set -euo pipefail
if [[ "\${FAKE_CURL_FAIL:-}" == "1" ]]; then echo "curl: fake failure" >&2; exit 22; fi
cat "\${FAKE_CURL_FILE}"
`, { mode: 0o755 });

  fs.writeFileSync(path.join(bin, 'notify-send'), `#!/usr/bin/env node
const fs = require('node:fs');
fs.appendFileSync(process.env.FAKE_NOTIFY_LOG, JSON.stringify(process.argv.slice(2)) + '\\n');
`, { mode: 0o755 });

  fs.writeFileSync(path.join(bin, 'systemctl'), `#!/usr/bin/env node
const fs = require('node:fs');
fs.appendFileSync(process.env.FAKE_SYSTEMCTL_LOG, JSON.stringify(process.argv.slice(2)) + '\\n');
if (process.env.FAKE_SYSTEMCTL_FAIL === '1') { console.error('systemctl: fake failure'); process.exit(1); }
`, { mode: 0o755 });

  return {
    dir, home, data, configHome, bin, fixtures, logs, origin, upstream, seed, publishUpstream,
    gitConfig, seedEnv, baseSha, devSha, upstreamSha, prHead1, prHead2,
    dataDir: path.join(data, 'atmos-upstream-watch'),
    notifyLog: path.join(logs, 'notify.jsonl'),
    systemctlLog: path.join(logs, 'systemctl.jsonl'),
  };
}

function runWatch(world, envExtra = {}) {
  const env = {
    ...process.env,
    HOME: world.home,
    XDG_DATA_HOME: world.data,
    XDG_CONFIG_HOME: world.configHome,
    PATH: `${world.bin}:${process.env.PATH}`,
    GIT_CONFIG_GLOBAL: world.gitConfig,
    GIT_CONFIG_NOSYSTEM: '1',
    FAKE_GH_DIR: world.fixtures,
    FAKE_CURL_FILE: path.join(world.fixtures, 'index.json'),
    FAKE_NOTIFY_LOG: world.notifyLog,
    FAKE_SYSTEMCTL_LOG: world.systemctlLog,
    ...envExtra,
  };
  return spawnSync(script, ['run'], { encoding: 'utf8', env, timeout: 60000 });
}

function notifications(world) {
  return readLines(world.notifyLog).map(line => JSON.parse(line));
}

function systemctlCalls(world) {
  return readLines(world.systemctlLog).map(line => JSON.parse(line));
}

function signedChannel(data, fixtures, fork) {
  const crypto = require('node:crypto');
  const { sign, imageName } = require('../atmos-files-standalone/release/pipeline.cjs');
  const { keyIdFor, canonicalJson } = require('../atmos-files-standalone/verify-release.cjs');
  fs.mkdirSync(data, { recursive: true });
  if (fork) fs.writeFileSync(path.join(data, 'fork-channel'), '');
  fs.copyFileSync(path.join(root, '../verify-release.cjs'), path.join(data, 'verify-release.cjs'));
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  writeJson(path.join(data, fork ? 'fork-keys.json' : 'trusted-keys.json'), { keys: [{ id: keyIdFor(publicKey), algorithm: 'ed25519',
    release: true, publicKey: publicKey.export({ format: 'der', type: 'spki' }).toString('base64') }] });
  return version => {
    if (!fork) {
      const body = { format: 1, name: 'Atmos', packages: [], core: { version, commit: 'a'.repeat(40) } };
      return writeJson(path.join(fixtures, 'index.json'), { ...body, keyId: keyIdFor(publicKey),
        signature: crypto.sign(null, Buffer.from(canonicalJson(body)), privateKey).toString('base64') });
    }
    const file = path.join(fixtures, imageName(version));
    fs.writeFileSync(file, 'test');
    const doc = sign(file, version, 'a'.repeat(64), 'b'.repeat(40), 'c'.repeat(40), 'd'.repeat(40), privateKey);
    writeJson(path.join(fixtures, 'index.json'), doc);
  };
}

test('fork mode ignores commits, PRs and old conflicts without touching the mirror', t => {
  const world = makeWorld();
  t.after(() => fs.rmSync(world.dir, { recursive: true, force: true }));
  const publish = signedChannel(path.join(world.data, 'atmos-files'), world.fixtures, true);
  publish('2.0.26');
  writeJson(path.join(world.fixtures, 'runs.json'), { workflow_runs: [
    { event: 'schedule', id: 1, status: 'completed', conclusion: 'success', created_at: new Date().toISOString() },
  ] });
  writeJson(path.join(world.fixtures, 'issues.json'), [[]]);
  fs.mkdirSync(world.dataDir);
  writeJson(path.join(world.dataDir, 'state.json'), {
    release: { version: '2.0.26+files.1', triggeredVersion: '2.0.26+files.1' },
    conflict: { clean: true, conflicts: [] },
    recentEvents: [{ type: 'conflict', text: 'old conflict' }],
  });
  fs.unlinkSync(path.join(world.fixtures, 'prs.json'));
  assert.equal(runWatch(world).status, 0);
  addUpstreamCommit(world, 'shared.txt', 'dev-change\n', 'Resolve conflict');
  assert.equal(runWatch(world).status, 0);
  assert.deepEqual(notifications(world), []);
  assert.deepEqual(systemctlCalls(world), []);
  assert.equal(remoteSha(world.origin, 'desktop'), world.baseSha);
  assert.equal(fs.existsSync(path.join(world.dataDir, 'repo.git')), false);
  assert.deepEqual(state(world).lastRun.errors, []);
  assert.doesNotMatch(summary(world), /old conflict|Upstream desktop|ÇATIŞMA|PR'lar/);
  publish('2.0.27');
  assert.equal(runWatch(world, { FAKE_SYSTEMCTL_FAIL: '1' }).status, 0);
  assert.equal(state(world).release.triggerState, 'trigger-error');
  assert.equal(runWatch(world).status, 0);
  assert.equal(state(world).release.triggerState, 'triggered');
  assert.deepEqual(notifications(world), []);
  fs.writeFileSync(path.join(world.dataDir, 'state.json'), '{');
  assert.equal(runWatch(world).status, 1);
  assert.deepEqual(notifications(world), []);
});

test('untrusted fork versions cannot poison the baseline or trigger a service', t => {
  const world = makeWorld();
  t.after(() => fs.rmSync(world.dir, { recursive: true, force: true }));
  const publish = signedChannel(path.join(world.data, 'atmos-files'), world.fixtures, true);
  writeJson(path.join(world.fixtures, 'runs.json'), { workflow_runs: [
    { event: 'schedule', id: 1, status: 'completed', conclusion: 'success', created_at: new Date().toISOString() },
  ] });
  writeJson(path.join(world.fixtures, 'issues.json'), [[]]);
  publish('2.0.26');
  assert.equal(runWatch(world).status, 0);
  writeJson(path.join(world.fixtures, 'index.json'), { core: { version: '9.0.0+files.1' } });
  assert.equal(runWatch(world).status, 0);
  assert.deepEqual(systemctlCalls(world), []);
  assert.equal(state(world).release.version, '2.0.26+files.1');
  assert.match(summary(world), /Sürüm doğrulanamadı/);
  assert.deepEqual(notifications(world), []);
  publish('2.0.27');
  assert.equal(runWatch(world).status, 0);
  assert.equal(runWatch(world).status, 0);
  assert.equal(systemctlCalls(world).length, 1);
  assert.deepEqual(notifications(world), []);
  publish('2.0.28');
  fs.writeFileSync(path.join(world.data, 'atmos-files/VERSION'), '2.0.28+files.1\n');
  assert.equal(runWatch(world).status, 0);
  assert.equal(systemctlCalls(world).length, 1, 'independent timer already installed the release');
});

test('stale schedules, failed runs and bot stops remain in fork diagnostics only', t => {
  const world = makeWorld();
  t.after(() => fs.rmSync(world.dir, { recursive: true, force: true }));
  signedChannel(path.join(world.data, 'atmos-files'), world.fixtures, true)('2.0.26');
  const now = new Date().toISOString();
  const stale = new Date(Date.now() - 3 * 3600000).toISOString();
  const run = { id: 17, event: 'schedule', created_at: now, status: 'completed', conclusion: 'success' };
  const check = (runs, issues = []) => {
    writeJson(path.join(world.fixtures, 'runs.json'), { workflow_runs: runs });
    writeJson(path.join(world.fixtures, 'issues.json'), [issues]);
    const result = runWatch(world);
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(notifications(world), []);
    return state(world).lastRun.errors.map(e => e.message).join('\n');
  };
  const old = [{ ...run, id: 18, event: 'workflow_dispatch' }, { ...run, created_at: stale }];
  assert.match(check(old), /zamanlanmış/i);
  assert.match(check(old), /zamanlanmış/i);
  assert.equal(check([run]), '');
  assert.match(check([{ ...run, conclusion: 'failure' }]), /actions\/runs\/17/);
  const issue = { number: 23, state: 'open', user: { login: 'github-actions[bot]' }, body: '<!-- atmos-files-pipeline-stop -->' };
  assert.match(check([run], [issue]), /issues\/23/);
  assert.match(summary(world), /issues\/23/);
  assert.equal(check([run], [{ ...issue, user: { login: 'other' } }]), '');
  assert.match(check([]), /zamanlanmış/i);
  assert.match(check([{ ...run, event: 'workflow_dispatch' }, { ...run, status: 'queued', conclusion: null },
    { ...run, created_at: stale }]), /tamamlan/i);
  assert.equal(check([run]), '');
  assert.deepEqual(systemctlCalls(world), []);
});

test('closing a stop acknowledges only its failed attempt, even after a watcher restart', t => {
  const world = makeWorld();
  t.after(() => fs.rmSync(world.dir, { recursive: true, force: true }));
  signedChannel(path.join(world.data, 'atmos-files'), world.fixtures, true)('2.0.26');
  const now = Date.now();
  const time = delta => new Date(now + delta).toISOString();
  const failed = { id: 17, event: 'schedule', status: 'completed', conclusion: 'failure',
    created_at: time(-60000), updated_at: time(-50000) };
  const issue = { number: 23, state: 'open', user: { login: 'github-actions[bot]' },
    body: '<!-- atmos-files-pipeline-stop -->\n[Plan failure](https://github.com/emoculan/atmos-desktop/actions/runs/17)' };
  const check = (run, stop) => {
    writeJson(path.join(world.fixtures, 'runs.json'), { workflow_runs: [run] });
    writeJson(path.join(world.fixtures, 'issues.json'), [[stop]]);
    assert.equal(runWatch(world).status, 0);
    assert.deepEqual(notifications(world), []);
    return state(world).lastRun.errors.map(e => e.message).join('\n');
  };
  const closed = { ...issue, state: 'closed', closed_at: time(-30000) };
  assert.match(check(failed, issue), /issues\/23/);
  assert.equal(check(failed, closed), '');
  assert.match(check({ ...failed, id: 1 }, closed), /runs\/1$/);
  assert.match(check({ ...failed, updated_at: time(-1000) }, closed), /runs\/17$/);
  assert.match(check({ ...failed, id: 18 }, closed), /runs\/18$/);
  const stale = time(-3 * 3600000);
  assert.match(check({ ...failed, created_at: stale, updated_at: stale }, closed), /gecikti/);
  assert.match(summary(world), /Zamanlanmış çalışma gecikti/);
});

test('a rollback or nonstable index never starts the update service', t => {
  const world = makeWorld();
  t.after(() => fs.rmSync(world.dir, { recursive: true, force: true }));
  assert.equal(runWatch(world).status, 0);
  for (const version of ['2.0.9', '2.0.27-rc.1', '2.0.26', 'bogus', '9.0.0']) {
    if (version === '9.0.0') writeJson(path.join(world.fixtures, 'index.json'), { core: { version } });
    else world.publishUpstream(version);
    assert.equal(runWatch(world).status, 0);
    assert.deepEqual(systemctlCalls(world), []);
    assert.equal(state(world).release.version, '2.0.26');
  }
});

function summary(world) {
  return fs.readFileSync(path.join(world.dataDir, 'summary.md'), 'utf8');
}

function state(world) {
  return JSON.parse(fs.readFileSync(path.join(world.dataDir, 'state.json'), 'utf8'));
}

function addUpstreamCommit(world, filename, content, message) {
  const env = world.seedEnv;
  fs.writeFileSync(path.join(world.seed, filename), content);
  runGit(world.seed, ['add', '.'], env);
  runGit(world.seed, ['commit', '-qm', message], env);
  const sha = runGit(world.seed, ['rev-parse', 'HEAD'], env);
  runGit(world.seed, ['push', '-q', world.upstream, 'desktop'], env);
  return sha;
}

test('watcher, installer and templates are syntactically valid and hardened', () => {
  const node = spawnSync(process.execPath, ['--check', script], { encoding: 'utf8' });
  assert.strictEqual(node.status, 0, node.stderr);
  const bash = spawnSync('bash', ['-n', installer], { encoding: 'utf8' });
  assert.strictEqual(bash.status, 0, bash.stderr);
  const service = fs.readFileSync(path.join(root, 'templates', 'atmos-upstream-watch.service.in'), 'utf8');
  for (const directive of [
    'Type=oneshot',
    'NoNewPrivileges=yes',
    'PrivateTmp=yes',
    'PrivateDevices=yes',
    'ProtectSystem=strict',
    'ProtectControlGroups=yes',
    'ProtectKernelTunables=yes',
    'ProtectKernelModules=yes',
    'ProtectKernelLogs=yes',
    'ProtectClock=yes',
    'ProtectHostname=yes',
    'RestrictNamespaces=yes',
    'RestrictSUIDSGID=yes',
    'RestrictRealtime=yes',
    'LockPersonality=yes',
    'SystemCallArchitectures=native',
    'CapabilityBoundingSet=',
    'AmbientCapabilities=',
    'RestrictAddressFamilies=AF_UNIX AF_INET AF_INET6 AF_NETLINK',
    'UMask=0077',
    'ReadWritePaths=@DATA_DIR@',
  ]) assert.ok(service.includes(directive), `service has ${directive}`);
  assert.doesNotMatch(service, /MemoryDenyWriteExecute/, 'Node JIT must not be blocked');
  const timer = fs.readFileSync(path.join(root, 'templates', 'atmos-upstream-watch.timer'), 'utf8');
  assert.match(timer, /^OnCalendar=\*:0\/15$/m);
  assert.match(timer, /^RandomizedDelaySec=2min$/m);
  assert.match(timer, /^Persistent=true$/m);
  assert.match(timer, /^WantedBy=timers\.target$/m);
});

test('install.sh renders and removes units in a temporary home without touching real systemd', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'atmos-upstream-install-'));
  try {
    const home = path.join(dir, 'home');
    const dataHome = path.join(dir, 'data');
    const configHome = path.join(dir, 'config');
    const bin = path.join(dir, 'bin');
    fs.mkdirSync(bin, { recursive: true });
    const systemctlLog = path.join(dir, 'systemctl.log');
    fs.writeFileSync(path.join(bin, 'systemctl'), `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "${systemctlLog}"
`, { mode: 0o755 });
    const env = {
      ...process.env,
      HOME: home,
      XDG_DATA_HOME: dataHome,
      XDG_CONFIG_HOME: configHome,
      PATH: `${bin}:${process.env.PATH}`,
    };
    const installed = spawnSync('bash', [installer], { encoding: 'utf8', env, timeout: 30000 });
    assert.strictEqual(installed.status, 0, installed.stderr);
    const installedBin = path.join(home, '.local', 'bin', 'atmos-upstream-watch');
    const helpers = ['verify-release.cjs', 'trusted-keys.json'].map(name =>
      path.join(home, '.local/lib/atmos-upstream-watch', name));
    const dataDir = path.join(dataHome, 'atmos-upstream-watch');
    const service = path.join(configHome, 'systemd', 'user', 'atmos-upstream-watch.service');
    const timer = path.join(configHome, 'systemd', 'user', 'atmos-upstream-watch.timer');
    for (const file of [installedBin, service, timer, ...helpers]) assert.ok(fs.existsSync(file), `installed ${file}`);
    assert.ok(fs.existsSync(dataDir), 'data directory created');
    assert.ok(fs.statSync(installedBin).mode & 0o111, 'installed watcher is executable');
    const serviceText = fs.readFileSync(service, 'utf8');
    assert.match(serviceText, new RegExp(`^ExecStart=${installedBin.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} run$`, 'm'));
    assert.match(serviceText, new RegExp(`^Environment=ATMOS_WATCH_DATA_DIR=${dataDir.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'm'));
    assert.doesNotMatch(serviceText, /@(?:BIN|DATA_DIR)@/);
    assert.match(fs.readFileSync(timer, 'utf8'), /^OnCalendar=\*:0\/15$/m);
    assert.strictEqual(readLines(systemctlLog).length, 0, 'install does not call systemctl');

    fs.writeFileSync(path.join(dataDir, 'marker'), 'keep\n');
    const uninstalled = spawnSync('bash', [installer, '--uninstall'], { encoding: 'utf8', env, timeout: 30000 });
    assert.strictEqual(uninstalled.status, 0, uninstalled.stderr);
    for (const file of [installedBin, service, timer, ...helpers]) assert.ok(!fs.existsSync(file), `removed ${file}`);
    assert.ok(fs.existsSync(path.join(dataDir, 'marker')), 'uninstall keeps data');
    const calls = readLines(systemctlLog);
    assert.ok(calls.some(line => line.includes('disable --now atmos-upstream-watch.timer')), 'timer disabled');
    assert.ok(calls.some(line => line.includes('stop atmos-upstream-watch.service')), 'service stopped');
    assert.ok(calls.some(line => line === '--user daemon-reload'), 'daemon reloaded');

    const reinstalled = spawnSync('bash', [installer], { encoding: 'utf8', env, timeout: 30000 });
    assert.strictEqual(reinstalled.status, 0, reinstalled.stderr);
    const purged = spawnSync('bash', [installer, '--purge'], { encoding: 'utf8', env, timeout: 30000 });
    assert.strictEqual(purged.status, 0, purged.stderr);
    assert.ok(!fs.existsSync(dataDir), 'purge removes data directory');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('a Files commit syncs silently without a package; a changed conflict still alerts', () => {
  const world = makeWorld();
  try {
    assert.strictEqual(runWatch(world).status, 0);
    fs.mkdirSync(path.join(world.seed, 'core/system/files/host'), { recursive: true });
    const sha = addUpstreamCommit(world, 'core/system/files/host/files-sandbox.cjs', 'change\n', 'Files change');
    assert.strictEqual(runWatch(world).status, 0);
    assert.strictEqual(remoteSha(world.origin, 'desktop'), sha);
    assert.match(summary(world), /Files change/);
    assert.deepEqual(systemctlCalls(world), []);
    assert.deepEqual(notifications(world), []);

    addUpstreamCommit(world, 'shared.txt', 'dev-change\n', 'Resolve conflict');
    assert.strictEqual(runWatch(world).status, 0);
    const notes = notifications(world);
    assert.strictEqual(notes.length, 1);
    assert.ok(notes[0].includes('string:desktop-entry:atmos-files'));
    assert.match(notes[0].join('\n'), /Çatışma kalktı/);
    assert.match(notes[0].join(' '), /-u normal -t 5000\b/);
    assert.doesNotMatch(notes[0].join('\n'), /commit|senkron edildi/);
  } finally {
    fs.rmSync(world.dir, { recursive: true, force: true });
  }
});

test('baseline syncs fast-forward, detects conflict, suppresses repeats and triggers update only after baseline', () => {
  const world = makeWorld();
  try {
    const baseline = runWatch(world);
    assert.strictEqual(baseline.status, 0, `${baseline.stderr}\n${fs.existsSync(path.join(world.dataDir, 'watch.log')) ? fs.readFileSync(path.join(world.dataDir, 'watch.log'), 'utf8') : '(no log)'}`);
    assert.strictEqual(remoteSha(world.origin, 'desktop'), world.upstreamSha, 'origin desktop fast-forwarded');
    assert.strictEqual(remoteSha(world.origin, 'feat/atmos-files'), world.devSha, 'dev branch untouched');
    assert.strictEqual(notifications(world).length, 0, 'baseline sends no notification');
    assert.deepEqual(systemctlCalls(world), [], 'baseline does not start update service');
    assert.ok(fs.existsSync(path.join(world.dataDir, 'watch.log')), 'log written');
    assert.ok(fs.existsSync(path.join(world.dataDir, 'state.json')), 'state written');
    const firstSummary = summary(world);
    assert.match(firstSummary, /2\.0\.26/);
    assert.match(firstSummary, /ÇATIŞMA \(1 dosya\)/);
    assert.match(firstSummary, /shared\.txt/);
    assert.match(firstSummary, /synced/);
    assert.match(firstSummary, /Geliştirme dalı: origin\/feat\/atmos-files @ [0-9a-f]+ \(fallback; origin\/atmos-files henüz yok\)/);
    assert.match(firstSummary, /Tercih sırası: origin\/atmos-files → origin\/feat\/atmos-files/);
    assert.strictEqual(state(world).conflict.devBranch, 'feat/atmos-files');
    assert.strictEqual(state(world).conflict.fallback, true);
    assert.strictEqual(state(world).release.triggeredVersion, '2.0.26');
    assert.strictEqual(state(world).prsInitialized, true);

    const second = runWatch(world);
    assert.strictEqual(second.status, 0, second.stderr);
    assert.strictEqual(notifications(world).length, 0, 'no-change run sends no notification');
    assert.deepEqual(systemctlCalls(world), [], 'no-change run does not start update service');

    // New upstream commit (same conflict path, so conflict notification stays deduplicated),
    // new release, PR merge + new comments/review/CI change, and a new PR.
    const nextUpstreamSha = addUpstreamCommit(world, 'later.txt', 'later\n', 'upstream three');
    world.publishUpstream('2.0.27');
    writeJson(path.join(world.fixtures, 'prs.json'), [
      {
        number: 2,
        title: 'Second test PR',
        state: 'open',
        draft: true,
        merged_at: null,
        merge_commit_sha: null,
        updated_at: '2026-12-26T10:30:00Z',
        comments: 0,
        review_comments: 0,
        head: { sha: world.prHead2 },
        base: { ref: 'desktop' },
        html_url: 'https://github.com/emoculan/atmos-desktop/pull/2',
        user: { login: 'emoculan' },
      },
      {
        number: 1,
        title: 'First test PR',
        state: 'closed',
        draft: false,
        merged_at: '2026-12-26T11:00:00Z',
        merge_commit_sha: 'b'.repeat(40),
        updated_at: '2026-12-26T11:00:00Z',
        comments: 2,
        review_comments: 2,
        head: { sha: world.prHead1 },
        base: { ref: 'desktop' },
        html_url: 'https://github.com/emoculan/atmos-desktop/pull/1',
        user: { login: 'emoculan' },
      },
    ]);
    writeJson(path.join(world.fixtures, 'pr-1-comments.json'), [
      { id: 101, user: { login: 'reviewer' }, created_at: '2026-12-26T09:00:00Z', updated_at: '2026-12-26T09:00:00Z', body: 'existing comment' },
      { id: 102, user: { login: 'maintainer' }, created_at: '2026-12-26T10:45:00Z', updated_at: '2026-12-26T10:45:00Z', body: 'new issue comment' },
    ]);
    writeJson(path.join(world.fixtures, 'pr-1-review-comments.json'), [
      { id: 301, user: { login: 'reviewer' }, created_at: '2026-12-26T09:05:00Z', updated_at: '2026-12-26T09:05:00Z', path: 'shared.txt', body: 'existing line note' },
      { id: 302, user: { login: 'reviewer' }, created_at: '2026-12-26T10:46:00Z', updated_at: '2026-12-26T10:46:00Z', path: 'later.txt', body: 'new line comment' },
    ]);
    writeJson(path.join(world.fixtures, 'pr-1-reviews.json'), [
      { id: 201, user: { login: 'reviewer' }, state: 'COMMENTED', submitted_at: '2026-12-26T09:10:00Z', body: 'existing review' },
      { id: 202, user: { login: 'maintainer' }, state: 'APPROVED', submitted_at: '2026-12-26T10:47:00Z', body: 'new approval review' },
    ]);
    writeJson(path.join(world.fixtures, `commit-${world.prHead1}-status.json`), {
      state: 'failure', statuses: [{ state: 'failure' }],
    });
    writeJson(path.join(world.fixtures, `commit-${world.prHead1}-check-runs.json`), [
      { total_count: 1, check_runs: [{ status: 'completed', conclusion: 'failure' }] },
    ]);
    writeJson(path.join(world.fixtures, `commit-${world.prHead2}-status.json`), {
      state: 'success', statuses: [{ state: 'success' }],
    });
    writeJson(path.join(world.fixtures, `commit-${world.prHead2}-check-runs.json`), [
      { total_count: 1, check_runs: [{ status: 'completed', conclusion: 'success' }] },
    ]);

    const changed = runWatch(world);
    assert.strictEqual(changed.status, 0, changed.stderr);
    assert.strictEqual(remoteSha(world.origin, 'desktop'), nextUpstreamSha, 'new upstream commit synced');
    assert.strictEqual(remoteSha(world.origin, 'feat/atmos-files'), world.devSha, 'dev branch still untouched');
    assert.deepEqual(systemctlCalls(world), [['--user', '--no-block', 'start', 'atmos-files-update.service']]);
    assert.deepEqual(notifications(world), [], 'only the updater can announce a verified installation');
    const digest = state(world).recentEvents.map(event => event.text).join('\n');
    assert.match(digest, /Upstream desktop güncellendi/);
    assert.match(digest, /Yeni Atmos Files sürümü: 2\.0\.26 -> 2\.0\.27/);
    assert.match(digest, /atmos-files-update\.service tetiklendi \(sürüm 2\.0\.27\)/);
    assert.match(digest, /PR #1 merge edildi/);
    assert.match(digest, /PR #1 yeni yorum \(maintainer\): new issue comment/);
    assert.match(digest, /PR #1 yeni satır yorumu \(reviewer, later\.txt\): new line comment/);
    assert.match(digest, /PR #1 yeni review \(maintainer, APPROVED\): new approval review/);
    assert.match(digest, /PR #1 CI durumu: success -> failure/);
    assert.match(digest, /Yeni PR #2: Second test PR \[open, taslak\]/);
    assert.doesNotMatch(digest, /Çatışma \(/, 'same conflict path is not re-notified');

    const updatedSummary = summary(world);
    assert.match(updatedSummary, /2\.0\.27/);
    assert.match(updatedSummary, /merge edildi/);
    assert.match(updatedSummary, /Second test PR/);
    assert.match(updatedSummary, /shared\.txt/);
    assert.strictEqual(state(world).release.triggeredVersion, '2.0.27');
    assert.strictEqual(state(world).sync.status, 'synced');

    const repeat = runWatch(world);
    assert.strictEqual(repeat.status, 0, repeat.stderr);
    assert.deepEqual(notifications(world), []);
    assert.strictEqual(systemctlCalls(world).length, 1, 'update service not started twice for same version');
  } finally {
    fs.rmSync(world.dir, { recursive: true, force: true });
  }
});

test('open PR CI changes are detected without PR metadata changes and slurped check-run pages are flattened', () => {
  const world = makeWorld();
  try {
    const baseline = runWatch(world);
    assert.strictEqual(baseline.status, 0, baseline.stderr);
    assert.strictEqual(state(world).prs['1'].ci, 'success', 'both slurped check-run pages were flattened');
    assert.strictEqual(notifications(world).length, 0, 'baseline remains silent');

    // PR list metadata is untouched; only the second check-runs page flips to failure.
    writeJson(path.join(world.fixtures, `commit-${world.prHead1}-check-runs.json`), [
      { total_count: 2, check_runs: [{ status: 'completed', conclusion: 'success' }] },
      { total_count: 2, check_runs: [{ status: 'completed', conclusion: 'failure' }] },
    ]);

    const changed = runWatch(world);
    assert.strictEqual(changed.status, 0, changed.stderr);
    assert.deepEqual(notifications(world), []);
    assert.match(summary(world), /PR #1 CI durumu: success -> failure/);
    assert.strictEqual(state(world).prs['1'].ci, 'failure');
    assert.match(state(world).prs['1'].fingerprint, /^2026-12-26T10:00:00Z\|1\|1\|/, 'PR metadata fingerprint is unchanged');
    assert.match(summary(world), /\| #1 \| First test PR \| open \| hayır \| failure \|/);

    const repeat = runWatch(world);
    assert.strictEqual(repeat.status, 0, repeat.stderr);
    assert.deepEqual(notifications(world), []);
  } finally {
    fs.rmSync(world.dir, { recursive: true, force: true });
  }
});

test('watcher lock skips fresh incomplete and live old locks without breaking them and recovers stale locks', () => {
  const world = makeWorld();
  try {
    const baseline = runWatch(world);
    assert.strictEqual(baseline.status, 0, baseline.stderr);
    const lockDir = path.join(world.dataDir, 'watch.lock');
    const pidFile = path.join(lockDir, 'pid');
    const logFile = path.join(world.dataDir, 'watch.log');
    const lastRunAt = () => state(world).lastRun.at;
    const old = new Date(Date.now() - 2 * 60 * 60 * 1000);

    // Live owner older than the former 30-minute cutoff must never be broken.
    fs.mkdirSync(lockDir);
    fs.writeFileSync(pidFile, `${process.pid}\n`);
    fs.utimesSync(lockDir, old, old);
    let skipped = runWatch(world);
    assert.strictEqual(skipped.status, 0, skipped.stderr);
    assert.strictEqual(fs.readFileSync(pidFile, 'utf8').trim(), String(process.pid), 'live owner pid kept');
    assert.match(fs.readFileSync(logFile, 'utf8'), /önceki çalışma sürüyor; bu tur atlandı/);
    assert.ok(!fs.existsSync(path.join(world.dataDir, 'watch.lock.recover')), 'recovery mutex cleaned up');
    fs.rmSync(lockDir, { recursive: true, force: true });

    // Fresh lock directory without pid yet (mkdir -> pid write window) is treated as held.
    const beforeFresh = lastRunAt();
    fs.mkdirSync(lockDir);
    skipped = runWatch(world);
    assert.strictEqual(skipped.status, 0, skipped.stderr);
    assert.ok(fs.existsSync(lockDir), 'fresh incomplete lock is not removed');
    assert.strictEqual(lastRunAt(), beforeFresh, 'fresh incomplete lock skips the run');

    // Old incomplete lock from a crash between mkdir and pid write is recovered.
    fs.utimesSync(lockDir, old, old);
    const recoveredIncomplete = runWatch(world);
    assert.strictEqual(recoveredIncomplete.status, 0, recoveredIncomplete.stderr);
    assert.ok(!fs.existsSync(lockDir), 'old incomplete lock released after run');
    assert.notStrictEqual(lastRunAt(), beforeFresh, 'run executed after stale incomplete recovery');

    // Dead pid lock is recovered immediately even if its mtime is recent.
    const dead = spawnSync(process.execPath, ['-e', '']);
    assert.ok(dead.pid > 0, 'spawned child pid available');
    const beforeDead = lastRunAt();
    fs.mkdirSync(lockDir);
    fs.writeFileSync(pidFile, `${dead.pid}\n`);
    const recoveredDead = runWatch(world);
    assert.strictEqual(recoveredDead.status, 0, recoveredDead.stderr);
    assert.ok(!fs.existsSync(lockDir), 'dead pid lock released after run');
    assert.notStrictEqual(lastRunAt(), beforeDead, 'run executed after dead pid recovery');
  } finally {
    fs.rmSync(world.dir, { recursive: true, force: true });
  }
});

test('origin sync refuses non-fast-forward divergence and reports it once', () => {
  const world = makeWorld();
  try {
    const baseline = runWatch(world);
    assert.strictEqual(baseline.status, 0, baseline.stderr);
    assert.strictEqual(remoteSha(world.origin, 'desktop'), world.upstreamSha);

    const env = world.seedEnv;
    fs.writeFileSync(path.join(world.seed, 'origin-only.txt'), 'origin\n');
    runGit(world.seed, ['add', '.'], env);
    runGit(world.seed, ['commit', '-qm', 'origin only'], env);
    const originOnlySha = runGit(world.seed, ['rev-parse', 'HEAD'], env);
    runGit(world.seed, ['push', '-q', world.origin, 'desktop'], env);

    runGit(world.seed, ['checkout', '-qb', 'upstream-work', world.upstreamSha], env);
    fs.writeFileSync(path.join(world.seed, 'upstream-only-2.txt'), 'upstream\n');
    runGit(world.seed, ['add', '.'], env);
    runGit(world.seed, ['commit', '-qm', 'upstream diverges'], env);
    runGit(world.seed, ['push', '-q', world.upstream, 'HEAD:refs/heads/desktop'], env);

    const first = runWatch(world);
    assert.strictEqual(first.status, 0, first.stderr);
    assert.strictEqual(remoteSha(world.origin, 'desktop'), originOnlySha, 'diverged origin is not overwritten');
    assert.strictEqual(remoteSha(world.origin, 'feat/atmos-files'), world.devSha, 'dev branch untouched');
    const notes = notifications(world);
    assert.strictEqual(notes.length, 1);
    assert.match(notes[0].join('\n'), /Origin sync atlandı:.*fast-forward değil/);
    assert.match(summary(world), /diverged/);
    assert.deepEqual(systemctlCalls(world), []);

    const second = runWatch(world);
    assert.strictEqual(second.status, 0, second.stderr);
    assert.strictEqual(notifications(world).length, 1, 'same divergence is not re-notified');
    assert.strictEqual(remoteSha(world.origin, 'desktop'), originOnlySha);
  } finally {
    fs.rmSync(world.dir, { recursive: true, force: true });
  }
});

test('wrong origin repository is never pushed and the repeated error is throttled', () => {
  const world = makeWorld();
  try {
    const env = { ATMOS_WATCH_ORIGIN_URL: 'https://github.com/someone-else/atmos-desktop.git' };
    const first = runWatch(world, env);
    assert.strictEqual(first.status, 0, first.stderr);
    assert.strictEqual(remoteSha(world.origin, 'desktop'), world.baseSha, 'wrong repo origin untouched');
    const notes = notifications(world);
    assert.strictEqual(notes.length, 1, 'first error notified');
    assert.match(notes[0].join('\n'), /origin deposu beklenen emoculan\/atmos-desktop değil/);
    assert.match(summary(world), /wrong-repo/);
    assert.deepEqual(systemctlCalls(world), []);

    const second = runWatch(world, env);
    assert.strictEqual(second.status, 0, second.stderr);
    assert.strictEqual(notifications(world).length, 1, `same error within cooldown is suppressed: ${JSON.stringify(notifications(world))}`);
    assert.strictEqual(state(world).errorState.count, 2);
    assert.strictEqual(remoteSha(world.origin, 'desktop'), world.baseSha);
  } finally {
    fs.rmSync(world.dir, { recursive: true, force: true });
  }
});

test('origin/atmos-files is preferred when it exists and feat/atmos-files is the fallback', () => {
  // Fallback first: only feat/atmos-files exists at baseline, then the new remote
  // branch appears; the next run must switch to origin/atmos-files automatically.
  const world = makeWorld();
  try {
    const baseline = runWatch(world);
    assert.strictEqual(baseline.status, 0, baseline.stderr);
    assert.strictEqual(state(world).conflict.devBranch, 'feat/atmos-files');
    assert.strictEqual(state(world).conflict.fallback, true);
    assert.match(summary(world), /Geliştirme dalı: origin\/feat\/atmos-files .*fallback; origin\/atmos-files henüz yok/);

    const env = world.seedEnv;
    runGit(world.seed, ['checkout', '-qb', 'atmos-files', world.devSha], env);
    fs.writeFileSync(path.join(world.seed, 'new-dev-branch.txt'), 'new\n');
    runGit(world.seed, ['add', '.'], env);
    runGit(world.seed, ['commit', '-qm', 'new atmos-files branch'], env);
    const newDevSha = runGit(world.seed, ['rev-parse', 'HEAD'], env);
    runGit(world.seed, ['push', '-q', world.origin, 'atmos-files:refs/heads/atmos-files'], env);

    const switched = runWatch(world);
    assert.strictEqual(switched.status, 0, switched.stderr);
    assert.strictEqual(state(world).conflict.devBranch, 'atmos-files');
    assert.strictEqual(state(world).conflict.fallback, false);
    assert.strictEqual(state(world).conflict.devSha, newDevSha);
    assert.strictEqual(remoteSha(world.origin, 'feat/atmos-files'), world.devSha, 'old branch untouched');
    const switchedSummary = summary(world);
    assert.match(switchedSummary, new RegExp(`Geliştirme dalı: origin/atmos-files @ ${newDevSha.slice(0, 7)} \\(öncelikli\\)`));
    assert.match(switchedSummary, /shared\.txt/, 'merge-tree used the preferred branch');
    assert.deepEqual(notifications(world), [], 'a new branch tip with the same conflict stays quiet');
    assert.match(switchedSummary, /Geliştirme dalı seçimi: origin\/feat\/atmos-files -> origin\/atmos-files \(öncelikli\)/);
    assert.deepEqual(systemctlCalls(world), []);

    const repeat = runWatch(world);
    assert.strictEqual(repeat.status, 0, repeat.stderr);
    assert.deepEqual(notifications(world), []);
    assert.strictEqual(state(world).conflict.devBranch, 'atmos-files');
  } finally {
    fs.rmSync(world.dir, { recursive: true, force: true });
  }

  // Priority from the first baseline: when both branches exist, atmos-files wins.
  const both = makeWorld();
  try {
    const env = both.seedEnv;
    runGit(both.seed, ['checkout', '-qb', 'atmos-files', both.devSha], env);
    fs.writeFileSync(path.join(both.seed, 'preferred-dev.txt'), 'preferred\n');
    runGit(both.seed, ['add', '.'], env);
    runGit(both.seed, ['commit', '-qm', 'preferred atmos-files'], env);
    const preferredSha = runGit(both.seed, ['rev-parse', 'HEAD'], env);
    runGit(both.seed, ['push', '-q', both.origin, 'atmos-files:refs/heads/atmos-files'], env);

    const baseline = runWatch(both);
    assert.strictEqual(baseline.status, 0, baseline.stderr);
    assert.strictEqual(state(both).conflict.devBranch, 'atmos-files');
    assert.strictEqual(state(both).conflict.fallback, false);
    assert.strictEqual(state(both).conflict.devSha, preferredSha);
    assert.match(summary(both), new RegExp(`Geliştirme dalı: origin/atmos-files @ ${preferredSha.slice(0, 7)} \\(öncelikli\\)`));
    assert.doesNotMatch(summary(both), /fallback; origin\/atmos-files henüz yok/);
    assert.strictEqual(notifications(both).length, 0, 'baseline remains silent');
    assert.deepEqual(systemctlCalls(both), []);
  } finally {
    fs.rmSync(both.dir, { recursive: true, force: true });
  }
});

test('failed update-service start is retried on the next run and error notification is not repeated', () => {
  const world = makeWorld();
  try {
    const baseline = runWatch(world);
    assert.strictEqual(baseline.status, 0, baseline.stderr);
    assert.deepEqual(systemctlCalls(world), []);
    world.publishUpstream('2.0.27');

    const failed = runWatch(world, { FAKE_SYSTEMCTL_FAIL: '1' });
    assert.strictEqual(failed.status, 0, failed.stderr);
    assert.strictEqual(systemctlCalls(world).length, 1);
    let notes = notifications(world);
    assert.strictEqual(notes.length, 1, 'only the start error is notified');
    assert.match(notes.map(n => n.join('\n')).join('\n'), /atmos-files-update\.service başlatılamadı/);
    assert.strictEqual(state(world).release.version, '2.0.27');
    assert.strictEqual(state(world).release.triggeredVersion, '2.0.26');

    const failedAgain = runWatch(world, { FAKE_SYSTEMCTL_FAIL: '1' });
    assert.strictEqual(failedAgain.status, 0, failedAgain.stderr);
    assert.strictEqual(systemctlCalls(world).length, 2, 'trigger retried');
    notes = notifications(world);
    assert.strictEqual(notes.length, 1, `same trigger error not re-notified within cooldown: ${JSON.stringify(notes)}`);

    const recovered = runWatch(world);
    assert.strictEqual(recovered.status, 0, recovered.stderr);
    assert.strictEqual(systemctlCalls(world).length, 3);
    notes = notifications(world);
    assert.strictEqual(notes.length, 1);
    assert.match(summary(world), /atmos-files-update\.service tetiklendi \(sürüm 2\.0\.27\)/);
    assert.strictEqual(state(world).release.triggeredVersion, '2.0.27');

    const stable = runWatch(world);
    assert.strictEqual(stable.status, 0, stable.stderr);
    assert.strictEqual(systemctlCalls(world).length, 3, 'successful trigger not repeated');
    assert.strictEqual(notifications(world).length, 1);
  } finally {
    fs.rmSync(world.dir, { recursive: true, force: true });
  }
});
