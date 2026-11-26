**English** | [日本語](README.ja.md)

# Video Converter

Finds videos that cannot be played in the app (AVI, FLV, WMV, MP4 files that are MPEG-TS inside, and so on) and converts them to MP4 (H.264 + AAC), which plays everywhere.

The MP4 is made in this extension's cache first. The original file does not change until you check the MP4 on its page and press Replace.

## What it does

- Finds the videos in your library that cannot be played and lists them
- Shows what is inside before and after the conversion (container, video, audio, subtitles) side by side
- Plays the converted file on the page so you can check it
- Checks each converted file roughly and automatically, and marks odd ones (frames out of order, audio and video lengths that differ, a picture far from the original) as "Needs a look"
- Replaces the original only for the videos you checked
- "Convert to MP4" in the right-click menu adds the selected videos to the queue at once
- Adds imported videos to the queue automatically (a setting; off by default)

## How to use

1. Press "Convert to MP4" in the icon panel to open the page.
2. Press "Find videos that cannot be played". Every video that is not in a combination that always plays (MP4 / MOV / WebM × H.264 / VP8 / VP9 / AV1 × AAC / MP3 / Opus / Vorbis / FLAC) is listed. Filter them by Format and State.
3. Check the videos to convert (click anywhere on a row to check or uncheck it; click a row and then Shift-click another to check every row in between; Details on the row shows its tags, location, rating and the contents before and after the conversion below it; click the name there to copy it, or the location to open it in Explorer) and press Convert at the top. They are converted one at a time. The progress is shown on the row and in the notification center.
4. When one is done, press Check on the row to play it (the volume follows the viewer settings; click the video to pause, double-click for full screen, scroll the wheel to change the volume). Press Discard to throw the conversion away.
5. If it looks right, press Replace. After you confirm, the original goes to the trash and the MP4 is put in the same folder.

To keep the original too, press "Save as" instead of Replace. Enter a name ("original name.mp4" by default) and the converted MP4 is saved in the same folder as the original. The new MP4 is added as a separate item with the original's tags, rating and memo. Once saved, the row is hidden from the list. The original does not come back as a candidate when you search again.

Press Exclude to move a video you do not want to convert to the Excluded tab. Excluded videos are not listed again when searching or importing. Press Restore on the Excluded tab (or "Include again" at the top for several) to bring them back (asking for "Convert to MP4" from the right-click menu also includes them again).

| State | Meaning |
|---|---|
| Not converted | Not converted yet |
| Waiting / Converting | In the queue, or being converted |
| Converted | The MP4 is in the cache. The original has not been replaced yet |
| Failed | Could not be converted (the reason is on the row) |

A row disappears from the list as soon as it is replaced. When you replace several at once, you are told how many were replaced and how many were not; the ones not replaced stay on the list with the reason.

## What replacing does

- The new MP4 keeps everything: tags, rating, memo, metadata, viewing history, thumbnail, sprite and contact sheet. Thumbnails are not made again.
- The original goes to the trash. Its record in the trash gets a copy of the tags, rating and memo. Restoring it brings it back as a separate item.
- The MP4 is named after the original with `.mp4`. If another file with that name is already in the folder, the video is not replaced (nothing is overwritten or renamed). Rename or delete one of them, then press Replace again. The conversion is kept.
- When the name does not change (an `.mp4` that is MPEG-TS inside), the original is moved to the trash first and then the MP4 is put in its place.

## How videos are converted

The quality presets use these values for each encoder.

| Preset | NVIDIA (CQ) | AMD (QP) | Windows (quality) |
|---|---|---|---|
| Highest | 19 | 18 | 90 |
| High | 23 | 22 | 75 |
| Standard (smaller) | 28 | 26 | 60 |

- Video: H.264 (8-bit) is kept as it is. Anything else is encoded again. H.264 with B-frames in AVI is also encoded again (copying it as is can put the frames out of order, so it stutters in a browser or in the app).
- When a conversion finishes, a few short parts are checked automatically (frame order, audio and video lengths, and a picture comparison with the original). A file whose length differs from the original is kept too and marked "⚠ Needs a look" instead of failing (often the original is damaged partway or records a wrong length). If something looks wrong, the list shows "⚠ Needs a look". It is only a rough check, so play it with Preview before replacing (you can still replace it).
- Audio: AAC and MP3 are kept. Anything else becomes AAC.
- Subtitles: text subtitles (SRT, ASS and so on) move to MP4 text subtitles. Colors and positions are lost, and the viewer in the app does not show them. Image subtitles cannot go into an MP4 and are lost. Both are shown on the list before you convert.
- Attachments and data tracks are lost.

## Settings

Change them in "Conversion settings" on the left of the page (the same values as in Settings → Extensions). While a preset is selected, its values are shown in the fields. Changing a field switches Preset to Custom, starting from those values. "Check encoders again" tests which encoders this PC can use once more.

| Setting | Default | What it does |
|---|---|---|
| Preset | Highest | The quality preset used when the video is encoded again. High, Standard and Custom are also available |
| Encoder | Auto | Picks the first one this PC can use: NVIDIA (NVENC), AMD (AMF), Windows (GPU), Windows (CPU) |
| Custom | — | Used when Preset is Custom: decide by (quality value / video bitrate), quality value (each encoder's own value: NVIDIA CQ and AMD QP are 0–51, lower is higher quality; Windows quality is 1–100, higher is higher quality), speed (NVIDIA p1–p7, AMD three steps), audio bitrate (for 2 channels; more channels get twice this), and maximum resolution (taller videos are scaled down, keeping the aspect ratio) |
| Convert automatically when imported | Off | Adds videos that cannot be played to the queue when imported. Replacing is never automatic |

## Good to know

- Only the H.264 encoders that Windows and the GPU driver provide are used (x264 is GPL and is not used). Any normal Windows 10 / 11 PC has one. On an N edition of Windows, install the Media Feature Pack.
- Even without an encoder, videos that only need a new container (H.264 in TS or MKV, and so on) can be converted.
- The converted file in the cache is only for checking. The viewer, skins and Remote Viewer do not play it.
- Videos inside archives and web bookmarks cannot be replaced.
- 10-bit H.264 videos cannot be told apart when searching, so they are not listed.
- WhiteCanvas does not ship with this extension. Install it from "Browse" in the Extensions panel.

## Source

Start with `manifest.json`, `plugins/main.js` (finding, converting and replacing) and `pages/main.js` (the page).
