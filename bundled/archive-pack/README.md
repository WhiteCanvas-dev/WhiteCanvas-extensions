**English** | [日本語](README.ja.md)

# Archive Pack

A pack that installs the extensions for reading archives other than ZIP, all at once.

## What it installs

| Extension | Archives |
|---|---|
| RAR/CBR archive handler (`archive-rar`) | `.rar` `.cbr` |
| 7Z/CB7 archive handler (`archive-7z`) | `.7z` `.cb7` |

ZIP and CBZ are handled by the core extension built into WhiteCanvas, so they are not in this pack.

## How it works

- This pack is bundled with WhiteCanvas. Its contents are installed on the first launch, so RAR and 7Z archives can be read from the start.
- A pack is only a container; the extensions inside do the work. The extension list shows the pack and each extension inside. Each extension can be updated, disabled, or removed on its own.
- When you uninstall the pack, you can remove the extensions inside together.
- If an extension inside is already installed, it is updated only when the pack has a newer version. Otherwise it is left as it is.
- An extension you removed, or the pack if you uninstalled it, is not installed again by an update of WhiteCanvas. To put it back, install this pack (or that extension) from Browse in the Extension panel.

## Good to know

- The extensions inside include executables and run on Windows only.
- For what each extension does and its limits (password-protected archives, split archives, solid archives), see the README of each extension.
- The RAR handler includes the official freeware UnRAR, which has its own license. See the README of `archive-rar`.

## Source

`manifest.json` lists the bundled extensions in `bundles`. The `.wce` files themselves are copied in from each extension when the pack is built.
