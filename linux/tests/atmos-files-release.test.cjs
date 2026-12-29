'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');
const { shouldPublish, dependencies, paused, sign, imageName, verified } = require('../atmos-files-standalone/release/pipeline.cjs');
const { checkFork, keyIdFor, canonicalJson } = require('../atmos-files-standalone/verify-release.cjs');

const next = { version: '2.0.26', digest: 'a'.repeat(64), commit: 'b'.repeat(40) };
const current = { upstream: next, core: { version: '2.0.26+files.1' } };
const dir = t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'files-release-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
};
test('the first release and only newer upstream versions need a build', () => {
  assert.ok(shouldPublish(next, null));
  assert.equal(shouldPublish(next, current), false);
  assert.ok(shouldPublish({ ...next, version: '2.0.100' }, current));
  assert.throws(() => shouldPublish({ ...next, version: '2.0.9' }, current), /backwards/);
  assert.throws(() => shouldPublish({ ...next, digest: 'c'.repeat(64) }, current), /replaced/);
  assert.throws(() => shouldPublish({ ...next, commit: 'c'.repeat(40) }, current), /commit/);
  assert.throws(() => imageName('../2.0.26'));
  assert.throws(() => shouldPublish({ ...next, version: '2.0.27-rc.1' }, current));
  assert.equal(shouldPublish({ version: next.version, commit: next.commit }, current), false);
  assert.equal(shouldPublish({ ...next, format: 'arch', digest: 'd'.repeat(64) }, current), false);
});

test('a signed stable core identifies the release without any installer records', () => {
  const { readRelease } = require('../atmos-files-standalone/release/upstream.cjs');
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const key = { id: keyIdFor(publicKey), algorithm: 'ed25519', release: true,
    publicKey: publicKey.export({ format: 'der', type: 'spki' }).toString('base64') };
  const keys = { keys: [key] };
  const index = core => {
    const body = { format: 1, name: 'Atmos', packages: [], core };
    return { ...body, keyId: key.id, signature: crypto.sign(null, Buffer.from(canonicalJson(body)), privateKey).toString('base64') };
  };
  const core = { version: '2.0.27', commit: next.commit };
  const release = readRelease(index(core), keys);
  assert.equal(release.version, '2.0.27');
  assert.equal(shouldPublish(release, current), true);
  assert.throws(() => readRelease({ ...index(core), core: { ...core, version: '3.0.0' } }, keys), /signature/);
  assert.throws(() => readRelease(index(core), { keys: [{ ...key, revoked: true }] }), /trusted/);
  assert.throws(() => readRelease(index({ ...core, version: '2.0.27-beta' }), keys));
  assert.throws(() => readRelease(index({ ...core, commit: 'HEAD' }), keys));
  const image = { file: 'Atmos-2.0.27.AppImage', platform: 'linux', arch: 'x64', size: 123, sha256: next.digest };
  assert.equal(readRelease(index({ ...core, installers: [image] }), keys).digest, next.digest);
});

