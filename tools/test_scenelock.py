"""Finding a place again from somewhere else, on a made-up room:  python3 -I tools/test_scenelock.py

A furnished room is drawn once all the way round, as the room picture has it, and then as a phone sees it from other places:
further aside, two and three times nearer, tilted, with noise and blur. Everything is known, so the error can be measured. The
worst that can happen is a lock on another place: that is looked for with repeated patterns, blank walls, another room, and finds
on plain furniture in front of busy walls.

The sums are those of tools/scene_lock.py, the twin of SceneLock.kt; the constants of the two are compared here. The Kotlin code
itself is NOT run by this. With kept sweeps in ../work/roomraw (private, not in the repository) it also tries real frames; no
picture is written or shown. No promise about other rooms.
"""
import json
import math
import re
import sys
import time
from pathlib import Path

sys.path.insert(0, __file__.rsplit("/", 1)[0])
import cv2  # noqa: E402
import numpy as np  # noqa: E402

import scene_lock as S  # noqa: E402
import test_roompano as T  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
KOTLIN = ROOT / "modules/glint/android/src/main/java/expo/modules/glint/SceneLock.kt"
PRIVATE = ROOT.parent / "work/roomraw"
W, H, F = 480, 640, 452.4
TOP, HIGH = 20.0, 67.5
fails = 0


def check(name, ok, info=""):
    global fails
    fails += not ok
    print(f"{name}: {'OK' if ok else 'FAIL'} {info}")


def constants():
    """The same names have the same numbers on both sides."""
    if not KOTLIN.exists():
        check("SceneLock.kt is there", False)
        return
    kt = {n: float(v.replace("_", "")) for n, v in re.findall(r"const val ([A-Z_]+) = (-?[\d._]+)", KOTLIN.read_text())}
    py = {n: float(v) for n, v in vars(S).items() if n.isupper() and isinstance(v, (int, float))}
    check("the same constants as SceneLock.kt", kt == py, ", ".join(sorted(f"{n} {py.get(n)}/{kt.get(n)}" for n in py.keys() | kt.keys() if py.get(n) != kt.get(n))))


# ------------------------------------------------------------------------------------------------ the made-up room

YY, XX = np.mgrid[0:H, 0:W].astype(np.float32)
RAYS = np.stack([(XX + .5 - W / 2) / F, (YY + .5 - H / 2) / F, np.ones_like(XX)], -1)


