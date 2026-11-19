**English** | [日本語](README.ja.md)

# Archive Shelf Classic

> The earlier version (0.2.10) of Archive Shelf. It lists only archives, flat, newest added first. The current version, which also shows folders and images and lets you move into folders, is Archive Shelf (skin-archive). They are separate skins, so you can install both (each keeps its own settings, favorites, and history).

A skin that lines up your archives (comics and other archive files) like books on a wooden bookshelf. Pick a book by its cover, keep favorites, and come back to what you read recently.

![Archive covers standing on wooden shelves](docs/screenshot.webp)

## What it does

- Shows only archives, as covers standing on shelves, newest added first
- Switches between three tabs at the top: All, Favorites, and History
- Narrows the list with the folder tree in the left panel and with its own search box
- Opens an archive in the viewer, where you can turn its pages

## Controls

| Input | What happens |
|---|---|
| Click a cover | Select it and pass it to the right panel (information and tags) |
| Double-click a cover | Open it in the viewer |
| ★ on a cover | Add to or remove from favorites |
| Right-click a cover | Show the app's context menu |
| Tabs at the top | Switch between All, Favorites, and History |
| Magnifier button | Open or close the search box (<kbd>Esc</kbd> also closes it) |
| ☰ button | Show or hide the icon rail |
| Click an empty part of a shelf | Clear the selection |

## Settings

Change these under Settings → Skin → Archive Shelf.

| Setting | What it controls | Default |
|---|---|---|
| Background image | `light_oak` / `antique_oak` / `mahogany` / `dark_walnut` | `light_oak` |
| Color theme | Light: `cream` / `sage` / `snow`, dark: `ember` / `gold` / `forest` | `cream` |
| Favorite ★ color | The color of the ★ on favorite covers | `#f5c518` |
| Columns | How many covers stand on one shelf (6–12) | 6 |
| Item spacing | The gap between covers (20–50) | 20 |
| 3D tilt | Tilts the top of each cover slightly back | On |
| Open the right panel (info and tags) when you click a cover | Opens the right panel every time you click a cover | Off |
| History items to keep | How many items the History tab shows (10–500) | 100 |

## Good to know

- Only the shelves you can see are loaded, so large collections stay fast.
- Favorites belong to this skin. They are separate from the app's star rating.
- History lists items in the order you last opened them, newest first. The app records an item when you open it in the viewer or in an external app.
- With "Open the right panel (info and tags) when you click a cover" off, the right panel still shows the selected archive when you open it with the button at the right edge.
- When the window is narrow, the gap between covers shrinks first so the number of columns stays the same.

## Source

The source is published as a reference for building skins. Start with `manifest.json`, `skin/layout.html`, and the files in `skin/setup/`.
