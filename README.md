# Stencil Maker

Turn a photo into multi-layer spray-paint stencils you can cut on a Cricut.

Runs in your web browser on Windows and Mac. Nothing to install, and your photo never
leaves your computer (no uploads, no account).

## How to use

1. Open `index.html` in Chrome, Edge, Firefox or Safari (or use the hosted page, if set up).
2. **Open photo**: drag one in, paste one, or click the button.
3. **Photo tab**: drag a box to crop. Adjust brightness, contrast and color strength.
4. **Layers**: choose how many colors (2–8). The app picks colors that match the photo and
   sorts them lightest to darkest, which is the order you spray them.
   - Click a color swatch to set it to the paint you actually have.
   - Tick **skip** for a color that should stay bare canvas, like a white background.
   - Use ▲▼ to change the paint order.
5. **Size**: enter the finished width. Pick your Cricut mat (12×12 or 12×24). If the stencil
   is bigger than the mat, each layer is split into several sheets.
6. **Loose pieces** (the middle of an "O", an eye highlight, ...):
   - *Add bridges automatically*: thin strips hold every piece to the sheet. Where possible,
     bridges run through areas a later, darker coat will paint over, so the gap gets hidden.
   - *Show me, I'll fix them*: loose pieces are red. On a Stencil tab, drag across a gap to
     add a bridge, or click a piece to let it fall out (paint goes there instead).
     Ctrl/Cmd+Z undoes.
7. **Painted preview** shows the finished result, including bridge gaps.
8. **Export all stencils (ZIP)**: one SVG per stencil sheet, a `paint-guide.txt` with the
   paint order, and a `preview.png`.

## Cutting on a Cricut

- In Design Space: **Upload → Upload Image**, pick an SVG. Each file is one stencil sheet: the
  outer rectangle is the sheet edge, everything inside is cut out.
- Check the size in Design Space matches the sheet size in `paint-guide.txt` before cutting.
- Stencil film / Mylar (about 4–7 mil) or stencil vinyl works well for spray paint on canvas.

## Painting

- The **+** marks in the corners are registration marks, in the same place on every layer.
  On stencil 1, spray lightly or pencil through them. Then line up each later stencil's
  **+** marks over those.
- Spray light, even coats from about 8–12 in away. Repositionable spray adhesive on the back
  stops paint creeping under the edges.
- **Stacked** style (default): each stencil also opens the areas of the colors that come
  after it, so coats overlap and small misalignments don't leave gaps.
  **Separate** style: each stencil opens only its own color.

## Settings worth knowing

- **Smallest detail**: cut shapes and stencil strips thinner than this are removed. Raise
  it if the Cricut tears fine bits or they lift while you spray.
- **Bridge width**: 1.5–2.5 mm is typical for stencil film.
- **Curve smoothing**: higher values give smoother, simpler cut lines.

## For developers

Plain HTML/CSS/JavaScript with no build step and no dependencies:

- `js/quantize.js`: photo-matched colors (weighted k-means in Lab color space)
- `js/stencil.js`: cleanup, loose-piece detection, automatic bridges
- `js/trace.js`: pixel mask → smooth SVG cut paths
- `js/zip.js`: minimal ZIP writer
- `js/app.js`: UI and pipeline
