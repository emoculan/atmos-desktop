#!/usr/bin/env bash
# Run on a read-only-token worker. Never load a signing key in this job.
set -euo pipefail
src=$(cd "$(dirname "$0")/.." && pwd)
out=$(realpath "${1:?output directory required}")
base=https://github.com/samsaraserenade/atmos-desktop/releases/download
tmp=$(mktemp -d)
trap 'rm -r -- "$tmp"' EXIT

# A moving desktop-latest cannot switch the input between planning and packing.
node "$src/release/upstream.cjs" > "$tmp/verified"
mapfile -t meta < "$tmp/verified"
case ${meta[0]} in
  appimage) input=base.AppImage ;;
  arch) input=base.pkg.tar.zst ;;
  *) exit 1 ;;
esac
if [[ -n ${FILES_LOCAL_INPUT:-} ]]; then
  cp "$FILES_LOCAL_INPUT/$input" "$tmp/$input"
else
  curl --proto '=https' -fsSL --max-time 600 --retry 2 --max-filesize 1073741824 \
    "$base/v$UPSTREAM_VERSION/${meta[1]}" -o "$tmp/$input"
fi
printf '%s  %s\n' "$UPSTREAM_DIGEST" "$tmp/$input" | sha256sum -c -
root="$tmp/squashfs-root"
if [[ ${meta[0]} == appimage ]]; then
  [[ $(stat -c %s "$tmp/$input") == "${meta[2]}" ]]
  chmod +x "$tmp/$input"
  offset=$("$tmp/$input" --appimage-offset)
  [[ $offset =~ ^[1-9][0-9]+$ && $offset -lt ${meta[2]} ]]
  (cd "$tmp" && ./base.AppImage --appimage-extract > /dev/null)
  head -c "$offset" "$tmp/$input" > "$tmp/runtime"
else
  # Extract just the bundled Electron tree. Never install the system package.
  bsdtar -xf "$tmp/$input" --no-same-owner -C "$tmp" usr/lib/atmos/app
  mv "$tmp/usr/lib/atmos/app" "$root"
  [[ -x "$root/atmos" && $(realpath "$root/atmos") == "$root/atmos" ]]
  mkdir -p "$root/usr/share/icons/hicolor/512x512/apps"
  ln -s atmos "$root/AppRun"
  ln -s usr/share/icons/hicolor/512x512/apps/atmos.png "$root/atmos.png"
  ln -s atmos.png "$root/.DirIcon"
  cat > "$root/atmos-files.desktop" <<'DESKTOP'
[Desktop Entry]
Type=Application
Name=Atmos Files
Exec=AppRun %U
Icon=atmos
Categories=System;FileManager;
DESKTOP
  if [[ -n ${FILES_LOCAL_INPUT:-} ]]; then
    cp "$FILES_LOCAL_INPUT/runtime-x86_64" "$tmp/runtime"
  else
    curl --proto '=https' -fsSL --retry 2 --max-time 60 --max-filesize 2097152 \
      https://github.com/AppImage/type2-runtime/releases/download/20251108/runtime-x86_64 -o "$tmp/runtime"
  fi
  printf '2fca8b443c92510f1483a883f60061ad09b46b978b2631c807cd873a47ec260d  %s\n' "$tmp/runtime" | sha256sum -c -
fi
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
# Combine the verified runtime prefix with a fresh SquashFS payload.
image="$out/Atmos-Files-$UPSTREAM_VERSION-linux-x64.AppImage"
cp "$tmp/runtime" "$image"
mksquashfs "$root" "$tmp/files.squashfs" -noappend -no-progress -processors 2 -all-root -comp gzip \
  -no-xattrs -all-time 1609459200 -mkfs-time 1609459200
cat "$tmp/files.squashfs" >> "$image"
chmod +x "$image"
mkdir "$tmp/check"
(cd "$tmp/check" && "$image" --appimage-extract > /dev/null)
diff -qr --no-dereference "$app/core" "$tmp/check/squashfs-root/resources/app/core"
sha256sum "$image"
