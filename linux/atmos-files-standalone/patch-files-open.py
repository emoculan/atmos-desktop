#!/usr/bin/env python3
"""Let AppImage files be opened by their registered handler (e.g. CachyOS Package Installer) instead of being treated as unrunnable programs."""
import sys
from pathlib import Path

p = Path(sys.argv[1])
text = p.read_text(encoding="utf-8")

program_line = "  'application/vnd.appimage', 'application/x-iso9660-appimage', 'application/x-appimage',\n"
if program_line in text:
    text = text.replace(program_line, "", 1)

old_openable = """function openable(type, stat, hierarchy = NO_HIERARCHY) {
  if (!stat || !stat.isFile()) return { open: false, why: 'not-a-file' };
  if (!type) return { open: false, why: 'unknown' };
  const why = neverOpened(type, hierarchy);"""
new_openable = """function openable(type, stat, hierarchy = NO_HIERARCHY) {
  if (!stat || !stat.isFile()) return { open: false, why: 'not-a-file' };
  if (!type) return { open: false, why: 'unknown' };
  // AppImages are packages opened by an installer (CachyOS Package Installer), not scripts run directly here.
  if (type === 'application/vnd.appimage' || type === 'application/x-iso9660-appimage' || type === 'application/x-appimage') return { open: true };
  const why = neverOpened(type, hierarchy);"""

# A source build of the fork already has the installer exception. Keep the
# full opener preconditions and the exact MIME set in this compatibility check.
fork_types = "const APPIMAGE_TYPES = new Set(['application/vnd.appimage', 'application/x-iso9660-appimage', 'application/x-appimage']);"
fork_openable = old_openable.replace("  const why = neverOpened(type, hierarchy);", """  // AppImages are packages: a registered installer may open them, but Files never runs them itself.
  if (APPIMAGE_TYPES.has(type)) return { open: true };
  const why = neverOpened(type, hierarchy);""")
if fork_types in text and fork_openable in text:
    print("AppImage installer handling already present")
    sys.exit(0)

if new_openable not in text:
    if old_openable not in text:
        raise SystemExit("files-open.cjs: openable block not matched")
    text = text.replace(old_openable, new_openable, 1)

p.write_text(text, encoding="utf-8")
print("Patched files-open.cjs")
