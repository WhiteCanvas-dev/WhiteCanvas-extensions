**English** | [日本語](README.ja.md)

# Web Bookmark Pack

A pack that installs the adapters for web bookmarks, all at once. With these, a bookmarked page on each site gets its title, thumbnail, and details.

## What it installs

| Extension | Sites |
|---|---|
| YouTube Adapter (`youtube.adapter`) | youtube.com, youtu.be |
| Niconico Adapter (`niconico.adapter`) | nicovideo.jp, nico.ms |
| N Anime Adapter (`nanime.adapter`) | title pages on anime.nicovideo.jp |
| Vimeo Adapter (`vimeo.adapter`) | vimeo.com |
| Netflix Adapter (`netflix.adapter`) | netflix.com |
| Prime Video Adapter (`primevideo.adapter`) | primevideo.com, amazon.co.jp / amazon.com video pages |

Web bookmarks themselves (`web-bookmark`) are built into WhiteCanvas, so they are not in this pack.

## How it works

- A pack is only a container; the adapters inside do the work. The extension list shows the pack and each adapter inside. Each adapter can be updated, disabled, or removed on its own.
- When you uninstall the pack, you can remove the adapters inside together.
- If an adapter inside is already installed (YouTube Adapter comes with WhiteCanvas), it is updated only when the pack has a newer version. Otherwise it is left as it is.

## Good to know

- The adapters read the public pages of each site. What they can get depends on the site, and a site may refuse requests from the app for a while (Prime Video). See the README of each adapter.

## Source

`manifest.json` lists the bundled adapters in `bundles`. The `.wce` files themselves are copied in from each adapter when the pack is built.
