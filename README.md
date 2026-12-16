# HDR Editor

A browser app for real-estate photographers. Upload bracketed exposures and it groups them into shots, merges each set into one balanced HDR image, and applies listing-ready auto edits. Everything runs on your own machine in the browser. Nothing is uploaded and there is no server.

## Features

- **Batch upload & auto-grouping.** Drop a whole shoot at once. Brackets are grouped into shots from the EXIF exposure pattern (AEB sequences) or capture-time gaps. You can also force 1/2/3/5/7 brackets per shot.
- **HDR merge.** Mertens exposure fusion (Laplacian pyramid blending of contrast, saturation and well-exposedness weights). This gives a natural look with no halos or "HDR crunch".
- **Bracket alignment.** Median-threshold-bitmap alignment fixes small handheld shifts between frames.
- **Window pull.** The darkest frame is weighted up where the mid exposure is blown out, so you see the view through the windows. Its strength is adjustable.
- **Auto white balance** from near-neutral surfaces (walls, ceilings, trim).
- **Auto tone.** Gentle black and white points, plus default highlight and shadow recovery.
- **Vertical correction.** Detects near-vertical lines and fits camera roll and keystone (converging verticals), then warps and auto-crops so walls and door frames come out straight.
- **Sky replacement.** Detects the sky region from the top of the frame and replaces it with one of four procedural skies: clear, clouds, golden hour or dusk. Use it on exteriors.
- **Manual adjustments.** Exposure, contrast, highlights, shadows, warmth, tint, saturation, vibrance and sharpening. Double-click a slider to reset it.
- **Before/after compare** with a draggable split, or before-only/after-only views.
- **Apply settings to all shots**, then **download** one JPEG or a ZIP of every shot.
- **Sample brackets** (an interior with a bright window and an exterior with a blown-out sky) so you can try it without your own photos.

## Running it

It is a static site with no build step. Because it uses ES modules and a Web Worker, serve it over HTTP instead of opening `index.html` straight from disk:

```bash
python3 -m http.server 8000
```

Then open http://localhost:8000. Any static host works too (GitHub Pages, Netlify, etc.).

Use a recent Chrome, Edge, Firefox or Safari (16.4+). Input can be JPEG, PNG or WebP, and HEIC/AVIF where the browser can decode them. RAW files are not supported; export JPEGs from your camera or editor first.

## Project layout

| File | Purpose |
| --- | --- |
| `index.html`, `styles.css` | UI |
| `js/app.js` | App state, shot list, viewer, controls, export |
| `js/worker.js` | Background processing (decode → align → fuse → render) |
| `js/fusion.js` | Float image utilities, pyramids, alignment, exposure fusion |
| `js/finish.js` | White balance, tone, colour, sky detection/replacement, vertical correction, sharpening |
| `js/util.js` | EXIF reader, bracket grouping, ZIP writer |
| `js/sample.js` | Synthetic sample brackets |

## Notes and limits

- Processing size defaults to 2048 px on the long edge, and can go up to 4096 px per shot (Merge → Output size). Larger sizes take more memory and time.
- Alignment fixes translation only, not rotation.
- Sky detection is heuristic. It is off by default because a white ceiling can look like sky. Turn it on for exteriors.
