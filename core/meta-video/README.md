**English** | [日本語](README.ja.md)

# Meta Video

Reads information from your videos, such as length, resolution, and codec, so it can be shown in the right panel.

## What it does

- Reads the length, resolution, video codec, audio codec, frame rate, bitrate, and actual container format of each video when it is imported
- Shows videos with non-square pixels at the width they are meant to be displayed at
- Adds "Refresh Metadata" and "Rescan" to the right-click menu for videos

## How to use

Nothing to do: the information is read when videos are imported. Select a video to see it in the right panel.

| Menu item | What it does |
|---|---|
| Refresh Metadata | Reads the video information again. Thumbnails, sprites, and contact sheets are left as they are. |
| Rescan | Reads the video information again and remakes the thumbnail. The contact sheet and sprites are remade too, if their auto-generation is on in Settings → General settings → Performance. Tags and other data you added are kept. |

## Good to know

- Supported formats: mp4, m4v, mov, avi, divx, mkv, webm, wmv, asf, flv, f4v, ts, mts, m2ts, mpg, mpeg, m2v, 3gp, 3g2, ogv, vob, rm, rmvb, mxf, dv.
- It reads videos with ffprobe, a program that comes with ffmpeg. If ffprobe cannot be found, video information is not read.
- This is a core extension bundled with the app. It can be disabled but not uninstalled. Disabling it stops reading video information.

## Source

Start with `manifest.json` and `plugins/main.js`.
