"""Self-test on synthetic scans:  python3 -I tools/test_pipeline.py"""
import sys

sys.path.insert(0, __file__.rsplit("/", 1)[0])
import numpy as np  # noqa: E402

from pipeline import PARAMS, analyze, brightness_baseline, flagged  # noqa: E402
from pipeline import ROOM  # noqa: E402
from room import LOOK_LIKE, MAX_LIST, RULES, Sweep, look_at  # noqa: E402
from room_recall import is_at, scene  # noqa: E402
from synth import RF, make_scan  # noqa: E402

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

# ---- a room sweep (tools/room.py, the twin of RoomProcessor.kt and LensLook.kt)

def check(what: str, ok: bool, more="") -> None:
    global fails
    fails += not ok
    print(f"{'OK  ' if ok else 'FAIL'} {what} {more}")


def patch(colour, at=(60, 60), ground=90.0, disc=0.0, line=False, amp=1.2):
    """A 120 px picture with one point drawn in linear light -> (luma, VU)."""
    yy, xx = np.mgrid[0:120, 0:120].astype(float)
    away = np.abs(xx - at[0]) if line else np.hypot(xx - at[0], yy - at[1])
    light = np.full((120, 120, 3), (ground / 255) ** 2.2) * (1 - 0.9 * (away < disc))[..., None]
    light += amp * np.exp(-away ** 2 / (2 * 2.2 ** 2))[..., None] * np.array(colour)
    rgb = 255 * np.clip(light, 0, 1) ** (1 / 2.2)
    y = rgb @ np.array([0.299, 0.587, 0.114])
    vu = np.stack([(rgb[..., 0] - y) / 1.402, (rgb[..., 2] - y) / 1.772], -1)[::2, ::2] + 128
    return np.rint(y).astype(np.uint8), np.clip(np.rint(vu), 0, 255).astype(np.uint8)


COLOURS = {"white": (1, 1, 1), "red": (1, 0.3, 0.3), "blue": (0.3, 0.4, 1), "green": (0.3, 1, 0.4), "purple": (0.9, 0.3, 1)}
for name, c in COLOURS.items():
    k = look_at(*patch(c), 63, 57)
    # White, on light ground, without a dark disc is the hardest: it ends just below "look closer", but high in the list
    least = 0.5 if name == "white" else LOOK_LIKE
    check(f"a small {name} point is like a lens, also without a dark disc", k.like >= least and np.hypot(k.x - 60, k.y - 60) < 2, f"{k.like:.2f}")
    check(f"... and more so in a dark disc ({name})", (d := look_at(*patch(c, disc=12), 63, 57).like) > k.like, f"{d:.2f}")
check("without any colour information it still is", look_at(patch((1, 1, 1))[0], None, 60, 60).like >= 0.5)
# A lens in its housing: a dark round disc with something lighter all around
yy, xx = np.mgrid[0:120, 0:120].astype(float)
point = 170 * np.exp(-((xx - 60) ** 2 + (yy - 60) ** 2) / (2 * 1.5 ** 2))
GROUNDS = {"on plain dark cloth": 20 + 0 * xx, "beside a light thing": np.where(xx > 67, 90, 20), "in a dark stripe": np.where(np.abs(xx - 60) > 7, 90, 20),
           "in a dark corner": np.where((xx > 67) | (yy > 67), 90, 20), "in the middle of a long dark box": np.where((np.abs(xx - 60) > 7) | (np.abs(yy - 60) > 30), 90, 20)}
noisy = np.random.default_rng(1).normal(0, 3, xx.shape)
seen = lambda light, x=60, y=60: look_at(np.clip(light + noisy, 0, 255).astype(np.uint8), None, x, y)  # noqa: E731
for r in (5, 7, 10, 14):
    k = seen(np.where(np.hypot(xx - 60, yy - 60) > r, 90, 20) + point)
    check(f"a lens in a dark disc of {r} px is seen as one", k.disc > 0.5 and k.like > 0.9, f"{k.disc:.2f}, like {k.like:.2f}")
k = seen(np.where(np.hypot(xx - 60, yy - 60) > 7, 90, 20) + 0.4 * point, 63, 58)
check("also when the housing is as bright as the lens's light, and where it is", k.disc > 0.5 and k.like >= LOOK_LIKE and np.hypot(k.x - 60, k.y - 60) < 1.5, f"like {k.like:.2f}")
k = seen(np.where((np.hypot(xx - 60, yy - 60) > 7) & ((xx > 60) | (np.abs(yy - 60) > 3)), 90, 20) + point)
check("also when a part of the housing is dark", k.disc > 0.5, f"{k.disc:.2f}")
for name, ground in GROUNDS.items():
    k = seen(ground + point)
    check(f"a point {name} is not in a disc", k.disc == 0, f"{k.disc:.2f}")
empty = [look_at(np.clip(np.random.default_rng(i).normal(60, 8, xx.shape), 0, 255).astype(np.uint8), None, 60, 60).disc for i in range(40)]
check("noise alone makes no disc", max(empty) == 0, f"{max(empty):.2f}")
check("a bright line is not", look_at(*patch((1, 1, 1), line=True), 60, 60).like < 0.2)
check("at the edge nothing is said", look_at(*patch((1, 1, 1)), 30, 60) is None)

views, where, _ = scene(1, 1.0, ambient=0.03, bed="white", arm=0.45, texture=1.0, flux=90.0, slant=0.0, others=10, near=0, glare=0)
s = Sweep(views, RF, {**ROOM, "work_scale": 1.0}, RULES)
mine = [i for i, q in enumerate(s.listed()) if is_at(q, where, 0)]
check("a lens in a made-up room is in the list, once", len(mine) == 1, str(mine))
check("the list is never longer than it may be", len(s.listed()) <= MAX_LIST)
print("ALL OK" if not fails else f"{fails} FAILED")
sys.exit(1 if fails else 0)