test('Arch input requires a signed versioned x86_64 checksum; aliases cannot override it', () => {
  const { archInput } = require('../atmos-files-standalone/release/upstream.cjs');
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const name = 'atmos-desktop-2.0.27-1-x86_64.pkg.tar.zst';
  const alias = 'atmos-desktop-x86_64.pkg.tar.zst';
  const sums = Buffer.from(`${next.digest}  ${name}\n${next.digest}  ${alias}\n`);
  const signed = bytes => crypto.sign(null, bytes, privateKey);
  const resolve = (bytes, sig = signed(bytes)) => archInput('2.0.27', publicKey, bytes, sig);
  assert.deepEqual(resolve(sums), { format: 'arch', name, digest: next.digest });
  assert.throws(() => resolve(sums, Buffer.alloc(64)), /signature/);
  for (const bad of [sums.toString().replace('2.0.27', '2.0.270'), sums.toString().replace('x86_64', 'aarch64'),
    `${next.digest}  ${alias}\n`, `${sums}${next.digest}  ${name}\n`,
    `${next.digest}  ${name}\n${'f'.repeat(64)}  ${alias}\n`]) {
    assert.throws(() => resolve(Buffer.from(bad)));
  }
});
test('published Arch bytes are checked even on a no-op and a new format cannot cause a rebuild', t => {
  const { publicationInput } = require('../atmos-files-standalone/release/pipeline.cjs');
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const root = dir(t);
  const release = { version: next.version, commit: next.commit, publicKey };
  const last = { ...current, upstream: { ...next, format: 'arch' } };
  const sums = Buffer.from(`${next.digest}  atmos-desktop-2.0.26-1-x86_64.pkg.tar.zst\n`);
  fs.writeFileSync(path.join(root, 'SHA256SUMS'), sums);
  fs.writeFileSync(path.join(root, 'SHA256SUMS.sig'), crypto.sign(null, sums, privateKey));
  assert.equal(publicationInput(release, last, root), null);
  assert.equal(publicationInput({ ...release, format: 'appimage', digest: 'd'.repeat(64) }, last, root), null);
  assert.throws(() => publicationInput(release, { ...last, upstream: { ...last.upstream, digest: 'e'.repeat(64) } }, root), /replaced/);
});
test('open stop issues and unreported failures block, closing acknowledges a failure', () => {
  const failed = { id: 7, updated_at: '2026-12-01' };
  assert.equal(paused([]), false);
  assert.equal(paused([{ state: 'open' }], failed), true);
  assert.throws(() => paused([], failed), /Unacknowledged/);
  assert.equal(paused([{ state: 'closed', closed_at: '2026-12-02' }], failed), false);
});
test('the upstream runtime may carry extra packages but must satisfy the fork runtime', () => {
  const pkg = { version: '1', integrity: 'sha512-test' };
  const runtime = { packages: { 'node_modules/electron': { version: '44', dev: true }, a: pkg } };
  dependencies(runtime, { packages: { 'node_modules/electron': runtime.packages['node_modules/electron'] } });
  assert.throws(() => dependencies(runtime, { packages: { ...runtime.packages, b: pkg } }), /dependency/);
  assert.throws(() => dependencies(runtime, { packages: { ...runtime.packages, a: { ...pkg, integrity: 'other' } } }), /integrity/);
  assert.throws(() => dependencies(runtime, { packages: {} }), /Electron/);
});
test('signed fork index binds both commits, the tree, immutable filename and bytes', t => {
  const root = dir(t);
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const key = { id: keyIdFor(publicKey), algorithm: 'ed25519', release: true,
    publicKey: publicKey.export({ format: 'der', type: 'spki' }).toString('base64') };
  const keys = path.join(root, 'keys.json'), index = path.join(root, 'index.json');
  fs.writeFileSync(keys, JSON.stringify({ keys: [key] }));
  const name = imageName(next.version), file = path.join(root, name);
  fs.writeFileSync(file, 'candidate');
  const data = sign(file, next.version, next.digest, next.commit, 'c'.repeat(40), 'd'.repeat(40), privateKey);
  fs.writeFileSync(index, JSON.stringify(data));
  const info = verified(index, keys);
  assert.equal(info.digest, crypto.createHash('sha256').update('candidate').digest('hex'));
  assert.equal(info.size, 9);
  for (const from of ['none', '2.0.26', '2.0.25+files.8', '2.0.26+files.1']) checkFork(data, from, name);
  for (const from of ['2.0.27', '2.0.26+files.2']) assert.throws(() => checkFork(data, from, name), /downgrade/);
  assert.throws(() => checkFork(data, 'none', 'else.AppImage'), /unexpected/);
  data.core.commit = 'f'.repeat(40);
  fs.writeFileSync(index, JSON.stringify(data));
  const result = spawnSync(process.execPath, [path.resolve(__dirname, '../atmos-files-standalone/verify-release.cjs'), index, keys]);
  assert.notEqual(result.status, 0);
  assert.match(result.stderr.toString(), /signature/);
});
test('merge candidates include both lines of development and reject conflicts or workflow edits', t => {
  const cwd = dir(t);
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'base');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.invalid');
  function commit(file, value) {
    fs.mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
    fs.writeFileSync(path.join(cwd, file), value);
    git('add', '--', file);
    git('commit', '-qm', 'fixture');
    return git('rev-parse', 'HEAD');
  }
  const start = commit('shared', 'start');
  git('switch', '-qc', 'fork');
  const fork = commit('shared', 'local');
  git('switch', '-q', 'base');
  const upstream = commit('new', 'upstream');
  const pipeline = require.resolve('../atmos-files-standalone/release/pipeline.cjs');
  function candidate(head) {
    const code = 'console.log(require(process.argv[1]).candidate(process.argv[2],process.argv[3]))';
    return spawnSync(process.execPath, ['-e', code, pipeline, fork, head], { cwd, encoding: 'utf8' });
  }
  assert.equal(candidate(start).stdout.trim(), git('rev-parse', fork + '^{tree}'));
  const result = candidate(upstream);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(git('show', result.stdout.trim() + ':shared'), 'local');
  assert.equal(git('show', result.stdout.trim() + ':new'), 'upstream');
  assert.notEqual(candidate(commit('shared', 'remote')).status, 0);
  assert.match(candidate(commit('.github/workflows/other.yml', 'test')).stderr, /require review/);
  assert.equal(git('rev-parse', 'fork'), fork);
});

