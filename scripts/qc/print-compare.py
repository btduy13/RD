"""Compares the PDFs two shells saved for scenarios/tauri-print.js, page by page.

    python scripts/qc/print-compare.py <electron dir> <tauri dir> [--dpi 100] [--threshold 32] [--diff-dir <dir>]

Each page is rasterized with PyMuPDF at --dpi on white. A pixel counts as different when an RGB channel differs by
more than --threshold of 255; `strictPct` also reports any difference at all. Electron 31 (Chromium 126) and WebView2
(Chromium 158) place the same glyphs up to 0.03 pt apart, which changes anti-aliased edge pixels by a few levels
without moving anything a reader can see, hence the threshold. Prints one JSON line per file and exits 1 unless the
electron dir holds at least one PDF, both dirs hold the same file names, every file has the same page count and every
page is under 1% at the threshold.
--diff-dir writes a red-on-grey image of the differing pixels per page (keep it outside the repo: vouchers hold
customer names and amounts).
"""

import argparse
import json
import pathlib
import sys

import pymupdf as fitz
import numpy as np


def pages(path, dpi):
    with fitz.open(path) as doc:
        out = []
        for page in doc:
            pix = page.get_pixmap(dpi=dpi, alpha=False)
            out.append((np.frombuffer(pix.samples, np.uint8).reshape(pix.height, pix.width, 3), page.rect))
        return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("electron")
    ap.add_argument("tauri")
    ap.add_argument("--dpi", type=int, default=100)
    ap.add_argument("--threshold", type=int, default=32)
    ap.add_argument("--diff-dir")
    args = ap.parse_args()
    lefts = {p.name for p in pathlib.Path(args.electron).glob("*.pdf")}
    rights = {p.name for p in pathlib.Path(args.tauri).glob("*.pdf")}
    ok = bool(lefts)
    if not lefts:
        print(json.dumps({"error": "no PDFs in electron dir"}))
    for name in sorted(lefts | rights):
        left, right = pathlib.Path(args.electron) / name, pathlib.Path(args.tauri) / name
        row = {"file": name}
        if name not in rights or name not in lefts:
            row["error"] = "missing in tauri dir" if name not in rights else "missing in electron dir"
            ok = False
            print(json.dumps(row))
            continue
        a, b = pages(left, args.dpi), pages(right, args.dpi)
        row["pages"] = [len(a), len(b)]
        row["pageSizePt"] = [[round(r.width, 1), round(r.height, 1)] for _, r in (a[:1] + b[:1])]
        ok &= len(a) == len(b)
        row["strictPct"], row["pct"] = [], []
        for i, ((pa, _), (pb, _)) in enumerate(zip(a, b)):
            h, w = max(pa.shape[0], pb.shape[0]), max(pa.shape[1], pb.shape[1])
            canvas = np.full((2, h, w, 3), 255, np.uint8)
            canvas[0, : pa.shape[0], : pa.shape[1]] = pa
            canvas[1, : pb.shape[0], : pb.shape[1]] = pb
            delta = np.abs(canvas[0].astype(np.int16) - canvas[1].astype(np.int16)).max(axis=2)
            strict = float((delta > 0).mean() * 100)
            row["strictPct"].append(round(strict, 3))
            pct = float((delta > args.threshold).mean() * 100)
            row["pct"].append(round(pct, 3))
            ok &= pct < 1.0
            if args.diff_dir:
                out = canvas[0].mean(axis=2, keepdims=True).repeat(3, axis=2).astype(np.uint8) // 2 + 127
                out[delta > args.threshold] = [255, 0, 0]
                pathlib.Path(args.diff_dir).mkdir(parents=True, exist_ok=True)
                fitz.Pixmap(fitz.csRGB, w, h, out.tobytes(), False).save(
                    str(pathlib.Path(args.diff_dir) / f"{left.stem}-p{i + 1}.png")
                )
        print(json.dumps(row))
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    main()
