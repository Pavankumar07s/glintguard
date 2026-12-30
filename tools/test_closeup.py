"""A near lens in its barrel, against things that look like one (pipeline.py, barrel_finds):  python3 -I tools/test_closeup.py

Drawn close-ups of five views in a dark room. The thing stands before a textured wall and slides against it, and it turns by
TURN degrees per view as seen from the phone. All sizes in full px."""
import math
import sys

sys.path.insert(0, __file__.rsplit("/", 1)[0])
import cv2  # noqa: E402
import numpy as np  # noqa: E402

from pipeline import PARAMS, ROOM, analyze  # noqa: E402

W, H, N, TURN = 960, 1280, 5, 4.0
YY, XX = np.mgrid[0:H, 0:W].astype(np.float32)
fails = 0


class View:
    lit2 = None


def wall(seed: int) -> np.ndarray:
    rng = np.random.default_rng(seed)
    img = np.full((H, W + 400), 45, np.uint8)
    for _ in range(500):
        x, y, a, b = int(rng.integers(0, W + 400)), int(rng.integers(0, H)), int(rng.integers(8, 40)), int(rng.integers(8, 40))
        cv2.rectangle(img, (x, y), (x + a, y + b), int(rng.integers(25, 75)), -1)
    return cv2.GaussianBlur(img, (0, 0), 1.2).astype(np.float32)


def disc(img, x, y, r, level):
    a = np.clip(r + 0.5 - np.hypot(XX - x, YY - y), 0, 1)
    img += a * (level - img)


def box(img, x, y, w, h, level):
    a = (np.abs(XX - x) < w / 2) & (np.abs(YY - y) < h / 2)
    img[a] = level


def shine(img, x, y, level=230.0, sigma=2.5):
    img += level * np.exp(-((XX - x) ** 2 + (YY - y) ** 2) / (2 * sigma * sigma))


def scan(draw, seed=1, lights=None, ground=wall):
    """draw(img, x, y, angle, k): the thing with its middle at x, y, seen `angle` degrees from its front."""
    rng, back, views = np.random.default_rng(seed), ground(seed), []
    for k in range(N):
        x, y, angle = 620.0 - 100 * k, 600.0 - 8 * k, (k - (N - 1) / 2) * TURN
        lit = back[:, 45 * k:45 * k + W].copy()
        draw(lit, x, y, angle, k)
        off = np.full((H, W), 3.0, np.float32)
        if lights:
            lights(off, x, y)
        v = View()
        v.lit, v.unlit = (np.clip(np.rint(i + rng.normal(0, 1.5, i.shape)), 0, 255).astype(np.uint8) for i in (lit, off))
        views.append(v)
    return views


def found(views, p=PARAMS):
    return [t for t in analyze(views, p).tracks if "barrel_px" in t.features]


def check(what: str, ok: bool, more="") -> None:
    global fails
    fails += not ok
    print(f"{'OK  ' if ok else 'FAIL'} {what} {more}")


def lens(r, house=170.0, wide=2.6, streak=True, views=range(N), at=(0, 0)):
    """A lens in a black barrel in a light housing: the point stays in the middle, the shines on the glass move."""
    def draw(img, x, y, angle, k):
        x, y = x + at[0], y + at[1]
        box(img, x + 0.6 * r, y, 2 * wide * r, 2.4 * r, house)
        disc(img, x, y, r, 25)
        disc(img, x, y, 0.62 * r, 60)
        if k in views:
            shine(img, x, y)
        way = math.radians(40 + 25 * k)
        shine(img, x + 0.6 * r * math.cos(way), y + 0.6 * r * math.sin(way), 200, 2)
        shine(img, x - 0.6 * r * math.cos(way), y - 0.6 * r * math.sin(way), 200, 2)
        if streak:
            shine(img, x - 0.05 * r * (angle + 8) / 2 - 5, y, 150, 2)
    return draw


def button(img, x, y, angle, k):
    r = 44
    box(img, x, y, 240, 160, 170)
    disc(img, x, y, r, 25)
    shine(img, x + 1.5 * r * math.sin(math.radians(angle)), y, 230, 4)  # domed: a part of a ball of 1.5 times its radius


def key(img, x, y, angle, k):
    box(img, x, y, 240, 160, 170)
    disc(img, x, y, 36, 25)
    box(img, x, y, 24, 24, 200)


def cap(img, x, y, angle, k):
    disc(img, x, y, 44, 150)
    disc(img, x, y, 34, 180)
    shine(img, x + 20 * math.sin(math.radians(3 * angle)), y, 90, 4)


