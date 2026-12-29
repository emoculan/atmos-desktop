# Atmos Files

Files is part of Atmos Core. Your files stay in ordinary folders: Files is a
view of them, so every other program keeps working.

## What it promises

- Nothing is uploaded. The search index stays on your computer, and is off
  until you turn on "Index my files" on your drive's page.
- Extensions can't use any of this. One that declares `"folders"` reads only
  the folders you pick for it.
- Deleting goes to the Trash. Only what's in the Trash can be deleted for good,
  and it asks first.
- Nothing is overwritten without asking, and Ctrl+Z undoes a rename, move, copy
  or delete.
- Opening a program or a script never runs it. AppImage packages are the
  exception only in that a registered package installer (for example CachyOS
  Package Installer) is offered to open them; Files never executes the
  AppImage itself.

## Folder sizes

Files measures visible folders in the background and gives priority to your
selection. The Size column, preview and status bar use the same totals. These
are logical file sizes. For a large folder with no saved estimate, the Size
column can show one lower bound (≥) while counting continues. Selection
totals wait for the measurement. If Files cannot read everything or reaches
a safety limit, the final result remains marked as incomplete.

On recognized local Linux filesystems, background scans continue past
20,000 entries. On x64 Linux builds with a C compiler and Linux headers,
the package includes a small scanner that reads metadata and skips symlink
targets. Files can run four local scans when the system has spare capacity,
two under load and one during transfers or heavy CPU or disk contention.
Systems with fewer than eight available CPUs use at most two scans. A
single available CPU limits scanning to one. Missing Linux pressure data
also limits parallelism to two. The worker checks load every 125 ms during
scans, pauses excess work and waits for 500 ms of stable readings before
raising the limit. Each helper has a 12-second CPU budget and a 30-second
watchdog that excludes queue and pause time. If the helper or `openat2`
is unavailable, Files uses the local JavaScript worker. Network, FUSE and
unknown filesystems keep the shared 20,000-entry and two-second limits.
Files keeps up to 128 requested totals separate from intermediate results.
Reopening a folder can reuse its measured rows for up to 15 seconds. The
original expiry still applies after navigation. Writes that Files detects
invalidate the affected totals.

You can leave the search index off. On Linux, Files can reuse up to 512
recent totals from a private cache in `$XDG_CACHE_HOME/atmos/folder-sizes-v1.json`
(`~/.cache/atmos` by default). It stores hashed keys, byte counts and timestamps.
Files uses these values for up to a day, marks them with ≈ and checks them
again in the background. Removing the cache while Files is closed is safe.

## Where the code is

| Path | What |
|---|---|
| `core/system/files/` | The window: the list, the sidebar, the preview, the text and code views |
| `core/system/files/i18n.js` | Interface strings: detects the desktop language; Turkish catalog, English fallback |
| `core/system/files/host/` | The main process: everything that touches the disk |
| `host/files-paths.cjs` | Where Files may read and write. Every path goes through it |
| `host/files-host.cjs` | Listing, making, renaming, reading and saving |
| `host/files-folder-info.cjs`, `files-folder-workers.cjs`, `files-size-hints.cjs` | Folder measurements, local worker threads and recent totals |
| `host/files-folder-native.cjs`, `host/files-folder-load.cjs`, `linux/native/files-folder-scan.c`, `scripts/build/files-folder-scan.cjs` | Linux scan scheduling, load monitoring, metadata traversal and optional build step |
| `host/files-transfer.cjs`, `files-trash.cjs`, `files-journal.cjs` | Copy and move, the Trash, undo |
| `host/files-sandbox.cjs` | The sandbox for thumbnails, song tags and converting |
| `host/files-index*.cjs` | The index, in a process of its own |
| `host/files-removable.cjs` | Mounting and ejecting drives |
| `linux/portal/atmos-portal` | Files as the file picker of other apps |

Tests are beside the code. The end-to-end ones are `scripts/e2e/files*.cjs`.

