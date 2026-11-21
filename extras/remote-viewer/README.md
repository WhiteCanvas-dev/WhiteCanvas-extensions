**English** | [日本語](README.ja.md)

# Remote Viewer

View your library from a browser on this PC, or on phones, tablets and other PCs on your LAN. The other devices only need a browser.

## What it does

- Walk sources and folders, and view the current folder in three ways (switching keeps your place; it opens in Files)
  - **Files**: folders and every file, as a list (size and modified time) or a grid
  - **Videos**: folders and videos as a video-site style grid of 16:9 thumbnails
  - **Bookshelf**: folders, archives and images on a bookshelf
- Click "History" in the sidebar to see the files you opened in the browser, newest first (20 items, the same on your phone and your PC). Click one to go to its folder and open it. Remove one with the × on the right, or all of them with "Clear history"
- Bookmark folders you visit often (☆ at the right of the breadcrumbs) and open them from the list that "Bookmarks" in the sidebar shows. The same bookmarks show on your phone and your PC
  - Group bookmarks into folders, and put folders inside folders (up to 5 levels). "New folder" creates one at the top level and ＋ on a folder creates one inside it. The pencil renames a folder and × deletes it (its folders and bookmarks move up one level)
  - Press and hold an item (or drag it with a mouse) to pick it up. Drop it on a folder to put it inside, or above / below another item to reorder (folders and bookmarks alike). Drop it on "move to the top level" at the bottom to take it out
- Search with the same syntax as the app (for example `tag:travel rating:4`). Inside a folder it searches that folder; on the source list it searches the whole library. You can sort too
- Play videos. Containers browsers cannot play (such as TS) are rewrapped as MP4 first
  - Previous / next video (among the videos in the current list) and repeat (off, all, one). With repeat off, playback continues to the end of the list and stops
  - Over the video, scroll left / right with a wheel or touchpad (swipe left / right on a phone) to seek, and up / down to change the volume. On a keyboard, ← / → seek, ↑ / ↓ change the volume and Space plays or pauses
  - On iPhones, swipe up / down to change the volume too (pages cannot change a video's volume there, so the sound goes through Web Audio to turn it down). Full screen on iPhone stretches the player over the whole screen, and swipes still seek and change the volume there (swiping down does not leave full screen). To hide the address bar, open it as a home screen app (see "Use it like an app on iPhone" below)
  - Tap the video to show a wide close button in the middle (with the file name and where it is in the source). Tap anywhere else to hide it
  - For a video you stopped partway, choose "Continue (12:34 / 45:00)" or "From the start" before it opens (one position per video, shared across devices). Moving to the previous or next video continues where you left off
- Opening an image lets you page through just the images in that folder, in the same viewer as archives (videos, archives and other files are left out, and the order follows the list's sort). If you looked at another image in that folder before, choose "Continue" or "From this image" before it opens (one position per folder, shared across devices). Large images sent at a smaller size show "View original"
- Read archives like comics (swipe, tap the edges, right-to-left or left-to-right, two-page spreads, a page list, and resume where you left off)
  - For an archive you have read before, choose "Continue (22 / 195)" or "From the start" before it opens
  - Full screen is available (the button at the top right, or F on a keyboard; not in Safari on iPhone)
  - The page opens on its own. Tap the middle to show the controls and a wide close button in the middle (with the file name and where it is in the source). While they show, tap anywhere to hide them
  - "Pages" shows the pages in a row a little below the middle of the screen, over the current page, with the current page in the middle. Scroll sideways and click one to jump there
- View images. Large images are sent as a smaller copy, and "View original" shows the original
- Change ratings and tags (can be turned off)

It never deletes, moves or renames files.

## How to use

1. Click "Remote Viewer" in the icon panel to open its tab.
2. Turn on "Let browsers view the library". A browser on this PC can now open `http://127.0.0.1:38452/`.
3. To use phones and tablets, turn on "Share on the LAN" and click "Save and apply".
4. Scan the QR code shown under Connect with your phone camera to sign in right away. You can also set a password for devices that cannot scan the QR code.

| Setting | What it does | Default |
|---|---|---|
| Let browsers view the library | Start or stop the server | Off |
| Share on the LAN | Off: this PC only. On: other devices on the same network too | Off |
| Port | The port to listen on | 38452 |
| Sources to share | Only the selected sources (all if none are selected) | All |
| Tags to hide | Items with these tags are never listed or served | None |
| Allow changing ratings and tags from the browser | Off makes it view-only | On |
| Sign-in lifetime (days) | Days since last use. 0 means no limit | 30 |
| Downscale images larger than (long edge, px) | Larger images are sent as a smaller copy | 4096 |

Signed-in devices are listed in the tab, and you can sign them out one by one or all at once.

### Use it like an app on iPhone

Open Remote Viewer in Safari and choose "Add to Home Screen" from the share button. The home screen icon then opens it without the address bar (video full screen uses the whole screen too).

The home screen app may not share sign-in with Safari. If the sign-in page appears, sign in with the password, or open "Sign in by pasting the QR code URL" and paste the URL from the QR code (long-press the URL the camera shows and copy it).

## Good to know

- **The first time you share on the LAN, Windows Firewall asks which networks to allow. Choose "Private networks" only.** If you leave "Public" unchecked, it will not be reachable on cafe Wi-Fi and similar networks.
- **If security software such as ESET is installed, its firewall blocks connections instead of Windows** (Windows does not ask, and phones show errors such as "connection refused"). Trust the current network in that software, or allow incoming TCP on the port (38452 by default). A port rule keeps working even if the app moves.
- Traffic on your LAN is not encrypted (no HTTPS). It is meant for your home network. Do not open the port on your router to the internet.
- Anyone with the QR code (the sign-in URL) can sign in, so do not show it to others. If it leaks, "New QR code" makes the old one stop working.
- The password is stored as a hash in the OS credential store. Do not reuse a password from another service. After 5 wrong tries in a row, that device cannot sign in for 15 minutes.
- Videos whose format browsers cannot play (such as HEVC video or AC3 audio) show "cannot be played". There is no re-encoding and no download.
- "Resume where you left off" is one position per archive, shared across devices. The default spread and reading direction follow the app's viewer settings.
- Not bundled with WhiteCanvas. Install it from "Browse" in the Extensions panel.

## Source

Start with `manifest.json`, `plugins/main.js` (settings and the tab's API), `pages/` (the tab), `native/` (server, sign-in and delivery, in Rust) and `web/` (the browser app).
