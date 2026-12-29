'use strict';
// Build beside the packaged worker. No compiler or Node headers are needed
// on the machine running Files. A source checkout still works without it.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

function buildFolderScan(appDir, { optional = false } = {}) {
  const source = path.resolve(__dirname, '../../linux/native/files-folder-scan.c');
  const dir = path.resolve(appDir, 'core/system/files/host');
  if (!fs.existsSync(path.join(dir, 'files-folder-workers.cjs'))) throw new Error('Missing Files worker');
  const out = path.join(dir, 'atmos-folder-scan');
  const work = fs.mkdtempSync(path.join(dir, '.scan-build-'));
  try {
    const tmp = path.join(work, 'scan');
    const result = spawnSync('cc', [
      '-std=gnu17', '-O2', '-Wall', '-Wextra', '-D_FORTIFY_SOURCE=2',
      '-fstack-protector-strong', '-fPIE', '-pie', '-Wl,-z,relro,-z,now', source, '-o', tmp,
    ], { stdio: 'inherit' });
    if (result.error || result.status !== 0) {
      if (!optional) throw result.error || new Error('Failed to compile the Files folder scanner');
      console.warn('  • native folder scanner unavailable, keeping the JavaScript walker');
      return false;
    }
    fs.chmodSync(tmp, 0o755);
    fs.renameSync(tmp, out);
    return true;
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

module.exports = { buildFolderScan };
if (require.main === module) {
  if (process.argv.length !== 3) throw new Error('Usage: node scripts/build/files-folder-scan.cjs <resources/app>');
  buildFolderScan(process.argv[2]);
}
