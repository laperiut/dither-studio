# Laser Dither Studio

A free, 100% offline image dithering tool for laser engraving. Runs entirely in your browser — **your images never leave your computer**.

**[▶ Use it in your browser](https://laperiut.github.io/dither-studio/)** &nbsp;·&nbsp; **[⬇ Download the single-file offline version](https://github.com/laperiut/dither-studio/releases/latest)** (save the file, double-click it, done — no install, no internet needed)

![Laser Dither Studio](https://img.shields.io/badge/100%25-offline-brightgreen) ![License](https://img.shields.io/badge/license-MIT-blue)

## What it does

Prepares photos for laser engraving the same way paid/online tools like imag-r do:

- **Material presets** — MDF, Birchwood, Rimu, black slate, black acrylic, leather, cork, glass, anodized aluminium, white tile (Norton method) — each with the right invert setting and a realistic on-material preview
- **12 dither algorithms** — Jarvis–Judice–Ninke, Stucki, Floyd–Steinberg, Atkinson, Burkes, Sierra (3 variants), Bayer 8×8 ordered, clustered-dot halftone, sketch, and plain threshold
- **Size & DPI control** — set output size in mm and DPI (254 / 282 / 423 / 508); the exported PNG has the DPI embedded, so LightBurn / xTool just needs image mode set to **Pass-through**
- **Image layers** — open several images at once and edit their crop, dither, brightness, contrast, gamma and sharpening independently. Drag an image to move it, pull a corner to resize it, and use the round handle to rotate it. Flip controls are in Image transform.
- **Text layers** — add engraved or knockout text above an image and set the clear space around letters in engraving pixels. Text opens with common font choices and accepts installed font names directly.
- **Board and guides** — lay out images and text on a rectangular or round workpiece. Move the grid by dragging its cyan handle, or add individual draggable guides. Enable snapping for placement and resizing.
- **Engraved preview** — processes at Engraving DPI and simulates how the dots blend on the material. Fit scales the display. Use 100% and Show dots to inspect the same dots exported to PNG. The status explicitly labels the fast draft while native rendering is in progress.
- **Large output** — engraving PNGs use one-bit artwork and streamed encoding. Rendering uses a 96 MiB packed bitmap budget and checks available browser canvas capacity for work bands.
- **Customer mockups** — export a material-rendered JPG at its own DPI, up to 1200. The browser must support the requested JPEG canvas. Large mockups use a sampled burn simulation from the engraving raster.

> imag-r's algorithm names (Norton, Kasia, Baning…) are proprietary presets built on the open algorithms above. Jarvis / Stucki give the smooth photographic look; "Norton" = white tile material + invert.

## Running it

**Easiest:** download [`dist/dither-studio-portable.html`](dist/dither-studio-portable.html) — a single self-contained file with everything embedded. Works from your desktop with no internet connection.

**From source:** clone the repo and open `dither-studio.html` in any modern browser.

**Rebuilding the portable file** after editing the source:

```
node build-portable.js
```

## Typical workflow

1. Add images with the file picker, drag and drop, or paste. Select a layer in the list or on the canvas to edit it.
2. Choose the material and workpiece dimensions. Position the layers using the canvas handles or enter measurements in the inspector.
3. Set your engraving DPI and adjust each image’s dither and tone settings. Add text and bring it forward in the layer list if you want it above the images.
4. Choose **Download PNG** for a laser file and import it into LightBurn or xTool in **Pass-through** mode. Set **Mockup DPI** and choose **Download mockup JPG** for a rendered material preview.

## License

MIT — free to use, copy, modify, and share.
