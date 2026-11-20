**English** | [日本語](README.ja.md)

# Video Contact Sheet

Makes a contact sheet for each video: a row of frames taken from across the video, shown in the right panel. See what a video contains at a glance and start playback from the scene you want.

## What it does

- Takes frames spread from near the start to near the end of each video: 3 frames under 1 minute, 6 under 3 minutes, and 9 for longer videos
- Shows the contact sheet in the right panel when one video is selected, with the time of each frame
- Shows a badge on the preview in the right panel: colored when the contact sheet is made, pale gray when it is not yet made (hover it to see which)
- Adds "Regenerate Contact Sheet" to the right-click menu for videos

## Controls

| Input | What happens |
|---|---|
| Click a frame | Shows that frame large in the right panel's preview |
| Double-click a frame | Opens the viewer and plays from that point |

## How to use

To make a contact sheet, right-click a video (or several selected videos) and choose "Regenerate Contact Sheet" (the same item makes it again). To make them automatically for imported videos, turn on "Auto-generate contact sheets" under Settings → General settings → Performance (off by default, because importing many videos keeps it working in the background for a long time). When it is on, a contact sheet is made after a video's thumbnail is made. Contact sheets already made are still shown when it is off.

## Settings

Change these under Settings → Extension → Video Contact Sheet.

| Setting | What it controls | Default |
|---|---|---|
| Badge position | Which corner of the preview the badge sits in: top right / bottom right / bottom left / top left | Bottom right |
| Show generated badge | Shows the badge on the preview | On |
| Show badge in viewer too | Also shows the badge in the viewer | Off |

The order of badges in the same corner can be changed under Settings → General settings → Display → "Preview badge order".

## Good to know

- Contact sheets are kept in the thumbnail cache. When you delete a video permanently, its contact sheet is deleted too. Moving it to the trash keeps it.
- Making contact sheets needs ffmpeg. If the thumbnail cache reaches its size limit, new contact sheets are not made until there is room again.
- This is a core extension bundled with the app. It can be disabled but not uninstalled. Disabling it stops the contact sheet feature for videos.

## Source

Start with `manifest.json` and `plugins/main.js`.
