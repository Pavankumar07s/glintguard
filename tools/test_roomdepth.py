"""How far everything is, on made-up rooms:  python3 -I tools/test_roomdepth.py [part ...]

Parts, each under a minute, that can run side by side: layout, openings, views, bedroom, screen. Without a name: all of them.

The sums of RoomDepth.kt (DepthMath): one scale and shift for each view's depth, one map of distances, metres, and the layout that
says what is hidden behind what (docs/ROOM3D.md, 4.1 and 4.2). All constants are READ from that file. The rooms are known, so the
result is compared with the truth. The depth model itself is NOT run here: `spoilt` makes from the true depth what such a model
may say (another scale and shift for every view, a slow bend, noise, soft edges). How bad the real one is on the phone's dark
frames is not known, so these numbers are no promise about real rooms.
"""
import math
import os
import re
import sys
import time

import cv2
import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import test_roompano as T  # noqa: E402

D = T.constants("RoomDepth.kt")
B = T.C
RAD = math.pi / 180
MAP_W, ROWS, TOP, HIGH = D["MAP_W"], B["FAR_ROWS"], B["FAR_TOP"], B["FAR_HIGH"]
check = T.check


def upper(v):
    """DepthMath.medianOf: the upper one of two middles."""
    v = np.sort(np.asarray(v).ravel())
    return float(v[len(v) // 2]) if len(v) else math.nan


# ---------------------------------------------------------------------------------------------- DepthMath

class View:
    def __init__(self, rows, at, fx, fy, z):
        self.rows, self.at, self.fx, self.fy, self.z = rows, at, fx, fy, z.astype(np.float32)
        self.h, self.w = z.shape
        self.middle = upper(z)
        k = np.ones((5, 5), np.uint8)
        self.even = cv2.dilate(self.z, k) - cv2.erode(self.z, k) < D["EDGE"] * self.z

    def ray(self, x, y):
        x, y = np.asarray(x, float), np.asarray(y, float)
        return np.stack([(x - (self.w - 1) / 2) / self.fx, -(y - (self.h - 1) / 2) / self.fy, np.ones_like(x)], -1) @ self.rows

    def see(self, p):
        """-> column, row (whole), how far ahead, whether it is in this view."""
        c = (p - self.at) @ self.rows.T
        z = np.maximum(c[:, 2], .1)
        x, y = self.fx * c[:, 0] / z + (self.w - 1) / 2, -self.fy * c[:, 1] / z + (self.h - 1) / 2
        ok = (c[:, 2] >= .1) & (x > 2) & (y > 2) & (x < self.w - 3) & (y < self.h - 3)
        return np.where(ok, np.floor(x + .5), 0).astype(int), np.where(ok, np.floor(y + .5), 0).astype(int), c[:, 2], ok


def sure(p):
    return (p.off < .25) & (p.near > .03) & (p.near < 2)


def sign(views, p):
    out, s = [], sure(p)
    for v in views:
        x, y, z, ok = v.see(p.x)
        m = s & ok & v.even[y, x]
        if m.sum() > D["SIGN_LEAST"]:
            a, b = (np.argsort(np.argsort(q, kind="stable")).astype(float) for q in (v.z[y, x][m], z[m]))
            out.append(np.corrcoef(a, b)[0, 1])
    return float(np.median(out)) if out else math.nan


def fit(views, p):
    """-> scale and shift for each view, the middle difference where they overlap."""
    n, s0 = len(views), sure(p)
    fixed = []
    for v in views:
        x, y, z, ok = v.see(p.x)
        m = s0 & ok & v.even[y, x]
        sd = np.hypot(D["CORNER_RAD"] / np.maximum(p.par[m] * p.near[m], 1e-6), D["CORNER_SD"])
        fixed.append((v.z[y, x][m] / v.middle, z[m], sd))
    every = np.concatenate([z / a for a, z, _ in fixed])
    usual = np.median(every) if len(every) > D["CORNERS_LEAST"] else 1 / B["NEAR_USUAL"]
    s = np.array([np.median(z / a) if len(a) > D["CORNERS_LEAST"] else usual for a, z, _ in fixed])
    # a first guess: what two views see in one direction is about equally far, for they stood close together
    a, b = np.eye(n) / D["FIRST_SD"] ** 2, np.full(n, math.log(usual)) / D["FIRST_SD"] ** 2
    for k in range(n):
        if len(fixed[k][0]) > D["CORNERS_LEAST"]:
            a[k, k] += 1 / D["FIRST_CORNER_SD"] ** 2
            b[k] += math.log(s[k]) / D["FIRST_CORNER_SD"] ** 2
    samples, wanted = [], np.zeros((n, n), int)
    for k, v in enumerate(views):
        y, x = (g.ravel() for g in np.mgrid[D["FIT_STEP"] // 2:v.h:D["FIT_STEP"], D["FIT_STEP"] // 2:v.w:D["FIT_STEP"]])
        m = v.even[y, x]
        samples.append((v.z[y, x][m] / v.middle, v.ray(x[m], y[m])))
        for l, o in enumerate(views):
            if l == k or v.rows[2] @ o.rows[2] < D["OVERLAP_COS"]:
                continue
            ox, oy, z, ok = o.see(o.at + samples[k][1])
            ok = ok & o.even[oy, ox]
            if ok.sum() < D["OVERLAP_LEAST"]:
                continue
            wanted[k, l] = ok.sum() if ok.sum() >= 3 * D["OVERLAP_LEAST"] else 0
            t, w = np.median(np.log(samples[k][0][ok] * z[ok] / (o.z[oy, ox][ok] / o.middle))), 1 / D["FIRST_PAIR_SD"] ** 2
            a[k, k] += w                                    # ln s[k] + t = ln s[l]
            a[l, l] += w
            a[k, l] -= w
            a[l, k] -= w
            b[k] -= w * t
            b[l] += w * t
    s = np.exp(np.linalg.solve(a, b))
    first, held = s.copy(), sum(len(f[0]) > D["CORNERS_LEAST"] for f in fixed) < D["FIRST_LEAST"]
    u, overlap = np.zeros(n), math.nan
    for it in range(D["FIT_ROUNDS"]):
        c = max(D["FIT_LAST"], D["FIT_FIRST"] * D["FIT_LESS"] ** it)
        a, b, off, lost = np.zeros((2 * n, 2 * n)), np.zeros(2 * n), [], 0

        def add(ix, j, e, w):
            a[np.ix_(ix, ix)] += (j * w[:, None]).T @ j
            b[ix] -= (j * w[:, None]).T @ e
        if held:
            add(list(range(0, 2 * n, 2)), 1 / first[None] / n, np.array([np.mean(s / first) - 1]), np.array([D["HELD"]]))
        for k, v in enumerate(views):
            add([2 * k + 1], np.ones((1, 1)), u[k:k + 1], np.array([D["SHIFT_SAY"] / (D["SHIFT_SD"] * s[k]) ** 2]))
            add([2 * k], np.ones((1, 1)), s[k:k + 1] - first[k], np.array([1 / (D["STAY"] * first[k]) ** 2]))
            f, z, sd = fixed[k]
            if len(f):
                e = (s[k] * f + u[k] - z) / z
                add([2 * k, 2 * k + 1], np.stack([f / z, 1 / z], 1), e, min(1, D["CORNERS_SAY"] / len(f)) / (1 + (e / c) ** 2) / sd ** 2)
            zk, r = samples[k]
            q = v.at + r * (s[k] * zk + u[k])[:, None]
            for l, o in enumerate(views):
                if l == k or v.rows[2] @ o.rows[2] < D["OVERLAP_COS"]:
                    continue
                ox, oy, z, ok = o.see(q)
                ok = ok & o.even[oy, ox]
                few = ok.sum() < D["PAIR_LEAST"] * wanted[k, l]
                if ok.sum() < D["OVERLAP_LEAST"]:
                    lost += few
                    continue
                zl, z, g = o.z[oy, ox][ok] / o.middle, z[ok], (r @ o.rows[2])[ok]
                e = (z - s[l] * zl - u[l]) / z
                off.append(np.abs(e))
                lost += wanted[k, l] > 0 and (few or np.median(off[-1]) > D["PAIR_WORST"])
                add([2 * k, 2 * k + 1, 2 * l, 2 * l + 1], np.stack([g * zk[ok] / z, g / z, -zl / z, -1 / z], 1), e,
                    min(1, D["OVERLAP_SAY"] / ok.sum()) / D["OVERLAP_SD"] ** 2 / (1 + (e / c) ** 2))
        x = np.linalg.solve(a, b)
        s, u = np.maximum(s + x[::2], .1 * usual), u + x[1::2]
        overlap = float(np.median(np.concatenate(off))) if off and lost <= D["LOST_MOST"] * (wanted > 0).sum() else math.nan
    return s / [v.middle for v in views], u, overlap


def merge(views, scale, shift, top=TOP, high=HIGH, w=MAP_W, h=ROWS):
    far, say = [], []
    for v, s, u in zip(views, scale, shift):
        y, x = np.mgrid[:v.h, :v.w]
        d = v.z * s + u
        p = v.at + v.ray(x, y) * d[..., None]
        flat = np.hypot(p[..., 0], p[..., 1])
        row = np.floor((top - np.degrees(np.arctan2(p[..., 2], flat))) / high * h).astype(int)
        col = np.minimum((np.degrees(np.arctan2(p[..., 0], p[..., 1])) / 360 % 1 * w).astype(int), w - 1)
        m = v.even & (d >= .05) & (row >= 0) & (row < h)
        c, r = (row * w + col)[m], np.hypot(flat, p[..., 2])[m]
        near = np.full(w * h, np.inf)
        np.minimum.at(near, c, r)
        k = r < near[c] * D["SAME_SURFACE"]
        weight = (np.maximum(0, 1 - np.abs((x - (v.w - 1) / 2) / (v.w / 2))) * (1 - .6 * np.abs((y - (v.h - 1) / 2) / (v.h / 2)))) ** 2 + 1e-3
        num = np.bincount(c[k], minlength=w * h)
        far.append(np.bincount(c[k], r[k], w * h) / np.maximum(num, 1))
        say.append(np.bincount(c[k], weight[m][k], w * h) / np.maximum(num, 1))
    far, say = np.array(far), np.array(say)
    ref = np.take_along_axis(far, say.argmax(0)[None], 0)[0]
    ws = say * ((say > 0) & (np.abs(far - ref) < D["AGREE"] * ref))
    return fill(np.where(ref > 0, (far * ws).sum(0) / np.maximum(ws.sum(0), 1e-12), 0).reshape(h, w))


def fill(o):
    for _ in range(D["FILL_CELLS"]):
        p = np.pad(np.pad(o, ((0, 0), (1, 1)), mode="wrap"), ((1, 1), (0, 0)))
        r = np.stack([p[1 + a:1 + a + o.shape[0], 1 + b:1 + b + o.shape[1]] for a in (-1, 0, 1) for b in (-1, 0, 1) if a or b])
        some = r > .8 * r.max(0)
        o = np.where((o <= 0) & ((r > 0).sum(0) >= 2), (r * some).sum(0) / np.maximum(some.sum(0), 1), o)
    return o


def metres(far, arm, eye, top=TOP, high=HIGH):
    """-> metres of one arm, ceiling in arms or None, 'floor' or 'arm'."""
    h, w = far.shape
    usual = D["ARM_M"] / arm
    rise = np.broadcast_to((top - (np.arange(h) + .5) * high / h)[:, None], far.shape)
    p = T.unit((np.arange(w) + .5) * 360 / w, rise) * far[..., None]
    if (far > 0).sum() < D["LEVEL_LEAST"]:
        return usual, None, "arm"
    middle, s = upper(far[far > 0]), D["LEAN"]
    u, v = np.roll(p, -s, 1) - np.roll(p, s, 1), np.zeros_like(p)
    v[s:-s] = p[2 * s:] - p[:-2 * s]
    n = np.cross(u, v)
    some = (far > 0) & (np.roll(far, s, 1) > 0) & (np.roll(far, -s, 1) > 0) & (np.roll(far, s, 0) > 0) & (np.roll(far, -s, 0) > 0)
    four = np.stack([np.roll(far, s, 1), np.roll(far, -s, 1), np.roll(far, s, 0), np.roll(far, -s, 0)])
    some &= four.max(0) <= D["ONE_SURFACE"] * four.min(0)
    some[:s] = some[-s:] = False
    level = np.where(some & (np.abs(n[..., 2]) > D["LEVEL"] * np.linalg.norm(n, axis=-1)),
                     far ** 2 * np.cos(rise * RAD) / np.maximum(np.abs(np.sin(rise * RAD)), .15), 0)
    z = p[..., 2]

    def heights(side):
        m = (level > 0) & (side * rise > 6) & (side * z > .15 * middle)
        if m.sum() < D["LEVEL_LEAST"]:
            return []
        lo, hi, many = math.log(.15 * middle), math.log(4 * middle), D["HEIGHTS"]
        i = np.floor((np.log(side * z[m]) - lo) / (hi - lo) * many).astype(int)
        raw = np.bincount(i[(i >= 0) & (i < many)], level[m][(i >= 0) & (i < many)], many)
        soft = np.convolve(raw, [1, 2, 3, 2, 1], "same") / 9
        out = []
        for i in range(1, many - 1):
            share = soft[max(0, i - 2):i + 3].sum() / (soft.sum() + 1e-9)
            if soft[i] < soft[i - 1] or soft[i] <= soft[i + 1] or share <= D["SHARE_LEAST"]:
                continue
            close = (level > 0) & (np.abs(side * z / math.exp(lo + (i + .5) / many * (hi - lo)) - 1) < .08)
            if close.any():
                out.append((upper(side * z[close]), share))
        return out
    ceil = max([at for at, share in heights(1) if share > D["CEIL_SHARE"]], default=None)

    def odd(one):
        return (math.log(one * arm / D["ARM_M"]) / D["ARM_SD"]) ** 2 + (0 if ceil is None else min((math.log(ceil * one / D["CEIL_M"]) / D["CEIL_SD"]) ** 2, 6))
    best, out = D["NO_FLOOR"] + odd(usual), (usual, None, "arm")
    for down, share in heights(-1):
        lower, some = ((far > 0) & (z < -1.15 * down)).sum(), ((far > 0) & (z < -.3 * down)).sum()
        cost = odd(eye / down) - .7 * math.log(share / .3) + 20 * lower / max(some, 1)
        if cost < best:
            best, out = cost, (eye / down, ceil, "floor")
    return out


def closed(walls, far, one, e, ceil):
    """The walls with their openings closed: where it goes on behind a window, a door or in a mirror, the room does not."""
    w, step = len(walls), D["OPEN_STEP"]
    out, open_ = walls.copy(), np.zeros(w, bool)
    for a in range(w):                                      # a = the last column of the wall before an opening
        if not walls[(a + step) % w] > D["OPEN_JUMP"] * walls[a]:
            continue
        for wide in range(step + 1, D["OPEN_WIDE"]):
            b = (a + wide) % w                              # b = the first one after it
            if not walls[(b - step) % w] > D["OPEN_JUMP"] * walls[b]:
                continue
            k = np.arange(1, wide)
            t = 2 * math.pi / w
            plane = math.sin(wide * t) / (np.sin((wide - k) * t) / walls[a] + np.sin(k * t) / walls[b])    # the straight wall between the two
            c = (a + k) % w
            flat, up = far[:, c] * one * np.cos(e)[:, None], far[:, c] * one * np.sin(e)[:, None]
            over = np.arange(len(e))[:, None] < flat.argmax(0)          # above where it goes furthest
            if ceil is None:                                            # what is upright, and not the ceiling
                with np.errstate(divide="ignore", invalid="ignore"):
                    wall = np.vstack([np.abs(flat[2:] / flat[:-2] - 1) < D["OPEN_UPRIGHT"], np.zeros((2, wide - 1), bool)])
            else:
                wall = up < ceil - D["OPEN_UNDER"]
            shows = (over & wall & (np.abs(flat / plane - 1) < D["OPEN_NEAR"])).sum(0) >= D["OPEN_ROWS"]
            if shows.mean() >= D["OPEN_SHARE"]:
                open_[c] |= np.isnan(walls[c]) | (plane * D["OPEN_JUMP"] < walls[c])
                out[c] = np.fmin(out[c], plane)
                break
    return out, open_


def slices(far, one, eye, ceil=None, top=TOP, high=HIGH):
    """-> 72 of (wall, hidden, behind, has an opening), metres; nan = not known."""
    h, w = far.shape
    e = (top - (np.arange(h) + .5) * high / h) * RAD
    walls, gaps, edges = np.full(w, math.nan), np.zeros(w), np.full(w, math.nan)
    for c in range(w):
        out, up = far[:, c] * one * np.cos(e), far[:, c] * one * np.sin(e)
        tall = out[(out > 0) & (up > -eye + .15)]
        if len(tall) < h // 12:
            continue
        walls[c] = np.percentile(tall, 100 * D["WALL_SHARE"])
    walls, open_ = closed(walls, far, one, e, ceil)
    for c in range(w):
        out, up, wall = far[:, c] * one * np.cos(e), far[:, c] * one * np.sin(e), walls[c]
        if math.isnan(wall):
            continue
        most, r = 0, h - 1
        while r >= D["GAP_ROWS"]:
            q = r - D["GAP_ROWS"]
            more = min(out[q], wall) - out[r]
            if out[r] > 0 and out[q] > 0 and more > D["GAP_M"] and more > D["GAP_PART"] * out[r]:
                gaps[c] += max(0, more - D["THING_M"]) if up[r] > D["LOW_M"] else more
                if more > most:
                    most, edges[c] = more, out[r]
                r = q
            else:
                r -= 1
        gaps[c] = np.clip(gaps[c] / max(wall, .3), 0, 1)
    res = []
    for s in range(D["SLICES"]):
        k = np.arange(s * w // D["SLICES"], (s + 1) * w // D["SLICES"])
        k = k[~np.isnan(walls[k])]
        if len(k) < 4:
            res.append((math.nan, 0., math.nan, 0.))
            continue
        hidden, edge = np.median(gaps[k]), edges[k][~np.isnan(edges[k])]
        res.append((np.median(walls[k]), hidden, math.nan if hidden <= 0 or not len(edge) else np.median(edge), float(open_[k].sum() * 2 > len(k))))
    return np.array(res)


def near_field(far, sparse, points):
    """RoomPano.nearer: the model's shapes, put right in the large by the corners."""
    h, w = far.shape
    rel, el = np.meshgrid((np.arange(w) + .5) * 360 / w, TOP - (np.arange(h) + .5) * HIGH / h)
    q = np.where(far > 0, 1 / np.maximum(far, 1e-9), sparse.at(rel, el)).astype(np.float32)
    q = cv2.GaussianBlur(np.pad(q, ((0, 0), (20, 20)), mode="wrap"), (0, 0), B["FAR_SOFT"])[:, 20:-20]
    return T.Field(q * T.field_of(points, T.Field(q, TOP, HIGH)).at(rel, el), TOP, HIGH)


# ---------------------------------------------------------------------------------------------- DepthModel: which views, and which are of use

M = T.constants("DepthModel.kt")
with open(os.path.join(T.KT, "DepthModel.kt"), encoding="utf-8") as _fh:
    STEPS = [float(x) for x in re.search(r"val STEPS = doubleArrayOf\(([^)]*)\)", _fh.read())[1].split(",")]


def turned(b):
    b = sorted(x % 360 for x in b)
    k = max(range(len(b)), key=lambda i: (b[(i + 1) % len(b)] - b[i]) % 360 or 360 * (len(b) == 1))
    return [b[(k + 1 + i) % len(b)] for i in range(len(b))]


def choose(b, most, had=(0,)):
    """`b` from `turned`. -> which of them, none more than `most` degrees from the next if there are such, few and even; after `had`."""
    at = [(x - b[0]) % 360 for x in b]
    closed = 360 - at[-1] <= M["OPEN_DEG"]

    def walk(gap):
        out = list(had)
        while out[-1] < len(at) - 1 and not (closed and 360 - at[out[-1]] <= gap):
            k = out[-1]
            out.append(max(k + 1, max(i for i in range(len(at)) if at[i] - at[k] <= gap)))
        return out

    best, gap = walk(most), most - M["EVEN_DEG"]
    while gap > 0:
        t = walk(gap)
        if len(t) > len(best):
            break
        best, gap = t, gap - M["EVEN_DEG"]
    return best


def gaps(b, got):
    """Degrees from each view taken to the next; round the circle if the turn was one."""
    closed = 360 - (b[-1] - b[0]) % 360 <= M["OPEN_DEG"]
    return [(b[got[(k + 1) % len(got)]] - b[got[k]]) % 360 for k in range(len(got) - (not closed))]


def part(b, wide=56.):
    """The longest row of views that each see a part of the next, or None."""
    b = sorted(x % 360 for x in b)
    n = len(b)
    if n < M["PART_VIEWS"]:
        return None
    breaks = [k for k in range(n) if (b[(k + 1) % n] - b[k]) % 360 > M["LINKED"] * wide]
    if not breaks:
        return b
    rows = [[b[(q + 1 + i) % n] for i in range((breaks[(j + 1) % len(breaks)] - q + n - 1) % n + 1)] for j, q in enumerate(breaks)]
    best = max(rows, key=len)
    return best if len(best) >= M["PART_VIEWS"] else None


WIDE = 56.                                                     # degrees, all of a frame of the A52s
FINE, WIDEST = 40, 44                                          # DepthModel.STEPS of that


def run_of(b, each, load=5.7):
    """DepthModel.views: how many views, of how many wanted, how long, and how long it may."""
    limit = M["LIMIT_MS"] / 1000
    had = choose(b, FINE)[:2]
    fits = 2 + int(M["RESERVE"] * (limit - load - 2 * each) / each)
    ways = [choose(b, m, had) for m in (FINE, WIDEST)]
    got = next((w for w in ways if len(w) <= fits), ways[-1])
    return min(len(got), int((limit - load) / each)), len(got), load + len(got) * each, limit


def which_views():
    rng = np.random.default_rng(1)
    whole = turned(rng.uniform(-3, 3, 45) + np.arange(45) * 8)
    corner = turned((np.arange(9) * 7.5 + 330).tolist())
    # as a phone kept them (steps of its first sweep): uneven, and the person stopped a view short of the full turn
    steps = [6, 6, 11, 6, 6, 11, 5, 11, 5, 11, 12, 7, 5, 10, 10, 6, 11, 6, 6, 10, 10, 6, 6, 13, 6, 11, 5, 10, 5, 6, 11, 10, 5, 11, 6, 10, 5, 11, 5, 10, 5]
    phone = turned((np.cumsum([0] + steps) * 327 / sum(steps)).tolist())
    for name, b, hole in (("a full turn", whole, 0), ("a corner of 60 degrees", corner, 0), ("a phone's uneven views", phone, (phone[0] - phone[-1]) % 360)):
        for most in (28, 34, FINE, WIDEST):
            got = choose(b, most)
            g = gaps(b, got)
            check(f"{name}, at most {most} between two: so it is, they reach from end to end, and there are few", max(g) <= max(most, hole) and got[0] == 0
                  and sum(g) > (359 if len(b) > 20 else 59) and len(got) <= math.ceil(360 / (most - 6)) + 1, f"{len(got)} views, at most {max(g):.0f} degrees apart")
            went = choose(b, most, choose(b, FINE)[:2])
            check(f"    and after two that were taken for {FINE}", most < FINE or max(gaps(b, went)) <= max(most, hole) and went[:2] == choose(b, FINE)[:2], f"{len(went)} views")
    order = [whole[k] for k in choose(whole, FINE)]
    check("stopped after 3 views: nothing to go by", part(order[:3]) is None, "")
    check("stopped after 7 views: all of them are kept, for they are neighbours", len(part(order[:7]) or []) == 7, "")
    check("two parts that share nothing with each other: only the longer one", len(part([0, 35, 70, 105, 140, 200, 235, 270, 305]) or []) == 5, "")
    for name, b in (("a full turn", whole), ("a corner of 60 degrees", corner)):
        row = [b[k] for k in choose(b, WIDEST)][:5]
        got = part(row, 56.) if len(row) > 3 else row
        check(f"in a hurry, {name}: wide views one after the other hang together", got is not None and len(got) == len(row), f"{len(got or [])} of {len(row)} views")
    # What waits in memory for a cooler phone (DepthModel.wanted), and what a run then takes of it
    for name, b, hole in (("a full turn", whole, 0), ("a corner of 60 degrees", corner, 0), ("a phone's uneven views", phone, (phone[0] - phone[-1]) % 360)):
        kept = turned([b[k] for k in choose(b, FINE)])
        took = [choose(kept, most) for most in (FINE, WIDEST)]
        check(f"measured later, {name}: what was kept is enough", all(max(gaps(kept, t)) <= max(m, hole) for t, m in zip(took, (FINE, WIDEST))),
              f"{len(kept)} views kept, {[len(t) for t in took]} taken")
    check("the steps are those of DepthModel.kt", [round(x * WIDE) for x in STEPS] == [FINE, WIDEST], f"{STEPS} of {WIDE:.0f} degrees")
    for each in (0.8, 1.15, 1.4):                               # slower than that it ends before the circle does: DepthModel.part takes what there is
        for name, b in (("a full turn", whole), ("a phone's uneven views", phone)):
            did, n, secs, limit = run_of(b, each)
            check(f"{each} s a view after 5.7 s of loading, {name}: all the way round, in time", did == n and secs <= limit, f"{n} views, {secs:.0f} of {limit:.0f} s")
    check("a row over north is one row", len(part([330, 350, 10, 30, 180]) or []) == 4, "")


def shares(far, views, n=72):
    """RoomPano.shares: how much of each slice is in a view the depth model saw."""
    step, cols = B["SHARE_STEP"], n * B["SHARE_COLUMNS"]
    row = np.arange(ROWS // step) * step + step // 2
    rel, el = np.meshgrid((np.arange(cols) + .5) * 360 / cols, TOP - (row + .5) * HIGH / ROWS)
    d = far[row][:, (rel[0] / 360 * MAP_W).astype(int)]
    p = T.unit(rel, el) * np.where(d > 0, d, 1 / B["NEAR_USUAL"])[..., None]
    hit = np.zeros(rel.shape, bool)
    for v in views:
        c = (p - v.at) @ v.rows.T
        hit |= (c[..., 2] > .05) & (np.abs(c[..., 0]) * v.fx < c[..., 2] * v.w / 2) & (np.abs(c[..., 1]) * v.fy < c[..., 2] * v.h / 2)
    used = hit[hit.any(1)]
    return used.reshape(len(used), n, -1).mean((0, 2)) if len(used) else np.zeros(n)


# ---------------------------------------------------------------------------------------------- what a model may say

def spoilt(z, rng, bad=1.):
    """From true depth: soft edges, a slow bend, noise, a shift and a scale of its own. `bad` = how much of it."""
    h, w = z.shape
    z = cv2.GaussianBlur(z.astype(np.float32), (0, 0), 2 * bad + 1e-3)
    bend = cv2.resize(rng.normal(0, 1, (4, 3)).astype(np.float32), (w, h), interpolation=cv2.INTER_CUBIC)
    z = z * (1 + .04 * bad * bend) * (1 + rng.normal(0, .01 * bad, z.shape)) + np.median(z) * rng.normal(0, .06 * bad)
    return np.maximum(z * math.exp(rng.normal(0, .35)), .01).astype(np.float32)


def true_depth(room, rows, o, w=252, h=448, whole=False):
    """`whole` as DepthModel: all of the frame pressed into the model's narrower picture. -> fx, fy too."""
    f = T.F * h / T.H
    fx = T.F * w / T.W if whole else f
    x, y = np.meshgrid(np.arange(w), np.arange(h))
    d = np.stack([(x - (w - 1) / 2) / fx, -(y - (h - 1) / 2) / f, np.ones(x.shape)], -1) @ rows
    n = np.linalg.norm(d, axis=-1)
    return room.hit(o, d / n[..., None])[0] / n, (fx, f) if whole else f


def corners(room, plan, rng, many=90):
    """What matching gives, without pictures: things seen in two neighbours, a third of a pixel off, some of them wrong."""
    out, n = [], len(plan)
    for i in range(n):
        j = (i + 1) % n
        (_, ra, oa, *_), (_, rb, ob, *_) = plan[i], plan[j]
        cam = np.stack([rng.uniform(-.45, .45, many * 3), rng.uniform(-.6, .6, many * 3), np.ones(many * 3)], 1)
        d = cam @ ra
        d /= np.linalg.norm(d, axis=1, keepdims=True)
        p = oa + room.hit(oa, d)[0][:, None] * d
        c = (p - ob) @ rb.T
        back = p - ob
        far = np.linalg.norm(back, axis=1)
        ok = (c[:, 2] > .1) & (np.abs(c[:, 0] / c[:, 2]) < .47) & (np.abs(c[:, 1] / c[:, 2]) < .62)
        ok &= room.hit(ob, back / far[:, None])[0] > far - .02           # not behind something from there
        a, b = cam[ok][:many].copy(), (c[ok] / c[ok][:, 2:])[:many]
        for v in (a, b):
            v[:, :2] += rng.normal(0, .35 / T.F, (len(v), 2))
        wrong = rng.random(len(b)) < .03
        b[wrong, 0] += rng.normal(0, .02, wrong.sum())
        out.append(T.Pair(i, j, a, b))
    return out


def scan(room, seed, bad, views=11, arc=360., stop=99):
    """A turn in a room: the bundle from the corners, the depth of some views, one map. -> everything there is to compare."""
    rng = np.random.default_rng(seed)
    plan = T.walk(seed)
    plan = [p for p in plan if T.bearing(p[3]) % 360 <= arc]
    plan = [plan[k] for k in T.choose([(T.bearing(p[3]), math.degrees(math.asin(p[3][2, 2])), p[4], p[5]) for p in plan])]
    plan.sort(key=lambda p: T.bearing(p[3]) % 360)
    rows, at, points, _ = T.bundle(corners(room, plan, rng), [p[3] for p in plan], [p[0] for p in plan])
    seen = []
    for t in range(min(views, stop)):
        k = min(range(len(plan)), key=lambda i: abs(T.wrap(T.bearing(plan[i][3]) - t * arc / (views - (arc < 360)))))
        z, (fx, fy) = true_depth(room, plan[k][1], plan[k][2], whole=True)
        seen.append(View(rows[k], at[k], fx, fy, spoilt(z, rng, bad)))
    scale, shift, overlap = fit(seen, points)
    far = merge(seen, scale, shift)
    size = metres(far, np.mean([math.hypot(*a[:2]) for a in at]), T.EYE)
    rel, el = np.meshgrid((np.arange(MAP_W) + .5) * 360 / MAP_W, TOP - (np.arange(ROWS) + .5) * HIGH / ROWS)
    truth = room.hit(np.array([0, 0, T.EYE]), T.unit(rel, el))[0]
    # only what the views show: the rows above and below were never seen
    known = (far > 0) & (el < 20) & (el > -42)
    return seen, points, overlap, far, size, truth, known


# ---------------------------------------------------------------------------------------------- checks

def shapes():
    """The layout from true distances, where the answer can be worked out by hand."""
    rel, el = np.meshgrid((np.arange(MAP_W) + .5) * 360 / MAP_W, TOP - (np.arange(ROWS) + .5) * HIGH / ROWS)
    eye = np.array([0, 0, T.EYE])
    empty = T.Furnished((-3, -3, 0), (3, 3, 2.6), 1, [])
    s = slices(empty.hit(eye, T.unit(rel, el))[0], 1, T.EYE)
    check("an empty room: the walls are where they are, nothing is hidden", abs(s[0, 0] - 3) < .1 and abs(s[9, 0] - 4.1) < .3 and s[:, 1].max() < .05,
          f"ahead {s[0, 0]:.2f} m, corner {s[9, 0]:.2f} m, hidden at most {s[:, 1].max():.2f}")
    # a screen 1.2 m high, 1 m ahead: from 1.5 m one sees over it only what is 5 m away, so all the floor from 1 to 3 m is hidden
    s = slices(T.Furnished((-3, -3, 0), (3, 3, 2.6), 1, [((-1, 1, 0), (1, 1.05, 1.2), True)]).hit(eye, T.unit(rel, el))[0], 1, T.EYE)
    check("a screen hides what is behind it", abs(s[0, 1] - 2 / 3) < .06 and abs(s[0, 2] - 1) < .1 and s[36, 1] < .05,
          f"hidden {s[0, 1]:.2f} (0.67), from {s[0, 2]:.2f} m (1.00), behind the back {s[36, 1]:.2f}")
    s = slices(T.Furnished((-3, -3, 0), (3, 3, 2.6), 1, [((-1, 2.4, 0), (1, 3, 2), True)]).hit(eye, T.unit(rel, el))[0], 1, T.EYE)
    check("a wardrobe against the wall hides nothing", s[0, 1] < .1, f"hidden {s[0, 1]:.2f}, wall {s[0, 0]:.2f} m")


def high_screen():
    rel, el = np.meshgrid((np.arange(MAP_W) + .5) * 360 / MAP_W, TOP - (np.arange(ROWS) + .5) * HIGH / ROWS)
    s = slices(T.Furnished((-3, -3, 0), (3, 3, 2.6), 1, [((-2, 1, 0), (2, 1.1, 1.7), True)]).hit(np.array([0, 0, T.EYE]), T.unit(rel, el))[0], 1, T.EYE)
    # One that reaches so high that nothing shows above it IS the wall from there: nobody can tell, and the layout doesn't.
    check("a high screen with a part of the room behind it does", s[0, 1] > .35, f"hidden {s[0, 1]:.2f}")


def rooms(which):
    screen = T.Furnished((-2.6, -2.4, 0), (2.4, 3.2, 2.6), 11, [((-1.2, 1.3, 0), (1.0, 1.4, 1.25), False), ((1.2, -1.2, 0), (2.4, .8, .55), False)])
    print("  room, errors of the depth: middle and 90% difference of the distances; metres of an arm said / true")
    for name, room in ((which, T.bedroom() if which == "bedroom" else screen),):
        for bad, seeds in ((0, (3,)), (1, (3, 4, 5)), (2, (3,))):
            for seed in seeds:
                views, points, overlap, far, (one, ceil, by), truth, known = scan(room, seed, bad)
                off = np.abs(far * one / truth - 1)[known]
                right = np.median((truth / np.maximum(far, 1e-9))[known])
                got, real = slices(far, one, T.EYE, ceil and ceil * one), slices(truth, 1, T.EYE, 2.6 - T.EYE)
                wall = np.abs(got[:, 0] / real[:, 0] - 1)
                info = (f"{name}, seed {seed}, errors x{bad}: {np.median(off):.3f} {np.percentile(off, 90):.3f}; {one:.2f} / {right:.2f} by {by}; views agree {overlap:.3f}; "
                        f"walls {np.nanmedian(wall):.2f} {np.nanpercentile(wall, 90):.2f}")
                if bad == 2:
                    print("  twice as bad, for information:", info)
                    continue
                check("depth", by == "floor" and np.median(off) < (.06 if bad == 0 else .2) and overlap < B["MAX_OVERLAP"] and abs(one / right - 1) < (.06 if bad == 0 else .2), info)
                s = sign(views, points)
                turned = sign([View(v.rows, v.at, v.fx, v.fy, v.middle ** 2 / v.z) for v in views], points)
                check("... which way round the depth is can be told", s > B["SURE_SIGN"] and turned < -B["SURE_SIGN"], f"{s:.2f}, inverse {turned:.2f}")
                if room is screen:
                    ahead = got[[0, 1, 70, 71], 1]
                    check("... the part behind the screen is hidden, for the planner too", ahead.min() >= .35, f"{ahead.min():.2f}, truly {real[[0, 1, 70, 71], 1].min():.2f}")


def not_all():
    """A run that had to stop, and a sweep over one corner only: what was seen is right, the rest is "not known"."""
    for name, more in (("stopped after 5 of 11 views", dict(stop=5)), ("a sweep over 60 degrees", dict(arc=60., views=4))):
        views, points, overlap, far, (one, ceil, by), truth, known = scan(T.bedroom(), 4, 1, **more)
        seen, got, real = shares(far, views), slices(far, one, T.EYE, ceil and ceil * one), slices(truth, 1, T.EYE, 2.6 - T.EYE)
        there = seen > .5
        off = np.abs(got[there, 0] / real[there, 0] - 1)
        reach = there.sum() * 5
        check(name, overlap < B["MAX_OVERLAP"] and 60 <= reach <= 220 and np.nanmedian(off) < .2 and (seen < .05).sum() * 5 >= 120 and (far > 0).mean() > 1 / 8,
              f"{reach} degrees known, walls {np.nanmedian(off):.2f}, size by {by}, views agree {overlap:.3f}, {(far > 0).mean():.2f} of the map")


def grid():
    return np.meshgrid((np.arange(MAP_W) + .5) * 360 / MAP_W, TOP - (np.arange(ROWS) + .5) * HIGH / ROWS)


def seen_from(lo, hi, boxes=(), opening=None, beyond=0., top=20., low=-42.):
    """True distances in a room from its middle. `opening` = (x0, x1, z0, z1) in the wall ahead: a window, a door or a mirror, behind
    which everything is `beyond` metres further, down to the floor. Only from `top` to `low` degrees: the rest was in no view."""
    rel, el = grid()
    d, eye = T.unit(rel, el), np.array([0, 0, T.EYE])
    t, ax, box = T.Furnished(lo, hi, 1, list(boxes)).meet(eye, d)
    if opening:
        p = eye + t[..., None] * d
        x0, x1, z0, z1 = opening
        m = (ax == 1) & (d[..., 1] > 0) & (box < 0) & (p[..., 0] > x0) & (p[..., 0] < x1) & (p[..., 2] > z0) & (p[..., 2] < z1)
        with np.errstate(divide="ignore"):
            t = np.where(m, np.minimum((hi[1] + beyond) / d[..., 1], np.where(d[..., 2] < 0, (T.EYE - lo[2]) / -d[..., 2], 1e9)), t)
    return np.where((el < top) & (el > low), t, 0)


def openings():
    """A window, a door or a mirror is not the room going on."""
    for name, o in (("window", (-.75, .75, .9, 2.1)), ("door", (-.4, .4, 0, 2.05)), ("mirror", (-1, 1, .1, 2.0))):
        for beyond, top, low in ((4, 20, -42), (6, 35, -35), (10, 20, -42), (15, 35, -35)):
            far = seen_from((-2, -2, 0), (2, 2, 2.6), (), o, beyond, top, low)
            one, ceil, by = metres(far / .45, 1., T.EYE)
            s = slices(far, 1, T.EYE, ceil and ceil * .45)
            ok = abs(one / .45 - 1) < .05 and by == "floor" and (ceil is None or abs(ceil * one - 1.1) < .15)
            wide = math.degrees(math.atan(o[1] / 2)) / 5                # slices to each side of straight ahead
            there = np.flatnonzero(s[:, 3])
            right = np.nanmax(s[:, 0]) < 3.3 and s[:, 1].max() < .15 and abs(len(there) - 2 * wide) <= 2 and all(min(k, 71 - k) <= wide + 1 for k in there)
            if not ok or not right or (beyond, top) == (10, 20):
                check(f"{name}, {beyond} m behind it, view from {top} to {low}", ok and right,
                      f"size {one / .45:.2f} by {by}, ceiling {(ceil or math.nan) * one:.2f} (1.10); farthest wall {np.nanmax(s[:, 0]):.1f} (2.8), hidden {s[:, 1].max():.2f}, {len(there)} slices open ({2 * wide:.1f})")


def going_on():
    """But a part of the room that really goes on, up to the ceiling, does count."""
    tall = [((-1.6, 1.5, 0), (-.7, 2.1, 2), True), ((.7, 1.5, 0), (1.6, 2.1, 2), True)]
    wings = [((-2.5, 2, 0), (-1, 2.1, 2.6), True), ((1, 2, 0), (2.5, 2.1, 2.6), True)]
    small, large = ((-2, -2, 0), (2, 3.6, 2.6)), ((-2.5, -2, 0), (2.5, 5, 2.6))
    for name, room, things, hole, far_wall, hides in (
        ("a part of the room that goes on", ((-2, -2, 0), (2, 2, 2.6)), [], ((-1, 1, -1, 3), 4), 6, 0),
        ("a desk between two wardrobes", small, tall + [((-.7, 1.5, 0), (.7, 2, .75), True)], (None, 0), 3.6, .4),
        ("a counter between two pieces of wall", large, wings + [((-1, 2, 0), (1, 2.3, 1.05), True)], (None, 0), 5, .45),
        ("a bed between two wardrobes", small, tall + [((-.7, 1.5, 0), (.7, 3.5, .55), True)], (None, 0), 3.6, 0),
        ("two wardrobes with nothing between them", small, tall, (None, 0), 3.6, 0),
        ("two pieces of wall with an open room behind", large, wings, (None, 0), 5, 0),
    ):
        bad = []
        for a, b in ((20, -42), (35, -35)):
            for ceil in (1.1, None):
                s = slices(seen_from(*room, things, *hole, a, b), 1, T.EYE, ceil)
                if s[:, 3].any() or abs(s[0, 0] / far_wall - 1) > .08 or s[0, 1] < hides:
                    bad.append(f"up to {a}, ceiling {ceil}: wall {s[0, 0]:.2f}, hidden {s[0, 1]:.2f}, {int(s[:, 3].sum())} slices open")
        check(f"{name} is not taken for an opening", not bad, "; ".join(bad) or f"wall {s[0, 0]:.2f} ({far_wall}), hidden {s[0, 1]:.2f}")


def bare():
    """No corners at all: the views must still get one size, or the whole must be refused."""
    none = T.Points(np.zeros((0, 3)), np.zeros(0), np.zeros(0), np.zeros(0))
    for lo, hi in (((-2, -2, 0), (2, 2, 2.6)), ((-1.5, -2.1, 0), (1.5, 2.1, 2.6))):
        for bad in (0, .1, .2):
            room, views, right = T.Furnished(lo, hi, 1, []), [], []
            for k in range(14):
                r = T.camera(k * 360 / 14, -15, 0)
                z, f = true_depth(room, r, np.array([0, 0, T.EYE]) + .45 * T.ahead(r))
                y, x = np.mgrid[-1:1:448j, -1:1:252j]
                views.append(View(r, T.ahead(r), f, f, z * (1 + bad * (x * x + y * y) / 2)))
                right.append(.45)
            scale, _, overlap = fit(views, none)
            off = scale / np.median(scale)
            fine = off.max() / off.min() < 1.35
            check(f"bare walls {hi[0] * 2:.0f} x {hi[1] * 2:.1f} m, errors to {bad:.0%}: one size, or refused", fine or not overlap < B["MAX_OVERLAP"],
                  f"sizes {off.min():.2f} to {off.max():.2f}, views agree {overlap:.3f}")


def one_turn_only():
    """Views without any overlap or corners must be refused, not guessed."""
    room = T.bedroom()
    plan = T.walk(3)
    z, f = true_depth(room, plan[0][1], plan[0][2])
    z2, _ = true_depth(room, plan[36][1], plan[36][2])
    none = T.Points(np.zeros((0, 3)), np.zeros(0), np.zeros(0), np.zeros(0))
    *_, overlap = fit([View(plan[k][3], T.ahead(plan[k][3]), f, f, q) for k, q in ((0, z), (36, z2))], none)
    check("views that share nothing are refused", not overlap < B["MAX_OVERLAP"], f"{overlap}")


PARTS = {
    "layout": (shapes, high_screen, which_views, one_turn_only),
    "openings": (openings,),
    "going-on": (going_on,),
    "views": (bare, not_all),
    "bedroom": (lambda: rooms("bedroom"),),
    "screen": (lambda: rooms("with a screen"),),
}


def main(names):
    if any(n not in PARTS for n in names):
        print("parts:", ", ".join(PARTS))
        return 2
    cv2.setNumThreads(4)
    for name in names or PARTS:
        t0 = time.monotonic()                               # stands still while the computer sleeps
        for f in PARTS[name]:
            f()
        check(f"{name}: under 60 seconds", time.monotonic() - t0 < 60 * float(os.environ.get("GG_TIME_FACTOR", 1)), f"{time.monotonic() - t0:.0f} s")
    print("ALL OK" if not T.fails else f"{T.fails} FAILED")
    return 1 if T.fails else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