## Security

- The window never touches the disk. It asks the main process, which checks
  every path again: `/proc`, `/sys`, `/dev` and Atmos's own folders are refused.
- What reads inside a media file (ffmpeg, ffprobe) runs in bubblewrap with no
  network and no home folder, given that one file.
- The index reads names, sizes and dates, never contents. What it answers is
  checked again before anything is shown or opened.

## Language

Atmos Files follows the desktop language Chromium reports through
`navigator.languages` / `navigator.language`. Turkish locales (`tr`, `tr_TR`,
`tr-TR`) get the Turkish interface; every other locale gets English. The
catalogs live in `core/system/files/i18n.js`: a missing key falls back to its
English source text, so adding a new string never breaks another language.
The `ATMOS_FILES_LANG=tr` / `en` override is there for testing and screenshots.

## Keys

| Keys | What |
|---|---|
| Alt+Left or Backspace, Alt+Right, Alt+Up, Alt+Home | Back, forward, up, home |
| Ctrl+L | The bar, with the path in it: type a path (from / or ~), or anything else to search |
| Ctrl+L, then / and Enter | A terminal in this folder: Atmos's, or the computer's own outside Atmos |
| Ctrl+F | The bar, empty: search. Esc goes back to the folder |
| Enter, Shift+Enter | Open, or a folder in a new tab |
| Space | Quick look |
| Alt+P | The preview panel |
| Alt+Enter | Properties |
| F2, Delete | Rename, move to the Trash |
| Ctrl+C, Ctrl+X, Ctrl+V | Copy, cut, paste, with other apps too |
| Ctrl+Shift+C | Copy the path |
| Ctrl+Z | Undo |
| Ctrl+Shift+N | New folder |
| Ctrl+D | Add the folder to the sidebar |
| Ctrl+H | Hidden files |
| Ctrl+T, Ctrl+W, Ctrl+Tab | New tab, close it, the next one |

## Terminal and opening files

Right-clicking the empty area of a folder offers **Open Terminal here**, as
typing `/` in the bar does: Atmos's Terminal in that folder, or outside Atmos
the computer's own.

Only local files can be opened. Files sends documents to the registered
app with `gio open`. Programs and scripts are never run.

## Images and videos

Double-clicking (or pressing Enter on) an image hands it to the desktop's
default image application, such as Gwenview on KDE Plasma. With no default
or with Atmos Viewer as the default, the built-in viewer opens it. Videos
keep opening in Atmos Viewer. Space quick look,
the preview panel and **Open with… → Atmos Viewer** still use the built-in
viewer for images.

## AppImage packages

`application/vnd.appimage`, `application/x-iso9660-appimage` and
`application/x-appimage` are treated as packages rather than directly runnable
programs. **Open with…** lists the apps `gio` has registered for them (CachyOS
Package Installer, for instance), and double-clicking hands the file to the
registered handler. Without a registered handler Files reports that no app
is available. It never sets the executable bit or runs the AppImage itself.
Other programs, launchers and scripts stay refused.

## Drives and BitLocker

Unmounted drives appear dimmed in the sidebar and mount through `udisks2`
when chosen. A locked BitLocker volume is marked **BitLocker** and asks for
its password or recovery key before unlocking. The key is written to a private
(0600) temporary file for `udisksctl unlock --key-file`, never passed as an
argument, and removed once the command finishes. Unlocking and mounting the
cleartext device may let polkit ask an administrator for internal disks; a
wrong key shows that the password was not accepted, and declining
authorization explains what to run in a Terminal instead. An already unlocked
cleartext device appears as its own mountable entry, and BitLocker volumes
are never mounted automatically when plugged in.

## Limits

- Search finds names, not what's inside files.
- A folder lists at most 200,000 entries.
- PDFs and SVGs have no thumbnails.
- Thumbnails need an x86_64 computer; elsewhere files show their icon.
