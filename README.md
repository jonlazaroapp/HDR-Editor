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
- **Virtual twilight.** On exteriors, it swaps in a dusk sky, gives the scene a cool evening grade, and lights the detected window panes with a warm glow. On interiors, it turns the window view to dusk and warms the room.
- **Grass greening.** Brings dull or yellowed lawns back to a healthy green.
- **Describe an edit.** Type requests like "a bit brighter, warmer and add a blue sky", "lift the shadows", "twilight" or "show the window view". Each phrase is matched to the right sliders and toggles. This runs locally with fixed rules (no AI service), and the app tells you which phrases it couldn't match.
- **Styles.** Built-in looks: Natural, Bright & airy, Warm & inviting, Crisp & punchy and Twilight. You can save your own look as a style and choose one as the default for new shots. Styles are kept in this browser.
- **Manual adjustments.** Exposure, contrast, highlights, shadows, warmth, tint, saturation, vibrance and sharpening. Double-click a slider to reset it.
- **Before/after compare** with a draggable split, or before-only/after-only views.
- **Apply settings to all shots**, then **download** one JPEG or a ZIP of every shot.
- **Client delivery.** Options include a file-name prefix (e.g. the property address, giving `42-maple-ave_01.jpg`), MLS/web sizes (2048, 1600 or 1280 px), JPEG quality, and a text watermark. You can also add a client gallery page (`index.html`) to the ZIP with a title and photographer credit, so the agent can browse the photos in a lightbox.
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
| `js/commands.js` | "Describe an edit" phrase matching and built-in styles |
| `js/util.js` | EXIF reader, bracket grouping, ZIP writer |
| `js/sample.js` | Synthetic sample brackets |

## Notes and limits

- Processing size defaults to 2048 px on the long edge, and can go up to 4096 px per shot (Merge → Output size). Larger sizes take more memory and time.
- Alignment fixes translation only, not rotation.
- Virtual staging, decluttering and video need generative AI on a server, so they aren't included.
- Twilight window lighting finds dark, rectangular panes on a facade. Unusual windows may be missed. On interiors, landscape seen through the window stays in daylight colours.
- Sky detection is heuristic. It is off by default because a white ceiling can look like sky. Turn it on for exteriors.