def screw(img, x, y, angle, k):
    box(img, x, y, 240, 160, 60)
    disc(img, x, y, 26, 190)
    box(img, x, y, 44, 6, 30)
    shine(img, x + 10, y - 9, 90, 3)


def ring(img, x, y, angle, k):
    disc(img, x, y, 44, 190)
    disc(img, x, y, 34, 30)
    shine(img, x + 39 * math.cos(math.radians(10 * angle)), y + 39 * math.sin(math.radians(10 * angle)), 200, 3)


def can(img, x, y, angle, k):
    across = np.clip(1 - ((XX - x) / 45) ** 2, 0, 1)
    a = (np.abs(XX - x) < 45) & (np.abs(YY - y) < 110)
    img[a] = (40 + 210 * across ** 6)[a]


def can_top(img, x, y, angle, k):
    disc(img, x, y, 48, 210)
    disc(img, x, y, 43, 90)
    shine(img, x + 60 * math.sin(math.radians(angle)), y + 12, 150, 5)


for r in (24, 32, 45, 60):
    f = found(scan(lens(r, streak=r > 24)))  # in a small barrel a shine right beside the point can hide it
    ok = len(f) == 1 and f[0].band == "look_closer" and math.hypot(2 * f[0].x0 - 620, 2 * f[0].y0 - 600) < 6
    check(f"a lens in a barrel of {r} px is found, at its place in the first view", ok, str([(t.band, round(2 * t.x0), round(2 * t.y0), t.score) for t in f]))
check("also in a housing that is not very light", len(found(scan(lens(45, house=90)))) == 1)
check("also when one view misses the point", len(found(scan(lens(45, streak=False, views=(0, 1, 3, 4))))) == 1)
check("not from two views", not found(scan(lens(45, streak=False, views=(1, 2)))))
for name, thing in {"a domed button": button, "a round key with a print": key, "a bottle cap": cap, "a screw": screw, "a ring": ring, "a can": can,
                    "the top of a can": can_top, "the wall alone": lambda *a: None}.items():
    check(f"{name} is not a lens in a barrel", not found(scan(thing)))
check("a small light in a dark disc is not one", not found(scan(lens(45), lights=lambda img, x, y: shine(img, x, y))))


def grille(img, x, y, angle, k):
    box(img, x, y + 110, 330, 520, 170)
    for i in range(2):
        for j in range(3):
            disc(img, x - 65 + 130 * i, y + 130 * j, 40, 25)
            shine(img, x - 65 + 130 * i, y + 130 * j)


check("many alike are not lenses", not found(scan(grille)))


def cloth(seed):
    """Bright squares on black: the threshold of the whole picture goes over the point of a lens."""
    img = np.full((H, W + 400), 14, np.float32)
    rng = np.random.default_rng(seed)
    for y in range(0, H, 26):
        for x in range(0, W + 400, 26):
            img[y:y + 17, x:x + 17] = rng.integers(50, 130)
    return cv2.GaussianBlur(img, (0, 0), 1.2)


def dim(draw, by=0.75):
    """The same thing with a weaker point than the squares of the cloth are bright."""
    def weaker(img, x, y, angle, k):
        draw(img, x, y, angle, k)
        near = np.hypot(XX - x, YY - y) < 12
        img[near] *= by
    return weaker


on_cloth = scan(dim(lens(54, streak=False)), ground=cloth)
low = min(analyze(on_cloth).debug["thresholds"])
f = [t for t in analyze(on_cloth).tracks if t.band == "look_closer"]
check("a lens on a black and white cloth is found, and only the lens", len(f) == 1 and math.hypot(2 * f[0].x0 - 620, 2 * f[0].y0 - 600) < 6,
      str([(t.band, round(2 * t.x0), round(2 * t.y0), t.score, t.features["peak"]) for t in f]) + f" threshold {low:.0f}")
check("(its point is under the threshold of the whole picture)", bool(f) and f[0].features["peak"] < low)
for name, thing in {"the cloth alone": lambda *a: None, "a domed button on it": button, "a round key on it": key, "a bottle cap on it": cap}.items():
    check(f"{name} is not a lens in a barrel", not found(scan(thing, ground=cloth)))
one = scan(lens(45))
check("a room sweep doesn't look for barrels", not found(one, ROOM))
key_of = lambda t: (t.x0, t.y0, t.score, t.band, t.dropped)  # noqa: E731
for name, thing in {"wall": lambda *a: None, "button": button, "can": can}.items():
    v = scan(thing)
    check(f"what judge() says is left alone ({name})", [key_of(t) for t in analyze(v).tracks] == [key_of(t) for t in analyze(v, {**PARAMS, "barrel_max": 0}).tracks])
print("ALL OK" if not fails else f"{fails} FAILED")
sys.exit(1 if fails else 0)
