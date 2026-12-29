"""The sharp room picture on a synthetic room:  python3 -I tools/test_roompano.py [--export DIR]

A phone is turned by hand in a made-up furnished room, torch on: a bed and a desk close by, walls with hardly anything on them,
an arm that gets longer and shorter, a body that sways, a sensor that drifts. Everything is known, so the steps at the seams can
be measured against the truth. The sums are those of RoomPano.kt (RoomPano, RoomSolve, PanoMath) and all constants are READ from
that file, so the two can't drift apart. No real pictures, and no promise about real rooms.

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
L = constants("RoomPlace.kt")
with open(os.path.join(KT, "RoomPlace.kt"), encoding="utf-8") as _fh:
    _text = _fh.read()
    HALVES, SCALES = ([float(x) for x in re.search(name + r" = \w+\(([^)]*)\)", _text).group(1).split(",")] for name in ("HALVES", "SCALES"))
WIDTH, TILE, GRID = C["WIDTH"], C["TILE"], C["GRID"]
RAD = math.pi / 180
with open(os.path.join(KT, "RoomPano.kt"), encoding="utf-8") as _fh:
    FIELD_WIDE = [float(x) for x in re.search(r"FIELD_WIDE = doubleArrayOf\(([^)]*)\)", _fh.read()).group(1).split(",")]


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
    """The sensor's error in the made-up room."""
    hx, hy = level(r)
    a, p, y = np.array([hy, -hx, 0]), pitch * RAD, yaw * RAD
    q = r * math.cos(p) + np.cross(a, r) * math.sin(p) + np.outer(r @ a, a) * (1 - math.cos(p))
    return np.stack([q[:, 0] * math.cos(y) + q[:, 1] * math.sin(y), -q[:, 0] * math.sin(y) + q[:, 1] * math.cos(y), q[:, 2]], 1)


def ahead(r):
    return np.array([*level(r), 0.])


def rot(th):
    a = np.linalg.norm(th)
    if a < 1e-12:
        return np.eye(3)
    x, y, z = th / a
    k = np.array([[0, -z, y], [z, 0, -x], [-y, x, 0]])
    return np.eye(3) + math.sin(a) * k + (1 - math.cos(a)) * k @ k


def unit(az, el):
    az, el = np.asarray(az, float) * RAD, np.asarray(el, float) * RAD
    return np.stack([np.cos(el) * np.sin(az), np.cos(el) * np.cos(az), np.sin(el)], -1)


class Field:
    """arm / distance in each direction from the eye."""

    def __init__(self, q, top, high):
        self.q, self.top, self.high = np.asarray(q, float), top, high

    def at(self, rel, el):
        h, w = self.q.shape
        x = np.asarray(rel, float) / 360 % 1 * w - .5
        y = np.clip((self.top - np.asarray(el, float)) / self.high * h - .5, 0, h - 1)
        x0, y0 = np.floor(x).astype(int), np.minimum(np.floor(y).astype(int), h - 2)
        u, v, a, b = x - x0, y - y0, x0 % w, (x0 + 1) % w
        return (self.q[y0, a] * (1 - u) + self.q[y0, b] * u) * (1 - v) + (self.q[y0 + 1, a] * (1 - u) + self.q[y0 + 1, b] * u) * v


def same(q):
    return Field(np.full((2, 2), q), 90., 180.)


def axis(r, at, field, cam):
    """Rays of the camera (n x 3) as rel, elevation from the eye."""
    s = cam @ r
    s = s / np.linalg.norm(s, axis=1, keepdims=True)
    along, far = s @ at, at @ at
    end = s
    for k in range(C["AXIS_ROUNDS"] + 1):
        rel, el = np.degrees(np.arctan2(end[:, 0], end[:, 1])), np.degrees(np.arctan2(end[:, 2], np.hypot(end[:, 0], end[:, 1])))
        if k == C["AXIS_ROUNDS"]:
            return rel, el
        q = field.at(rel, el)
        b = q * along
        end = q[:, None] * at + (-b + np.sqrt(np.maximum(0, b * b + 1 - q * q * far)))[:, None] * s


def ray(r, at, q, rel, el):
    """The other way: the direction from the eye as a ray of the camera."""
    return (unit(rel, el) - np.asarray(q)[..., None] * at) @ r.T


