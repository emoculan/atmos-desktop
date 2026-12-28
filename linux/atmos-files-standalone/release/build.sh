#!/usr/bin/env bash
# Run on a read-only-token worker. Never load a signing key in this job.
set -euo pipefail
src=$(cd "$(dirname "$0")/.." && pwd)
out=$(realpath "${1:?output directory required}")
base=https://github.com/samsaraserenade/atmos-desktop/releases/download/desktop-latest
tmp=$(mktemp -d)
trap 'rm -r -- "$tmp"' EXIT

# A moving desktop-latest cannot switch the input between planning and packing.
if [[ -n ${FILES_LOCAL_INPUT:-} ]]; then
  cp "$FILES_LOCAL_INPUT/index.json" "$tmp/index.json"
else
  curl --proto '=https' -fsSL --retry 2 "$base/index.json" -o "$tmp/index.json"
fi
node "$src/verify-release.cjs" "$tmp/index.json" "$src/trusted-keys.json" > "$tmp/verified"
mapfile -t meta < "$tmp/verified"
[[ ${meta[0]} == "$UPSTREAM_VERSION" && ${meta[2]} == "$UPSTREAM_DIGEST" ]]
if [[ -n ${FILES_LOCAL_INPUT:-} ]]; then
  cp "$FILES_LOCAL_INPUT/base.AppImage" "$tmp/base.AppImage"
else
  curl --proto '=https' -fsSL --max-time 600 --retry 2 --max-filesize "${meta[3]}" \
    "$base/${meta[1]}" -o "$tmp/base.AppImage"
fi
[[ $(stat -c %s "$tmp/base.AppImage") == "${meta[3]}" ]]
printf '%s  %s\n' "$UPSTREAM_DIGEST" "$tmp/base.AppImage" | sha256sum -c -
chmod +x "$tmp/base.AppImage"
offset=$("$tmp/base.AppImage" --appimage-offset)
[[ $offset =~ ^[1-9][0-9]+$ && $offset -lt ${meta[3]} ]]
(cd "$tmp" && ./base.AppImage --appimage-extract > /dev/null)
root="$tmp/squashfs-root"
app="$root/resources/app"
[[ -d "$app/core" && $(realpath "$app/core") == "$app/core" ]]
mv "$app/core" "$tmp/original-core"
git archive "${SOURCE_TREE:-HEAD}" core | tar -xf - --exclude='*.test.*' -C "$app"
# Use candidate sources as data. No checkout tests or fork JS execute
# on the worker that creates the artifact.
mkdir -p "$tmp/tools/scripts/build"
git archive "${SOURCE_TREE:-HEAD}" linux/native/files-folder-scan.c \
  linux/atmos-files-standalone/files-standalone.js linux/atmos-files-standalone/atmos-files-icon.png \
  LICENSE NOTICE EXTENSION-EXCEPTION.md | tar -xf - -C "$tmp/tools"
cp scripts/build/files-folder-scan.cjs "$tmp/tools/scripts/build/"
src="$tmp/tools/linux/atmos-files-standalone"
cp "$src/files-standalone.js" "$app/core/"
cp "$src/atmos-files-icon.png" "$app/core/assets/icon-linux.png"
cp "$src/atmos-files-icon.png" "$root/usr/share/icons/hicolor/512x512/apps/atmos.png"
node - "$app/package.json" <<'NODE'
const fs = require('node:fs');
const path = process.argv[2];
const pkg = JSON.parse(fs.readFileSync(path));
if (pkg.version !== process.env.UPSTREAM_VERSION) throw Error('Runtime version mismatch');
pkg.version = process.env.UPSTREAM_VERSION + '+files.1';
pkg.main = 'core/files-standalone.js';
pkg.desktopName = 'atmos-files.desktop';
fs.writeFileSync(path, JSON.stringify(pkg, null, 2) + '\n');
NODE
node "$tmp/tools/scripts/build/files-folder-scan.cjs" "$app"
cp "$tmp/tools/LICENSE" "$root/LICENSE.atmos"
cp "$tmp/tools/NOTICE" "$root/NOTICE.atmos"
cp "$tmp/tools/EXTENSION-EXCEPTION.md" "$root/"
# Use the verified upstream runtime prefix with a fresh SquashFS payload.
image="$out/Atmos-Files-$UPSTREAM_VERSION-linux-x64.AppImage"
head -c "$offset" "$tmp/base.AppImage" > "$image"
mksquashfs "$root" "$tmp/files.squashfs" -noappend -no-progress -processors 2 -all-root -comp gzip \
  -no-xattrs -all-time 1609459200 -mkfs-time 1609459200
cat "$tmp/files.squashfs" >> "$image"
chmod +x "$image"
mkdir "$tmp/check"
(cd "$tmp/check" && "$image" --appimage-extract > /dev/null)
diff -qr --no-dereference "$app/core" "$tmp/check/squashfs-root/resources/app/core"
sha256sum "$image"
