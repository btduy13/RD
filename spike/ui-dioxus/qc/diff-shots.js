'use strict';
// Pixel diff of two screenshots, run with Electron for its PNG codec (no npm packages needed):
//   node ./node_modules/electron/cli.js spike/ui-dioxus/qc/diff-shots.js <js.png> <dioxus.png> <diff.png> [x0]
// A pixel differs when any channel differs by more than 24. x0 (default 0) ignores columns left of it, e.g. the
// sidebar. Prints JSON: share of differing pixels and the bounding box of each horizontal band of differences.
const { app, nativeImage } = require('electron');

app.whenReady().then(() => {
  const [a, b, out, x0arg] = process.argv.slice(-4).length === 4 && !process.argv.slice(-4)[3].endsWith('.png')
    ? process.argv.slice(-4) : [...process.argv.slice(-3), '0'];
  const x0 = Number(x0arg) || 0;
  const ia = nativeImage.createFromPath(a), ib = nativeImage.createFromPath(b);
  const sa = ia.getSize(), sb = ib.getSize();
  const w = Math.min(sa.width, sb.width), h = Math.min(sa.height, sb.height);
  const pa = ia.toBitmap(), pb = ib.toBitmap();
  const diff = Buffer.alloc(w * h * 4);
  let differing = 0, counted = 0;
  const rowHits = new Array(h).fill(0);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const ka = (y * sa.width + x) * 4, kb = (y * sb.width + x) * 4, k = (y * w + x) * 4;
      const d = Math.max(Math.abs(pa[ka] - pb[kb]), Math.abs(pa[ka + 1] - pb[kb + 1]), Math.abs(pa[ka + 2] - pb[kb + 2]));
      const grey = Math.round((pa[ka] + pa[ka + 1] + pa[ka + 2]) / 3 * 0.35);
      if (x >= x0) counted++;
      if (d > 24 && x >= x0) {
        differing++; rowHits[y]++;
        diff[k] = 0; diff[k + 1] = 0; diff[k + 2] = 255; diff[k + 3] = 255; // BGRA red
      } else { diff[k] = grey; diff[k + 1] = grey; diff[k + 2] = grey; diff[k + 3] = 255; }
    }
  }
  const bands = [];
  for (let y = 0; y < h; y++) {
    if (!rowHits[y]) continue;
    const last = bands[bands.length - 1];
    if (last && y - last.y1 <= 4) { last.y1 = y; last.px += rowHits[y]; } else bands.push({ y0: y, y1: y, px: rowHits[y] });
  }
  require('fs').writeFileSync(out, nativeImage.createFromBitmap(diff, { width: w, height: h }).toPNG());
  console.log(JSON.stringify({ size: [w, h], sizesMatch: sa.width === sb.width && sa.height === sb.height, x0,
    differingPct: +(100 * differing / counted).toFixed(2), bands: bands.filter(b => b.px > 20) }));
  app.quit();
});
