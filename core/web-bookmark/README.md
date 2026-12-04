**English** | [日本語](README.ja.md)

# Web Bookmarks

The web bookmark extension. Add web pages and online videos to your library from their URL, next to your local files.

## What it does

- Adds a "Register Web Bookmark" button to the icon panel
- Fetches the page title and thumbnail from the URL and shows a preview before you register it
- For a direct link to an image, uses the image itself as the thumbnail
- Adds "Refresh Metadata" to the right-click menu of web bookmarks. It fetches the title and thumbnail again, and the site's adapter (if any) refreshes its own details, such as the view count

## How to use

1. Click "Register Web Bookmark" in the icon panel.
2. Paste a URL. After a moment, the title and thumbnail appear.
3. Press "Register" (or <kbd>Enter</kbd>). <kbd>Esc</kbd> closes the dialog.

## Good to know

- If the title cannot be fetched, you can still register the bookmark with just its URL.
- Support for particular sites, such as YouTube, is added by adapter extensions (for example YouTube Adapter). They are shown under this extension in the Extension list.
- This is a core extension bundled with the app. It can be disabled but not uninstalled. Disabling it removes the way to register web bookmarks.

## Source

Start with `manifest.json` and `plugins/main.js`.