def band_of(room, eye, width=4096):
    out = np.zeros((width * 3 // 16, width), np.uint8)
    el = TOP - (np.arange(len(out)) + .5) * HIGH / len(out)
    for x in range(0, width, 512):
        a, e = np.meshgrid((np.arange(x, x + 512) + .5) * 360 / width, el)
        out[:, x:x + 512] = np.clip(room.shade(eye, T.unit(a, e).astype(np.float32)), 3, 255)
    return out


def rolled(rel, el, roll):
    r, d, f = S.axes(rel, el)
    c, s = math.cos(math.radians(roll)), math.sin(math.radians(roll))
    return np.stack([c * r + s * d, -s * r + c * d, f])


def photo(room, at, rows, seed=0, blur=.6, noise=3.0):
    v = RAYS @ rows
    v = (v / np.linalg.norm(v, axis=-1, keepdims=True)).astype(np.float32)
    im = cv2.GaussianBlur(room.shade(at, v).astype(np.float32), (0, 0), blur)
    return np.clip(im + np.random.default_rng(seed).normal(0, noise, im.shape), 0, 255).astype(np.uint8)


def towards(p, at):
    d = p - at
    return math.degrees(math.atan2(d[0], d[1])), math.degrees(math.asin(d[2] / np.linalg.norm(d)))


def error(lock, rows, at, p):
    a = np.array([(lock.x + .5 - W / 2) / F, (lock.y + .5 - H / 2) / F, 1.0]) @ rows
    b = p - at
    return math.degrees(math.acos(min(1.0, a @ b / np.linalg.norm(a) / np.linalg.norm(b))))


EYE = np.array([0.0, 0.0, T.EYE])


def hit(room, rel, el):
    d = T.unit(rel, el).astype(np.float32)[None]
    return EYE + float(room.hit(EYE, d)[0][0]) * d[0]


def busy(seed, n=2200):
    """What hangs, lies and stands about: many sizes, dark on light and the other way round."""
    r = np.random.default_rng(seed)
    im = T.texture(seed).astype(np.float32)
    for _ in range(420):
        x, y, c = int(r.integers(0, n)), int(r.integers(0, n)), float(r.integers(15, 245))
        a, b, turn = int(r.integers(8, 110)), int(r.integers(8, 110)), float(r.uniform(0, 180))
        if r.random() < .5:
            cv2.ellipse(im, (x, y), (a, b), turn, 0, 360, c, -1, cv2.LINE_AA)
        else:
            cv2.fillPoly(im, [cv2.boxPoints(((x, y), (2 * a, 2 * b), turn)).astype(np.int32)], c, cv2.LINE_AA)
    return np.clip(im, 5, 250).astype(np.uint8)


def lived_in():
    room = T.bedroom()
    room.tex = [busy(200 + k) for k in range(6)]
    room.boxes = [(a, b, room.tex[(k + 2) % 6][::-1, ::-1]) for k, (a, b, _) in enumerate(room.boxes)]
    return room


def made_up():
    room = lived_in()
    band = band_of(room, EYE)

    def metres(v):
        return room.hit(EYE, v.astype(np.float32))[0]
    t0 = time.time()
    finds = {"on the bed": (75.0, -30.0), "on the desk": (12.0, -22.0), "on the chair": (182.0, -28.0)}
    rooms = {n: S.Room(band, TOP, HIGH, *to, metres) for n, to in finds.items()}
    print(f"   three finds of a room learned in {time.time() - t0:.1f} s")
    errors, missed, wide, step, turn = [], [], [], [], []
    n = 0
    for name, to in finds.items():
        p = hit(room, *to)
        for k, (side, near, roll, dx, dy) in enumerate([(0, 1, 0, 0, 0), (.35, 1, 5, 6, 4), (-.4, 1, -12, -8, 0), (.25, .6, 15, 5, -6), (-.2, .45, 25, 0, 5), (.1, .35, -25, 3, 3)]):
            way = p - EYE
            across = np.array([way[1], -way[0], 0]) / np.hypot(way[0], way[1])
            at = p - way * near + across * side
            at[2] = max(at[2], p[2] + .3)
            rel, el = towards(p, at)
            rows = rolled(rel + dx, el + dy, roll)
            o = S.look(photo(room, at, rows, k), F, rooms[name])
            n += 1
            if o.lock is None or not o.lock.sure:
                missed.append(f"{name} {k}")
                continue
            errors.append(error(o.lock, rows, at, p))
            wide.append(math.degrees(math.acos(np.clip(T.unit(*to) @ (p - at) / np.linalg.norm(p - at), -1, 1))))
        # looking elsewhere, from elsewhere: the way to what isn't in the picture
        for k, (dx, x, y) in enumerate([(50, .3, .2), (-55, -.3, .25)]):
            at = EYE + np.array([x, y, 0.05])
            rel, el = towards(p, at)
            rows = rolled(rel + dx, -14, 4)
            o = S.look(photo(room, at, rows, 20 + k), F, rooms[name])
            if o.facing is not None and o.facing.at is not None:
                step.append(np.linalg.norm(o.facing.at - (at - EYE)))
                turn.append(abs(S.wrap(o.facing.rel - rel - dx)))
                if o.lock is not None and o.lock.sure:
                    errors.append(error(o.lock, rows, at, p))
    check("found again in most frames", len(missed) <= n / 4, f"{n - len(missed)} of {n}, missed: {missed}")
    check("and in the right place", max(errors) < 6 and np.median(errors) < 1.5, f"median {np.median(errors):.1f}, at most {max(errors):.1f} degrees; the old direction was up to {max(wide):.0f} off")
    check("where the person stands", len(step) >= 4 and np.median(step) < .1 and np.median(turn) < 2, f"{len(step)} of 6" + (f", median {np.median(step) * 100:.0f} cm and {np.median(turn):.1f} degrees" if step else ""))

    # a room without a distance map: the wall behind a thing must not pass for the thing
    bare_errors, asked = [], 0
    for name in ("on the chair",):
        to = finds[name]
        p, r = hit(room, *to), S.Room(band, TOP, HIGH, *to)
        for k, (side, near) in enumerate([(0, 1), (.35, 1), (.25, .6), (-.2, .45)]):
            way = p - EYE
            at = p - way * near + np.array([way[1], -way[0], 0]) / np.hypot(way[0], way[1]) * side
            at[2] = max(at[2], p[2] + .3)
            rows = rolled(*towards(p, at), 8)
            o = S.look(photo(room, at, rows, k), F, r)
            asked += 1
            if o.lock is not None and o.lock.sure:
                bare_errors.append(error(o.lock, rows, at, p))
    check("without distances never the wall behind it", len(bare_errors) >= 1 and max(bare_errors) < 6, f"{len(bare_errors)} of {asked} locks, errors {[round(e, 1) for e in bare_errors]}")

    # nothing of it to see
    bad = said = 0
    other = T.Furnished((-1.6, -2.2, 0), (2.4, 1.7, 2.5), 71, T.FURNITURE[1:4])
    blank = np.clip(np.random.default_rng(1).normal(120, 4, (H, W)), 0, 255).astype(np.uint8)
    bare = T.bedroom()
    seen = [blank, cv2.GaussianBlur(blank, (0, 0), 3), np.zeros((H, W), np.uint8)] + [photo(other, EYE, rolled(a, -15, 0), a) for a in range(0, 360, 120)] + [photo(bare, EYE, rolled(a, -15, 0), a) for a in range(30, 360, 180)]
    for r in rooms.values():
        for im in seen:
            o = S.look(im, F, r)
            bad += o.lock is not None and o.lock.sure
            said += o.facing is not None
    check("silent in another room and in front of nothing", bad == 0 and said == 0, f"{len(rooms) * len(seen)} frames, {bad} locks, {said} directions")

    # by its own photo only
    to = finds["on the bed"]
    p = hit(room, *to)
    big = cv2.resize(photo(room, EYE, rolled(*to, 0), 5, noise=0), None, fx=2, fy=2, interpolation=cv2.INTER_LINEAR)
    cut = S.cut_out(big[H - 120:H + 120, W - 120:W + 120].copy(), 119.5, 119.5, 2 * F)
    got = []
    for near, roll in ((.7, 10), (.5, -20)):
        at = p - (p - EYE) * near
        rows = rolled(*towards(p, at), roll)
        o = S.look(photo(room, at, rows, 9), F, None, cut)
        if o.lock is not None and o.lock.sure and o.lock.by == "thing":
            got.append(error(o.lock, rows, at, p))
    check("by its own photo", len(got) >= 1 and max(got) < 2, f"{len(got)} of 2, errors {[round(e, 1) for e in got]}")
    check("not by it in another room", all(S.look(im, F, None, cut).lock is None for im in seen))


def plain_things():
    """A find on plain furniture in front of busy walls: nothing of the thing itself can be recognised, only the wall behind it, and
    that is up to 26 degrees elsewhere after a step. Rooms, finds and places are by chance, but always the same ones. In other such
    rooms without distances 2 locks in 192 frames were still wrong, by up to 14 degrees; it is silent there nearly always."""
    got = {"with": [], "without": []}
    base, old, turns, n = [], [], [], 0
    for seed in (901, 5203):
        r = np.random.default_rng(seed)
        room = T.Furnished((-1.9, -1.9, 0), (2.2, 2.0, 2.6), seed, [(a, b, True) for a, b, _ in T.FURNITURE])
        room.tex = [busy(seed * 7 + k) for k in range(6)]
        band = band_of(room, EYE)
        for _ in range(2):
            while True:
                to = r.uniform(0, 360), r.uniform(-40, 0)
                far, _, box = room.meet(EYE, T.unit(*to).astype(np.float32)[None])
                if box[0] >= 0:
                    break
            p = EYE + float(far[0]) * T.unit(*to)
            rooms = {"with": S.Room(band, TOP, HIGH, *to, lambda v: room.hit(EYE, v.astype(np.float32))[0]), "without": S.Room(band, TOP, HIGH, *to)}
            for k in range(6):
                for _ in range(50):
                    at = EYE + np.array([r.uniform(-1, 1), r.uniform(-1, 1), r.uniform(-.2, .1)])
                    d = (p - at) / np.linalg.norm(p - at)
                    free = all(at > room.lo + .15) and all(at < room.hi - .15) and not any(all(at > a - .1) and all(at < b + .1) for a, b, _ in room.boxes)
                    if free and np.linalg.norm(p - at) > .5 and float(room.hit(at, d.astype(np.float32)[None])[0][0]) > .97 * np.linalg.norm(p - at):
                        break
                else:
                    continue
                rel, el = towards(p, at)
                rows = rolled(rel + r.uniform(-14, 14), max(-70, el + r.uniform(-12, 12)), r.uniform(-18, 18))
                im = photo(room, at, rows, k)
                n += 1
                old.append(math.degrees(math.acos(np.clip(T.unit(*to) @ d, -1, 1))))
                for name, one in rooms.items():
                    o = S.look(im, F, one)
                    if o.lock is not None and o.lock.sure:
                        got[name].append(error(o.lock, rows, at, p))
                    if o.lock is not None and name == "without":
                        base.append(error(o.lock, rows, at, p))
                    if name == "with" and o.facing is not None:
                        turns.append((o.facing.at is not None, abs(float(S.wrap(o.facing.rel - math.degrees(math.atan2(rows[2, 0], rows[2, 1])))))))
    info = f"the wall behind was recognised in {sum(e > 6 for e in base)} of {n} frames, up to {max(base):.0f} degrees off"
    check("a find on plain furniture, no distances: never sure of the wall behind it", sum(e > 6 for e in base) >= 5 and all(e < 6 for e in got["without"]), f"{len(got['without'])} sure; {info}")
    check("the same with distances", len(got["with"]) >= 3 and max(got["with"]) < 5, f"{len(got['with'])} sure of {n}, at most {max(got['with'], default=0):.1f} degrees; the old direction was up to {max(old):.0f} off")
    check("with distances facing only with the standing place", len(turns) >= 5 and all(a for a, _ in turns) and max(t for _, t in turns) < 3, f"{len(turns)} of {n}, at most {max((t for _, t in turns), default=0):.1f} degrees")


def patterns():
    """The same tile again and again on every wall: it may be found, but never in a wrong place."""
    room = T.Room((-2, -2, 0), (2.2, 2.4, 2.6), 31)
    one = T.texture(5)[200:400, 200:400]        # 40 cm
    room.tex = [np.tile(one, (11, 11)) for _ in range(6)]
    band = band_of(room, EYE)
    wrong = found = n = 0
    for rel, el in ((130.0, -25.0),):
        r, p = S.Room(band, TOP, HIGH, rel, el), hit(room, rel, el)
        for k in range(6):
            at = EYE + np.array([.3 * math.cos(k), .3 * math.sin(k), 0])
            a, e = towards(p, at)
            rows = rolled(a + k * 60, e, 0)
            o = S.look(photo(room, at, rows, k), F, r)
            n += 1
            if o.lock is not None and o.lock.sure:
                found += 1
                wrong += error(o.lock, rows, at, p) > 8
    check("a repeated pattern never leads elsewhere", wrong == 0, f"{n} frames, {found} locks, {wrong} wrong")


# ------------------------------------------------------------------------------------------------ real frames, if they are here

def real():
    folders = [PRIVATE / f"room_20261228_{n}" for n in ("180206", "224557")]
    if not all((f / "meta.json").exists() for f in folders):
        print("real frames: skipped, the private recordings are not here")
        return
    band, poses, top, high, focal = band_from(folders[0])
    _, other, _, _, _ = band_from(folders[1], paint=False)

    def view(folder, k):
        return np.fromfile(folder / f"v{k}.nv21", np.uint8, 960 * 1280).reshape(1280, 960)
    errors, n, apart, far, m = [], 0, [], 0, 0
    rng = np.random.default_rng(4)
    for rel, el in ((100.0, -26.0), (150.0, -14.0)):
        room = S.Room(band, top, high, rel, el)
        # the sweep itself, nearer and tilted
        for k, (rows, at, q) in poses.items():
            d = T.ray(rows, at, q(rel, el), np.array([rel]), np.array([el]))[0]
            u, v = 479.5 + focal * d[0] / d[2], 639.5 - focal * d[1] / d[2]
            if d[2] < .5 or not (150 < u < 810 and 200 < v < 1080):
                continue
            for zoom, roll in ((2, 20), (3, -25))[k % 2:][:1]:
                z = cv2.getRotationMatrix2D((u, v), roll, zoom / 2)
                z[:, 2] += (W / 2 + rng.uniform(-90, 90) - u, H / 2 + rng.uniform(-120, 120) - v)
                im = cv2.warpAffine(view(folders[0], k), z, (W, H), flags=cv2.INTER_LINEAR)
                im = np.clip(cv2.GaussianBlur(im, (0, 0), .7) + rng.normal(0, 3, im.shape), 0, 255).astype(np.uint8)
                o = S.look(im, focal / 2 * zoom, room)      # the picture is cut out: its middle isn't the lens's, the find's place is right all the same
                n += 1
                if o.lock is not None and o.lock.sure:
                    x = z[:, :2] @ (u, v) + z[:, 2]
                    errors.append(math.degrees(math.hypot(o.lock.x - x[0], o.lock.y - x[1]) / (focal / 2 * zoom)))
        # the other sweep, hours later and from elsewhere: every frame has to point to the same place
        dirs = []
        for k, (rows, at, q) in other.items():
            o = S.look(cv2.resize(view(folders[1], k), (W, H), interpolation=cv2.INTER_AREA), focal / 2, room)
            m += 1
            if o.lock is not None and o.lock.sure:
                a = np.array([(o.lock.x + .5 - W / 2) / (focal / 2), -(o.lock.y + .5 - H / 2) / (focal / 2), 1.0]) @ rows
                dirs.append(a / np.linalg.norm(a))
        if dirs:
            mid = np.median(dirs, 0)
            off = np.degrees(np.arccos(np.clip(np.array(dirs) @ mid / np.linalg.norm(mid), -1, 1)))
            apart += list(off)
            far += int((off > 15).sum())    # the arm alone moves near things by up to 10
    check("real, nearer and tilted", len(errors) >= .7 * n and max(errors) < 5, f"{len(errors)} of {n}, median {np.median(errors):.1f}, at most {max(errors):.1f} degrees")
    check("real, the other sweep: no frame points elsewhere", len(apart) >= 5 and far == 0, f"{len(apart)} locks in {m} frames, median {np.median(apart):.1f}, at most {max(apart):.1f} degrees from their middle")


def band_from(folder, paint=True):
    meta = json.loads((folder / "meta.json").read_text())
    f, start = meta["focalPx"], meta["views"][0]["startBearing"]
    rows = [T.rows_of(np.array(v["matrix"]).reshape(3, 3), start) for v in meta["views"]]
    keep = T.choose([(T.bearing(r), math.degrees(math.asin(r[2, 2])), v["about"]["lit"]["gyroSpeed"] * .02 * f, v["about"]["lit"]["sharpness"]) for r, v in zip(rows, meta["views"])])
    if not paint:
        return None, {meta["views"][k]["k"]: (rows[k], None, None) for k in keep}, 0, 0, f
    b = T.Band([T.View(np.fromfile(folder / f"v{meta['views'][k]['k']}.nv21", np.uint8, 960 * 1280).reshape(1280, 960), rows[k], meta["views"][k]["k"], f) for k in keep])
    img = np.hstack([b.paint(b.width, b.top, b.height, x, x + 1024)[0] for x in range(0, b.width, 1024)])

    def near(rel, el):
        return b.field.at(np.array([rel]), np.array([el]))
    return img, {v: (b.solved[0][k], b.solved[1][k], near) for v, k in b.by.items()}, b.top, b.high, f


def main():
    t0 = time.time()
    cv2.setNumThreads(3)
    constants()
    made_up()
    plain_things()
    patterns()
    print(f"   made-up rooms: {time.time() - t0:.0f} s")
    real()
    print(f"   {time.time() - t0:.0f} s")
    print("ALL OK" if not fails else f"{fails} FAILED")
    return 1 if fails else 0


if __name__ == "__main__":
    sys.exit(main())
