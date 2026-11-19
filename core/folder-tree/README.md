**English** | [日本語](README.ja.md)

# Folder Tree

Shows the folders of each source as a tree in the left panel. Click a folder to show only the items in it.

## What it does

- Adds a "Folders" button to the icon panel
- Shows each source and the folders under it as a tree you can open and close
- Filters the list to a source, or to a folder (including its subfolders), when you click it
- Offers sources and folders as suggestions in the search bar
- Updates the tree when you add or remove a source, or when files are added while the app is watching, keeping open folders open

## How to use

| Action | What happens |
|---|---|
| Click "Folders" in the icon panel | Opens the folder tree in the left panel |
| Click a source or folder | Filters to it (does not open or close it). Clicking the one you are filtering to again keeps the filter |
| Click the ▶ next to it | Opens or closes its subfolders (does not change the filter) |
| Click "Show All" | Clears the filter and shows everything |
| Right-click a source or folder → "Rescan this source" / "Rescan this folder" | Checks that source or folder again (adds new files, marks missing ones, updates changed ones). For a folder, everything is checked even when the NAS mtime trust mode is on |
| Type `source:` or `folder:` in the search bar | Shows sources or folders to pick from |

## Good to know

- While the folder list is loading, "Loading the folder list…" appears below the tree. In a large library, this can take a while right after startup (while the library check runs).
- Sources are listed in the same order as Settings → Sources. Drag a row there to reorder them, and the tree follows right away.
- A folder that only contains subfolders (no files of its own) still appears in the tree. Clicking it shows everything in its subfolders.
- This is a core extension bundled with the app. It can be disabled but not uninstalled. Disabling it removes the folder tree from the left panel.

## Source

Start with `manifest.json` and `plugins/main.js`.
