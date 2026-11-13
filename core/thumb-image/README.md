**English** | [日本語](README.ja.md)

# Thumb Image

Starts thumbnail making. It hands the items that still need thumbnails to the app, which makes them in the background, several at a time.

## What it does

- When the app starts, adds items whose thumbnails are not made yet, or are out of date, to the thumbnail queue
- After a library scan finishes, adds the newly found items to the queue

## How to use

Nothing to do. Thumbnails appear in the grid as they are made. You can see how the queue is doing in the queue monitor.

## Good to know

- This extension only adds items to the queue. The thumbnails themselves are made by the app.
- This is a core extension bundled with the app. It can be disabled but not uninstalled. Disabling it stops thumbnails waiting to be made from being queued at startup and after a scan, so new items may be left without previews in the grid.

## Source

Start with `manifest.json` and `main.js`.