test('never retarget an existing tag and resume only matching bot drafts', () => {
  const { validateTag, missingAssets } = require('../atmos-files-standalone/release/pipeline.cjs');
  const target = 'a'.repeat(40);
  validateTag('', target);
  validateTag(target, target);
  assert.throws(() => validateTag('b'.repeat(40), target), /different commit/);
  const draft = { draft: true, target_commitish: target, author: { login: 'github-actions[bot]' },
    assets: [{ name: 'index.json', state: 'uploaded' }] };
  const names = ['index.json', 'image'];
  assert.deepEqual(missingAssets(draft, names, target), ['image']);
  assert.throws(() => missingAssets(draft, names, 'b'.repeat(40)), /ownership/);
  assert.throws(() => missingAssets({ ...draft, draft: false }, names, target), /ownership/);
  assert.throws(() => missingAssets(draft, ['image'], target), /assets/);
});

test('use the create response ID through stale reads without repeating writes', async () => {
  const { transferDraft } = require('../atmos-files-standalone/release/pipeline.cjs');
  const source = 'e'.repeat(40);
  const tag = 'files-v2.0.26';
  const draft = { id: 123, draft: true, tag_name: tag, target_commitish: source,
    author: { login: 'github-actions[bot]' }, assets: [] };
  let creates = 0, reads = 0;
  const uploads = [];
  const names = ['image', 'index.json'];
  const result = await transferDraft({
    tag, source, names, sleep: async () => {},
    create() { creates++; return draft; },
    upload(id, name) {
      assert.equal(id, draft.id);
      const asset = { name, state: 'uploaded' };
      uploads.push(asset);
      return asset;
    },
    get(id) {
      assert.equal(id, draft.id);
      if (++reads === 1) throw Error('transient read failure');
      if (reads === 2) return draft;
      return { ...draft, assets: uploads };
    },
  });
  assert.equal(creates, 1);
  assert.equal(reads, 3);
  assert.deepEqual(result.assets.map(a => a.name), names);
});
test('resume a partial bot draft only by ID, rejecting replacement and stale reads', async () => {
  const { transferDraft } = require('../atmos-files-standalone/release/pipeline.cjs');
  const names = ['image', 'index.json'];
  const source = 'e'.repeat(40);
  const tag = 'files-v2.0.26';
  const assets = names.map(name => ({ name, state: 'uploaded' }));
  const existing = { id: 123, draft: true, tag_name: tag, target_commitish: source,
    author: { login: 'github-actions[bot]' }, assets: [assets[0]] };
  const ops = { tag, source, names, existing, sleep: async () => {},
    create: () => assert.fail('recreated draft'),
    upload(id, name) { assert.equal(id, 123); assert.equal(name, 'index.json'); return assets[1]; },
    get: () => ({ ...existing, assets }),
  };
  assert.equal((await transferDraft(ops)).id, 123);
  await assert.rejects(transferDraft({ ...ops, get: () => ({ ...existing, id: 456 }) }), /456/);
  await assert.rejects(transferDraft({ ...ops, get: () => existing }), /timeout/);
  let attempts = 0;
  await assert.rejects(transferDraft({ ...ops, upload() { attempts++; throw Error('ambiguous upload'); } }), /ambiguous/);
  assert.equal(attempts, 1);
});
