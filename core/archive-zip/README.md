**English** | [日本語](README.ja.md)

# ZIP/CBZ Archive Handler

The ZIP/CBZ archive handler. It lets you browse the images and videos inside ZIP and CBZ archives as separate items in your library, without unpacking the archive on disk.

![Archives expanded in the grid, with archive items marked by a box icon](docs/screenshot.webp)

## What it does

- Virtually expands ZIP and CBZ archives: the images and videos inside are registered as individual items (the archive file itself is not changed or unpacked)
- Reads the images inside an archive for its cover thumbnail and for the thumbnails of the expanded items
- Lets the viewer open an archive directly, even if it has not been expanded
- Keeps expanded contents in sync when an archive changes: new entries are added, removed entries are marked as missing, and changed entries get new thumbnails
- Expands archives automatically when they are imported into a source that has "Auto-expand archives" turned on

## How to use

1. Right-click an archive and choose "Virtual Expand...".
2. In the dialog, check the files you want to add ("Select all" / "Deselect all" are available).
3. Press "Expand (N)".

To expand every archive in a source automatically, turn on "Auto-expand archives" for that source under Settings → Sources. It is off for new sources.

## Good to know

- Inside an archive, these files are added: images (jpg, jpeg, png, gif, webp, bmp, tiff, avif) and videos (mp4, mov, avi, mkv, webm). Other files and macOS metadata (`__MACOSX/`, `.DS_Store`) are skipped. If no image is found by extension (for example, files zipped while they still had a download-in-progress name such as `01.jpg.fdmdownload`), the first bytes of each file are checked and images are added.
- Names inside an archive without the UTF-8 flag are read as Shift_JIS (zips made on Japanese Windows). Names that are not valid Shift_JIS either are read as CP437, the zip default.
- Zips whose central directory has broken extra fields, which cannot be opened normally, are opened without reading the extra fields.
- Password-protected archives can't be read (entering a password is not supported). They are not treated as errors: the list shows "Password protected", and you can find them with `thumb:encrypted` in search.
- RAR/CBR and 7Z/CB7 archives are handled by separate extensions (archive-rar, archive-7z). The automatic expansion and syncing described above are run by this extension for those formats too.
- This is a core extension bundled with the app. It can be disabled but not uninstalled. Disabling it stops expanding ZIP/CBZ archives and showing their contents.

## Source

The archive reading is done by a small native program, and the right-click menu and automatic expansion by JavaScript. Start with `manifest.json`, `plugins/main.js`, and `native/src/main.rs`.
