'use strict';
// Run only from the triggering commit. The sign step has no checkout
// of the merge candidate, no dependencies and never runs the AppImage.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const assert = require('node:assert/strict');
const { canonicalJson, keyIdFor } = require('../verify-release.cjs');
const { stable, currentRelease, installer, archInstaller } = require('./upstream.cjs');
const repo = 'emoculan/atmos-desktop';
const branch = 'atmos-files';
const upstream = 'https://github.com/samsaraserenade/atmos-desktop';
const marker = '<!-- atmos-files-pipeline-stop -->';
const forkKeys = path.resolve(__dirname, '../fork-keys.json');
const { env } = process;
const run = (cmd, ...args) => execFileSync(cmd, args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }).trim();
const git = (...args) => run('git', ...args);
const gh = (...args) => run('gh', ...args);
const api = suffix => JSON.parse(gh('api', 'repos/' + repo + suffix));
function sha(value) {
  assert.match(value, /^[0-9a-f]{40}$/);
  return value;
}
function output(key, value) {
  assert.match(String(value), /^[\da-zA-Z+_.-]+$/);
  fs.appendFileSync(env.GITHUB_OUTPUT, key + '=' + value + '\n');
}
function imageName(version) {
  assert.match(version, stable);
  return 'Atmos-Files-' + version + '-linux-x64.AppImage';
}
function verified(file, keys) {
  const info = run(process.execPath, path.resolve(__dirname, '../verify-release.cjs'), file, keys);
  const [version, name, digest, bytes] = info.split('\n');
  return { version, name, digest, size: Number(bytes), doc: JSON.parse(fs.readFileSync(file)) };
}
function shouldPublish(next, last) {
  assert.match(next.version, stable);
  if (!last) return true;
  assert.match(last.upstream.version, stable);
  assert.equal(last.core.version, last.upstream.version + '+files.1');
  if (last.upstream.version === next.version) {
    assert.equal(last.upstream.commit, next.commit, 'Upstream changed the release commit');
    // Legacy releases only used AppImage. Different formats have different hashes.
    if (next.digest && (last.upstream.format || 'appimage') === (next.format || 'appimage')) {
      assert.equal(last.upstream.digest, next.digest, 'Upstream replaced a published installer');
    }
    return false;
  }
  const old = last.upstream.version.split('.').map(BigInt);
  const parts = next.version.split('.').map(BigInt);
  const i = parts.findIndex((p, j) => p !== old[j]);
  assert.ok(parts[i] > old[i], 'Upstream version went backwards');
  return true;
}
function publicationInput(next, last, local) {
  if (shouldPublish(next, last)) return installer(next, local);
  if (last.upstream.format === 'arch') {
    // An additional AppImage must not hide replacement of the original Arch input.
    assert.equal(archInstaller(next, local).digest, last.upstream.digest, 'Upstream replaced a published installer');
  }
  return null;
}
function latest(dir) {
  const published = api('/releases?per_page=100').filter(r => !r.draft && !r.prerelease);
  if (!published.length) return null;
  const release = api('/releases/latest');
  assert.ok(release.tag_name.startsWith('files-v'), 'Unknown latest release');
  const file = path.join(dir, 'last.json');
  gh('release', 'download', release.tag_name, '--repo', repo, '--pattern', 'index.json', '--output', file, '--clobber');
  const { doc, name } = verified(file, forkKeys);
  assert.equal(release.tag_name, 'files-v' + doc.upstream.version);
  assert.ok(release.assets.some(a => a.name === name && a.state === 'uploaded'), 'Latest package missing');
  return doc;
}

