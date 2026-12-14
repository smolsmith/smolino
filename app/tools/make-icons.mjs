// Draws the menu-bar icon (our own drawing: a rounded screen with two eyes) and writes
// assets/trayTemplate.png (18 px) and assets/trayTemplate@2x.png (36 px). Black with alpha:
// macOS tints a "Template" image for the light and dark menu bar.
// Run by hand when the drawing changes: node tools/make-icons.mjs   (pngjs comes from ../daemon)
import { createRequire } from "node:module";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

const { PNG } = createRequire(join(import.meta.dirname, "..", "..", "daemon", "package.json"))("pngjs");

// Everything in units of an 18 x 18 box.
const BOX = 18, MARGIN = 2, RADIUS = 4, STROKE = 1.5, EYE_R = 1.35, EYE_Y = 8.6, EYE_DX = 2.9;

// Distance from (x, y) to the rounded square's edge, negative inside.
function roundedBox(x, y) {
  const half = BOX / 2 - MARGIN;
  const qx = Math.abs(x - BOX / 2) - (half - RADIUS);
  const qy = Math.abs(y - BOX / 2) - (half - RADIUS);
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - RADIUS;
}
function inked(x, y) {
  const d = roundedBox(x, y);
  if (d <= 0 && d >= -STROKE) return true;                                   // the outline
  return Math.hypot(Math.abs(x - BOX / 2) - EYE_DX, y - EYE_Y) <= EYE_R;      // the eyes
}

for (const [scale, name] of [[1, "trayTemplate.png"], [2, "trayTemplate@2x.png"]]) {
  const size = BOX * scale, SUB = 4;
  const png = new PNG({ width: size, height: size });
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let hits = 0;
      for (let sy = 0; sy < SUB; sy++) for (let sx = 0; sx < SUB; sx++) {
        if (inked((px + (sx + 0.5) / SUB) / scale, (py + (sy + 0.5) / SUB) / scale)) hits++;
      }
      const i = (py * size + px) * 4;
      png.data[i] = png.data[i + 1] = png.data[i + 2] = 0;
      png.data[i + 3] = Math.round((255 * hits) / (SUB * SUB));
    }
  }
  writeFileSync(join(import.meta.dirname, "..", "assets", name), PNG.sync.write(png));
}
