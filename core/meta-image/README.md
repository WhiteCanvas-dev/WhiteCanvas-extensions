**English** | [日本語](README.ja.md)

# Meta Image

Reads information from your images, such as size, format, and EXIF data, so it can be shown in the right panel.

## What it does

- Reads the width, height, format, color space, bit depth, and transparency of each image when it is imported
- Reads EXIF data: camera, capture date, exposure, F-number, ISO, focal length, and GPS location
- Adds "Refresh Metadata" to the right-click menu for images

## How to use

Nothing to do: the information is read when images are imported. Select an image to see it in the right panel.

To read it again, right-click an image and choose "Refresh Metadata". Other image metadata extensions, such as the AI prompt readers, also read the image again at the same time.

## Good to know

- Supported formats: jpg, jpeg, png, gif, webp, bmp, tif, tiff, ico, tga, pbm, pgm, ppm, pam, hdr, exr, dds, qoi, ff.
- Images inside an archive get their information when their thumbnails are made, not by this extension.
- This is a core extension bundled with the app. It can be disabled but not uninstalled. Disabling it stops reading image width, height, EXIF, and other information.

## Source

Start with `manifest.json` and `plugins/main.js`.