// Only a bot-authored issue in this fork can pause scheduled work.
function issues() {
  const pages = gh('api', '--paginate', '--slurp', 'repos/' + repo +
    '/issues?state=all&creator=github-actions%5Bbot%5D&per_page=100');
  return JSON.parse(pages).flat().filter(i => !i.pull_request &&
    i.user.login === 'github-actions[bot]' && i.body?.startsWith(marker));
}
function paused(list, failed) {
  if (list.some(i => i.state === 'open')) return true;
  // If issue creation failed, report the failure on the next run before
  // doing any more work. A maintainer closing the stop issue acknowledges it.
  if (failed && !list.some(i => i.closed_at && i.closed_at >= failed.updated_at)) {
    throw Error('Unacknowledged failure in run ' + failed.id);
  }
  return false;
}
function report() {
  if (paused(issues())) return;
  const url = 'https://github.com/' + repo + '/actions/runs/' + env.GITHUB_RUN_ID;
  const body = [marker, 'Automatic upstream sync and package publication are paused.', '',
    '[' + env.RESULTS + '](' + url + ')', '',
    'Inspect the failed step and repair the cause on `atmos-files`. Check any draft before retrying.',
    'Close this issue to resume on the next scheduled run or run the workflow manually.'].join('\n');
  gh('issue', 'create', '--repo', repo, '--title', 'Atmos Files sync or release stopped', '--body', body);
}
function gate(head) {
  assert.ok(!paused(issues()), 'Stop issue is open');
  assert.equal(api('/git/ref/heads/' + branch).object.sha, sha(head), 'Target branch moved');
}
function stale() {
  if (api('/git/ref/heads/' + branch).object.sha === sha(env.GITHUB_SHA)) return false;
  console.log('A newer target superseded this run. The next run will use the new tip.');
  return true;
}
function fetchDesktop() {
  git('fetch', '--no-tags', upstream + '.git', 'refs/heads/desktop');
  return sha(git('rev-parse', 'FETCH_HEAD'));
}
function candidate(base, desktop) {
  const ancestor = git('merge-base', base, desktop);
  if (ancestor === desktop) return git('rev-parse', base + '^{tree}');
  const changes = git('diff', '--name-only', ancestor, desktop, '--',
    '.github/workflows', '.github/actions', 'linux/atmos-files-standalone/release',
    'linux/atmos-files-standalone/fork-keys.json', 'linux/atmos-files-standalone/trusted-keys.json',
    'linux/atmos-files-standalone/verify-release.cjs');
  assert.ok(!changes, 'Automation or trust files require review: ' + changes);
  return sha(git('merge-tree', '--write-tree', base, desktop));
}
function dependencies(before, after) {
  const a = before.packages, b = after.packages;
  assert.equal(b['node_modules/electron']?.version, a['node_modules/electron']?.version, 'Electron changed');
  for (const [k, pkg] of Object.entries(b)) {
    if (!k || pkg.dev) continue;
    assert.equal(a[k]?.version, pkg.version, 'Runtime dependency changed: ' + k);
    assert.equal(a[k]?.integrity, pkg.integrity, 'Runtime integrity changed: ' + k);
  }
}
function plan() {
  const history = issues();
  const stop = history.find(i => i.state === 'open');
  if (stop) {
    const message = `Sync and release paused: https://github.com/${repo}/issues/${stop.number}`;
    console.log('::warning::' + message);
    if (env.GITHUB_STEP_SUMMARY) fs.appendFileSync(env.GITHUB_STEP_SUMMARY, message + '\n');
    return;
  }
  if (stale()) return;
  // A queued skip, cancellation or successful no-op must never hide a
  // failed report. Query the latest occurrence of each failure directly.
  for (const status of ['failure', 'timed_out']) {
    const runs = api('/actions/workflows/atmos-files.yml/runs?branch=atmos-files&per_page=1&status=' + status);
    if (paused(history, runs.workflow_runs[0])) return;
  }
  const base = sha(env.GITHUB_SHA);
  gate(base);
  const desktop = fetchDesktop();
  // The first parent is the integration branch. The second parent of
  // each automated merge records the last accepted upstream snapshot.
  const parents = git('log', '-1', '--first-parent', '--merges', '--format=%P',
    '--grep=^Merge upstream desktop [0-9a-f]* into atmos-files$', base);
  const anchor = parents ? sha(parents.split(' ')[1]) : 'bc5c971589a9dac7f5f8fd7732e174fa6a6a0f21';
  git('merge-base', '--is-ancestor', anchor, desktop);
  const tree = candidate(base, desktop);
  const sync = git('merge-base', base, desktop) !== desktop;
  const next = currentRelease();
  git('merge-base', '--is-ancestor', next.commit, desktop);
  assert.equal(JSON.parse(git('show', next.commit + ':package.json')).version, next.version,
    'Signed upstream version differs from its source');
  const last = latest(env.RUNNER_TEMP);
  if (last) git('merge-base', '--is-ancestor', sha(last.upstream.commit), desktop);
  const input = publicationInput(next, last);
  const publish = Boolean(input);
  if (publish) {
    dependencies(...[next.commit, tree].map(ref => JSON.parse(git('show', ref + ':package-lock.json'))));
    output('digest', input.digest);
    output('format', input.format);
    console.log('Verified release input:', input.name);
  }
  console.log({ desktop, tree, sync, publish, version: next.version });
  for (const [key, value] of Object.entries({ desktop, tree, sync, publish,
    version: next.version, release: next.commit })) output(key, value);
}
function reproduce() {
  const desktop = fetchDesktop();
  // Work against the snapshot from the plan even if upstream advanced.
  git('merge-base', '--is-ancestor', sha(env.DESKTOP), desktop);
  const tree = candidate(sha(env.GITHUB_SHA), env.DESKTOP);
  assert.equal(tree, sha(env.SOURCE_TREE), 'Candidate differs from the plan');
}
function integrate() {
  if (stale()) return;
  reproduce();
  gate(env.GITHUB_SHA);
  let source = env.GITHUB_SHA;
  if (env.SYNC === 'true') {
    source = sha(git('commit-tree', env.SOURCE_TREE, '-p', source, '-p', env.DESKTOP,
      '-m', 'Merge upstream desktop ' + env.DESKTOP.slice(0, 12) + ' into atmos-files'));
    git('push', 'origin', source + ':refs/heads/' + branch);
  }
  output('source', source);
}

