**English** | [日本語](README.ja.md)

# Sprite Video

Makes the small preview images you see when you hover over the seek bar in the viewer. Move the pointer along the bar to find the scene you want.

## What it does

- Makes a set of preview frames (a "sprite") for each video
- Picks the gap between frames from the video's length and the "Frame density" setting. "Fine" uses every 2 seconds under 2 minutes, 5 seconds under 10 minutes, 10 seconds under 1 hour, and 30 seconds for longer videos. "Normal" doubles the gap and "Coarse" makes it four times as long (short videos still get at least 2 frames)
- Shows a badge on the preview in the right panel: colored when the sprite is made, pale gray when it is not yet made (hover it to see which)
- Adds "Regenerate Sprite" to the right-click menu for videos

## How to use

Make a sprite by right-clicking a video (or several selected videos) and choosing "Regenerate Sprite". To make sprites automatically for imported videos, turn on "Auto-generate sprites" under Settings → General settings → Performance (off by default, because making sprites takes a while). Sprites already made are still shown when it is off.

The time it takes grows with the number of frames. If it takes too long, choose a coarser "Frame density" below.

## Settings

Change these under Settings → Extension → Sprite Video.

| Setting | What it controls | Default |
|---|---|---|
| Frame density | How many frames the preview uses: Fine (slowest) / Normal (half of Fine) / Coarse (a quarter of Fine). Sprites already made are not changed; use "Regenerate Sprite" to rebuild them | Normal |
| Badge position | Which corner of the preview the badge sits in: top right / bottom right / bottom left / top left | Bottom right |
| Show generated badge | Shows the badge on the preview | On |
| Show badge in viewer too | Also shows the badge in the viewer | Off |

The order of badges in the same corner can be changed under Settings → General settings → Display → "Preview badge order".

## Good to know

- Sprites are kept in the thumbnail cache. When you delete a video permanently, its sprite is deleted too. Moving it to the trash keeps the sprite.
- Making sprites needs ffmpeg. If the thumbnail cache reaches its size limit, new sprites are not made until there is room again.
- This is a core extension bundled with the app. It can be disabled but not uninstalled. Disabling it stops making seek bar previews.

## Source

Start with `manifest.json` and `plugins/main.js`.
