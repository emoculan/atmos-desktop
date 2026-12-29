#!/usr/bin/env node
'use strict';
/**
 * Verify the signed desktop-latest release index and print the Linux x64
 * AppImage entry the standalone updater may install:
 *
 *   node verify-release.cjs <index.json> [trusted-keys.json]
 *
 * Output (one field per line): version, file, sha256, size.
 * Exits non-zero with a reason on stderr when the index is not signed by a
 * trusted release key, its format is unsupported, or no safe Linux x64
 * AppImage entry is listed. The AppImage's own SHA-256 is checked by the
 * launcher after download; this verifies the index that carries it.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;
const APPIMAGE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.AppImage$/;
const MAX_INSTALLER_BYTES = 1024 * 1024 * 1024;

function fail(message) {
  console.error(`verify-release: ${message}`);
  process.exit(1);
}

function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

function validVersion(text) {
  if (typeof text !== 'string') return false;
  const match = text.trim().match(VERSION);
  if (!match) return false;
  const pre = match[4] ? match[4].split('.') : [];
  return !pre.some(part => part === '' || (/^\d+$/.test(part) && part.length > 1 && part.startsWith('0')));
}

function keyIdFor(publicKey) {
  return crypto.createHash('sha256').update(publicKey.export({ type: 'spki', format: 'der' })).digest('hex').slice(0, 16);
}

// A fork revision has its own ordering. SemVer ignores build metadata,
// while users migrating from the matching upstream runtime must get it.
function forkVersion(value) {
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:\+files\.([1-9]\d*))?$/.exec(value);
  if (!match) throw Error('unsupported release version');
  return match.slice(1).map(part => BigInt(part || 0));
}
function checkFork(index, current, file) {
  const next = forkVersion(index.core.version);
  const base = next.slice(0, 3).join('.');
  if (!next[3] || index.name !== 'Atmos Files' || index.upstream?.version !== base ||
      !/^[0-9a-f]{40}$/.test(index.core.commit) || !/^[0-9a-f]{40}$/.test(index.core.tree) ||
      !/^[0-9a-f]{40}$/.test(index.upstream.commit) || !/^[0-9a-f]{64}$/.test(index.upstream.digest) ||
      file !== 'Atmos-Files-' + base + '-linux-x64.AppImage') throw Error('unexpected fork package');
  if (current === 'none') return;
  const old = forkVersion(current);
  const first = next.findIndex((n, i) => n !== old[i]);
  if (first >= 0 && next[first] < old[first]) throw Error('refusing automatic downgrade');
}

function main() {
  const indexFile = process.argv[2];
  const keysFile = process.argv[3] || path.join(__dirname, 'trusted-keys.json');
  if (!indexFile) fail('usage: verify-release.cjs <index.json> [trusted-keys.json]');

  let index, keysDoc;
  try {
    index = JSON.parse(fs.readFileSync(indexFile, 'utf8'));
    keysDoc = JSON.parse(fs.readFileSync(keysFile, 'utf8'));
  } catch (error) {
    fail(`cannot read index or trusted keys: ${error.message}`);
  }
  verifyIndex(index, keysDoc);
  if (process.argv[4] === '--upstream-index') {
    if (index.name !== 'Atmos' || !/^[a-f0-9]{40}$/.test(index.core.commit)) fail('unexpected upstream index');
    console.log(index.core.version);
    return;
  }
  const installer = appImage(index.core);
  if (!installer) fail('index.json lists no safe Linux x64 AppImage');
  if (process.argv[4] === '--fork-current') {
    checkFork(index, process.argv[5], installer.file);
  }
  console.log(index.core.version.trim());
  console.log(installer.file);
  console.log(installer.sha256);
  console.log(String(installer.size));
}

function verifyIndex(index, keysDoc) {
  if (!index || typeof index !== 'object' || index.format !== 1 || !Array.isArray(index.packages)) {
    throw Error('index.json has an unsupported format');
  }
  if (typeof index.keyId !== 'string' || typeof index.signature !== 'string') {
    throw Error('index.json is not signed');
  }
  const trusted = Array.isArray(keysDoc?.keys) ? keysDoc.keys.find(key => key && key.id === index.keyId) : null;
  if (!trusted || trusted.revoked === true || trusted.release !== true || trusted.algorithm !== 'ed25519' || typeof trusted.publicKey !== 'string') {
    throw Error('index.json is not signed with a trusted release key');
  }

  let publicKey;
  try {
    publicKey = crypto.createPublicKey({ key: Buffer.from(trusted.publicKey, 'base64'), format: 'der', type: 'spki' });
  } catch (error) {
    throw Error(`trusted key cannot be read: ${error.message}`);
  }
  if (keyIdFor(publicKey) !== trusted.id) throw Error('trusted key id does not match its public key');

  const { keyId: _keyId, signature, ...body } = index;
  let verified = false;
  try {
    verified = crypto.verify(null, Buffer.from(canonicalJson(body)), publicKey, Buffer.from(signature, 'base64'));
  } catch {
    verified = false;
  }
  if (!verified) throw Error('index signature does not match');

  const core = index.core;
  if (!core || typeof core !== 'object' || !validVersion(core.version)) throw Error('index has no valid core version');
  return publicKey;
}

function appImage(core) {
  const installers = Array.isArray(core.installers) ? core.installers.slice(0, 8) : [];
  return installers.find(item => {
    if (!item || typeof item !== 'object') return false;
    if (item.platform !== 'linux' || item.arch !== 'x64') return false;
    if (typeof item.file !== 'string' || !APPIMAGE_NAME.test(item.file) || item.file.includes('..')) return false;
    if (!Number.isInteger(item.size) || item.size <= 0 || item.size > MAX_INSTALLER_BYTES) return false;
    return typeof item.sha256 === 'string' && /^[0-9a-f]{64}$/.test(item.sha256);
  });
}

module.exports = { canonicalJson, keyIdFor, checkFork, verifyIndex, appImage };
if (require.main === module) {
  try { main(); } catch (error) { fail(error.message); }
}
