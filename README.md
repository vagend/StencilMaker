# Stencil Maker

Turn a photo into multi-layer spray-paint stencils you can cut on a Cricut.

Runs in your web browser on Windows and Mac. Nothing to install, and your photo never
leaves your computer (no uploads, no account).

## How to use

1. Open `index.html` in Chrome, Edge, Firefox or Safari (or use the hosted page, if set up).
2. **Open photo**: drag one in, paste one, paste a picture link at the top, or click the button.
3. **Size**: type any width and height (or pick a preset like 24 × 36 in).
4. **Photo tab** tools:
   - **Move / size photo**: the white box is your canvas. Drag the photo to move it; drag a yellow corner, scroll, or use the **Size** slider to make it bigger or smaller. **Fit whole photo** shrinks it so all of it is on the canvas; **Fill canvas** covers the canvas edge to edge. Canvas the photo doesn't cover stays bare (no paint).
   - **Mark important**: paint over what matters most (a face, hands, the guitar). Those areas get priority for colors and keep more detail. **Erase marks** undoes painting.
   - **Zoom**: scroll (or the − / + buttons) to zoom in on the photo, so you can pick colors and paint areas precisely. Right-drag, middle-drag or Space+drag moves around; **Whole view** zooms back out. In Move / size, scrolling sizes the photo instead (Ctrl/Cmd+scroll zooms).
   - **Background**: paint the background (or click **Find it for me** / **Flatten background**, which grows it from the photo's edges). It becomes one flat color (bare canvas / base coat, or the darkest paint, set under Layers → Background) and stops using up layers.
   - **Faces** are found automatically when you open a photo (pico.js face finder, MIT, runs in your browser) and marked important for extra detail. Turn it off under Photo → Faces, or use **Find faces now**.
   - **Pick must-have color**: click a color that must get its own stencil. It is added on top of the normal layers; none are given up for it.
   - **Color area**: paint where a must-have color may be used (say, red only on the stage lights). Outside that area the photo keeps its normal layers. **Use everywhere** removes the area. Each must-have color can have its own area.
5. **Style**: *Realistic* splits the picture into light-to-shadow layers, each painted in the photo's own color at that brightness. This looks most like the photo. *Photo colors* gives a bolder pop-art look.
6. **Colors per stencil: Several (spray zones)** (default): a stencil can be sprayed in more than
   one color. Hair, skin and background often have the same brightness but different colors, so
   each stencil's area is split into a few big zones, each with its own paint. Small, strongly
   colored details get their own small zone too. You spray the main color through the whole
   stencil, then lay a simple cut **mask** over it for each other color. **Paint cans** limits
   how many different paints you need. Painting steps and `paint-guide.txt` list every spray.
7. **Layers**: *Auto* uses the fewest layers that match the photo at the **Color accuracy** you
   pick, or choose a number yourself. Colors are matched to the photo and sorted lightest to
   darkest, which is the order you spray them.
   - **Must-have (forced) colors**: on the Photo tab, click a color you want for sure (a green
     mic, red lights, eyes, a logo). Each one is ADDED as an extra stencil: 6 layers plus 2
     forced colors gives 8 stencils. Click **everywhere ✎** on its chip to paint the region
     where it may be used; you can force several colors, each with its own region.
   - **Paint brand**: lock every color to a can you can buy: Montana GOLD (193 colors) or
     Rust-Oleum Painter's Touch 2X (hardware and hobby stores; optionally matte/flat/satin only).
     Each stencil gets its own can, and a zone that lands on the same can as its stencil is
     merged (one less mask). A **shopping list** (can name, code, rough count, where it's used)
     shows under the layers and goes in paint-guide.txt. Colors come from the makers' own
     websites; check real cans or a chart before buying.
   - **My paints** (paints.html, open it on your phone): scan the barcode on each can you own
     (Montana GOLD and BLACK, MTN 94 and Hardcore, Rust-Oleum 2X / Stops Rust / Universal and Krylon are recognized; for an unknown can it reads the color code or name printed next to the barcode (Tesseract text reader, on the phone) and adds it; cans it can't read go to a "Cans to sort out" list so you can keep scanning; an MTN 94 can is learned the first time
     you scan it and pick its color, since Montana Colors doesn't publish barcodes; any other can you name and color yourself),
     or search by name or code. **Send list to my computer** makes a link; open it on the
     computer and the cans are added there. Then set **Paint brand** to **My paints on hand**
     and every color comes from your own cans. Stencils that end up with the same single can are
     merged into one. The list lives in each browser (no account, no server).
     **My paints first, buy the rest** (Montana GOLD or Rust-Oleum 2X) uses your cans wherever
     they're close enough and picks cans to buy for the rest; **Use my paints** sets how close
     is close enough. The shopping list marks what you have and what to **Buy**.
   - Click a color swatch to set it to the paint you actually have.
   - **Base coat** (marked B): one color is painted over the whole canvas first with a roller
     or spray, so it needs no stencil: one less stencil to cut for the same picture. With
     Stacked layering it's the first (lightest) color, otherwise the color that covers the
     most. Click **base** on another color to choose it yourself, or set Base coat to None.
     If the base color has extra spray-zone paints, their masks go straight on the base coat.
   - Tick **skip** for a color that should stay bare canvas, like a white background.
   - Use ▲▼ to change the paint order.
8. **Cricut mat**: 12×12 or 12×24 (or roll for Maker 3 / Explore 3). Anything bigger than the mat is cut in
   pieces that butt together; half-diamond notches in the border meet where pieces join.
9. **Loose pieces** (the middle of an "O", an eye highlight, ...):
   - *Keep them: stencil vinyl + transfer tape* (best for photos): no bridges. Cut from
     adhesive stencil vinyl and lay each layer down with transfer tape, which holds every
     piece in place.
   - *Add bridges automatically* (reusable Mylar stencils): thin strips hold every piece to
     the sheet, routed where a later coat will cover them when possible.
   - *Show me, I'll fix them*: loose pieces are red. On a Stencil tab, drag across a gap to
     add a bridge, or click a piece to let it fall out. Ctrl/Cmd+Z undoes.
   - **Bridge touch-up**: bridges run under later stencils wherever they can. The bridge lines
     still showing are filled by touch-up stencils sprayed last (1 by default, up to 3 or as
     many as needed). Each touch-up uses one of your paints and only fills lines whose color
     is close to it; the status line says how much is left unfilled.
10. **Painted preview** shows the finished result, including any bridge gaps left after the touch-ups. **Painting steps** shows
   every stencil in spray order next to the canvas after that coat. **Before / after** (once you
   mark areas or pick must-have colors) shows the same settings with and without them, side by side. On a **Stencil** tab, the
   holes you spray through are shown in that layer's paint color, the stencil material is hatched
   gray, and each mat piece is labeled like its cut file (row, col). ◀ ▶ step through the stencils.
11. **Save project** downloads a `.stencil` file with the photo, every setting, the photo's place,
   must-have colors, marks and your paint colors, skips and fixes. **Open project** opens it again.
   The app also remembers your last project in this browser: **Continue where you left off**.
12. **Export all stencils (ZIP)**: one SVG per stencil sheet, a `paint-guide.txt` with the
   paint order, and a `preview.png`.

## Making it easier
- **Simple / All settings** (top of the left panel): Simple shows only the settings most photos need.
- **My settings**: save the current settings under a name; tick "start new photos with these" to use them for every new photo.
- **Show me 3 options**: the picture with one layer less, as now, and one more, side by side with stencil and paint counts. Click the one you like.
- **Print test sheet**: a letter-size page with the painted result, every stencil and the paints, to check before cutting.
- **Weeding check** (on a stencil tab): pink = vinyl strips thinner than the smallest detail (can tear), blue = holes that thin or tiny (fiddly to weed). **Hard-to-weed bits → Clean them up** (Cutting) removes most of them.
- **Cost**: the shopping list shows a rough total for cans to buy and vinyl (prices under All settings).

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

- `paints.html`, `js/mypaints.js`: My paints page (barcode scanning, on-hand list, link to move it between devices)
- `js/vendor/tesseract/`: Tesseract.js 5.1.1 text reader with its English data (Apache-2.0, see the LICENSE files there), downloaded by the phone only the first time a barcode isn't known
- `js/vendor/zxing.min.js`: ZXing barcode reader 0.21.3 (Apache-2.0, see js/vendor/ZXING-LICENSE.txt), used where the browser has no built-in barcode reader
- `js/paints.js`: Montana GOLD and Rust-Oleum 2X can colors (codes, names, makers' RGB)
- `js/quantize.js`: photo-matched colors (weighted k-means in Lab color space, must-have colors)
- `js/filters.js`: edge-preserving smoothing (Kuwahara)
- `js/stencil.js`: cleanup, loose-piece detection, automatic bridges
- `js/zones.js`: spray zones (several paints per stencil), accent details, paint cans
- `js/trace.js`: pixel mask → smooth SVG cut paths
- `js/zip.js`: minimal ZIP writer
- `js/app.js`: UI and pipeline
- `icons/`: home-screen icons (green spray can for My Paints, dripping "SM" for Stencil Maker); `manifest.json` and `manifest-paints.json` name the saved apps
