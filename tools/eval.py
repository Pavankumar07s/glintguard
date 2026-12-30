"""Evaluate GlintGuard vs the brightness-only baseline on labelled real scans.

  python3 -I tools/eval.py                # all labelled scans
  python3 -I tools/eval.py --debug        # also write overlays to data/debug/
Labels come from tools/label.py (lens points in view-0 full-res pixels; empty list = decoys only).
"""
import json
import sys
from collections import defaultdict

sys.path.insert(0, __file__.rsplit("/", 1)[0])
import cv2  # noqa: E402
import numpy as np  # noqa: E402

from pipeline import PARAMS, analyze, brightness_baseline, draw, flagged  # noqa: E402
from scanio import DATA, all_scans, load_labels  # noqa: E402

R = 40  # px tolerance at full res for "this flag is the lens" (labels are finger taps, ~15-25 px off)
debug = "--debug" in sys.argv
labels = load_labels()
rows = []
per_host = defaultdict(lambda: defaultdict(int))
for scan in all_scans():
    if scan.id not in labels:
        continue
    lab = labels[scan.id]
    lenses = lab["lenses"]
    res = analyze(scan.views)
    s = res.scale
    flags = flagged(res)
    gg_pts = [(t.x0 / s, t.y0 / s) for t in flags]
    base_pts = [(b["x0"] / s, b["y0"] / s) for b in brightness_baseline(scan.views[0])]

    def score(pts):
        # One mark counts for one lens only: the largest number of pairs, so the order of taps and marks doesn't matter
        taken = {}  # mark -> lens

        def give(i, tried):
            for j, (px, py) in enumerate(pts):
                if j not in tried and np.hypot(px - lenses[i][0], py - lenses[i][1]) < R:
                    tried.add(j)
                    if j not in taken or give(taken[j], tried):
                        taken[j] = i
                        return True
            return False

        hits = sum(give(i, set()) for i in range(len(lenses)))
        fa = sum(not any(np.hypot(px - x, py - y) < R for x, y in lenses) for px, py in pts)
        return hits, fa

    gh, gfa = score(gg_pts)
    bh, bfa = score(base_pts)
    h = per_host[lab.get("host", "unknown")]
    h["scans"] += 1; h["lenses"] += len(lenses); h["gg_hits"] += gh; h["gg_fa"] += gfa; h["base_hits"] += bh; h["base_fa"] += bfa
    rows.append({"scan": scan.id, "host": lab.get("host"), "lenses": len(lenses), "views": res.n_views,
                 "aligned": len(res.aligned_views), "gg_hits": gh, "gg_fa": gfa, "base_hits": bh, "base_fa": bfa})
    print(f"{scan.id} host={lab.get('host')} lenses={len(lenses)} aligned={len(res.aligned_views)}/{res.n_views} "
          f"| GlintGuard hit={gh} fa={gfa} | baseline hit={bh} fa={bfa}")
    if debug:
        out = DATA / "debug"; out.mkdir(exist_ok=True)
        img = scan.views[0].lit_bgr if scan.views[0].lit_bgr is not None else cv2.cvtColor(scan.views[0].lit, cv2.COLOR_GRAY2BGR)
        over = draw(res, img)
        for x, y in lenses:
            cv2.drawMarker(over, (int(x), int(y)), (0, 255, 0), cv2.MARKER_CROSS, 30, 2)
        cv2.imwrite(str(out / f"{scan.id}.jpg"), over)
        (out / f"{scan.id}.json").write_text(json.dumps([{"x": t.x0 / s, "y": t.y0 / s, "score": t.score, "band": t.band,
                                                          "dropped": t.dropped, **t.features} for t in res.tracks], indent=1))

if not rows:
    print("No labelled scans yet: run tools/pull_scans.sh then tools/label.py"); sys.exit(0)

tot = defaultdict(int)
for h in per_host.values():
    for k, v in h.items():
        tot[k] += v
print("\nper host:")
for host, h in per_host.items():
    print(f"  {host:12s} scans={h['scans']:3d} lenses={h['lenses']:3d} | GG hit {h['gg_hits']}/{h['lenses']} fa {h['gg_fa']} "
          f"| base hit {h['base_hits']}/{h['lenses']} fa {h['base_fa']}")
L = max(1, tot["lenses"])
print(f"\nTOTAL scans={tot['scans']} lenses={tot['lenses']}")
print(f"  GlintGuard : hit rate {tot['gg_hits'] / L:.0%}  false alarms/scan {tot['gg_fa'] / tot['scans']:.2f}")
print(f"  Baseline   : hit rate {tot['base_hits'] / L:.0%}  false alarms/scan {tot['base_fa'] / tot['scans']:.2f}")
if tot["base_fa"]:
    print(f"  False-alarm reduction vs baseline: {1 - tot['gg_fa'] / tot['base_fa']:.0%}")
(DATA / "eval_results.json").write_text(json.dumps({"rows": rows, "per_host": per_host, "total": tot, "params": PARAMS}, indent=1))