function sign(file, version, upstreamDigest, release, source, tree, key, format = 'appimage') {
  assert.ok(['appimage', 'arch'].includes(format));
  assert.match(upstreamDigest, /^[0-9a-f]{64}$/);
  const name = imageName(version);
  assert.equal(path.basename(file), name);
  assert.ok(fs.lstatSync(file).isFile());
  const digest = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  const body = {
    format: 1, name: 'Atmos Files', packages: [],
    upstream: { version, commit: sha(release), digest: upstreamDigest, format },
    core: {
      version: version + '+files.1', commit: sha(source), tree: sha(tree),
      installers: [{ platform: 'linux', arch: 'x64', file: name, sha256: digest, size: fs.statSync(file).size }],
    },
  };
  return {
    ...body, keyId: keyIdFor(crypto.createPublicKey(key)),
    signature: crypto.sign(null, Buffer.from(canonicalJson(body)), key).toString('base64'),
  };
}
function prepare() {
  gate(env.SOURCE_SHA);
  assert.equal(api('/git/commits/' + env.SOURCE_SHA).tree.sha, sha(env.SOURCE_TREE));
  const next = installer(currentRelease());
  assert.equal(next.format, env.UPSTREAM_FORMAT);
  assert.equal(next.version, env.UPSTREAM_VERSION);
  assert.equal(next.commit, env.RELEASE_COMMIT);
  assert.equal(next.digest, env.UPSTREAM_DIGEST);
  assert.ok(shouldPublish(next, latest(env.RUNNER_TEMP)));
}
function signPackage() {
  const key = crypto.createPrivateKey({
    key: Buffer.from(env.FILES_SIGNING_KEY, 'base64'), format: 'der', type: 'pkcs8',
  });
  delete env.FILES_SIGNING_KEY;
  const file = 'dist/' + imageName(env.UPSTREAM_VERSION);
  const index = sign(file, env.UPSTREAM_VERSION, env.UPSTREAM_DIGEST, env.RELEASE_COMMIT,
    env.SOURCE_SHA, env.SOURCE_TREE, key, env.UPSTREAM_FORMAT);
  assert.equal(index.core.installers[0].sha256, env.TESTED_DIGEST);
  fs.writeFileSync('dist/index.json', JSON.stringify(index, null, 2) + '\n', { flag: 'wx' });
  verified('dist/index.json', forkKeys);
}
function validateTag(actual, source) {
  if (actual) assert.equal(actual, sha(source), 'Existing release tag points at a different commit');
}
async function checkTag(tag, source, create) {
  const ref = 'refs/tags/' + tag;
  const remote = 'https://github.com/' + repo + '.git';
  const lookup = () => git('ls-remote', '--refs', remote, ref).split('\t')[0];
  const current = lookup();
  validateTag(current, source);
  if (create && !current) {
    gh('api', '--method', 'POST', 'repos/' + repo + '/git/refs', '-f', 'ref=' + ref, '-f', 'sha=' + source);
    await waitForRead(lookup, value => { validateTag(value, source); return value === source; });
  }
}
function missingAssets(draft, names, source) {
  assert.ok(draft?.draft && draft.author?.login === 'github-actions[bot]' && draft.target_commitish === source,
    'Inspect unexpected draft or tag ownership');
  assert.ok(draft.assets.every(a => names.includes(a.name) && a.state === 'uploaded'), 'Inspect unexpected draft assets');
  return names.filter(name => !draft.assets.some(a => a.name === name));
}
// Listing releases immediately after a write can return stale data.
// Bind every write to the ID returned by the initial POST or a reviewed
// existing draft. Only reads may be retried.
async function waitForRead(read, ready, sleep = ms => new Promise(resolve => setTimeout(resolve, ms))) {
  for (const delay of [0, 1000, 2000, 4000, 8000, 16000]) {
    if (delay) await sleep(delay);
    let result;
    try {
      result = read();
    } catch (error) {
      if (delay === 16000) throw error;
      continue;
    }
    if (ready(result)) return result;
  }
  throw Error('GitHub did not confirm the release state before timeout');
}
async function transferDraft({ tag, source, names, existing, create, upload, get, sleep }) {
  const draft = existing || create();
  const id = draft.id;
  assert.ok(Number.isSafeInteger(id) && id > 0);
  assert.equal(draft.tag_name, tag);
  for (const name of missingAssets(draft, names, source)) {
    const asset = await upload(id, name);
    assert.equal(asset.name, name);
    assert.equal(asset.state, 'uploaded');
  }
  return waitForRead(() => get(id), result => {
    assert.equal(result.id, id);
    assert.equal(result.tag_name, tag);
    return missingAssets(result, names, source).length === 0;
  }, sleep);
}
async function uploadAsset(id, name) {
  const file = path.join('dist', name);
  const response = await fetch('https://uploads.github.com/repos/' + repo + '/releases/' + id +
    '/assets?name=' + encodeURIComponent(name), {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(300000),
    headers: { Authorization: 'Bearer ' + env.GH_TOKEN, 'Content-Type': 'application/octet-stream' },
    body: fs.readFileSync(file),
  });
  if (response.status !== 201) throw Error('Uploading ' + name + ' failed with HTTP ' + response.status);
  return response.json();
}
async function publish() {
  gate(env.SOURCE_SHA);
  const version = env.UPSTREAM_VERSION;
  const name = imageName(version);
  const tag = 'files-v' + version;
  const source = sha(env.SOURCE_SHA);
  const notes = [
    'Standalone Atmos Files for Linux x86_64, built from the signed Atmos ' + version + ' runtime.',
    'Includes fork changes through [' + source.slice(0, 12) + '](https://github.com/' + repo + '/tree/' + source + ').',
    'The signed index is for the fork update channel. [Installation and verification](https://github.com/' +
      repo + '/blob/' + source + '/docs/ATMOS_FILES_RELEASE.md).',
  ].join('\n\n');
  await checkTag(tag, source, false);
  const draft = await transferDraft({
    tag, source, names: [name, 'index.json'],
    existing: api('/releases?per_page=100').find(r => r.tag_name === tag),
    create: () => JSON.parse(gh('api', '--method', 'POST', 'repos/' + repo + '/releases',
      '-f', 'tag_name=' + tag, '-f', 'target_commitish=' + source, '-F', 'draft=true',
      '-f', 'name=Atmos Files ' + version + '+files.1', '-f', 'body=' + notes)),
    upload: uploadAsset,
    get: id => api('/releases/' + id),
  });
  const check = fs.mkdtempSync(path.join(env.RUNNER_TEMP, 'check-'));
  for (const asset of draft.assets) {
    const fd = fs.openSync(path.join(check, asset.name), 'wx');
    try {
      execFileSync('gh', ['api', '-H', 'Accept: application/octet-stream',
        'repos/' + repo + '/releases/assets/' + asset.id], { stdio: ['ignore', fd, 'inherit'] });
    } finally {
      fs.closeSync(fd);
    }
  }
  const index = verified(path.join(check, 'index.json'), forkKeys);
  assert.deepEqual(index.doc, JSON.parse(fs.readFileSync('dist/index.json')));
  assert.equal(index.doc.core.commit, source);
  assert.equal(index.digest, env.TESTED_DIGEST);
  assert.equal(index.name, name);
  assert.equal(run('sha256sum', path.join(check, name)).split(' ')[0], index.digest);
  assert.equal(fs.statSync(path.join(check, name)).size, index.size);
  gate(source);
  await checkTag(tag, source, true);
  const published = JSON.parse(gh('api', '--method', 'PATCH', 'repos/' + repo + '/releases/' + draft.id,
    '-F', 'draft=false', '-f', 'make_latest=true', '-f', 'body=' + notes));
  assert.equal(published.id, draft.id);
  assert.equal(published.draft, false);
  assert.equal(published.tag_name, tag);
  await waitForRead(() => api('/releases/latest'), release => release.id === draft.id && release.tag_name === tag);
  console.log('Published ' + tag + ' from ' + source);
}

module.exports = { shouldPublish, publicationInput, dependencies, candidate, paused, sign, imageName, verified, validateTag, missingAssets, transferDraft };
if (require.main === module) {
  assert.equal(env.GITHUB_REPOSITORY, repo);
  assert.equal(env.GITHUB_REF, 'refs/heads/' + branch);
  const action = { plan, reproduce, integrate, prepare, signPackage, publish, report }[process.argv[2]];
  Promise.resolve().then(action).catch(error => { console.error(error.message); process.exitCode = 1; });
}
