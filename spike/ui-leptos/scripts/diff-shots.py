"""Pixel diff of the JS screen (voucher pane closed) against the Leptos screen.

usage: diff-shots.py js.png leptos.png js-layout.json leptos-layout.json out.png [js-pane-on.png]
Prints one JSON object. Needs Pillow and numpy. The crop is #main-content (the app shell around it is static HTML in the
Leptos build, so the full frame is reported too but is not the number to read).
"""
import json
import sys

import numpy as np
from PIL import Image

js_png, lp_png, js_layout, lp_layout, out_png = sys.argv[1:6]
js_on_png = sys.argv[6] if len(sys.argv) > 6 else None
jl, ll = json.loads(js_layout), json.loads(lp_layout)

a = Image.open(js_png).convert("RGB")
b = Image.open(lp_png).convert("RGB")


def box(layout, img):
    x, y, w, h = layout["mainContent"]
    s = layout.get("rectScale", 1)
    x, y, w, h = [int(round(v * s)) for v in (x, y, w, h)]
    return (x, y, min(x + w, img.width), min(y + h, img.height))


def metrics(x, y):
    w, h = min(x.width, y.width), min(x.height, y.height)
    xa = np.asarray(x.crop((0, 0, w, h)), dtype=np.int16)
    ya = np.asarray(y.crop((0, 0, w, h)), dtype=np.int16)
    d = np.abs(xa - ya).max(axis=2)
    return {
        "compared": [w, h],
        "mean_abs_diff": round(float(np.abs(xa - ya).mean()), 2),
        "pct_pixels_differ_gt24": round(float((d > 24).mean() * 100), 2),
        "pct_pixels_differ_gt0": round(float((d > 0).mean() * 100), 2),
    }, d


full, _ = metrics(a, b)
ca, cb = a.crop(box(jl, a)), b.crop(box(ll, b))
crop, d = metrics(ca, cb)

# side by side: JS | Leptos | diff, each at 50%
w, h = crop["compared"]
diff_img = Image.fromarray(np.clip(d * 4, 0, 255).astype(np.uint8)).convert("RGB")
tiles = [ca.crop((0, 0, w, h)), cb.crop((0, 0, w, h)), diff_img]
tiles = [t.resize((max(1, w // 2), max(1, h // 2))) for t in tiles]
sheet = Image.new("RGB", (sum(t.width for t in tiles) + 20, tiles[0].height), (30, 30, 30))
x = 0
for t in tiles:
    sheet.paste(t, (x, 0))
    x += t.width + 10
sheet.save(out_png, optimize=True)

def px(layout, key, i):
    return round(layout[key][i] * layout.get("rectScale", 1))


res = {"fullFrame": full, "mainContent": crop, "sizes": {"js": a.size, "leptos": b.size},
       "tableHeightPx": {"js": px(jl, "table", 3), "leptos": px(ll, "table", 3)},
       "tableWidthPx": {"js": px(jl, "table", 2), "leptos": px(ll, "table", 2)},
       "mainContentRect": {"js": jl["mainContent"], "leptos": ll["mainContent"]}, "sheet": out_png}
if js_on_png:
    res["jsPaneOnSize"] = Image.open(js_on_png).size
print(json.dumps(res))
