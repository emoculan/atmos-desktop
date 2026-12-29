'use strict';
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { verifyIndex, appImage } = require('../verify-release.cjs');

const stable = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const base = 'https://github.com/samsaraserenade/atmos-desktop/releases/download';

function readRelease(index, keys) {
  const publicKey = verifyIndex(index, keys);
  const { version, commit } = index.core;
  assert.equal(index.name, 'Atmos');
  assert.match(version, stable, 'Expected a stable upstream version');
  assert.match(commit, /^[0-9a-f]{40}$/, 'Invalid upstream release commit');
  const release = { version, commit, publicKey };
  const image = appImage(index.core);
  if (image) Object.assign(release, { format: 'appimage', name: image.file, digest: image.sha256, size: image.size });
  return release;
}

function archInput(version, publicKey, sums, signature) {
  assert.match(version, stable);
  assert.ok(crypto.verify(null, sums, publicKey, signature), 'Invalid upstream SHA256SUMS signature');
  const matches = [];
  const aliases = [];
  for (const line of sums.toString('utf8').split('\n')) {
    const entry = /^([a-f0-9]{64})  (atmos-desktop-(?:(\d+\.\d+\.\d+)-[1-9]\d*-)?x86_64\.pkg\.tar\.zst)$/.exec(line);
    if (!entry) continue;
    if (!entry[3]) aliases.push(entry[1]);
    else if (entry[3] === version) matches.push({ format: 'arch', name: entry[2], digest: entry[1] });
  }
  assert.equal(matches.length, 1, `Expected one signed x86_64 Arch package for ${version}`);
  assert.ok(aliases.every(digest => digest === matches[0].digest), 'Conflicting Arch package alias');
  return matches[0];
}

// Use the fixed version tag for checksums even when desktop-latest moves.
function metadata(tag, file, local) {
  if (local) return fs.readFileSync(path.join(local, file));
  return execFileSync('curl', ['--proto', '=https', '-fsSL', '--retry', '2', '--max-time', '45',
    '--max-filesize', '1048576', `${base}/${tag}/${file}`], { maxBuffer: 1048576 });
}
function currentRelease(local) {
  const keys = JSON.parse(fs.readFileSync(path.join(__dirname, '../trusted-keys.json')));
  return readRelease(JSON.parse(metadata('desktop-latest', 'index.json', local)), keys);
}
function archInstaller(release, local) {
  const tag = 'v' + release.version;
  return { ...release, ...archInput(release.version, release.publicKey,
    metadata(tag, 'SHA256SUMS', local), metadata(tag, 'SHA256SUMS.sig', local)) };
}
function installer(release, local) {
  return release.format === 'appimage' ? release : archInstaller(release, local);
}

module.exports = { stable, readRelease, archInput, currentRelease, installer, archInstaller };
if (require.main === module) {
  const local = process.env.FILES_LOCAL_INPUT;
  const input = installer(currentRelease(local), local);
  assert.equal(input.version, process.env.UPSTREAM_VERSION, 'Release version changed after planning');
  assert.equal(input.commit, process.env.RELEASE_COMMIT, 'Release commit changed after planning');
  assert.equal(input.digest, process.env.UPSTREAM_DIGEST, 'Release digest changed after planning');
  console.log([input.format, input.name, input.size || 0].join('\n'));
}
