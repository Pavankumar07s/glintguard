"""Self-test on synthetic scans:  python3 -I tools/test_pipeline.py"""
import sys

sys.path.insert(0, __file__.rsplit("/", 1)[0])
import numpy as np  # noqa: E402

from pipeline import PARAMS, analyze, brightness_baseline, flagged  # noqa: E402
from synth import make_scan  # noqa: E402

R = 20  # px tolerance at full res


def near(t, pts, s):
    return any(np.hypot(t[0] / s - x, t[1] / s - y) < R for x, y in pts)


fails = 0
for seed in range(4):
    for has_lens in (True, False):
        views, lenses = make_scan(seed=seed, lens=has_lens)
        res = analyze(views)
        s = res.scale
        flags = flagged(res)
        hit = any(near((t.x0, t.y0), lenses, s) for t in flags)
        fa = [t for t in flags if not near((t.x0, t.y0), lenses, s)]
        base = brightness_baseline(views[0])
        base_fa = [b for b in base if not near((b["x0"], b["y0"]), lenses, s)]
        ok = (hit == has_lens) and not fa
        fails += not ok
        print(f"seed={seed} lens={has_lens}: aligned={res.aligned_views} flagged={len(flags)} hit={hit} "
              f"false_alarms={len(fa)} | baseline spots={len(base)} baseline_fa={len(base_fa)} {'OK' if ok else 'FAIL'}")
        if not ok or seed == 0:
            for t in res.tracks[:6]:
                print(f"   track {t.id} ({t.x0 / s:.0f},{t.y0 / s:.0f}) score={t.score} band={t.band} "
                      f"dropped={t.dropped} {t.features}")
print("ALL OK" if not fails else f"{fails} FAILED")
sys.exit(1 if fails else 0)