def map_of(r, at, field, w, h, focal, scale, x0, cols, step, top, rows):
    """Which pixel of a view belongs to each pixel of a piece of the band, worked out at every 8th."""
    k, g = np.arange((cols - 1) // GRID + 2) * GRID, np.arange((rows - 1) // GRID + 2) * GRID
    rel, el = np.meshgrid((x0 + k + .5) * step, top - (g + .5) * step)
    d = ray(r, at, field.at(rel, el), rel, el)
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


def path(cost):
    """The cheapest way down, at most one column aside from row to row."""
    s = cost.copy()
    back = np.zeros(cost.shape, int)
    for r in range(1, len(s)):
        p = np.pad(s[r - 1], 1, constant_values=1e9)
        three = np.stack([p[:-2] + C["ASIDE"], p[1:-1], p[2:] + C["ASIDE"]])
        k = three.argmin(0)
        back[r] = k - 1
        s[r] += three.min(0)
    c = np.zeros(len(s), int)
    c[-1] = s[-1].argmin()
    for r in range(len(s) - 1, 0, -1):
        c[r - 1] = c[r] + back[r, c[r]]
    return c


# ---------------------------------------------------------------------------------------------- RoomSolve

class Pair:
    def __init__(self, i, j, a, b):
        self.i, self.j, self.a, self.b, self.n = i, j, a, b, len(a)


class Points:
    def __init__(self, x, off, par, near):
        self.x, self.off, self.par, self.near = x, off, par, near


def bundle(pairs, sensor, order):
    """RoomSolve.bundle: -> rows, places, points, rms in degrees."""
    n = len(sensor)
    rows = [r.copy() for r in sensor]
    home = np.array([ahead(r) for r in sensor])
    at, turn = home.copy(), np.zeros((n, 3))
    a, b = ([v / np.maximum(np.linalg.norm(v, axis=1, keepdims=True), 1e-12) for v in vs] for vs in ([p.a for p in pairs], [p.b for p in pairs]))
    near = [np.full(p.n, C["NEAR_START"]) for p in pairs]
    rms = math.nan
    for it in range(C["ROUNDS"]):
        cut = max(C["CUT_LAST"], C["CUT_FIRST"] * C["CUT_LESS"] ** it) * RAD
        h, g = np.zeros((6 * n, 6 * n)), np.zeros(6 * n)

        def prior(p, q, value, sd):
            w = 1 / sd ** 2
            g[p] -= w * value
            h[p, p] += w
            if q >= 0:
                g[q] += w * value
                h[q, q] += w
                h[p, q] -= w
                h[q, p] -= w
        for i in range(n):
            for c, sd in enumerate((C["TILT_SD"], C["TILT_SD"], C["YAW_SD"])):
                prior(6 * i + c, -1, turn[i, c], sd * RAD)
            k = (i + 1) % n
            gap = abs(order[i] - order[k])
            prior(6 * k + 2, 6 * i + 2, turn[k, 2] - turn[i, 2], (C["YAW_STEP_SD"] + C["YAW_DRIFT_SD"] * gap) * RAD)
            for c in range(3):
                off = at[i, c] - home[i, c]
                prior(6 * i + 3 + c, -1, off, C["PLACE_SD"] if c < 2 else C["HEIGHT_SD"])
                prior(6 * k + 3 + c, 6 * i + 3 + c, at[k, c] - home[k, c] - off, min((C["MOVE_SD"] if c < 2 else C["RISE_SD"]) * math.sqrt(gap + 1), .5))
        back, total, count = [], 0., 0
        for p, pair in enumerate(pairs):
            ix = np.r_[6 * pair.i:6 * pair.i + 6, 6 * pair.j:6 * pair.j + 6]
            base, v = at[pair.i] - at[pair.j], near[p]
            ua, ub = a[p] @ rows[pair.i], b[p] @ rows[pair.j]
            m = ua + v[:, None] * base
            l = np.linalg.norm(m, axis=1)
            m = m / l[:, None]
            t0 = np.stack([ub[:, 1], -ub[:, 0], 0 * v], 1) / np.maximum(np.hypot(ub[:, 0], ub[:, 1]), 1e-9)[:, None]
            t = np.stack([t0, np.cross(t0, ub)], 1)
            e = (t * m[:, None]).sum(2)
            j = np.zeros((pair.n, 2, 12))
            j[..., 0:3] = np.cross(ua[:, None], t) / l[:, None, None]
            j[..., 6:9] = -np.cross(m[:, None], t)
            j[..., 3:6] = (v / l)[:, None, None] * t
            j[..., 9:12] = -j[..., 3:6]
            jv = (t @ base) / l[:, None]
            ee = (e ** 2).sum(1)
            w = 1 / (1 + ee / cut ** 2) / (C["CORNER_SD"] * RAD) ** 2
            hvv = w * (jv ** 2).sum(1) + 1 / C["NEAR_SD"] ** 2
            gv = w * (jv * e).sum(1) + (v - C["NEAR_USUAL"]) / C["NEAR_SD"] ** 2
            hvp = w[:, None] * np.einsum("mk,mkp->mp", jv, j)
            h[np.ix_(ix, ix)] += np.einsum("m,mkp,mkq->pq", w, j, j) - np.einsum("mp,mq,m->pq", hvp, hvp, 1 / hvv)
            g[ix] -= np.einsum("m,mkp,mk->p", w, j, e) - np.einsum("mp,m->p", hvp, gv / hvv)
            back.append((hvv, gv, hvp, ix))
            total += np.minimum(ee, cut ** 2).sum()
            count += pair.n
        rms = math.sqrt(total / count) / RAD if count else math.nan
        x = np.linalg.solve(h, g)
        for p, (hvv, gv, hvp, ix) in enumerate(back):
            near[p] = np.clip(near[p] - (gv + hvp @ x[ix]) / hvv, C["NEAR_LEAST"], C["NEAR_MOST"])
        x = x.reshape(n, 6)
        for i in range(n):
            rows[i] = rows[i] @ rot(x[i, :3]).T
        turn += x[:, :3]
        at += x[:, 3:]
    g = rot(np.array([0, 0, -turn[int(np.argmin(order)), 2]])).T      # the first view keeps its direction
    rows, at = [r @ g for r in rows], at @ g
    out = [[np.zeros((0, 3))], [np.zeros(0)], [np.zeros(0)], [np.zeros(0)]]
    for p, pair in enumerate(pairs):
        ua, ub, base, v = a[p] @ rows[pair.i], b[p] @ rows[pair.j], at[pair.i] - at[pair.j], near[p]
        w = ua + v[:, None] * base
        out[0].append(at[pair.i] + ua / v[:, None])
        out[1].append(np.degrees(np.arccos(np.clip((w * ub).sum(1) / np.linalg.norm(w, axis=1), -1, 1))))
        out[2].append(np.linalg.norm(np.cross(ua, base), axis=1))
        out[3].append(v)
    return rows, at, Points(*(np.concatenate(o) for o in out)), rms


def field_of(p, over=None):
    """RoomSolve.field: how near things are, from the corners; with `over` what that has to be multiplied by."""
    k = (p.off < .3) & (p.near > .021) & (p.near < 2)
    x, r = p.x[k], np.linalg.norm(p.x[k], axis=1)
    az, el, q, say = np.degrees(np.arctan2(x[:, 0], x[:, 1])), np.degrees(np.arcsin(x[:, 2] / r)), 1 / r, p.par[k] ** 2 / (p.par[k] ** 2 + C["FIELD_PAR"] ** 2)
    if over is not None:
        q = q / over.at(az, el)
        k = (q > .4) & (q < 2.5)
        az, el, q, say = az[k], el[k], q[k], say[k]
    if len(q) < C["FIELD_CORNERS"]:
        return same(C["FIELD_ELSE"] if over is None else 1.)
    middle, stray = np.median(q), .03 if over is None else .1
    w, h = C["FIELD_W"], C["FIELD_H"]
    out = np.zeros((h, w))
    for cy in range(h):
        for cx in range(w):
            b = C["FIELD_TOP"] - (cy + .5) * C["FIELD_HIGH"] / h
            dx, dy = wrap(az - (cx + .5) * 360 / w) * math.cos(b * RAD), el - b
            for wide in FIELD_WIDE:
                d = (dx * dx + dy * dy) / (2 * wide * wide)
                s0 = np.where(d > 7, 0, np.exp(-d) * say)
                if s0.sum() >= C["FIELD_NEED"]:
                    break
            m = s0 > 1e-3
            if not m.any():
                out[cy, cx] = middle
                continue
            f, a = np.array([np.median(q[m]), 0, 0]), np.stack([np.ones(m.sum()), dx[m] / wide, dy[m] / wide], 1)
            for _ in range(4):
                s = (s0[m] / (1 + ((q[m] - a @ f) / stray) ** 2))[:, None]
                f = np.linalg.solve((a * s).T @ a + np.diag([.01, .6, .6]), (a * s).T @ q[m] + np.array([.01 * middle, 0, 0]))
            out[cy, cx] = np.clip(f[0], q[m].min(), q[m].max())
    g = math.exp(-1 / (2 * C["FIELD_SOFT"] ** 2))
    side, mid = g / (1 + 2 * g), 1 / (1 + 2 * g)
    out = side * (np.roll(out, 1, 1) + np.roll(out, -1, 1)) + mid * out
    up, low = np.vstack([out[1:2], out[:-1]]), np.vstack([out[1:], out[-2:-1]])
    return Field(side * (up + low) + mid * out, C["FIELD_TOP"], C["FIELD_HIGH"])


# ---------------------------------------------------------------------------------------------- RoomPano

class View:
    def __init__(self, img, rows, view, focal):
        self.img, self.rows, self.view, self.focal = img, rows, view, focal
        self.half = cv2.resize(img, None, fx=.5, fy=.5, interpolation=cv2.INTER_AREA)
        self.h, self.w = img.shape


def choose(views):
    """RoomPano.keep: (bearing, tilt, blur px, sharpness) in the order they came -> which are kept."""
    bins, tilts = {}, []
    for k, (b, tilt, blur, sharp) in enumerate(views):
        tilts.append(tilt)
        usual = sorted(tilts)[len(tilts) // 2]
        old = bins.get(int(b % 360 // C["BIN_DEG"]))
        if old is not None:
            _, t, bl, sh = views[old]
            odd, was = abs(tilt - usual) > C["ODD_TILT_DEG"], abs(t - usual) > C["ODD_TILT_DEG"]
            if not (was if odd != was else sharp > sh if abs(blur - bl) <= C["SAME_BLUR_PX"] else blur < bl):
                continue
        bins[int(b % 360 // C["BIN_DEG"])] = k
    return sorted(bins.values())


def piece(v, r, at, field, img, x0, cols, step, top, rows):
    m, seen = map_of(r, at, field, v.w, v.h, v.focal, img.shape[1] / v.w, x0, cols, step, top, rows)
    return cv2.remap(img, m, None, cv2.INTER_LINEAR, borderMode=cv2.BORDER_CONSTANT, borderValue=0), seen, m


def match(i, j, a, b, turn):
    """Corners of a found again in b, as rays of each camera, by the sensor's poses."""
    w, h, step = C["MATCH_W"], C["MATCH_H"], C["MATCH_STEP"]
    top = C["MATCH_TOP"] + sum(math.degrees(math.asin(np.clip(v.rows[2, 2], -1, 1))) for v in (a, b)) / 2
    x0 = (bearing(a.rows) + turn / 2) / step - w / 2
    none = Pair(i, j, np.zeros((0, 3)), np.zeros((0, 3)))
    usual = same(C["RHO_ELSE"])
    (pa, sa, _), (pb, sb, _) = (piece(v, v.rows, ahead(v.rows), usual, v.half, x0, w, step, top, h) for v in (a, b))
    clahe = cv2.createCLAHE(3.0, (8, 8))
    pa, pb = (clahe.apply(cv2.GaussianBlur(p, (0, 0), 1.0)) for p in (pa, pb))
    mask = cv2.erode((sa & sb).astype(np.uint8), np.ones((15, 15), np.uint8))
    p = cv2.goodFeaturesToTrack(pa, C["CORNERS"], C["CORNER_QUALITY"], C["CORNER_APART"], mask=mask)
    if p is None:
        return none
    k = dict(winSize=(int(C["LK_WINDOW"]),) * 2, maxLevel=C["LK_LEVELS"])
    q, s1, _ = cv2.calcOpticalFlowPyrLK(pa, pb, p, None, **k)
    r, s2, _ = cv2.calcOpticalFlowPyrLK(pb, pa, q, None, **k)
    p, q, r = p[:, 0], q[:, 0], r[:, 0]
    d = q - p
    good = np.nonzero((s1 & s2)[:, 0].astype(bool) & (np.hypot(*(p - r).T) < C["BACK_PX"]) & (np.abs(d[:, 0]) < C["MAX_DX"]) & (np.abs(d[:, 1]) < C["MAX_DY"]))[0]
    good = np.array([k for k in good if alike(pa, p[k], pb, q[k]) > C["ALIKE"]], int)
    ra, rb = (ray(v.rows, ahead(v.rows), np.full(len(good), C["RHO_ELSE"]), (x0 + c[good, 0] + .5) * step, top - (c[good, 1] + .5) * step)
              for v, c in ((a, p), (b, q)))
    k = straight(p[good], d[good])
    if not len(k):
        k = moved(ra, rb)
    return Pair(i, j, ra[k], rb[k]) if len(k) else none


def moved(a, b):
    """The same for a view that stood quite somewhere else, as the last one may beside the first."""
    if len(a) < C["MIN_MOVED"]:
        return np.zeros(0, int)
    x, y = (v[:, :2] / v[:, 2:] for v in (a, b))
    e, ok = cv2.findEssentialMat(x, y, np.eye(3), method=cv2.RANSAC, prob=.999, threshold=C["SAME_RAY"])
    k = np.nonzero(ok.ravel())[0] if e is not None and e.shape == (3, 3) else np.zeros(0, int)
    return k if len(k) >= max(C["MIN_MOVED"], len(a) * C["MIN_AGREE"]) else np.zeros(0, int)


def alike(a, p, b, q):
    """How alike two small pieces are, -1..1."""
    r = C["ALIKE_HALF"]
    (x, y), (u, v) = (np.floor(np.asarray(z, float) + .5).astype(int) for z in (p, q))
    if min(x, u, y, v) < r or max(x, u) >= C["MATCH_W"] - r or max(y, v) >= C["MATCH_H"] - r:
        return -1.
    m, n = (i[t - r:t + r + 1, s - r:s + r + 1].astype(float) for i, s, t in ((a, x, y), (b, u, v)))
    m, n = m - m.mean(), n - n.mean()
    return (m * n).sum() / math.sqrt(max((m * m).sum() * (n * n).sum(), 1e-9))


def straight(p, d):
    """Which really are the same corner: the way up or down is a plane over the way aside and the place."""
    n = len(p)
    if n < C["MIN_SAME"]:
        return np.zeros(0, int)
    a = np.stack([np.ones(n), d[:, 0] / 30, (p[:, 0] - C["MATCH_W"] / 2) / 128, (p[:, 1] - C["MATCH_H"] / 2) / 344], 1)
    rng, best = np.random.default_rng(1), np.zeros(n, bool)
    for _ in range(C["TRIES"]):
        s = rng.choice(n, 4, replace=False)
        if abs(np.linalg.det(a[s])) < 1e-9:
            continue
        x = np.linalg.solve(a[s], d[s, 1])
        if abs(x[1]) > 15 or abs(x[2]) > 12 or abs(x[3]) > 25:
            continue
        m = np.abs(a @ x - d[:, 1]) < C["SAME_DY"]
        if m.sum() > best.sum():
            best = m
    return np.zeros(0, int) if best.sum() < max(C["MIN_SAME"], n * C["MIN_AGREE"]) else np.nonzero(best)[0]


class Band:
    """RoomPano.build, without the packing. `near`: None = from the corners, else what turns (poses, places, points, sparse) into a Field."""

    def __init__(self, views, low_memory=False, free=1 << 40, near=None):
        views = sorted(views, key=lambda v: bearing(v.rows) % 360)
        n = len(views)
        gaps = [(bearing(views[(k + 1) % n].rows) - bearing(views[k].rows)) % 360 for k in range(n)]
        self.turned = sum(g for g in gaps if g <= C["MAX_GAP_DEG"])
        self.pairs = [match(k, (k + 1) % n, views[k], views[(k + 1) % n], g) for k, g in enumerate(gaps) if g <= C["MAX_GAP_DEG"]]
        self.sensor = [v.rows for v in views]
        rows, at, self.points, self.rms = bundle(self.pairs, self.sensor, [v.view for v in views])
        self.solved = rows, at
        self.field = field_of(self.points)
        if near is not None:
            self.field = near(views, rows, at, self.points, self.field)
        self.rho = float(np.clip(np.median(self.field.q), C["RHO_MIN"], C["RHO_MAX"]))
        frames = min(v.focal for v in views) * RAD / (1 - self.rho)
        wish = C["WIDTH_LOW"] if low_memory else C["WIDTH_MID"] if free < C["FREE_BYTES"] else C["WIDTH"]
        self.width = next((w for w in (C["WIDTH"], C["WIDTH_MID"], C["WIDTH_LOW"]) if w <= wish and w <= C["MAX_STRETCH"] * 360 * frames), C["WIDTH_LOW"])
        self.ppd = min(frames, self.width / 360)
        s = self.steps()
        self.seam, self.seam90 = np.percentile(s, (50, 90)) if len(s) else (math.nan, math.nan)
        self.by = {v.view: k for k, v in enumerate(views)}
        order = sorted(range(n), key=lambda k: bearing(rows[k]) % 360)
        self.views, self.rows, self.at = [views[k] for k in order], [rows[k] for k in order], [at[k] for k in order]
        self.seams = self.paths()
        self.differ = np.concatenate([d for _, d in self.seams])
        self.look()

    def steps(self):
        """RoomPano.seams: what is left near the seams, by the matched corners, px."""
        out = [np.zeros(0)]
        rows, at = self.solved
        for m in self.pairs:
            if not m.n:
                continue
            a, b = bearing(rows[m.i]), bearing(rows[m.j])
            p = np.stack(axis(rows[m.i], at[m.i], self.field, m.a))
            q = np.stack(axis(rows[m.j], at[m.j], self.field, m.b))
            near = np.abs(wrap(p[0] - a - wrap(b - a) / 2)) < C["NEAR_SEAM_DEG"]
            out.append(np.hypot(wrap(q[0] - p[0]), q[1] - p[1])[near] * self.width / 360)
        return np.concatenate(out)

    def paths(self):
        n, out = len(self.views), []
        w, h, step, top = C["PATH_W"], C["PATH_H"], C["PATH_STEP"], C["PATH_TOP"]
        edge = borders([bearing(r) % 360 for r in self.rows], w)
        for i in range(n):
            cols = edge[i + 1] - edge[i]
            if cols < 6:
                out.append((np.full(h, .5), np.full(h, .2)))
                continue
            (a, sa, _), (b, sb, _) = (piece(self.views[k], self.rows[k], self.at[k], self.field, self.views[k].half, edge[i], cols, step, top, h) for k in (i, (i + 1) % n))
            by = a.astype(np.float32) - b.astype(np.float32)
            fine = np.abs(by - cv2.GaussianBlur(by, (0, 0), C["PATH_SOFT"]))
            x = (np.arange(cols) + .5) / cols
            cost = np.where(sa & sb, cv2.blur(fine, (3, 3)) + .1 * np.abs(by) + .5, 3.) + 4 * (x - .5) ** 2
            cost[:, (x < C["PATH_SIDE"]) | (x > 1 - C["PATH_SIDE"])] += 1e4
            way = path(cost)
            out.append(((way + .5) / cols, np.where(sa & sb, cv2.blur(fine, (5, 9)), 0)[np.arange(h), way]))
        return out

    def paint(self, width, top, height, x0, x1, half=False, count=None):
        out, mask = np.zeros((height, x1 - x0), np.uint8), np.zeros((height, x1 - x0), bool)
        n, step = len(self.views), 360 / width
        edge = borders([bearing(r) % 360 for r in self.rows], width)
        t = np.clip((C["PATH_TOP"] - top + (np.arange(height) + .5) * step) / C["PATH_STEP"] - .5, 0, C["PATH_H"] - 1)
        for i in range(n):
            for turn in (0, 1):                     # the last pair goes over the end of the band into its start
                s, e = edge[i] - turn * width, edge[i + 1] - turn * width
                a, b = max(s, x0), min(e, x1)
                if a >= b:
                    continue
                if count is not None:
                    count[a:b] += 1
                two = []
                for k in (i, (i + 1) % n):
                    v = self.views[k]
                    img = v.half if half else v.img
                    p, seen, m = piece(v, self.rows[k], self.at[k], self.field, img, a, b - a, step, top, height)
                    two.append((p, seen, np.clip(np.minimum(m[..., 1], img.shape[0] - 1 - m[..., 1]) / (C["END_PART"] * img.shape[0]), 0, 1)))
                (pa, sa, ia), (pb, sb, ib) = two
                at, differ = (np.interp(t, np.arange(C["PATH_H"]), z)[:, None] for z in self.seams[i])
                wide = np.minimum(np.clip(C["CROSS"] - (differ - C["CROSS_FROM"]) * C["CROSS_LESS"], C["CROSS_LEAST"], C["CROSS"]), 2 * np.minimum(at, 1 - at))
                x = ((np.arange(a, b) + .5 - s) / (e - s))[None]
                v = np.clip((x - at) / wide + .5, 0, 1)
                w = np.where(sa & sb, v * ib + (1 - v) * (1 - ia), np.where(sb, 1., 0.))
                out[:, a - x0:b - x0] = np.where(sa | sb, pa * (1 - w) + pb * w + .5, 0)
                mask[:, a - x0:b - x0] = sa | sb
        return out, mask

    def look(self):
        w, h, step, top = C["LOOK_W"], C["LOOK_H"], C["LOOK_STEP"], C["LOOK_TOP"]
        _, self.mask = self.paint(w, top, h, 0, w, half=True)
        n = self.mask.sum(1)
        some = np.nonzero(n >= w * C["MIN_ROW"])[0]
        first, rows = some[0], some[-1] - some[0] + 1
        most = int(C["MAX_ROWS"] * 360 / C["WIDTH"] / step)
        if rows > most:
            first, rows = first + int(np.argmax([n[r:r + most].sum() for r in range(first, first + rows - most + 1)])), most
        self.first, self.many = first, rows
        self.top = top - first * step
        self.height = min(math.ceil(rows * step * self.width / 360 / 16 - 1e-6) * 16, self.width * C["MAX_ROWS"] // C["WIDTH"])
        self.high = self.height * 360 / self.width

    def direction(self, view, px, py, rows=None):
        """rows: the sensor's pose of a view that was not kept."""
        solved, at = self.solved
        if rows is None:
            k, aside = self.by[view], 0
            rows = self.sensor[k]
        else:
            k = min(range(len(self.sensor)), key=lambda i: abs(wrap(bearing(self.sensor[i]) - bearing(rows))))
            aside = float(wrap(bearing(rows) - bearing(self.sensor[k])))
        v = self.views[0]
        c, s = math.cos(aside * RAD), math.sin(aside * RAD)
        p = at[k]
        p = np.array([p[0] * c + p[1] * s, -p[0] * s + p[1] * c, p[2]])
        cam = np.array([[(px + .5 - v.w / 2) / v.focal, -(py + .5 - v.h / 2) / v.focal, 1.]])
        rel, el = axis(rows @ (self.sensor[k].T @ solved[k]), p, self.field, cam)
        return float(rel[0]), float(el[0])


    def shown_by(self, rel, el):
        """RoomPano.shownBy: which of `views` the band shows there."""
        n, turn, r = len(self.views), [bearing(r) % 360 for r in self.rows], rel % 360
        i = max((k for k in range(n) if turn[k] <= r), default=n - 1)
        j = (i + 1) % n
        wide, along = (turn[j] - turn[i]) % 360, (r - turn[i]) % 360
        t = float(np.clip((C["PATH_TOP"] - el) / C["PATH_STEP"] - .5, 0, C["PATH_H"] - 1))
        first = wide <= 0 or along / wide < np.interp(t, np.arange(C["PATH_H"]), self.seams[i][0])
        a, b = (i, j) if first else (j, i)
        return b if self.pixel(a, rel, el) is None and self.pixel(b, rel, el) is not None else a

    def pixel(self, k, rel, el, edge=2):
        c, v = ray(self.rows[k], self.at[k], self.field.at(rel, el), rel, el), self.views[k]
        if c[2] < .1:
            return None
        x, y = c[0] / c[2] * v.focal, c[1] / c[2] * v.focal
        return None if edge is not None and (abs(x) >= v.w / 2 - edge or abs(y) >= v.h / 2 - edge) else (v.w / 2 + x - .5, v.h / 2 - y - .5)

    def put(self, k, x, y):
        v = self.views[k]
        rel, el = axis(self.rows[k], self.at[k], self.field, np.array([[(x + .5 - v.w / 2) / v.focal, -(y + .5 - v.h / 2) / v.focal, 1.]]))
        return float(rel[0]), float(el[0])

    def place(self, view, px, py, sights=None):
        """RoomPano.settle for one find of a kept view: -> rel, elevation, what was done"""
        index, did = {v.view: k for k, v in enumerate(self.views)}, []
        at, tried = self.direction(view, px, py), set()
        sights = {index[k]: xy for k, xy in {**(sights or {}), view: (px, py)}.items() if k in index}
        for _ in range(C["MARK_ROUNDS"]):
            o = self.shown_by(*at)
            if self.views[o].view == view or o in tried:
                break
            tried.add(o)
            if o in sights:
                known = self.put(o, *sights[o])
                if math.hypot(wrap(known[0] - at[0]), known[1] - at[1]) < C["MARK_SAME_DEG"]:
                    at = known
                    did.append("seen")
                    continue
            near = sorted((k for k in sights if k != o), key=lambda k: abs(wrap(bearing(self.rows[k]) - bearing(self.rows[o]))))[:2]
            p = self.pixel(o, *at, edge=None)
            got = p and near and find([(self.views[k].img, *sights[k]) for k in near], self.views[o].img, *p)
            if not got:
                did.append("not")
                break
            at = self.put(o, got[0], got[1])
            did.append("matched")
        return *at, did


# ---------------------------------------------------------------------------------------------- RoomPlace

def find(seen, image, x, y):
    """RoomPlace.find: the thing of `seen` (picture, x, y) in `image` near (x, y). -> x, y, score, or None"""
    edge, reach = L["EDGE"], L["REACH"]

    def piece(img, px, py, half):
        a = cv2.getRectSubPix(img, (2 * (half + edge) + 1,) * 2, (float(px), float(py)), patchType=cv2.CV_32F)
        a = cv2.GaussianBlur(a, (0, 0), 1)
        mean = cv2.GaussianBlur(a, (0, 0), L["SOFT"])
        return ((a - mean) / (mean + L["DARK"]))[edge:-edge, edge:-edge]

    total = np.zeros((2 * reach + 1,) * 2, np.float32)
    for img, px, py in seen:
        for half in map(int, HALVES):
            field, more, best = piece(image, x, y, reach + half), int(half / SCALES[0]) + 2, None
            whole = piece(img, px, py, more)
            for s in SCALES:
                how = np.array([[1 / s, 0, more - half / s], [0, 1 / s, more - half / s]])
                t = cv2.warpAffine(whole, how, (2 * half + 1,) * 2, flags=cv2.INTER_LINEAR | cv2.WARP_INVERSE_MAP, borderMode=cv2.BORDER_REPLICATE)
                alike = np.nan_to_num(cv2.matchTemplate(field, t, cv2.TM_CCOEFF_NORMED))
                best = alike if best is None else np.maximum(best, alike)
            total += best
    g = np.arange(-reach, reach + 1)
    alike = total / (len(seen) * len(HALVES))
    z = alike - L["PULL"] * np.hypot(*np.meshgrid(g, g)) / 100
    r, c = np.unravel_index(z.argmax(), z.shape)
    top, others = z[r, c], z.copy()
    others[max(0, r - L["PEAK"]):r + L["PEAK"] + 1, max(0, c - L["PEAK"]):c + L["PEAK"] + 1] = -9
    if alike[r, c] < L["LEAST"] or top - others.max() < L["AHEAD"]:
        return None
    return x + c - reach, y + r - reach, float(alike[r, c])


# ---------------------------------------------------------------------------------------------- the synthetic room

W, H, F = 960, 1280, 961.0            # an upright frame, 26 mm equivalent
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


class Furnished(Room):
    """Boxes in a box; the walls have hardly anything on them but a picture on two of them."""

    def __init__(self, lo, hi, seed, boxes):
        self.lo, self.hi = np.array(lo, float), np.array(hi, float)
        self.tex = [texture(seed + k, plain=k < 4) for k in range(6)]
        for k in (0, 3):
            self.tex[k][500:800, 700:1100] = texture(seed + 40 + k)[500:800, 700:1100]
        self.boxes = [(np.array(a, np.float32), np.array(b, np.float32), texture(seed + 20 + k, plain=p)) for k, (a, b, p) in enumerate(boxes)]

    def meet(self, o, d):
        o = np.asarray(o, d.dtype)
        t, ax = Room.hit(self, o, d)
        box = np.full(t.shape, -1)
        with np.errstate(divide="ignore", invalid="ignore"):
            inv = 1 / d
            for n, (a, b, _) in enumerate(self.boxes):
                t0, t1 = (a - o) * inv, (b - o) * inv
                near, far = np.minimum(t0, t1), np.maximum(t0, t1)
                m = (near.max(-1) < far.min(-1)) & (near.max(-1) > 1e-3) & (near.max(-1) < t)
                t, ax, box = np.where(m, near.max(-1), t), np.where(m, near.argmax(-1), ax), np.where(m, n, box)
        return t, ax, box

    def hit(self, o, d):
        return self.meet(o, d)[:2]

    def shade(self, o, d):
        t, ax, box = self.meet(o, d)
        p = o + t[..., None] * d
        out, face = np.zeros(t.shape, np.float32), np.zeros(t.shape, np.float32)
        for k in range(3):
            a, b = [q for q in range(3) if q != k]
            for n in range(-1, len(self.boxes)):
                for side in (0, 1) if n < 0 else (0,):
                    m = (ax == k) & (box == n) & (((d[..., k] > 0) == bool(side)) if n < 0 else True)
                    if m.any():
                        y, x = np.nonzero(m.any(1))[0], np.nonzero(m.any(0))[0]
                        s = np.s_[y[0]:y[-1] + 1, x[0]:x[-1] + 1]                # only the part of the picture it is in
                        u, v = (((p[s][..., q] + 7 + k) / TEXEL % 2199).astype(np.float32) for q in (a, b))
                        out[s][m[s]] = cv2.remap(self.tex[2 * k + side] if n < 0 else self.boxes[n][2], u, v, cv2.INTER_LINEAR)[m[s]]
                        face[s][m[s]] = np.abs(d[s][..., k])[m[s]]
        light = (out / 255) ** 2.2 * (.35 + .8 * face / np.maximum(t, .5) ** 2)
        return 255 * np.clip(light, 0, 1) ** (1 / 2.2)


FURNITURE = [((0.75, -1.3, 0), (2.2, 0.9, 0.55), False),     # a bed, right
             ((-0.7, 1.0, 0), (0.6, 1.6, 0.75), False),      # a desk, ahead
             ((-0.3, 1.25, 0.75), (0.3, 1.32, 1.2), False),  # a screen on it
             ((-1.9, -0.6, 0), (-1.3, 0.4, 2.1), True),      # a wardrobe, left
             ((-0.35, -1.5, 0), (0.1, -1.05, 0.95), False)]  # a chair, behind


def bedroom():
    return Furnished((-1.9, -1.9, 0), (2.2, 2.0, 2.6), 11, FURNITURE)


def walk(seed, n=71, drift=2.5):
    """A turn by hand: for each view its number, the true camera, where it stood, what the sensor says, blur and sharpness."""
    rng = np.random.default_rng(seed)

    def sway(sd, knots=6):
        k = rng.normal(0, sd, knots)
        k[-1] = k[-2]
        return np.interp(np.arange(n) / n * (knots - 1), np.arange(knots), k)
    yaw = np.sort((np.arange(n) + rng.uniform(-.25, .25, n)) * 362 / n)
    arm = np.clip(.45 + sway(.12), .3, .6)
    ox, oy, oz, pitch, roll = sway(.06), sway(.06), sway(.03), sway(3, 14) - 11, sway(2, 14)
    out = []
    for k in range(n):
        true = camera(yaw[k], pitch[k], roll[k])
        told = turned(true, rng.normal(0, .15) + drift * k / n, rng.normal(0, .15))
        o = np.array([ox[k] + arm[k] * math.sin(yaw[k] * RAD), oy[k] + arm[k] * math.cos(yaw[k] * RAD), EYE + oz[k]])
        out.append((k, true, o, rows_of(sensor_matrix(told, START), START), rng.uniform(0, 3), rng.uniform(1, 2)))
    return out


HALF_CAM = CAM.reshape(H // 2, 2, W // 2, 2, 3).mean((1, 3))
HALF_CAM = (HALF_CAM / np.linalg.norm(HALF_CAM, axis=-1, keepdims=True)).astype(np.float32)


def shoot(room, seed, **k):
    """The views the app would keep of such a turn: (View, true camera, where it stood)."""
    plan = walk(seed, **k)
    rng, out = np.random.default_rng(seed), []
    for n in choose([(bearing(p[3]), math.degrees(math.asin(p[3][2, 2])), p[4], p[5]) for p in plan]):
        view, true, o, told, _, _ = plan[n]
        im = cv2.resize(room.shade(o, (HALF_CAM @ true).astype(np.float32)).astype(np.float32), (W, H), interpolation=cv2.INTER_LINEAR)
        out.append((View(np.clip(im + rng.normal(0, 2, im.shape), 0, 255).astype(np.uint8), told, view, F), true, o))
    return out


def true_steps(b, shots, rows=None, at=None, field=None, middle=False, where=None):
    """How far the same thing in the room really is from itself on the two sides of a seam, px of the band; along the paths."""
    shots = {s[0].view: s for s in shots}
    rows, at, field = rows or b.rows, at or b.at, field or b.field
    out, n = [], len(b.views)
    el = np.arange(-40, 25, 1.)
    for i in range(n):
        j = (i + 1) % n
        x = .5 if middle else np.interp((C["PATH_TOP"] - el) / C["PATH_STEP"] - .5, np.arange(C["PATH_H"]), b.seams[i][0])
        rel = bearing(rows[i]) + wrap(bearing(rows[j]) - bearing(rows[i])) * x + 0 * el
        px = []
        for k in (i, j):
            c = ray(rows[k], at[k], field.at(rel, el), rel, el)
            px.append(np.where(c[:, 2:] > .1, F * c[:, :2] / np.maximum(c[:, 2:], .1), 1e9))
        (_, ta, oa), (_, tb, ob) = shots[b.views[i].view], shots[b.views[j].view]
        d = np.column_stack([px[0] / F, np.ones(len(el))]) @ ta
        d /= np.linalg.norm(d, axis=1, keepdims=True)
        c = (oa + b.room.hit(oa, d)[0][:, None] * d - ob) @ tb.T
        inside = np.all([(np.abs(p) < (W / 2, H / 2)).all(1) for p in px], 0) & (c[:, 2] > .1)
        out.append(np.hypot(*(F * c[:, :2] / np.maximum(c[:, 2:], .1) - px[1]).T)[inside] / (F * RAD) * b.width / 360)
    if where is not None:
        where += out
    return np.concatenate(out)


# ---------------------------------------------------------------------------------------------- checks

def sums():
    rng = np.random.default_rng(1)
    r, at = camera(33, -4, 2), np.array([.5, .9, .1])
    check("the sensor's matrix gives the camera back", np.abs(rows_of(sensor_matrix(r, START), START) - r).max() < 1e-12)
    cam = np.stack([rng.uniform(-.5, .5, 200), rng.uniform(-.66, .66, 200), np.ones(200)], 1)
    bumpy = Field(cv2.GaussianBlur(rng.uniform(0, .6, (18, 72)), (0, 0), 3), 45., 90.)
    for name, f, most in (("far", same(0), 1e-5), ("near", same(.45), 1e-5), ("uneven", bumpy, .05)):
        rel, el = axis(r, at, f, cam)
        back = ray(r, at, f.at(rel, el), rel, el)
        off = np.degrees(np.arccos(np.clip((back * cam).sum(1) / np.linalg.norm(back, axis=1) / np.linalg.norm(cam, axis=1), -1, 1)))
        check(f"ray and axis undo each other, {name}", off.max() < most, f"{off.max():.1e} degrees")
    p = 1 / .2 * unit(50, 9)                       # 5 arms away
    rel, el = axis(r, at, same(.2), ((p - at) @ r.T)[None])
    check("a known point has its direction", abs(rel[0] - 50) < 1e-9 and abs(el[0] - 9) < 1e-9)
    step = 360 / WIDTH
    m, ok = map_of(r, at, bumpy, W, H, F, 1, 600, 300, step, 30, 1200)
    rel, el = np.meshgrid((600 + np.arange(300) + .5) * step, 30 - (np.arange(1200) + .5) * step)
    d = ray(r, at, bumpy.at(rel, el), rel, el)
    ex = np.stack([W / 2 + F * d[..., 0] / d[..., 2] - .5, H / 2 - F * d[..., 1] / d[..., 2] - .5], -1)
    check("the map drawn between every 8th pixel", np.abs(m - ex)[ok].max() < .2, f"{np.abs(m - ex)[ok].max():.3f} px off at most")
    bad = 0
    for _ in range(500):
        b = borders(np.sort(np.append(rng.uniform(0, 360, rng.integers(7, 45)), rng.choice([0, 359.999, 120, 120.001]))), WIDTH)
        n = np.zeros(WIDTH, int)
        for a, e in zip(b, b[1:]):
            np.add.at(n, np.arange(a, e) % WIDTH, 1)
        bad += (n != 1).any() or min(np.diff(b)) < 0
    check("strips cover every column once, 500 sets of views", bad == 0)
    wall = np.full((60, 40), 5.)
    wall[:, 30] = 0
    wall[25:35, 30] = 50                            # the cheap way is blocked: round it
    way = path(wall)
    check("a seam goes round what differs", (way[25:35] != 30).all() and way[0] == way[-1] == 30 and np.abs(np.diff(way)).max() <= 1)
    usual = [(k * 5., -10., 1., 1.) for k in range(20)]
    got = choose(usual + [(41., -45., 0., 9.), (52., -11., .2, 1.)])
    check("a look at the floor on the way is not kept, a sharper view is", 20 not in got and 21 in got)
    check("sizes fit the viewer", C["WIDTH"] % TILE == C["WIDTH_MID"] % TILE == C["WIDTH_LOW"] % TILE == 0 and TILE == P["TILE_W"]
          and all(w * C["MAX_ROWS"] // C["WIDTH"] % 16 == 0 for w in (C["WIDTH"], C["WIDTH_MID"], C["WIDTH_LOW"]))
          and C["PREVIEW_W"] == 2048 and (C["SEEN_W"], C["SEEN_H"]) == (512, 96) and C["LOOK_W"] % C["SEEN_W"] == 0 and C["LOOK_W"] % 72 >= 0)
    check("time and size limits", P["BAND_MS"] == 8000 and P["ALL_MS"] == 12000 and C["MAX_BYTES"] < P["MAX_ENTRY"] <= 8_000_000)


def whole_turn(export=None):
    t0 = time.time()
    room = bedroom()
    shots = shoot(room, 3)
    if export:
        os.makedirs(export, exist_ok=True)
        with open(os.path.join(export, "views.txt"), "w") as fh:
            for v, _, _ in shots:
                v.img.tofile(os.path.join(export, f"{v.view}.y"))
                fh.write(f"{v.view} " + " ".join(f"{x:.9g}" for x in sensor_matrix(v.rows, START).ravel()) + "\n")
    t1 = time.time()
    b = Band([s[0] for s in shots])
    b.room = room
    t2 = time.time()
    n = len(shots)
    by = {s[0].view: s for s in shots}
    print(f"  {n} views, corners a pair {min(p.n for p in b.pairs)} to {max(p.n for p in b.pairs)}, they meet within {b.rms:.3f} degrees; band {b.width} x {b.height}, top {b.top:.1f}")
    check("neighbours are matched in a room with near furniture and bare walls", sum(p.n == 0 for p in b.pairs) <= 2, f"{sum(p.n == 0 for p in b.pairs)} of {n} pairs without corners")
    # The sensor drifts by 2.5 degrees in the turn, all of it between the last view and the first. The band must close there. It is
    # NOT promised that the bearings are free of the drift: it is spread over the turn, and a find can be 2 or 3 degrees off.
    where = []
    s = true_steps(b, shots, where=where)
    last = max(range(n), key=lambda i: abs(b.views[i].view - b.views[(i + 1) % n].view))
    check("the end of the turn meets its start", np.median(where[last]) < 30, f"median step {np.median(where[last]):.1f} px; the drift alone is {2.5 * b.width / 360:.0f}")
    old = true_steps(b, shots, [v.rows for v in b.views], [ahead(v.rows) for v in b.views], same(b.rho), middle=True)
    say = lambda v: "median %.1f, 80%% %.1f, 90%% %.1f px" % tuple(np.percentile(v, (50, 80, 90)))
    check("the true step at the seams", np.percentile(s, 50) < 4 and np.percentile(s, 90) < 30, say(s))
    check("... with the sensor and one distance for all it would be far more", np.percentile(old, 90) > 3 * np.percentile(s, 90), say(old))
    check("what is left to see at the seams", np.percentile(b.differ, 90) < 10, "median %.1f, 90%% %.1f, 99%% %.1f of 255" % tuple(np.percentile(b.differ, (50, 90, 99))))

    count = np.zeros(b.width, int)
    tiles = [b.paint(b.width, b.top, b.height, x, x + TILE, count=count) for x in range(0, b.width, TILE)]
    check("every column painted once", (count == 1).all())
    pano, seen = (np.concatenate([t[k] for t in tiles], 1) for k in (0, 1))
    mid = b.height // 2
    check("nothing is missing in the middle", seen[mid - 200:mid + 200].all())
    part, _ = b.paint(b.width, b.top, b.height, 900, 1200)
    check("a piece over two tiles is the same", np.percentile(cv2.absdiff(part, pano[:, 900:1200]), 99.5) <= 3)

    # direction(): the find's pixel -> the place of that pixel in the band -> the same pixel; and where the thing really is
    rng, e1, e2 = np.random.default_rng(5), [], []
    eye = np.array([0, 0, EYE])
    for k, (v, r, at) in enumerate(zip(b.views, b.rows, b.at)):
        px, py = rng.uniform(150, W - 150), rng.uniform(200, H - 200)
        rel, el = b.direction(v.view, px, py)
        c = ray(r, at, b.field.at(rel, el), rel, el)
        e1.append(math.hypot(W / 2 + F * c[0] / c[2] - .5 - px, H / 2 - F * c[1] / c[2] - .5 - py) / (F * RAD))
        _, true, o = by[v.view]
        d = np.array([(px + .5 - W / 2) / F, -(py + .5 - H / 2) / F, 1.]) @ true
        d /= np.linalg.norm(d)
        q = o + room.hit(o, d[None])[0] * d - eye
        e2.append(max(abs(wrap(rel - math.degrees(math.atan2(q[0], q[1])))), abs(el - math.degrees(math.atan2(q[2], math.hypot(q[0], q[1]))))))
    check("direction() is where the band shows that pixel", np.percentile(e1, 90) < .1, f"90% {np.percentile(e1, 90):.3f}, most {max(e1):.3f} degrees")
    check("direction() of real things from the place the person stood", np.percentile(e2, 90) < 6, f"median {np.median(e2):.2f} degrees, 90% {np.percentile(e2, 90):.2f}")
    marks(b, by, room)
    print(f"  views {t1 - t0:.0f} s, band solved {t2 - t1:.1f} s, painted {time.time() - t2:.1f} s")
    return shots


def marks(b, by, room):
    """A find is put where the band shows the thing: in the view the band is made of there, not in the one that saw it best."""
    rng = np.random.default_rng(8)

    def pixel_in(v, p):
        _, true, o = by[v.view]
        c = true @ (p - o)
        if c[2] < .2:
            return None
        x, y = W / 2 + F * c[0] / c[2] - .5, H / 2 - F * c[1] / c[2] - .5
        d = p - o
        clear = 60 < x < W - 60 and 60 < y < H - 60 and abs(room.hit(o, (d / np.linalg.norm(d))[None])[0] - np.linalg.norm(d)) < .02
        return (x, y) if clear else None

    old, new, seen, how = [], [], [], []
    for v in b.views:
        for _ in range(3):
            px, py = rng.choice([rng.uniform(90, 300), rng.uniform(W - 300, W - 90)]), rng.uniform(300, H - 300) # seen best at the side
            _, true, o = by[v.view]
            d = np.array([(px + .5 - W / 2) / F, -(py + .5 - H / 2) / F, 1.]) @ true
            d /= np.linalg.norm(d)
            far = room.hit(o, d[None])[0]
            if far > 2:
                continue # near things are what this is for
            sights = {u.view: xy for u in b.views if (xy := pixel_in(u, o + far * d)) is not None}

            def off(at):
                """how far that is from the thing in the view the band shows there, degrees; None = that view doesn't have it"""
                k = b.shown_by(*at)
                xy = sights.get(b.views[k].view)
                if xy is None:
                    return None
                t = b.put(k, *xy)
                return math.hypot(wrap(t[0] - at[0]), t[1] - at[1])

            *at, did = b.place(v.view, px, py)
            *known, _ = b.place(v.view, px, py, sights)
            e = off(b.direction(v.view, px, py)), off(at), off(known)
            if None in e:
                continue
            old.append(e[0]), new.append(e[1]), seen.append(e[2]), how.append(did)
    say = lambda e: f"median {np.median(e):.2f}, 90% {np.percentile(e, 90):.2f}, most {max(e):.2f} degrees"
    print(f"  {len(old)} near things at the side of a view, before: {say(old)}")
    found = [e for e, d in zip(new, how) if "not" not in d]
    check("a mark is where the band shows the thing: looked for", len(old) > 15 and np.percentile(found, 90) < .4, f"{say(found)}; {len(new) - len(found)} not found")
    check("... and with what the detector saw", np.percentile(seen, 90) < .1, say(seen))
    check("... never worse than before by much", max(n - o for n, o in zip(new, old)) < 1, f"{max(n - o for n, o in zip(new, old)):.2f}")


def part_of_a_turn(shots):
    some = [s[0] for s in shots if 40 < bearing(s[0].rows) % 360 < 200]
    b = Band(some, free=1_000_000_000)
    pano, seen = b.paint(b.width, b.top, b.height, 0, b.width)
    mid = b.height // 2
    rel = (np.arange(b.width) + .5) * 360 / b.width
    check("less memory, narrower band", b.width == C["WIDTH_MID"] and Band(some[:9], low_memory=True).width == C["WIDTH_LOW"])
    check("part of a turn: seen where it was turned, dark elsewhere",
          seen[mid, (rel > 40) & (rel < 195)].all() and not seen[:, (rel > 250) | (rel < 2)].any() and not pano[~seen].any(),
          f"{seen[mid].mean() * 360:.0f} degrees seen, {b.turned:.0f} turned")
    check("... enough of it", len(some) >= C["MIN_VIEWS"] and b.turned >= C["MIN_TURN_DEG"])


def plain_walls():
    """No corners at all, only noise: the sensor's poses, and still a band."""
    rng = np.random.default_rng(2)
    b = Band([View(np.clip(rng.normal(90, 3, (H, W)), 0, 255).astype(np.uint8), camera(k * 12 + 3, 0, 0), k, F) for k in range(30)])
    few = sum(p.n == 0 for p in b.pairs)
    check("bare walls: noise is not taken for corners", few >= 27, f"{few} of 30 pairs left alone")
    off = max(abs(wrap(bearing(r) - bearing(v.rows))) for v, r in zip(b.views, b.rows))
    check("... the sensor's poses, and there is a band", off < .5 and b.width == C["WIDTH"], f"{off:.2f} degrees off at most")


def main():
    t0 = time.time()
    cv2.setNumThreads(4)
    sums()
    shots = whole_turn(sys.argv[2] if len(sys.argv) > 2 and sys.argv[1] == "--export" else None)
    part_of_a_turn(shots)
    plain_walls()
    check("under 60 seconds", time.time() - t0 < 60 * float(os.environ.get("GG_TIME_FACTOR", 1)), f"{time.time() - t0:.0f} s")
    print("ALL OK" if not fails else f"{fails} FAILED")
    return 1 if fails else 0


if __name__ == "__main__":
    sys.exit(main())
