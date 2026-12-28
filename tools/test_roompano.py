"""The sharp room picture on a synthetic room:  python3 -I tools/test_roompano.py [--export DIR]

A phone is turned at arm's length in a textured box room with a known arm, torch on. The sums are those of RoomPano.kt
(docs/ROOMVIEW.md, section 6) and all constants are READ from that file, so the two can't drift apart. No real pictures.

--export DIR writes the views and poses (raw), for a comparison with the Kotlin code itself.
"""
import math
import os
import re
import sys
import time

import cv2
import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
KT = os.path.join(ROOT, "modules/glint/android/src/main/java/expo/modules/glint")
fails = 0


def check(name, ok, info=""):
    global fails
    fails += not ok
    print(f"{name}: {'OK' if ok else 'FAIL'} {info}")


# ---------------------------------------------------------------------------------------------- constants of the app

def constants(file):
    """const val NAME = value, in the order of the text; a value may use names from above it."""
    out = {}
    with open(os.path.join(KT, file), encoding="utf-8") as fh:
        text = fh.read()
    for name, value in re.findall(r"const val (\w+) = ([^\n]+)", text):
        value = re.sub(r"(?<=\d)_(?=\d)", "", value).strip()
        value = re.sub(r"\b(\d+)[Lf]\b", r"\1", value)
        try:
            out[name] = eval(value, {"__builtins__": {}, "PI": math.pi}, dict(out))
        except Exception:  # words, colours: not for this test. A number that is missing later stops it.
            pass
    return out


C = constants("RoomPano.kt")
P = constants("RoomPicture.kt")
WIDTH, TILE, GRID = C["WIDTH"], C["TILE"], C["GRID"]
RAD = math.pi / 180


def wrap(d):
    return (np.asarray(d, float) + 180) % 360 - 180


# ---------------------------------------------------------------------------------------------- PanoMath
# rows = right, up, forward of a camera (3 x 3), x to the right of the start, y along it, z up

def rows_of(m, start):
    """From the sensor's device -> world matrix; the back camera looks along -z."""
    c, s = math.cos(start * RAD), math.sin(start * RAD)
    w = np.stack([m[:, 0], m[:, 1], -m[:, 2]])
    return np.stack([w[:, 0] * c - w[:, 1] * s, w[:, 0] * s + w[:, 1] * c, w[:, 2]], 1)


def bearing(r):
    return math.degrees(math.atan2(r[2, 0], r[2, 1]))


def level(r):
    return r[2, :2] / math.hypot(r[2, 0], r[2, 1])


def turned(r, yaw, pitch):
    hx, hy = level(r)
    a, p, y = np.array([hy, -hx, 0]), pitch * RAD, yaw * RAD
    q = r * math.cos(p) + np.cross(a, r) * math.sin(p) + np.outer(r @ a, a) * (1 - math.cos(p))
    return np.stack([q[:, 0] * math.cos(y) + q[:, 1] * math.sin(y), -q[:, 0] * math.sin(y) + q[:, 1] * math.cos(y), q[:, 2]], 1)


def axis(r, rho, cam):
    """Rays of the camera (n x 3) as rel, elevation from the axis. rho: one number or one a ray."""
    q = cam @ r
    q = q / np.linalg.norm(q, axis=1, keepdims=True)
    h = level(r)
    b = rho * (q[:, :2] @ h)
    s = -b + np.sqrt(b * b + 1 - rho * rho)
    x, y = rho * h[0] + s * q[:, 0], rho * h[1] + s * q[:, 1]
    return np.degrees(np.arctan2(x, y)), np.degrees(np.arctan2(s * q[:, 2], np.hypot(x, y)))


def ray(r, rho, rel, el):
    """The other way: `d - rho * h` in the camera's own axes."""
    rel, el = np.asarray(rel, float) * RAD, np.asarray(el, float) * RAD
    d = np.stack([np.cos(el) * np.sin(rel) - rho * level(r)[0], np.cos(el) * np.cos(rel) - rho * level(r)[1], np.sin(el)], -1)
    return d @ r.T


