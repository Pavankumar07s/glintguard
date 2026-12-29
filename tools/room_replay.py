"""Replays a kept room sweep (RoomRecorder.kt: "Save scans on this phone" on) and says where a glint was lost.

  python3 -I tools/room_replay.py FOLDER                                 the list, version 8 against now
  python3 -I tools/room_replay.py FOLDER --compare                       does this Python find the same spots as the phone did?
  python3 -I tools/room_replay.py FOLDER --at VIEW X Y                   a place in a view (px of the upright 960x1280 picture)
  python3 -I tools/room_replay.py FOLDER --to BEARING ELEVATION          a direction, as in meta.json (0..360, up is +)
  python3 -I tools/room_replay.py --make FOLDER                          writes a small made-up recording, to try this out
  add --old to look through the eyes of version 8

Pictures are never written or shown; they stay where they are.
"""
from __future__ import annotations

import json
import math
import sys
from functools import cached_property
from pathlib import Path

sys.path.insert(0, __file__.rsplit("/", 1)[0])
import cv2  # noqa: E402
import numpy as np  # noqa: E402

from pipeline import ROOM, see  # noqa: E402
from pipeline import _probe  # noqa: E402
from room import (LOOK_LIKE, MIN_LOOK_WINDOWS, MIN_WINDOWS, OLD, OLD_RULES, RULES, Sweep, angle_diff, angles_to_pixel, angular_sep, forward,  # noqa: E402
                  pixel_to_angles)

MAIN_LIST = 5  # verdict.ts MAX_UNSURE: what a room shows before "fainter glints", all rounds together


