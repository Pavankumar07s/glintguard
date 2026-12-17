"""Extract 64x64 lens / decoy crops from labelled scans for the crop classifier.

For every candidate glint the pipeline found (all tracks, including ones it dropped), every view where it was
detected gives one crop with 3 channels: torch-on luma, torch-off luma, (on - off) clipped. Labels:
  1 = the track nearest to a tapped lens (within 40 px; taps are ~15-25 px off)
  0 = every other track further than 60 px from any lens
  (tracks 40-60 px from a lens, or a second track near the same lens, are skipped as ambiguous)

  python3 -I tools/crops.py        ->  data/crops/crops.npz (+ preview sheet data/crops/preview.jpg)
"""
import math
import sys

sys.path.insert(0, __file__.rsplit("/", 1)[0])
import cv2  # noqa: E402
import numpy as np  # noqa: E402

from pipeline import analyze  # noqa: E402
from scanio import DATA, SCANS, load_labels, load_scan  # noqa: E402

HALF = 32
POS_R, NEG_R = 40.0, 60.0


def crop3(view, x: float, y: float) -> np.ndarray | None:
    h, w = view.lit.shape
    xi, yi = int(round(x)), int(round(y))
    if xi - HALF < 0 or yi - HALF < 0 or xi + HALF > w or yi + HALF > h:
        return None
    lit = view.lit[yi - HALF:yi + HALF, xi - HALF:xi + HALF]
    un = view.unlit[yi - HALF:yi + HALF, xi - HALF:xi + HALF]
    diff = np.clip(lit.astype(np.int16) - un.astype(np.int16), 0, 255).astype(np.uint8)
    return np.stack([lit, un, diff], axis=0)  # 3x64x64 uint8


def main():
    labels = load_labels()
    X, Y, G, META = [], [], [], []
    for sid, lab in sorted(labels.items()):
        scan = load_scan(SCANS / sid)
        res = analyze(scan.views)
        s = res.scale
        lenses = lab["lenses"]
        # positive = nearest track per lens (within POS_R)
        pos_ids = set()
        for a, b in lenses:
            best = min(res.tracks, key=lambda t: math.hypot(t.x0 / s - a, t.y0 / s - b), default=None)
            if best is not None and math.hypot(best.x0 / s - a, best.y0 / s - b) < POS_R:
                pos_ids.add(best.id)
        for t in res.tracks:
            d = min((math.hypot(t.x0 / s - a, t.y0 / s - b) for a, b in lenses), default=1e9)
            if t.id in pos_ids:
                y = 1
            elif d > NEG_R:
                y = 0
            else:
                continue  # ambiguous
            for b in t.blobs:
                c = crop3(scan.views[b.view], b.x / s, b.y / s)
                if c is None:
                    continue
                X.append(c); Y.append(y); G.append(sid)
                META.append((sid, t.id, b.view, round(b.x / s), round(b.y / s), t.band, t.dropped or ""))
    X = np.stack(X); Y = np.array(Y); G = np.array(G)
    out = DATA / "crops"
    out.mkdir(exist_ok=True)
    np.savez_compressed(out / "crops.npz", X=X, Y=Y, G=G, META=np.array(META, dtype=object))
    print(f"crops: {len(Y)}  positives: {int(Y.sum())}  negatives: {int((Y == 0).sum())}  scans: {len(set(G))}")
    for sid in sorted(set(G)):
        m = G == sid
        print(f"  {sid}: pos {int(Y[m].sum()):3d}  neg {int((Y[m] == 0).sum()):4d}")
    # preview: first 24 positives and 24 random negatives (torch-on channel)
    rng = np.random.default_rng(0)
    pi = np.where(Y == 1)[0][:24]
    ni = rng.choice(np.where(Y == 0)[0], size=min(24, int((Y == 0).sum())), replace=False)
    def row(idx):
        tiles = [cv2.resize(X[i, 0], (96, 96), interpolation=cv2.INTER_NEAREST) for i in idx]
        tiles += [np.zeros((96, 96), np.uint8)] * (12 - len(tiles))
        return np.hstack(tiles)
    sheet = np.vstack([row(pi[:12]), row(pi[12:24]), np.full((8, 96 * 12), 255, np.uint8), row(ni[:12]), row(ni[12:24])])
    cv2.imwrite(str(out / "preview.jpg"), sheet)


if __name__ == "__main__":
    main()