def map_of(r, rho, w, h, focal, scale, x0, cols, step, top, rows):
    """Which pixel of a view belongs to each pixel of a piece of the band, worked out at every 8th."""
    k, g = np.arange((cols - 1) // GRID + 2) * GRID, np.arange((rows - 1) // GRID + 2) * GRID
    d = ray(r, rho, *np.meshgrid((x0 + k + .5) * step, top - (g + .5) * step))
    with np.errstate(divide="ignore", invalid="ignore"):
        z = np.where(d[..., 2] >= .1, d[..., 2], np.nan)
        nodes = np.stack([(w / 2 + focal * d[..., 0] / z) * scale - .5, (h / 2 - focal * d[..., 1] / z) * scale - .5], -1).astype(np.float32)
    x, y = np.arange(cols), np.arange(rows)
    fx, fy = ((x % GRID) / GRID).astype(np.float32)[None, :, None], ((y % GRID) / GRID).astype(np.float32)[:, None, None]
    a = nodes[y // GRID] * (1 - fy) + nodes[y // GRID + 1] * fy
    m = a[:, x // GRID] * (1 - fx) + a[:, x // GRID + 1] * fx
    with np.errstate(invalid="ignore"):
        seen = (m[..., 0] > 1) & (m[..., 1] > 1) & (m[..., 0] < w * scale - 2) & (m[..., 1] < h * scale - 2)
    m[~seen] = -9
    return m, seen


def borders(rel, width):
    b = [int(math.floor(v / 360 * width + .5)) for v in rel]
    return b + [b[0] + width]


# ---------------------------------------------------------------------------------------------- RoomPano

class View:
    def __init__(self, img, rows, view, focal):
        self.img, self.rows, self.view, self.focal = img, rows, view, focal
        self.half = cv2.resize(img, None, fx=.5, fy=.5, interpolation=cv2.INTER_AREA)
        self.h, self.w = img.shape


def piece(v, r, rho, img, x0, cols, step, top, rows):
    m, seen = map_of(r, rho, v.w, v.h, v.focal, img.shape[1] / v.w, x0, cols, step, top, rows)
    return cv2.remap(img, m, None, cv2.INTER_LINEAR, borderMode=cv2.BORDER_CONSTANT, borderValue=0), seen


def match(a, b, ra, rb, turn, rho):
    """Corners of a found again in b, as rays of each camera."""
    w, h, step, top = C["MATCH_W"], C["MATCH_H"], C["MATCH_STEP"], C["MATCH_TOP"]
    x0 = (bearing(ra) + turn / 2) / step - w / 2
    (pa, sa), (pb, sb) = (piece(v, r, rho, v.half, x0, w, step, top, h) for v, r in ((a, ra), (b, rb)))
    clahe = cv2.createCLAHE(3.0, (8, 8))
    pa, pb = (clahe.apply(cv2.GaussianBlur(p, (0, 0), 1.0)) for p in (pa, pb))
    mask = cv2.erode((sa & sb).astype(np.uint8), np.ones((15, 15), np.uint8))
    p = cv2.goodFeaturesToTrack(pa, C["CORNERS"], C["CORNER_QUALITY"], C["CORNER_APART"], mask=mask)
    if p is None:
        return np.zeros((0, 3)), np.zeros((0, 3))
    k = dict(winSize=(int(C["LK_WINDOW"]),) * 2, maxLevel=C["LK_LEVELS"])
    q, s1, _ = cv2.calcOpticalFlowPyrLK(pa, pb, p, None, **k)
    r, s2, _ = cv2.calcOpticalFlowPyrLK(pb, pa, q, None, **k)
    p, q, r = p[:, 0], q[:, 0], r[:, 0]
    d = np.abs(q - p)
    ok = (s1 & s2)[:, 0].astype(bool) & (np.hypot(*(p - r).T) < C["BACK_PX"]) & (d[:, 0] < C["MAX_DX"]) & (d[:, 1] < C["MAX_DY"])
    if ok.any():                # real corners of one pair go up or down together, noise goes anywhere
        up = q[:, 1] - p[:, 1]
        same = ok & (np.abs(up - np.median(up[ok])) < C["SAME_DY"])
        ok = same if same.sum() >= ok.sum() * C["MIN_AGREE"] else np.zeros_like(ok)
    return tuple(ray(rr, rho, (x0 + c[ok, 0] + .5) * step, top - (c[ok, 1] + .5) * step) for rr, c in ((ra, p), (rb, q)))


def arms(matches, rows):
    out = []
    for i, j, turn, a, b in matches:
        if turn < C["MIN_ARM_TURN"] or not len(a):
            continue
        apart = lambda rho: wrap(axis(rows[j], rho, b)[0] - axis(rows[i], rho, a)[0])
        lo, hi = np.zeros(len(a)), np.full(len(a), C["RHO_SEARCH"])
        keep = apart(hi) > 0
        for _ in range(12):
            mid = (lo + hi) / 2
            v = apart(mid) > 0
            lo, hi = np.where(v, lo, mid), np.where(v, mid, hi)
        out.append(((lo + hi) / 2)[keep])
    return np.concatenate(out) if out else np.zeros(0)


def refine(matches, rows, rho):
    n = len(rows)
    fix = np.zeros((2, n))
    for _ in range(3):
        A = [np.eye(n) * C["ANCHOR_YAW"], np.eye(n) * C["ANCHOR_PITCH"]]
        B = np.zeros((2, n))
        now = [turned(rows[k], fix[0, k], fix[1, k]) for k in range(n)]
        for i, j, _, a, b in matches:
            if len(a) < C["MIN_CORNERS"]:
                continue
            (la, ea), (lb, eb) = axis(now[i], rho, a), axis(now[j], rho, b)
            for s, m in enumerate((np.median(wrap(lb - la)), np.median(eb - ea))):
                m += fix[s, i] - fix[s, j]
                A[s][i, i] += 1; A[s][j, j] += 1; A[s][i, j] -= 1; A[s][j, i] -= 1
                B[s, i] += m; B[s, j] -= m
        fix = np.stack([np.linalg.solve(A[0], B[0]), np.linalg.solve(A[1], B[1])])
    fix[:, (np.abs(fix) > C["MAX_FIX_DEG"]).any(0)] = 0
    return fix


def seams(matches, rows, rho, ppd):
    out = []
    for i, j, _, a, b in matches:
        if len(a):
            (la, ea), (lb, eb) = axis(rows[i], rho, a), axis(rows[j], rho, b)
            seam = bearing(rows[i]) + wrap(bearing(rows[j]) - bearing(rows[i])) / 2
            out.append(np.hypot(wrap(lb - la), eb - ea)[np.abs(wrap(la - seam)) < C["NEAR_SEAM_DEG"]] * ppd)
    return np.concatenate(out) if out else np.zeros(0)


def strips(views, rows, rho, plain, width, top, height, x0, x1, half=False, count=None):
    """Columns x0 until x1 of the band, and what was seen. count: how often each column was filled."""
    out, mask = np.zeros((height, x1 - x0), np.uint8), np.zeros((height, x1 - x0), bool)
    n, step = len(views), 360 / width
    edge = borders([bearing(r) % 360 for r in rows], width)
    for i in range(n):
        for turn in (0, 1):
            start, end = edge[i] - turn * width, edge[i + 1] - turn * width
            a, b = max(start, x0), min(end, x1)
            if a >= b:
                continue
            j = (i + 1) % n
            (pa, sa), (pb, sb) = (piece(views[k], rows[k], rho, views[k].half if half else views[k].img, a, b - a, step, top, height) for k in (i, j))
            t = (np.arange(a, b) + .5 - start) / (end - start)
            w = np.where(t < .5, 0., 1.) if plain else np.clip((t - .5) / C["CROSS"] + .5, 0, 1)
            w = np.where(sa & sb, np.round(w * 256), np.where(sb, 256, 0)).astype(np.int32)
            out[:, a - x0:b - x0] = (pa * (256 - w) + pb * w + 128) >> 8
            mask[:, a - x0:b - x0] = sa | sb
            if count is not None:
                count[np.arange(a, b)] += 1
    out[~mask] = 0
    return out, mask


class Band:
    """RoomPano.build, without the packing."""

    def __init__(self, views, low_memory=False, free=1 << 40):
        views = sorted(views, key=lambda v: bearing(v.rows) % 360)
        sensor = [v.rows for v in views]
        n = len(views)
        gaps = [(bearing(sensor[(k + 1) % n]) - bearing(sensor[k])) % 360 for k in range(n)]
        self.turned = sum(g for g in gaps if g <= C["MAX_GAP_DEG"])
        self.matches = [(k, (k + 1) % n, g, *match(views[k], views[(k + 1) % n], sensor[k], sensor[(k + 1) % n], g, C["RHO_ELSE"]))
                        for k, g in enumerate(gaps) if g <= C["MAX_GAP_DEG"]]
        votes = arms(self.matches, sensor)
        self.median = np.median(votes) if len(votes) >= C["MIN_CORNERS"] else math.nan
        good = C["RHO_MIN"] <= self.median <= C["RHO_MAX"]
        self.rho = self.median if good else C["RHO_ELSE"]
        self.fix = refine(self.matches, sensor, self.rho)
        rows = [turned(r, *self.fix[:, k]) for k, r in enumerate(sensor)]
        frames = min(v.focal for v in views) * RAD / (1 - self.rho)
        wish = C["WIDTH_LOW"] if low_memory else C["WIDTH_MID"] if free < C["FREE_BYTES"] else C["WIDTH"]
        self.width = next((w for w in (C["WIDTH"], C["WIDTH_MID"], C["WIDTH_LOW"]) if w <= wish and w <= C["MAX_STRETCH"] * 360 * frames), C["WIDTH_LOW"])
        self.ppd = min(frames, self.width / 360)
        s = seams(self.matches, rows, self.rho, self.width / 360)
        self.seam, self.seam90 = (np.percentile(s, 50), np.percentile(s, 90)) if len(s) else (math.nan, math.nan)
        self.plain = not good or not self.seam90 <= C["SEAM_PLAIN"]
        order = sorted(range(n), key=lambda k: bearing(rows[k]) % 360)
        self.sensor = {v.view: v.rows for v in views}
        self.at = {v.view: k for k, v in enumerate(views)}
        self.views, self.rows = [views[k] for k in order], [rows[k] for k in order]
        self.look()

    def look(self):
        w, h, step, top = C["LOOK_W"], C["LOOK_H"], C["LOOK_STEP"], C["LOOK_TOP"]
        _, mask = strips(self.views, self.rows, self.rho, self.plain, w, top, h, 0, w, half=True)
        n = mask.sum(1)
        some = np.nonzero(n >= w * C["MIN_ROW"])[0]
        first, rows = some[0], some[-1] - some[0] + 1
        most = int(C["MAX_ROWS"] * 360 / C["WIDTH"] / step)
        if rows > most:
            sums = [n[r:r + most].sum() for r in range(first, first + rows - most + 1)]
            first, rows = first + int(np.argmax(sums)), most
        self.top = top - first * step
        self.height = min(math.ceil(rows * step * self.width / 360 / 16 - 1e-6) * 16, self.width * C["MAX_ROWS"] // C["WIDTH"])
        self.high = self.height * 360 / self.width

    def paint(self, x0, x1, count=None):
        return strips(self.views, self.rows, self.rho, self.plain, self.width, self.top, self.height, x0, x1, count=count)

    def direction(self, view, px, py, rows=None, focal=None, size=None):
        """rows: the sensor's pose of a view that was not kept."""
        r = self.sensor[view] if rows is None else rows
        if rows is None:
            k = self.at[view]
        else:
            k = self.at[min(self.sensor, key=lambda v: abs(wrap(bearing(self.sensor[v]) - bearing(r))))]
        v = self.views[0]
        cam = np.array([[(px + .5 - v.w / 2) / v.focal, -(py + .5 - v.h / 2) / v.focal, 1.]])
        rel, el = axis(turned(r, *self.fix[:, k]), self.rho, cam)
        return float(rel[0]), float(el[0])


# ---------------------------------------------------------------------------------------------- the synthetic room

W, H, F = 960, 1280, 961.0            # an upright frame, 26 mm equivalent
ARM = 0.40                            # camera to the axis, m
EYE = 1.5
TEXEL = 0.002
START = 137.0                         # where the scan started, in the sensor's own directions


def texture(seed, plain=False, n=2200):
    r = np.random.default_rng(seed)
    im = np.full((n, n), 150, np.float32)
    for s, a in ((8, 10), (64, 30), (300, 40)):
        im += a * (cv2.resize(r.random((n // s + 2, n // s + 2), np.float32), (n, n), interpolation=cv2.INTER_CUBIC) - .5)
    for _ in range(0 if plain else n * n // 26000):
        x, y, c, k = int(r.integers(0, n)), int(r.integers(0, n)), float(r.integers(20, 235)), r.integers(0, 3)
        if k == 0:
            cv2.putText(im, "Room 24", (x, y), 0, r.uniform(.5, 2.2), c, int(r.integers(1, 4)), cv2.LINE_AA)
        elif k == 1:
            cv2.rectangle(im, (x, y), (x + int(r.integers(10, 160)), y + int(r.integers(10, 160))), c, int(r.integers(1, 5)))
        else:
            cv2.line(im, (x, y), (x + int(r.integers(-200, 200)), y + int(r.integers(-200, 200))), c, int(r.integers(1, 4)), cv2.LINE_AA)
    return np.clip(im, 5, 250).astype(np.uint8)


class Room:
    def __init__(self, lo, hi, seed):
        self.lo, self.hi = np.array(lo, float), np.array(hi, float)
        self.tex = [texture(seed + k) for k in range(6)]

    def hit(self, o, d):
        """How far a ray from o goes, and which wall it meets."""
        with np.errstate(divide="ignore", invalid="ignore"):
            t = np.stack([np.where(d[..., k] > 0, self.hi[k] - o[k], self.lo[k] - o[k]) / d[..., k] for k in range(3)])
        t = np.where(np.isfinite(t), t, 1e9)
        return t.min(0), t.argmin(0)

    def shade(self, o, d):
        """Light seen from o along d (h, w, 3): the room's own and the torch at o. As a picture, 0..255."""
        t, ax = self.hit(o, d)
        p = o + t[..., None] * d
        out, face = np.zeros(t.shape, np.float32), np.zeros(t.shape, np.float32)
        for k in range(3):
            a, b = [q for q in range(3) if q != k]
            for side in (0, 1):
                m = (ax == k) & ((d[..., k] > 0) == bool(side))
                if m.any():
                    u, v = (((p[..., q] - self.lo[q]) / TEXEL % 2199).astype(np.float32) for q in (a, b))
                    out[m] = cv2.remap(self.tex[2 * k + side], u, v, cv2.INTER_LINEAR)[m]
                    face[m] = np.abs(d[..., k])[m]
        light = (out / 255) ** 2.2 * (.35 + 1.6 * face / np.maximum(t, .3) ** 2)
        return 255 * np.clip(light, 0, 1) ** (1 / 2.2)


def camera(yaw, pitch, roll):
    """rows of a camera, degrees."""
    y, p, r = yaw * RAD, pitch * RAD, roll * RAD
    f = np.array([math.sin(y) * math.cos(p), math.cos(y) * math.cos(p), math.sin(p)])
    right = np.array([math.cos(y), -math.sin(y), 0.])
    up = np.cross(right, f)
    return np.stack([math.cos(r) * right + math.sin(r) * up, -math.sin(r) * right + math.cos(r) * up, f])


def sensor_matrix(rows, start):
    """What the phone's sensor would say for that camera: device -> world, the world turned by the start bearing."""
    c, s = math.cos(start * RAD), math.sin(start * RAD)
    w = np.stack([rows[:, 0] * c + rows[:, 1] * s, -rows[:, 0] * s + rows[:, 1] * c, rows[:, 2]], 1)
    return np.stack([w[0], w[1], -w[2]], 1)


XX, YY = np.meshgrid(np.arange(W, dtype=np.float32), np.arange(H, dtype=np.float32))
CAM = np.stack([(XX + .5 - W / 2) / F, -(YY + .5 - H / 2) / F, np.ones_like(XX)], -1)
CAM /= np.linalg.norm(CAM, axis=-1, keepdims=True)


def sweep(room, yaws, seed, wrong=.15):
    """One view at each yaw: the picture, the true camera, where it stood, and what the sensor says (`wrong` degrees off)."""
    rng = np.random.default_rng(seed)
    out = []
    for k, yaw in enumerate(yaws):
        true = camera(yaw, rng.normal(-2, 2), rng.normal(0, 1))
        o = np.array([ARM * math.sin(yaw * RAD), ARM * math.cos(yaw * RAD), EYE])
        im = room.shade(o, (CAM @ true).astype(np.float32))
        blur = int(rng.integers(1, 4))
        im = cv2.blur(im.astype(np.float32), (blur, 1)) + rng.normal(0, 2, im.shape)
        e = rng.normal(0, wrong, 2)
        told = turned(true, e[0], e[1])
        out.append((View(np.clip(im, 0, 255).astype(np.uint8), rows_of(sensor_matrix(told, START), START), k, F), true, o))
    return out


# ---------------------------------------------------------------------------------------------- checks

def sums():
    rng = np.random.default_rng(1)
    r = camera(33, -4, 2)
    check("the sensor's matrix gives the camera back", np.abs(rows_of(sensor_matrix(r, START), START) - r).max() < 1e-12)
    for rho in (0, .2, .45):
        cam = np.stack([rng.uniform(-.5, .5, 200), rng.uniform(-.66, .66, 200), np.ones(200)], 1)
        back = ray(r, rho, *axis(r, rho, cam))
        off = np.degrees(np.arccos(np.clip((back * cam).sum(1) / np.linalg.norm(back, axis=1) / np.linalg.norm(cam, axis=1), -1, 1)))
        check(f"ray and axis undo each other, arm {rho}", off.max() < 1e-4, f"{off.max():.1e} degrees")
    # A point at distance 1 from the axis is seen by a camera on the circle in exactly that direction.
    p = np.array([math.sin(50 * RAD) * math.cos(9 * RAD), math.cos(50 * RAD) * math.cos(9 * RAD), math.sin(9 * RAD)])
    seen = (p - .2 * np.array([*level(r), 0])) @ r.T
    rel, el = axis(r, .2, seen[None])
    check("a known point has its direction", abs(rel[0] - 50) < 1e-9 and abs(el[0] - 9) < 1e-9)
    up = turned(r, 3, 2)
    check("yaw goes right, pitch goes up", abs(bearing(up) - bearing(r) - 3) < 1e-9 and abs(math.degrees(math.asin(up[2, 2]) - math.asin(r[2, 2])) - 2) < 1e-9)
    # the map at every 8th pixel against the exact one
    step = 360 / WIDTH
    m, ok = map_of(r, .2, W, H, F, 1, 600, 300, step, 30, 1200)
    x, y = np.meshgrid((600 + np.arange(300) + .5) * step, 30 - (np.arange(1200) + .5) * step)
    d = ray(r, .2, x, y)
    ex = np.stack([W / 2 + F * d[..., 0] / d[..., 2] - .5, H / 2 - F * d[..., 1] / d[..., 2] - .5], -1)
    check("the map drawn between every 8th pixel", np.abs(m - ex)[ok].max() < .1, f"{np.abs(m - ex)[ok].max():.3f} px off at most")
    # every column in one strip, whatever the bearings
    bad = 0
    for _ in range(500):
        b = borders(np.sort(np.append(rng.uniform(0, 360, rng.integers(7, 30)), rng.choice([0, 359.999, 120, 120.001]))), WIDTH)
        n = np.zeros(WIDTH, int)
        for a, e in zip(b, b[1:]):
            np.add.at(n, np.arange(a, e) % WIDTH, 1)
        bad += (n != 1).any() or min(np.diff(b)) < 0
    check("strips cover every column once, 500 sets of views", bad == 0)
    check("sizes fit the viewer", C["WIDTH"] % TILE == C["WIDTH_MID"] % TILE == C["WIDTH_LOW"] % TILE == 0 and TILE == P["TILE_W"]
          and all(w * C["MAX_ROWS"] // C["WIDTH"] % 16 == 0 for w in (C["WIDTH"], C["WIDTH_MID"], C["WIDTH_LOW"]))
          and C["PREVIEW_W"] == 2048 and (C["SEEN_W"], C["SEEN_H"]) == (512, 96) and C["LOOK_W"] % C["SEEN_W"] == 0)
    check("time and size limits", P["BAND_MS"] == 8000 and P["ALL_MS"] == 12000 and C["MAX_BYTES"] < P["MAX_ENTRY"] <= 8_000_000)


def whole_turn(export=None):
    t0 = time.time()
    rng = np.random.default_rng(5)
    room = Room((-2.0, -1.8, 0), (1.9, 2.1, 2.6), 11)
    yaws = np.arange(30) * 12 + rng.uniform(1, 11, 30)
    shots = sweep(room, yaws, 5)
    if export:
        os.makedirs(export, exist_ok=True)
        with open(os.path.join(export, "views.txt"), "w") as fh:
            for v, _, _ in shots:
                v.img.tofile(os.path.join(export, f"{v.view}.y"))
                fh.write(" ".join(f"{x:.9g}" for x in sensor_matrix(v.rows, START).ravel()) + "\n")
    t1 = time.time()
    b = Band([s[0] for s in shots])
    t2 = time.time()
    dist = np.concatenate([np.linalg.norm(o + room.hit(o, d)[0][:, None] * d - (0, 0, EYE), axis=1)
                           for _, r, o in shots for d in [(CAM[200:-200:80, 200:-200:80].reshape(-1, 3) @ r)]])
    real = ARM / np.median(dist)
    check("arm / distance", abs(b.rho - real) < .05, f"{b.rho:.3f}, true median {real:.3f}; corners a pair {np.mean([len(m[3]) for m in b.matches]):.0f}")
    check("the step at the seams, 90%", b.seam90 < C["SEAM_PLAIN"] and not b.plain, f"{b.seam90:.1f} px (median {b.seam:.1f}) of a band {b.width} x {b.height}")
    # The same again from the finished poses: found by matching anew, not by the sums that made them.
    again = [(i, (i + 1) % 30, 0, *match(b.views[i], b.views[(i + 1) % 30], b.rows[i], b.rows[(i + 1) % 30],
                                       (bearing(b.rows[(i + 1) % 30]) - bearing(b.rows[i])) % 360, b.rho)) for i in range(30)]
    s = seams(again, b.rows, b.rho, b.width / 360)
    check("... and matched once more", np.percentile(s, 90) < C["SEAM_PLAIN"], f"{np.percentile(s, 90):.1f} px")
    raw = seams(b.matches, [b.sensor[v.view] for v in sorted(b.views, key=lambda v: b.at[v.view])], 0, b.width / 360)
    check("without the arm it would be much worse", np.percentile(raw, 90) > 3 * b.seam90, f"{np.percentile(raw, 90):.0f} px")

    count = np.zeros(b.width, int)
    tiles = [b.paint(x, x + TILE, count) for x in range(0, b.width, TILE)]
    check("every column painted once", (count == 1).all())
    pano, seen = (np.concatenate([t[k] for t in tiles], 1) for k in (0, 1))
    mid = b.height // 2
    check("no column is black in the middle", seen[mid - 200:mid + 200].all() and (pano[mid - 200:mid + 200].max(0) > 0).all())
    piece2, _ = b.paint(900, 1200)
    check("a piece over two tiles is the same", np.percentile(cv2.absdiff(piece2, pano[:, 900:1200]), 99.9) <= 2)
    t3 = time.time()

    # Where things are: small pieces of the band looked for in the true view from the axis, by the formulas of 5.4.
    def truth(x0, x1, y0, y1):
        u, v = (np.arange(x0, x1) + .5) / b.width, (np.arange(y0, y1) + .5) / b.height
        rel, el = np.meshgrid(u * 360 * RAD, (b.top - v * b.high) * RAD)
        d = np.stack([np.cos(el) * np.sin(rel), np.cos(el) * np.cos(rel), np.sin(el)], -1).astype(np.float32)
        return np.clip(room.shade(np.array([0, 0, EYE]), d), 0, 255).astype(np.uint8)
    off, score = [], []
    for x in range(100, b.width - 200, 389):
        ref = truth(x - 60, x + 156, mid - 60, mid + 156)
        got = pano[mid:mid + 96, x:x + 96]
        if got.std() < 6:
            continue
        r = cv2.matchTemplate(ref, got, cv2.TM_CCOEFF_NORMED)
        _, best, _, (dx, dy) = cv2.minMaxLoc(r)
        score.append(best)
        if best > .7:
            off.append(math.hypot(dx - 60, dy - 60) * 360 / b.width)
    check("the band agrees with the room as seen from the axis", len(off) > 12 and np.percentile(off, 90) < 2,
          f"{len(off)} pieces, median {np.median(off):.2f} degrees, 90% {np.percentile(off, 90):.2f}, likeness {np.median(score):.2f}")

    # direction(): the find's pixel -> the place of that pixel in the band -> the same pixel
    e1 = []
    for i in range(30):
        v, r = b.views[i], b.rows[i]
        px, py = rng.uniform(150, W - 150), rng.uniform(200, H - 200)
        rel, el = b.direction(v.view, px, py)
        x, y = rel % 360 / 360 * b.width, (b.top - el) / b.high * b.height
        m, ok = map_of(r, b.rho, W, H, F, 1, x - .5, 1, 360 / b.width, b.top - (y - .5) * 360 / b.width, 1)
        e1.append(math.hypot(m[0, 0, 0] - px, m[0, 0, 1] - py) / (F * RAD))
    check("direction() is where the band shows that pixel", max(e1) < .05, f"{max(e1):.4f} degrees at most")
    # ... and of real things in the room, also in views that were not kept. Finds are in the inner part of a view.
    e2 = []
    for k in range(60):
        v, true, o = shots[k % 30]
        px, py = rng.uniform(280, W - 280), rng.uniform(340, H - 340)
        r, told = true, None
        if k >= 30:                 # another view in the same bin, 4 degrees on, with an error of its own
            yaw = yaws[k % 30] + 4
            r = camera(yaw, -1, .5)
            o = np.array([ARM * math.sin(yaw * RAD), ARM * math.cos(yaw * RAD), EYE])
            told = rows_of(sensor_matrix(turned(r, *rng.normal(0, .15, 2)), START), START)
        d = np.array([(px + .5 - W / 2) / F, -(py + .5 - H / 2) / F, 1.]) @ r
        d /= np.linalg.norm(d)
        p = o + room.hit(o, d[None])[0] * d - (0, 0, EYE)
        rel, el = b.direction(v.view, px, py, told)
        e2.append(max(abs(wrap(rel - math.degrees(math.atan2(p[0], p[1])))), abs(el - math.degrees(math.atan2(p[2], math.hypot(p[0], p[1]))))))
    check("direction() of things on real walls", np.percentile(e2, 90) < 2, f"median {np.median(e2):.2f} degrees, 90% {np.percentile(e2, 90):.2f}, most {max(e2):.2f}")
    print(f"  views {t1 - t0:.0f} s, poses {t2 - t1:.1f} s, band {t3 - t2:.1f} s; top {b.top:.1f}, {b.high:.1f} degrees high, "
          f"{b.ppd:.1f} px a degree, largest correction {np.abs(b.fix).max():.2f} degrees")
    return room, shots, b


def sphere():
    """All walls equally far: then the one ratio is exact and direction() must be too."""
    r, rho, worst = camera(200, 3, -2), ARM / 2.2, 0
    rng = np.random.default_rng(3)
    o = np.array([*(ARM * level(r)), 0])
    for _ in range(300):
        d = np.array([(rng.uniform(0, W) - W / 2) / F, -(rng.uniform(0, H) - H / 2) / F, 1.])
        w = d @ r / np.linalg.norm(d)
        s = -(o @ w) + math.sqrt((o @ w) ** 2 + 2.2 ** 2 - o @ o)
        p = o + s * w
        rel, el = axis(r, rho, d[None])
        worst = max(worst, abs(wrap(rel[0] - math.degrees(math.atan2(p[0], p[1])))), abs(el[0] - math.degrees(math.atan2(p[2], math.hypot(p[0], p[1])))))
    check("direction() with the right ratio", worst < .5, f"{worst:.1e} degrees at most")


def part_of_a_turn(shots):
    some = [s[0] for s in shots if 40 < bearing(s[0].rows) % 360 < 200]
    b = Band(some, free=1_000_000_000)
    pano, seen = b.paint(0, b.width)
    mid = b.height // 2
    rel = (np.arange(b.width) + .5) * 360 / b.width
    check("less memory, narrower band", b.width == C["WIDTH_MID"] and Band(some, low_memory=True).width == C["WIDTH_LOW"])
    check("part of a turn: seen where it was turned, dark elsewhere",
          seen[mid, (rel > 40) & (rel < 200)].all() and not seen[:, (rel > 240) | (rel < 5)].any() and not pano[~seen].any(), f"{seen[mid].mean() * 360:.0f} degrees seen, {b.turned:.0f} turned")
    check("... enough of it", len(some) >= C["MIN_VIEWS"] and b.turned >= C["MIN_TURN_DEG"])


def plain_walls():
    """Hardly any corners: the sensor's poses and the usual arm, plain seams, no crash."""
    rng = np.random.default_rng(2)
    views = [View(np.clip(rng.normal(90, 3, (H, W)), 0, 255).astype(np.uint8), camera(k * 12 + 3, 0, 0), k, F) for k in range(30)]
    b = Band(views)
    few = [m for m in b.matches if len(m[3]) < C["MIN_CORNERS"]]
    check("plain walls: noise is not taken for corners", len(few) >= 27, f"{len(few)} of 30 pairs left alone")
    check("... the sensor's poses and plain seams", b.plain and not b.seam90 > C["SEAM_DISCS"] and np.abs(b.fix).max() < .5, f"arm {b.rho:.2f}")


def main():
    t0 = time.time()
    cv2.setNumThreads(4)
    sums()
    sphere()
    _, shots, _ = whole_turn(sys.argv[2] if len(sys.argv) > 2 and sys.argv[1] == "--export" else None)
    part_of_a_turn(shots)
    plain_walls()
    check("under 60 seconds", time.time() - t0 < 60, f"{time.time() - t0:.0f} s")
    print("ALL OK" if not fails else f"{fails} FAILED")
    return 1 if fails else 0


if __name__ == "__main__":
    sys.exit(main())