class Kept:
    """One view of a recording; its files are read when they are needed."""
    lit2 = None

    def __init__(self, folder: Path, k: int, w: int, h: int):
        self.folder, self.k, self.w, self.h = folder, k, w, h

    def _read(self, name: str) -> np.ndarray:
        return np.fromfile(self.folder / name, np.uint8, self.w * self.h).reshape(self.h, self.w)

    @property
    def lit(self) -> np.ndarray:
        return self._read(f"v{self.k}.nv21")  # the first w*h bytes of NV21 are the luma

    @property
    def vu(self) -> np.ndarray:
        n = self.w * self.h
        return np.fromfile(self.folder / f"v{self.k}.nv21", np.uint8, n // 2, offset=n).reshape(self.h // 2, self.w // 2, 2)

    @property
    def unlit(self) -> np.ndarray:
        return self._read(f"v{self.k}_off.y")


class Recording:
    def __init__(self, folder: str):
        self.folder = Path(folder)
        self.meta = json.loads((self.folder / "meta.json").read_text())
        self.focal = float(self.meta["focalPx"])
        rows = sorted(self.meta["views"], key=lambda v: v["k"])
        if [v["k"] for v in rows] != list(range(len(rows))):
            print("Careful: views are missing in this recording, so windows differ from the phone's.")
        # "late" is what RoomProcessor was given; "matrix" is the better one that the picture of the room uses
        self.views = [(Kept(self.folder, v["k"], v["w"], v["h"]), v.get("late") or v.get("matrix")) for v in rows]
        self.w, self.h = rows[0]["w"], rows[0]["h"]

    @cached_property
    def phone(self) -> list[dict]:
        return self.meta["result"]["spots"]

    @cached_property
    def shown(self) -> list[dict]:
        return self.meta["result"]["room"]["spots"]


def sweep_of(r: Recording, old: bool) -> Sweep:
    return Sweep(r.views, r.focal, *((OLD, OLD_RULES) if old else (ROOM, RULES)))


def line(q, s: Sweep) -> str:
    f = q.features
    return (f"{q.rank:.2f} (lens {q.like if q.looks else float('nan'):.2f}, detector {q.score:.2f}) {'LOOK' if q in s.strong() else '    '} windows {q.windows:2d} look {q.look_windows:2d}  view {q.view:2d} ({q.px:4.0f},{q.py:5.0f})  "
            f"bearing {q.bearing:5.1f} elevation {q.elevation:5.1f}  peak {f['peak']:5.1f} area {f['area_px']:5.0f} region {f['region_px']:5.0f} crowd {f.get('crowd')}")


def compare(r: Recording) -> None:
    """The phone's spots against the same version here. Lining up uses random numbers, so borderline ones differ."""
    new = any("like" in p for p in r.phone)  # version 8 had no second look
    s = sweep_of(r, not new)
    print(f"recorded by {'the version with the second look' if new else 'version 8'}")
    left = list(s.spots)
    same, off, like = 0, [], []
    for p in r.phone:
        q = min(left, key=lambda q: angular_sep(q.bearing, q.elevation, p["bearing"], p["elevation"]), default=None)
        if q is not None and angular_sep(q.bearing, q.elevation, p["bearing"], p["elevation"]) < 3.5:
            same += 1
            left.remove(q)
            off.append(abs(q.score - p["score"]))
            like.append(abs(q.like - p["like"]) if new else 0.0)
    shown = sum(any(angular_sep(q.bearing, q.elevation, p["bearing"], p["elevation"]) < 3.5 for q in s.listed()) for p in r.shown)
    print(f"phone {len(r.phone)} spots, here {len(s.spots)}, the same direction {same}; score differs by {np.median(off) if off else 0:.3f} (median)"
          + (f", likeness to a lens by {np.median(like) if like else 0:.3f}, at most {max(like, default=0):.3f}" if new else ""))
    print(f"shown on the phone {len(r.shown)}, here in the list {shown} of them")


def overview(r: Recording) -> None:
    pitch = [forward(m)[1] for _, m in r.views if m is not None]
    half = math.degrees(math.atan(r.h / 2 / r.focal))
    print(f"{len(r.views)} views; the picture reached from {min(pitch) - half:.0f} to {max(pitch) + half:.0f} degrees up and down, "
          f"in most views {np.median(pitch) - half:.0f} to {np.median(pitch) + half:.0f}")
    for old in (True, False):
        s = sweep_of(r, old)
        kept = s.kept()
        print(f"\n{'version 8' if old else 'now'}: {len(s.spots)} spots, {len(kept)} in {MIN_WINDOWS} windows or more, {len(s.listed())} in the list, "
              f"{len(s.strong())} look closer; {sum(w.n - len(w.result.aligned_views) for w in s.windows)} times a view was not lined up in a window")
        for q in s.listed():
            print("  " + line(q, s))


REACH = 8.0  # work-scale px: "at that place"


def places(r: Recording, sweep: Sweep, view: int | None, x: float, y: float, to: tuple[float, float] | None) -> dict[int, tuple[float, float]]:
    """Where the thing should be in every view, in full px. From one view it is followed by the glint itself where there is
    one, else by the rotation sensor: near things then move away from it by up to a few degrees (the arm)."""
    if to is None:
        to = pixel_to_angles(r.views[view][1], x, y, r.w, r.h, r.focal)
    out = {}
    for k, (_, m) in enumerate(r.views):
        at = angles_to_pixel(m, *to, r.w, r.h, r.focal) if m is not None else None
        if at and 0 <= at[0] < r.w and 0 <= at[1] < r.h:
            out[k] = at
    if view is not None:
        out[view] = (x, y)
        s = sweep.p["work_scale"]
        for win in sweep.windows:
            for t in win.result.tracks:
                if any(win.start + b.view == view and math.hypot(b.x - x * s, b.y - y * s) < REACH for b in t.blobs):
                    out.update({win.start + b.view: (b.x / s, b.y / s) for b in t.blobs if win.start + b.view != view})
    return out


def in_view(v, at: tuple[float, float], p) -> tuple[str, bool]:
    """What one view alone makes of that place: (words, there is a blob)."""
    s = p["work_scale"]
    got = see(0, v, p)
    x, y = at[0] * s, at[1] * s
    xi, yi = int(x), int(y)
    r = int(REACH)
    lit = got.lit[max(0, yi - r):yi + r + 1, max(0, xi - r):xi + r + 1]
    un = cv2.resize(v.unlit, None, fx=s, fy=s, interpolation=cv2.INTER_AREA)[max(0, yi - r):yi + r + 1, max(0, xi - r):xi + r + 1]
    top = _probe(got.tophat, x, y, r)
    need = got.threshold
    words = f"torch on {lit.max():3d} at most, off {un.max():3d}; stands out by {top:3.0f}, needs {need:3.0f}"
    near = [b for b in got.blobs if math.hypot(b.x - x, b.y - y) < REACH]
    if near:
        b = max(near, key=lambda b: b.peak)
        return f"{words}; blob peak {b.peak:.0f} area {b.area} region {b.region} aspect {b.aspect:.1f}", True
    if lit.max() >= 250 and top < need:
        return f"{words}; NO BLOB: the surroundings are as white as the picture can get", False
    if top < need:
        return f"{words}; NO BLOB: too weak against its surroundings", False
    return f"{words}; NO BLOB within {REACH:.0f} work px: what stands out here lies further away, or is too big ({p['max_area']} work px at most)", False


def explain(r: Recording, view: int | None, x: float, y: float, to, old: bool) -> str:
    """Prints the way of that place through the detector. -> the step where it ended"""
    sweep = sweep_of(r, old)
    p, s = sweep.p, sweep.p["work_scale"]
    at = places(r, sweep, view, x, y, to)
    if not at:
        pitch = [forward(m)[1] for _, m in r.views if m is not None]
        print(f"No view has that direction in it (the phone pointed {min(pitch):.0f} to {max(pitch):.0f} degrees up or down).")
        return "never in the picture"
    print(f"In {len(at)} views: {min(at)} to {max(at)}\n\n1. each view")
    blobs = 0
    for k in sorted(at):
        words, ok = in_view(r.views[k][0], at[k], p)
        blobs += ok
        print(f"  view {k:2d} ({at[k][0]:4.0f},{at[k][1]:5.0f}) {words}")
    if not blobs:
        return "no view has a blob there"
    print("\n2. each window")
    alive: set[tuple[int, int]] = set()
    why: dict[str, int] = {}
    for w in sweep.windows:
        inside = [k for k in range(w.start, w.start + w.n) if k in at]
        if not inside:
            continue
        lost = [w.start + k for k in range(w.n) if k not in w.result.aligned_views]
        print(f"  window {w.start}-{w.start + w.n - 1}" + (f"; not lined up: {lost}" if lost else ""))
        found = [t for t in w.result.tracks if any(w.start + b.view in at and math.hypot(b.x - at[w.start + b.view][0] * s, b.y - at[w.start + b.view][1] * s) < REACH
                                                   for b in t.blobs)]
        if not found:
            why["not a glint of its own in the window"] = why.get("not a glint of its own in the window", 0) + 1
            print("      nothing: no blob, or a stronger one right next to it was kept instead")
        for t in sorted(found, key=lambda t: (t.dropped is not None, -t.score))[:3]:
            f = t.features
            print(f"      {t.score:.2f} {t.band if not t.dropped else 'DROPPED: ' + t.dropped}  [seen {f['views_seen']}/{f['views_total']}, peak {f['peak']}, "
                  f"area {f['area_px']:.0f}, region {f['region_px']:.0f}, isolation {f['isolation']}, off {f['unlit_level']}, drift {f['drift_px']}, crowd {f.get('crowd', '-')}]")
            if t.dropped:
                why[t.dropped] = why.get(t.dropped, 0) + 1
            elif t.band != "ordinary":
                alive.add((w.start, t.id))
            else:
                why["score too low"] = why.get("score too low", 0) + 1
    if not alive:
        return "dropped in every window: " + ", ".join(f"{k} ({n}x)" for k, n in sorted(why.items(), key=lambda x: -x[1]))
    print("\n3. the list")
    mine = [q for q in sweep.spots if alive & set(q.joined)]
    listed, end = sweep.listed(), "?"
    for q in sorted(mine, key=lambda q: listed.index(q) if q in listed else 999):
        away = min((math.hypot(q.at[k][0] / (2 * s) - at[k][0], q.at[k][1] / (2 * s) - at[k][1]) for k in at if k in q.at), default=None)
        if q in listed:
            i = listed.index(q) + 1
            step = f"in the list, number {i} of {len(listed)}" + (" (look closer)" if q in sweep.strong() else "")
            if i > MAIN_LIST:
                step += f"; the room's page shows {MAIN_LIST} and puts the rest under 'fainter glints'"
        elif q.windows < MIN_WINDOWS:
            step = f"left out: only {q.windows} window, {MIN_WINDOWS} are needed" + (f", or a likeness of {LOOK_LIKE}" if q.looks else "")
        else:
            step = f"left out: the list ends at {sweep.rules['max_list']}, this is number {1 + sorted(sweep.kept(), key=lambda k: -k.rank).index(q)} by rank"
        if q.looks and q.like < LOOK_LIKE:
            step += f"; its likeness to a lens is {q.like:.2f}, look closer needs {LOOK_LIKE}"
        if q.look_windows < MIN_LOOK_WINDOWS and q not in sweep.strong():
            step += f"; {q.look_windows} windows said look closer, {MIN_LOOK_WINDOWS} are needed for that"
        if away is None or away > 2 * REACH / s:
            step += "; its mark is on something stronger next to it"
        print(f"  {line(q, sweep)}\n      {step}")
        for k, one in sorted(q.looks.items()):
            print(f"        second look, view {k:2d}: " + ("too near the edge" if one is None else
                  f"like {one.like:.2f} = pin {one.pin:.2f} colour {one.colour:.2f}, disc {one.disc:.2f}; {one.area} px, aspect {one.aspect:.1f}, dark around {one.dark:.2f}, at ({one.x:.0f},{one.y:.0f})"))
        end = step if end == "?" else end
    return end


def make(folder: Path) -> tuple[int, float, float]:
    """A made-up recording of a quarter turn with one lens and some other glints. -> where the lens is"""
    from synth import RF, Glint, RoomScene, pose
    s = RoomScene(3, ambient=0.02, bed="white")
    s.glints = [Glint(s.on_surface(20, -30), 90, True, 0.02)] + [Glint(s.on_surface(b, e), f) for b, e, f in ((-10, -5, 60), (45, -20, 200), (60, 3, 40))]
    views, where, _ = s.sweep([5.2 * k - 20 for k in range(18)])
    folder.mkdir(parents=True, exist_ok=False)
    rows = []
    for k, (v, m) in enumerate(views):
        lit, off = (cv2.resize(i, None, fx=2, fy=2, interpolation=cv2.INTER_LINEAR) for i in (v.lit, v.unlit))
        lit.tofile(folder / f"v{k}.nv21")
        with open(folder / f"v{k}.nv21", "ab") as f:
            f.write(bytes([128]) * (lit.size // 2))
        off.tofile(folder / f"v{k}_off.y")
        rows.append({"matrix": m.tolist(), "late": m.tolist(), "startBearing": forward(views[0][1])[0], "about": {}, "k": k, "w": lit.shape[1], "h": lit.shape[0]})
    r = {"id": folder.name, "device": "made up", "focalPx": 2 * RF, "views": rows, "lost": 0, "result": {"spots": [], "room": {"spots": []}}}
    (folder / "meta.json").write_text(json.dumps(r))
    k = next(i for i in range(len(where)) if where[i][0] and abs(angle_diff(forward(views[i][1])[0], 20)) < 6)
    return k, 2 * where[k][0][0], 2 * where[k][0][1]


def main(a: list[str]) -> None:
    old = "--old" in a
    a = [x for x in a if x != "--old"]
    if a[:1] == ["--make"] and len(a) == 2:
        k, x, y = make(Path(a[1]))
        return print(f"Made. The lens: --at {k} {x:.0f} {y:.0f}")
    if len(a) not in (1, 2, 4, 5) or a[0].startswith("-"):
        return print(__doc__)
    r = Recording(a[0])
    if len(a) == 1:
        overview(r)
    elif a[1] == "--compare":
        compare(r)
    elif a[1] == "--at" and len(a) == 5:
        print("\nENDED:", explain(r, int(a[2]), float(a[3]), float(a[4]), None, old))
    elif a[1] == "--to" and len(a) == 4:
        print("\nENDED:", explain(r, None, 0, 0, (float(a[2]), float(a[3])), old))
    else:
        print(__doc__)


if __name__ == "__main__":
    main(sys.argv[1:])
