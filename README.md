# grid-gen

A static, full-screen x/y grid you can drop images onto and save as a PNG.

- Grid from 2×2 up to 40×40, one image per unit, drag to move (dropping on a taken unit swaps the two)
- Image uploads in any format the browser can show (PNG, SVG, JPEG, WebP, GIF, AVIF, ...), 5 MB max each, always fitted inside one unit
- Editable axis labels (click a label on the grid, or use the panel)
- "Save image" exports the grid exactly as it is laid out on screen, at higher resolution

## Run locally

No build step. Serve the folder over http (saving images does not work from `file://`):

```
python -m http.server 5173
```

Then open http://localhost:5173.

## Preloaded images

Images listed in `preload-images/manifest.js` load with the page.

- `"head_05.png"` starts in the panel's tray
- `{ "file": "head_01.png", "x": 2, "y": 9 }` starts on the grid (1-based, counted from the bottom-left)

After adding or removing files in `preload-images/`, regenerate the list (existing grid positions are kept):

```
node scripts/build-manifest.mjs
```
