"""How often does a sweep find a lens in made-up rooms, before and after?  Real geometry, invented light: these numbers
compare versions of the detector with each other. They are NOT detection rates in real rooms.

  python3 -I tools/room_recall.py [arcs per distance] [processes]
"""
import json
import os
import sys
from multiprocessing import Pool

sys.path.insert(0, __file__.rsplit("/", 1)[0])
os.environ.setdefault("OPENBLAS_NUM_THREADS", "1")
import cv2  # noqa: E402
import numpy as np  # noqa: E402

from pipeline import ROOM  # noqa: E402
from room import OLD, OLD_RULES, RULES, Sweep  # noqa: E402
from synth import RF, Glint, RoomScene, pose, turn_bearings  # noqa: E402

DISTANCES = (0.7, 1.0, 1.5, 2.0, 3.0)
VERSIONS = {"version 8": (OLD, OLD_RULES), "now": (ROOM, RULES)}


def scene(seed: int, distance: float, lens: bool = True, degrees: float = 110.0, **fixed):
    """One arc with a lens near its middle. -> views, positions, what was drawn"""
    rng = np.random.default_rng(1000 + seed)
    x = {"ambient": float(rng.choice([0.003, 0.03, 0.1])), "bed": str(rng.choice(["white", "pattern"])), "arm": float(rng.choice([0.3, 0.45, 0.6])),
         "texture": float(rng.choice([0.3, 1.0])), "flux": float(rng.choice([30, 90])), "slant": float(rng.uniform(0, 40)),
         "others": int(rng.choice([0, 10, 25])), "near": int(rng.choice([0, 0, 3, 6])),
         "glare": int(rng.choice([0, 6, 15])), **fixed}
    s = RoomScene(seed, x["ambient"], x["bed"], x["texture"], x["arm"])
    mid, eye = float(rng.uniform(-20, 20)), np.array([0, 0, s.eye])
    down = max(-42.0, -np.degrees(np.arcsin(min(1.0, 0.92 / distance))))
    ray = lambda b, e: pose(b, e) @ np.array([0, 0, -1.0])  # noqa: E731
    if lens:  # a slanted lens shows less of its opening, and its edge cuts off more
        # `distance` is from the phone, held out at arm's length, when it points that way
        s.glints.append(Glint(eye + s.arm * ray(mid, 0) + ray(mid, down) * distance, x["flux"] * np.cos(np.radians(x["slant"])) ** 3, True, 0.02))
    for _ in range(x["others"]):  # screws, handles, foil: somewhere in the arc
        s.glints.append(Glint(s.on_surface(mid + rng.uniform(-60, 60), rng.uniform(-45, 12)), float(np.exp(rng.uniform(np.log(10), np.log(300))))))
    for _ in range(x["near"]):    # and close to the lens
        s.glints.append(Glint(s.on_surface(mid + rng.uniform(-5, 5), down + rng.uniform(-5, 5)), float(np.exp(rng.uniform(np.log(10), np.log(300))))))
    for _ in range(x["glare"]):   # the torch in tiles, lacquer, a screen: big and very bright
        s.glints.append(Glint(s.on_surface(mid + rng.uniform(-60, 60), rng.uniform(-45, 12)), float(np.exp(rng.uniform(np.log(3e3), np.log(5e4)))),
                              size=float(rng.uniform(0.004, 0.025))))
    views, where, _ = s.sweep(turn_bearings(mid - degrees / 2, degrees, rng))
    return views, where, x


def is_at(spot, where, glint: int) -> bool:
    """Is this spot that glint? By the pictures it was seen in, at least half of them."""
    hits = [any(np.hypot(x - at[0], y - at[1]) < 5 for x, y in xy) for v, xy in spot.seen.items() if (at := where[v][glint])]
    return len(hits) > 0 and sum(hits) >= len(spot.seen) / 2


def measure(views, where, p, rules, lens: bool) -> dict:
    s = Sweep(views, RF, {**p, "work_scale": 1.0}, rules)
    listed, strong = s.listed(), s.strong()
    rank = next((i for i, q in enumerate(listed) if lens and is_at(q, where, 0)), None)
    return {"listed": rank is not None, "top5": rank is not None and rank < 5, "look": rank is not None and listed[rank] in strong,
            "length": len(listed), "looks": len(strong), "real": sum(any(is_at(q, where, g) for g in range(len(where[0]))) for q in listed)}


def one(job):
    cv2.setNumThreads(1)
    seed, distance, versions, fixed = job
    views, where, x = scene(seed, distance, **fixed)
    seen = sum(w[0] is not None for w in where)
    return {"seed": seed, "distance": distance, **x, "in_frame": seen, **{k: measure(views, where, *v, True) for k, v in versions.items()}}


def run(jobs, processes: int):
    with Pool(processes) as pool:
        return pool.map(one, jobs, chunksize=1)


def table(rows, by: str, versions=VERSIONS) -> None:
    print(f"\n{by:>10} {'arcs':>5} " + " ".join(f"{k + ': listed / top 5 / look / length':>46}" for k in versions))
    for v in sorted({r[by] for r in rows}):
        rs = [r for r in rows if r[by] == v]
        cells = []
        for k in versions:
            m = lambda f: np.mean([r[k][f] for r in rs])  # noqa: E731, B023
            cells.append(f"{m('listed'):>20.0%} /{m('top5'):>5.0%} /{m('look'):>5.0%} /{m('length'):>6.1f}")
        print(f"{str(v):>10} {len(rs):>5} " + " ".join(f"{c:>46}" for c in cells))


if __name__ == "__main__":
    n, procs = int(sys.argv[1]) if len(sys.argv) > 1 else 8, int(sys.argv[2]) if len(sys.argv) > 2 else 4
    rows = run([(100 * i + k, d, VERSIONS, {}) for i, d in enumerate(DISTANCES) for k in range(n)], procs)
    print("Made-up rooms: compare the two columns, don't quote them as detection rates.")
    for by in ("distance", "flux", "ambient", "arm", "bed", "near", "others", "glare"):
        table(rows, by)
    if len(sys.argv) > 3:
        json.dump(rows, open(sys.argv[3], "w"), default=float)
