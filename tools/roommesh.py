"""The sums of RoomMesh.kt in numpy: the room as a surface, and how it is looked at. Used by test_roomview.py and room_bench.py.

Constants are READ from the Kotlin files, so the two can't drift apart. No pictures.
"""
import math
import os
import re

import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
KT = os.path.join(ROOT, "modules/glint/android/src/main/java/expo/modules/glint")


def text(file):
    with open(os.path.join(KT, file), encoding="utf-8") as fh:
        return fh.read()


def constants(source):
    found = re.findall(r"const val (\w+) = (-?[\d._]+)[LfF]?\s*$", source, re.M)
    return {name: float(value.replace("_", "")) for name, value in found}


BOX, VIEW, MOTION, MESH = text("PanoBox.kt"), text("RoomGlView.kt"), text("RoomMotion.kt"), text("RoomMesh.kt")
SMALL, PICTURE = text("RoomSmall.kt"), text("RoomPicture.kt")
C, V, M, S = constants(BOX), constants(VIEW), constants(MOTION), constants(MESH)
L, P = constants(SMALL), constants(PICTURE)


HOME_YAW = V["YAW"]


def clamp(x, lo, hi):
    return max(lo, min(hi, x))


def ways(w, h, edges=False, top=32.0, high=61.875):
    """The way to each pixel; with `edges` the rows reach both ends of the band, as those of the grid."""
    a = np.radians((np.arange(w) + 0.5) * 360 / w)
    e = np.radians(top - (np.arange(h) / (h - 1) if edges else (np.arange(h) + 0.5) / h) * high)
    a, e = np.meshgrid(a, e)
    return np.stack([np.sin(a) * np.cos(e), np.cos(a) * np.cos(e), np.sin(e)], -1)


def blur(x, s):
    n = int(3 * s) + 1
    k = np.exp(-0.5 * (np.arange(-n, n + 1) / s) ** 2)
    k /= k.sum()
    y = sum(w * np.roll(x, i, 1) for w, i in zip(k, range(-n, n + 1)))
    p = np.pad(y, ((n, n), (0, 0)), "edge")
    return sum(w * p[n + i:n + i + len(x)] for w, i in zip(k, range(-n, n + 1)))


def cell(x, down, right):
    """The cell so many rows down and columns on: round from left to right, the last row goes on."""
    return np.roll(x, -right, 1)[np.clip(np.arange(len(x)) + down, 0, len(x) - 1)]


def fill(q):
    h, w = q.shape
    if h == w == 1:
        return q
    h2, w2 = (h + 1) // 2, (w + 1) // 2
    j, i = np.indices(q.shape)
    total, n = np.zeros((h2, w2)), np.zeros((h2, w2))
    np.add.at(total, (j // 2, i // 2), q)
    np.add.at(n, (j // 2, i // 2), q > 0)
    small = total / np.maximum(n, 1)
    if (n == 0).any():
        small = fill(small)
    y, x = np.clip((j + 0.5) / 2 - 0.5, 0, h2 - 1), (i + 0.5) / 2 - 0.5
    b, a = np.minimum(y.astype(int), max(0, h2 - 2)), np.floor(x).astype(int)
    g, f, c = y - b, x - a, np.minimum(b + 1, h2 - 1)
    up = (small[b, a % w2] * (1 - f) + small[b, (a + 1) % w2] * f) * (1 - g) + (small[c, a % w2] * (1 - f) + small[c, (a + 1) % w2] * f) * g
    return np.where(q > 0, q, up)


def middle(q):
    """The middle one of 3 x 3: single wrong cells go."""
    return np.sort([cell(q, y, x) for y in (-1, 0, 1) for x in (-1, 0, 1)], 0)[4]


def pieces(x, y):
    """Cuts that hang together: x lies between a cell and the one on its right, y below it. Places are the corners between cells."""
    h, w = x.shape
    node = np.arange((h + 1) * w).reshape(h + 1, w)
    # x[j, i] joins the corners (j, i) and (j + 1, i); y[j, i] joins (j + 1, i - 1) and (j + 1, i)
    ends = [(node[:-1][x], node[1:][x]), (np.roll(node, 1, 1)[1:][y], node[1:][y])]
    one, two = (np.concatenate(k) for k in zip(*ends))
    from scipy.sparse import coo_matrix
    from scipy.sparse.csgraph import connected_components
    n, mark = connected_components(coo_matrix((np.ones(len(one)), (one, two)), shape=(node.size, node.size)), directed=False)
    size = np.bincount(mark[one], minlength=n)
    return size, mark.reshape(h + 1, w)


def joined(one, two, n):
    """How many hang together with each, and which."""
    from scipy.sparse import coo_matrix
    from scipy.sparse.csgraph import connected_components
    _, mark = connected_components(coo_matrix((np.ones(len(one)), (one, two)), shape=(n, n)), directed=False)
    return np.bincount(mark), mark


def soften(x):
    p = np.pad(x, ((1, 1), (1, 1)) + ((0, 0),) * (x.ndim - 2), "edge")
    y = (p[:-2] + 2 * p[1:-1] + p[2:]) / 4
    return (y[:, :-2] + 2 * y[:, 1:-1] + y[:, 2:]) / 4


def quiet(c):
    """Less colour and a little darker: nobody saw it."""
    g = c @ np.array([0.3, 0.6, 0.1])
    return (g[..., None] + (c - g[..., None]) * S["QUIET_COLOUR"]) * S["QUIET"]


def cv_rows(img, seen, gw, gh):
    """Colour of the picture at each cell of the grid, and whether it was seen."""
    h, w, _ = img.shape
    j, i = np.minimum(np.arange(gh) * h // (gh - 1), h - 1), ((np.arange(gw) + 0.5) * w / gw).astype(int)
    return np.concatenate([img[j][:, i], seen[j][:, i, None]], -1)


def reach_of(q, steps, pick):
    for down, right in ((0, 1), (1, 0)):
        q = pick([cell(q, down * k, right * k) for k in steps], 0)
    return q


def sharpen(q):
    for _ in range(2):
        lo_, hi_ = reach_of(q, range(-3, 4), np.min), reach_of(q, range(-3, 4), np.max)
        low, high = reach_of(lo_, (-4, 0, 4), np.min), reach_of(hi_, (-4, 0, 4), np.max)
        step = hi_ - lo_
        q = np.where((step > S["EDGE"] * hi_) & (step > S["EDGE_SHARE"] * (high - low)), np.where(q - lo_ < hi_ - q, lo_, hi_), q)
    return q


def smooth(q):
    for step in (1, 2, 4):
        s, n = q.copy(), np.ones_like(q)
        for y in (-1, 0, 1):
            for x in (-1, 0, 1):
                if x or y:
                    o = cell(q, y * step, x * step)
                    c = np.maximum(0, 1 - ((o - q) / (S["SMOOTH"] * q)) ** 2) ** 2
                    s, n = s + o * c, n + c
        q = s / n
    return q


def around(x, k):
    """The mean of k values to each side, down a column; the ends go on."""
    p = np.pad(x, ((k, k),) + ((0, 0),) * (x.ndim - 1), "edge")
    return np.mean([p[i:i + len(x)] for i in range(2 * k + 1)], 0)


def seams(l, colour):
    """Where two views of the depth model meet, the wall steps along a line that is exactly upright, and the picture knows of no edge there."""
    h, w = l.shape
    at = lambda k: np.roll(l, -k, 1)
    step = at(2) - at(-1) - ((at(-1) - at(-4)) + (at(5) - at(2))) / 2
    strong = np.abs(step) > S["SEAM"]
    side = np.sign((np.sign(step) * strong).sum(0))
    strong &= np.sign(step) == side
    much = strong.sum(0)
    weight = (np.abs(step) * strong).sum(0)
    off = np.abs(np.roll(colour, 4, 1) - np.roll(colour, -5, 1)).mean(-1)
    out = []
    for c in np.nonzero(much >= S["SEAM_TALL"] * h)[0]:
        if weight[c] < max(weight[(c + k) % w] for k in range(-8, 9)) or any(abs((c - o + w // 2) % w - w // 2) <= 8 for o in out):
            continue
        s, n = np.sort(np.abs(step[strong[:, c], c])), much[c]
        if s[n // 2] < S["SEAM_LEAST"] or s[n * 9 // 10] - s[n // 10] > S["SEAM_EVEN"]:
            continue  # the side of a thing: its step changes from row to row
        if np.sort(off[strong[:, c], c])[n // 2] < S["SEAM_PLAIN"]:
            out.append(int(c))
    return out, step


def join(q, colour):
    """Such a step is spread over the directions on both sides, row by row: the lower part of the room often fits as it is."""
    h, w = q.shape
    l = np.log(q)
    found, step = seams(l, colour)
    move, wide = np.zeros_like(l), int(S["SEAM_WIDE"] * w / 360)
    for c in found:
        d = step[:, c]
        for _ in range(3):
            d = around(d, 3)
        for k in range(wide):
            move[:, (c - k) % w] += d / 2 * (1 - k / wide)
            move[:, (c + 1 + k) % w] -= d / 2 * (1 - k / wide)
    l += move
    for c in found:
        a, b = l[:, (c - 1) % w].copy(), l[:, (c + 2) % w].copy()
        l[:, c], l[:, (c + 1) % w] = (2 * a + b) / 3, (a + 2 * b) / 3
    return np.exp(l), found


class Shape:
    PICTURE = True

    def __init__(self, mm, top=32.0, high=61.875, img=None, seen=None, floor=None, ceiling=None):
        if seen is not None:  # at its very edge the picture is mixed with nothing
            y, x = np.arange(96) * len(seen) // 96, np.arange(512) * seen.shape[1] // 512
            few = np.pad(np.hstack([seen[y][:, x][:, -1:], seen[y][:, x], seen[y][:, x][:, :1]]), ((1, 1), (0, 0)))
            few = np.min([few[1 + v:97 + v, 1 + u:513 + u] for v in (-1, 0, 1) for u in (-1, 0, 1)], 0)
            seen = few[np.arange(len(seen)) * 96 // len(seen)][:, np.arange(seen.shape[1]) * 512 // seen.shape[1]]
        self.img, self.seen, self.given = img, seen, (floor, ceiling)
        self.top, self.high = top, high
        raw = np.where((mm >= S["MM_LEAST"]) & (mm <= S["MM_MOST"]), 1000.0 / np.maximum(mm, 1), 0)
        self.soft, self.seams = fill(raw), []
        if img is not None:
            h, w = raw.shape
            self.soft, self.seams = join(self.soft, img[np.arange(h) * len(img) // h][:, np.arange(w) * img.shape[1] // w])
        full = smooth(sharpen(self.soft))
        h, w = full.shape
        self.gw = int(S["COLUMNS"]) if w >= S["COLUMNS"] else int(S["COLUMNS_FEW"])
        self.gh = int(np.clip(round(high * self.gw / 360) + 1, 16, 257))
        self.d = ways(self.gw, self.gh, True, top, high)
        rows = np.minimum(np.arange(self.gh) * h // (self.gh - 1), h - 1)
        self.q = full[rows][:, ((np.arange(self.gw) + 0.5) * w / self.gw).astype(int)]
        self.q = middle(self.q)
        self.normals()
        self.even()
        self.normals()
        self.find_planes()
        self.snap()
        self.close()
        self.plan()
        self.square()
        self.sort_out()
        self.normals()
        self.find_jumps()
        self.colour()
        self.clearance()
        self.layers()
        self.truth(full)
        self.blocks()
        self.weave()

    def at(self):
        return self.d / self.q[..., None]

    def normals(self):
        p, q, n = self.at(), self.q, int(S["SPAN"])

        def along(down, right):
            out = []
            for k in (1, -1):
                o = cell(q, k * down, k * right)
                out.append(np.where((np.abs(o - q) < S["STEEP"] * q)[..., None], cell(p, k * down, k * right), p))
            return out[0] - out[1]

        c = np.cross(along(0, n), along(n, 0))
        l = np.linalg.norm(c, axis=-1, keepdims=True)
        c = np.where(l > 1e-9, c / np.maximum(l, 1e-9), -self.d)
        self.n = np.where((c * self.d).sum(-1, keepdims=True) > 0, -c, c)

    def find_planes(self):
        d, q, n = self.d, self.q, self.n
        area = 2 * np.pi / self.gw * np.radians(self.high) / (self.gh - 1) * np.sqrt(1 - d[..., 2] ** 2) / q**2 / np.maximum(0.2, -(n * d).sum(-1))
        self.planes = []
        z = d[..., 2] / q
        for up in (1, -1):
            m = (n[..., 2] * up > 0.85) & (z * up < -0.35)
            hist = np.histogram(-z[m] * up, bins=100, range=(0, 4), weights=area[m])[0]
            total = np.convolve(hist, [1, 1, 1], "same")
            while total.max() >= S["LEVEL_AREA"]:
                k = int(total.argmax())
                b = np.arange(max(0, k - 1), min(99, k + 1) + 1)
                self.planes.append((np.array([0, 0, float(up)]), (hist[b] * (b + 0.5) * 0.04).sum() / total[k]))
                total[max(0, k - 4):k + 5] = 0
        turns, distances = int(S["TURNS"]), int(S["DISTANCES"])
        m = np.zeros(q.shape, bool)
        m[::2, ::2] = True
        m &= np.abs(n[..., 2]) < 0.4
        p, n, a, r = self.at()[m][:, :2], n[m][:, :2], area[m], 1 / q[m]
        axis = None
        for _ in range(int(S["MOST_WALLS"])):
            if len(a) < 15:
                break
            votes = np.zeros((turns, distances))
            b = np.round(np.arctan2(-n[:, 0], -n[:, 1]) * turns / (2 * np.pi)).astype(int)
            for s in range(-4, 5):
                t = (b + s) % turns
                f = p[:, 0] * np.sin(2 * np.pi * t / turns) + p[:, 1] * np.cos(2 * np.pi * t / turns)
                ok = (f > 0.2) & (f < 9.9)
                np.add.at(votes, (t[ok], (f[ok] / 0.05).astype(int)), 4 * a[ok])
            three = votes[:, :-2] + votes[:, 1:-1] + votes[:, 2:]
            if three.max() < S["WALL_AREA"]:
                break
            t, k = np.unravel_index(three.argmax(), three.shape)
            turn, f, on = 2 * np.pi * t / turns, (k + 1.5) * 0.05, None
            for _ in range(4):
                u = np.array([np.sin(turn), np.cos(turn)])
                found = (np.abs(p @ u - f) < 0.05 + 0.04 * r) & (-(n @ u) > 0.85)
                if found.sum() < 8:
                    break
                on = found
                w, xy = a[on], p[on]
                g = np.linalg.solve((xy * w[:, None]).T @ xy + 1e-9 * np.eye(2), (xy * w[:, None]).sum(0))
                f, turn = 1 / max(np.hypot(*g), 1e-3), np.arctan2(*g)
            axis = turn if axis is None else axis
            off = (turn - axis + np.pi / 4) % (np.pi / 2) - np.pi / 4
            turn -= off if abs(off) < S["SQUARE"] else 0
            u = np.array([np.sin(turn), np.cos(turn)])
            if on is not None:
                f = np.average(p[on] @ u, weights=a[on])
            if f > 0.2:
                self.planes.append((np.array([-u[0], -u[1], 0]), f))
            left = ~((np.abs(p @ u - f) < 0.08 + 0.06 * r) & (-(n @ u) > 0.8))
            if left.all():
                break
            p, n, a, r = p[left], n[left], a[left], r[left]

    def snap(self):
        q, r = self.q, 1 / self.q
        c = [-(self.d @ n) for n, _ in self.planes]
        to = [np.where(k > 0.05, f / np.maximum(k, 0.05), 1000) for k, (_, f) in zip(c, self.planes)]
        miss = [np.abs(t - r) / (S["SNAP"] + S["SNAP_FAR"] * r) for t in to]
        best, flat = np.full(q.shape, 9.0), np.full(q.shape, -1)
        for i, (n, _) in enumerate(self.planes):
            m = (self.n @ n > 0.8) & (miss[i] < np.minimum(best, 1))
            best[m], flat[m] = miss[i][m], i
        for _ in range(4):
            was = flat.copy()
            for down, right in ((0, 1), (0, -1), (1, 0), (-1, 0)):
                o = cell(was, down, right)
                for i in range(len(self.planes)):
                    m = (was < 0) & (o == i) & (miss[i] < np.minimum(best, 0.8))
                    best[m], flat[m] = miss[i][m], i
        for i in range(len(self.planes)):
            m = flat == i
            q[m] += (1 / to[i][m] - q[m]) * np.clip((1 - best[m]) * S["SNAP_SOFT"], 0, 1)
        self.flat = flat

    def close(self):
        z = np.sort((self.d[..., 2] / self.q).ravel())
        low = min([z[int(len(z) * 0.01)]] + [-f for n, f in self.planes if n[2] > 0.5])
        levels = [f for n, f in self.planes if n[2] > 0.5 and abs(-f - low) < 0.25]
        low = -max(levels) if levels else low
        tops = [f for n, f in self.planes if n[2] < -0.5]
        high = self.given[1] or (max(tops) if tops else max(z[int(len(z) * 0.995)] + 0.1, S["CEILING"]))  # nobody saw it: a usual one
        self.ground, self.ceiling = clamp(low, -2.2, -0.9), clamp(high, 0.5, 3.5)
        level = np.sqrt(1 - self.d[..., 2] ** 2)
        out = np.sort(level / self.q, 0)[self.gh - 3]
        self.wall = np.median([np.roll(out, k) for k in range(-3, 4)], 0)
        s = self.d[..., 2]
        end = np.where(s < 0, self.ground / np.minimum(s, -1e-6), self.ceiling / np.maximum(s, 1e-6))
        self.q = 1 / np.minimum(1 / self.q, np.minimum(self.wall / level, end))
        self.lo, self.hi = np.array([0, 0, self.ground]), np.array([0, 0, self.ceiling])  # the rest comes from the plan

    def find_jumps(self):
        """Edges of things. Short ones, and in a full room all but the longest, are not cut: the shader leaves out what hangs between."""
        q, self.jump = self.q, []
        for down, right in ((0, 1), (1, 0)):
            o, before, after = cell(q, down, right), cell(q, -down, -right), cell(q, 2 * down, 2 * right)
            step, large = np.abs(o - q), np.maximum(o, q)
            one = (self.flat >= 0) & (self.flat == cell(self.flat, down, right))
            low = (self.d[..., 2] / q < self.ground + 0.12) & (self.n[..., 2] > 0.7)
            one |= low & cell(low, down, right)
            self.jump.append(~one & (step > S["JUMP_PART"] * large) & (np.abs(1 / o - 1 / q) > S["JUMP"] + S["JUMP_FAR"] / large)
                             & (step > S["JUMP_CALM"] * np.minimum(np.abs(q - before), np.abs(after - o))))
        self.jump[1][-1] = False
        x, y = self.jump
        size, mark = pieces(x, y)
        least = S["TEAR_LEAST"]
        while size[size >= least].sum() > S["TEARS_MOST"]:
            least *= S["TEAR_MORE"]
        good = size >= least
        x &= good[mark[:-1]]
        y &= good[mark[1:]]

    def even(self):
        """The floor is level, so it shows where the map is too large or too small: that is evened out, direction by direction."""
        d, q = self.d, self.q
        z, self.scale = d[..., 2] / q, np.ones(self.gw)
        m = (self.n[..., 2] > 0.8) & (z < -0.9) & (d[..., 2] < -0.2)
        if m.sum() < 200:
            return
        known = self.given[0]
        hist, bins = np.histogram(z[m], bins=60, range=(-2.4, -0.9), weights=(1 / q[m] ** 2))
        base = bins[np.convolve(hist, [1, 1, 1, 1, 1], "same").argmax()] + 0.0125 if known is None else known
        m &= np.abs(z / base - 1) < 0.16
        w, s = np.zeros(self.gw), np.zeros(self.gw)
        for i in range(self.gw):
            v = np.sort((z[:, i] / base)[m[:, i]])
            if len(v) >= 4:
                w[i], s[i] = min(len(v), 20), math.log(v[len(v) // 2])
        k = int(self.gw * 0.03)
        for _ in range(3):
            w, s = [np.mean([np.roll(x, t) for t in range(-k, k + 1)], 0) for x in (w, w * s)]
            s = s / np.maximum(w, 1e-9)
        self.scale = np.exp(s * w / (w + 1.5))
        self.q = q * self.scale

    def plan(self):
        """The walls that close the room, its outline, its corners, and how high it is cut from above."""
        gw, gh, r, p = self.gw, self.gh, 1 / self.q, self.at()
        level = np.sqrt(1 - self.d[..., 2] ** 2)
        angle_ = level / gh  # solid angle of a cell, up to a factor
        a = (np.arange(gw) + 0.5) * 2 * np.pi / gw
        out = np.stack([np.sin(a), np.cos(a)], 1)
        self.walls, self.which, reach = [], np.full(gw, -1), np.full(gw, 1e3)
        rest = []
        for i, (n, f) in enumerate(self.planes):
            if n[2] != 0:
                continue
            on = self.flat == i
            behind = (p @ -n > f + 0.3) & (p[..., 2] > -0.9)
            k = -(out @ n[:2])
            far = np.where(k > 0.05, f / np.maximum(k, 0.05), 1e3)
            if angle_[behind].sum() < S["WALL_BEHIND"] * angle_[on].sum():
                self.walls.append(i)
                self.which = np.where(far < reach, i, self.which)
                reach = np.minimum(reach, far)
            else:
                rest.append((i, n, f, far))
        # A wall that is mostly glass or mirror: it is there at both of its ends, and what is seen in it is deeper than any alcove
        for i, n, f, far in rest:
            on = far < reach
            t = far * (out[:, 0] * n[1] - out[:, 1] * n[0])
            held = on & (((self.flat == i) & (p[..., 2] > -0.3)).sum(0) >= 2)
            if not held.any() or t[held].min() > t[on].min() + S["WALL_END"] or t[held].max() < t[on].max() - S["WALL_END"]:
                continue
            past = (p @ -n - f)[:, on]
            if (past > S["ALCOVE"]).sum() > 0.3 * (past > 0.3).sum():
                self.walls.append(i)
                self.which = np.where(on, i, self.which)
                reach = np.minimum(reach, far)
        room = self.alcoves(p, out)
        if room.any():
            reach, self.which = np.full(gw, 1e3), np.full(gw, -1)
            for i in self.walls:
                n, f = self.planes[i]
                k = -(out @ n[:2])
                far = np.where((k > 0.05) & (room != i + 1), f / np.maximum(k, 0.05), 1e3)
                self.which = np.where(far < reach, i, self.which)
                reach = np.minimum(reach, far)
        self.outline = np.minimum(reach, self.wall)
        self.which = np.where(reach < self.wall * 1.02 + 0.1, self.which, -1)
        k = 4
        self.outline = np.where(reach < self.wall * 1.02 + 0.1, self.outline, np.mean([np.roll(self.outline, s) for s in range(-k, k + 1)], 0))
        # Where no wall was found it is not the end of the view that counts: that can be the other side of the street
        real = (self.which >= 0) & (self.outline < S["WALL_MOST"]) & ((self.flat == self.which).sum(0) >= 2)  # a wall goes no further than one sees it
        if real.sum() > gw / 4:
            most, k = S["OPEN_MOST"] * np.sort(self.outline[real])[real.sum() // 2], int(gw * 0.02)
            left, right = (np.any([np.roll(real, s * way) for s in range(k + 1)], 0) for way in (1, -1))
            far = ~(left & right) & (self.outline > most) & (room == 0)  # small gaps are bridged
            self.outline, self.which = np.where(far, most, self.outline), np.where(far, -1, self.which)
        # its corners, along its own walls
        turns = [math.atan2(-self.planes[i][0][0], -self.planes[i][0][1]) for i in self.walls]
        self.axis = turns[0] % (np.pi / 2) if turns else 0.0
        c, s = math.cos(self.axis), math.sin(self.axis)
        xy = out * self.outline[:, None]
        u, v = xy[:, 0] * c - xy[:, 1] * s, xy[:, 0] * s + xy[:, 1] * c
        m = [(min(x) + max(x)) / 2 for x in (u, v)]
        self.middle = np.array([m[0] * c + m[1] * s, -m[0] * s + m[1] * c])
        self.round = np.hypot(np.ptp(u), np.ptp(v)) / 2
        self.lo[:2], self.hi[:2] = xy.min(0), xy.max(0)
        tops = np.sort(self.outline * math.tan(math.radians(self.top)))
        self.cut = clamp(tops[int(gw * 0.7)], S["CUT_LEAST"], self.ceiling - 0.07 if self.ceiling > S["CUT_LEAST"] + 0.07 else S["CUT_LEAST"])

    def alcoves(self, p, out):
        """Where a closing wall has a part of the room behind it, an alcove or the short side of an L: there it closes nothing. Wall + 1, or 0."""
        gw, room = self.gw, np.zeros(self.gw, int)
        high = p[..., 2] > -0.9  # lower down the front of a bed lies on the wall and hides what is behind
        for i in self.walls:
            n, f = self.planes[i]
            past = p @ -n - f
            mine = self.which == i
            behind = ((past > 0.3) & high).sum(0)
            on, z = self.flat == i, p[..., 2]
            solid = (on & (np.abs(z) < 0.4)).sum(0)
            foot = on & (z > -0.9) & (z <= -0.4)
            for c in np.nonzero(foot.any(0))[0]:  # a desk goes on behind the wall, at one height; a window sill doesn't
                j = int(foot[:, c].argmax())
                if max(abs(z[max(0, j - r), c] - z[j, c]) for r in (2, 3)) > 0.12:
                    solid[c] += foot[:, c].sum()
            hole = mine & (behind >= 3) & (solid < 3)
            k = np.maximum(-(out @ n[:2]), 0.05)
            t = f / k * (out[:, 0] * n[1] - out[:, 1] * n[0])
            deep = (past > S["ALCOVE"] + S["MAP_OFF"] / self.q) & high
            side = p[..., 0] * n[1] - p[..., 1] * n[0]
            for at in range(gw):
                if hole[at] and not hole[at - 1]:
                    run = next((r for r in range(gw) if not hole[(at + r) % gw]), gw)
                    on = (at + np.arange(run)) % gw
                    # and no wider than the hole: beside a wall that ends at a glass front there is only the open
                    wide = (past > 0.3) & high & ((side < t[on].min() - S["WALL_END"]) | (side > t[on].max() + S["WALL_END"]))
                    if np.ptp(t[on]) > S["ALCOVE_WIDE"] and (deep | wide)[:, on].sum() <= 0.1 * behind[on].sum():
                        room[on] = i + 1
        return room

    def deepen(self):
        """
        Beside a built-in wardrobe the wall is further back than its front: there the plan goes as far as one sees, up to the top. Under
        the top of a door, and in the middle of a wall unless it is wide, it doesn't.
        """
        gw, deep = self.gw, np.zeros(self.gw)
        level = np.sqrt(1 - self.d[..., 2] ** 2) / self.q
        z = self.d[..., 2] / self.q
        upright = np.array([n[2] == 0 for n, _ in self.planes] + [False])[self.flat]
        for i in range(gw):
            m = (z[:, i] > -0.3) & (z[:, i] < self.ceiling - 0.15)
            far = m & (level[:, i] > self.outline[i] + 0.3)
            if far.sum() < 3 or far.sum() < 0.9 * m.sum() or (far & upright[:, i]).sum() < 0.5 * far.sum():
                continue
            v = np.sort(level[far, i])
            if v[len(v) // 2] < self.outline[i] + S["ALCOVE"]:
                deep[i] = v[len(v) // 2]
        was = self.outline.copy()
        for s in range(gw):
            if deep[s] == 0 or deep[s - 1] != 0:
                continue
            run = 0
            while run < gw and deep[(s + run) % gw] > 0:
                run += 1
            cells = np.arange(s, s + run) % gw
            wide = was[cells].sum() * 2 * np.pi / gw  # of the hole itself, not of what is seen through it
            back = [(deep[c] / was[c] - 1) * self.planes[self.which[c]][1] if self.which[c] >= 0 else 0 for c in cells]
            if not S["NICHE"] <= np.sort(back)[run // 2] <= S["NICHE_MOST"]:  # straight into the wall
                continue
            ends = abs(deep[s] - was[s - 1]), abs(deep[cells[-1]] - was[(cells[-1] + 1) % gw])
            if wide > S["ALCOVE_WIDE"] or wide > S["NICHE_WIDE"] and min(ends) < 0.3:
                self.outline[cells] = deep[cells]

    def square(self):
        """
        Rooms have right angles: the plan becomes a line of walls along two directions, when most of it nearly is one already. Each
        direction gets the wall it fits best, and every change of wall costs something. A wall at another angle stays when it was found.
        """
        self.deepen()
        gw = self.gw
        a = (np.arange(gw) + 0.5) * 2 * np.pi / gw
        out = np.stack([np.sin(a), np.cos(a)], 1)
        near = np.arange(S["OFF_LEAST"], S["WALL_MOST"], S["OFF_STEP"])
        lines = [(np.array([math.sin(self.axis + k * np.pi / 2), math.cos(self.axis + k * np.pi / 2)]), f) for k in range(4) for f in near]
        lines += [(-self.planes[i][0][:2], self.planes[i][1]) for i in self.walls
                  if abs((math.atan2(-self.planes[i][0][0], -self.planes[i][0][1]) - self.axis + np.pi / 4) % (np.pi / 2) - np.pi / 4) > S["SQUARE"]]
        u, f = np.array([l[0] for l in lines]), np.array([l[1] for l in lines])
        k = u @ out.T
        reach = np.where(k > 0.05, f[:, None] / np.maximum(k, 0.05), 1e3)
        miss = np.minimum(np.abs(reach - self.outline) / (S["OFF_NEAR"] + S["OFF_FAR"] * self.outline), S["OFF_MOST"]) * 512 / gw
        # the cheapest way round, twice, so that its end fits its beginning
        cost, was = np.zeros(len(f)), []
        for c in range(2 * gw):
            best = int(cost.argmin())
            change = cost > cost[best] + S["OFF_TURN"]
            was.append(np.where(change, best, np.arange(len(f))))
            cost = np.where(change, cost[best] + S["OFF_TURN"], cost) + miss[:, c % gw]
            cost -= cost.min()
        at, on = int(cost.argmin()), np.zeros(gw, int)
        for c in range(2 * gw - 1, gw - 1, -1):
            on[c - gw] = at
            at = was[c][at]
        starts = [c for c in range(gw) if on[c] != on[c - 1]]
        self.corners, self.squared, self.found = None, False, self.outline
        if len(starts) < 3:
            return self.ring()
        runs = []
        for n, c in enumerate(starts):
            cells = np.arange(c, starts[(n + 1) % len(starts)] + (gw if n + 1 == len(starts) else 0)) % gw
            w = u[on[c]]
            d = np.sort((self.outline[cells, None] * out[cells]) @ w)
            runs.append([w, d[len(d) // 2] if on[c] < 4 * len(near) else f[on[c]], cells])
        merged = []
        for r_ in runs:  # the same wall after all
            if merged and merged[-1][0] @ r_[0] > 0.99 and abs(merged[-1][1] - r_[1]) < S["OFF_SAME"]:
                merged[-1] = self.together(merged[-1], r_)
            else:
                merged.append(r_)
        if len(merged) > 1 and merged[0][0] @ merged[-1][0] > 0.99 and abs(merged[0][1] - merged[-1][1]) < S["OFF_SAME"]:
            merged[0] = self.together(merged.pop(), merged[0])
        # a slit is no part of the room: its two neighbours meet there
        wide = [len(r_[2]) * 2 * np.pi / gw * np.median(self.outline[r_[2]]) for r_ in merged]
        merged = [r_ for r_, x in zip(merged, wide) if x >= S["OFF_SHORT"]]
        while True:
            if len(merged) < 3:
                return self.ring()
            xy, hid, ends = [], [], []
            for n, (w1, f1, cells) in enumerate(merged):
                w2, f2, after = merged[(n + 1) % len(merged)]
                ends.append(len(xy))
                way = out[cells[-1]] + out[after[0]]
                way /= np.linalg.norm(way)
                r1, r2 = f1 / max(way @ w1, 0.05), f2 / max(way @ w2, 0.05)
                det = w1[0] * w2[1] - w1[1] * w2[0]
                if abs(det) > 0.3:
                    p = np.array([f1 * w2[1] - f2 * w1[1], f2 * w1[0] - f1 * w2[0]]) / det
                    if abs(r1 - r2) < S["OFF_FITS"] or p @ way > math.cos(math.radians(S["OFF_CORNER"])) * np.linalg.norm(p):
                        xy.append(p); hid.append(False)
                        continue
                # the wall steps back there: at a right angle, and where the nearer part hides the corner it is drawn all the same
                one, two, w = way * r1, way * r2, w1 if r1 < r2 else w2
                corner = one + w * ((two - one) @ w) if r1 < r2 else two + w * ((one - two) @ w)
                turned = (corner[0] * way[1] - corner[1] * way[0]) * (1 if r1 < r2 else -1)
                if abs(det) <= 0.3 and turned > 0:  # that piece of wall is seen
                    xy += [one, corner] if r1 < r2 else [corner, two]
                    hid += [False, False]
                else:
                    xy += [one, corner, two]
                    hid += [False, True, False]
            # a piece whose end comes before its beginning is hidden by the ones next to it: without it they meet
            turn = [math.atan2(*p) for p in xy]
            back = [n for n in range(len(merged)) if (turn[ends[n]] - turn[ends[n] - 1] + math.pi) % (2 * math.pi) - math.pi < -0.01]
            if not back:
                break
            merged.pop(min(back, key=lambda n: len(merged[n][2])))
        xy, hid = np.array(xy), np.array(hid)
        line = cross(xy[~hid], out)
        fits = np.abs(line - self.outline) < S["OFF_FITS"]
        self.fits = (fits * self.outline).sum() / self.outline.sum()
        if self.fits < S["OFF_PART"] or not (line < 1e2).all():
            return self.ring()
        self.squared, self.corners, self.hid, self.outline = True, xy, hid, line
        self.ring()

    @staticmethod
    def together(a, b):
        la, lb = len(a[2]), len(b[2])
        return [a[0], (a[1] * la + b[1] * lb) / (la + lb), np.r_[a[2], b[2]]]

    def ring(self):
        """The corners of the walls, clockwise: one for each few degrees, and the true corners. Then what the camera goes by."""
        m = int(S["SIDES"])
        t = np.arange(m) * 2 * np.pi / m
        way = np.stack([np.sin(t), np.cos(t)], 1)
        self.hidden = np.zeros(m, bool)
        if self.corners is None:
            line = (self.outline.reshape(m, -1)[:, 0] + np.roll(self.outline, 1).reshape(m, -1)[:, 0]) / 2
            self.line = way * line[:, None]
        else:
            free = self.corners[~self.hid]
            line = way * cross(free, way)[:, None]
            pts, hidden = [], []
            turn = np.arctan2(self.corners[:, 0], self.corners[:, 1]) % (2 * np.pi)
            for k in range(len(turn)):  # each corner, and what lies between it and the next one
                o = (k + 1) % len(turn)
                pts.append(self.corners[k]); hidden.append(self.hid[k])
                if self.hid[k] or self.hid[o]:
                    continue
                wide = (turn[o] - turn[k]) % (2 * np.pi)
                if wide > np.pi:
                    continue
                first = int(turn[k] / (2 * np.pi) * m) + 1
                for i in range(first, first + m):
                    past = (i * 2 * np.pi / m - turn[k]) % (2 * np.pi)
                    if past > wide - 0.01:
                        break
                    if past > 0.01:
                        pts.append(line[i % m]); hidden.append(False)
            self.line, self.hidden = np.array(pts), np.array(hidden)
        c, s = math.cos(self.axis), math.sin(self.axis)
        u, v = self.line[:, 0] * c - self.line[:, 1] * s, self.line[:, 0] * s + self.line[:, 1] * c
        m = [(min(x) + max(x)) / 2 for x in (u, v)]
        self.middle = np.array([m[0] * c + m[1] * s, -m[0] * s + m[1] * c])
        self.round = np.hypot(np.ptp(u), np.ptp(v)) / 2
        self.lo[:2], self.hi[:2] = self.line.min(0), self.line.max(0)

    def shell_at(self, d, outline):
        """1 / metres to the walls, the floor and the ceiling. Nothing is behind them."""
        level, z = np.sqrt(1 - d[..., 2] ** 2), d[..., 2]
        return np.maximum(level / outline, np.where(z < 0, z / self.ground, z / self.ceiling))

    def sort_out(self):
        """What is a wall, the floor or the ceiling, and what stands or lies in the room. Only that gets a surface of its own."""
        d, q, gh, gw = self.d, self.q, self.gh, self.gw
        self.shell = self.shell_at(d, self.outline)
        level, r, z = np.sqrt(1 - d[..., 2] ** 2), 1 / q, d[..., 2] / q
        gap = np.minimum(self.outline, self.found) - level * r  # what lay on the wall before it was made straight still does
        near = S["ON_WALL"] + S["ON_WALL_FAR"] * self.outline
        flat_wall = np.zeros(len(self.planes) + 1, bool)
        flat_wall[self.walls] = True
        wall = (gap < near) | (flat_wall[self.flat] & (gap < S["ON_PLANE"]))
        low = z < self.ground + S["ON_FLOOR"] + S["ON_FLOOR_FAR"] * r
        top = z > self.ceiling - S["ON_FLOOR"] - S["ON_FLOOR_FAR"] * r
        self.hung = np.zeros(q.shape, bool)
        for i in range(gw):  # clothes on hooks, a bag, a shelf: the wall itself is right below it
            last = -99
            for j in range(gh - 1, -1, -1):
                if wall[j, i]:
                    last = j
                elif last > 0 and last - j <= 4 and gap[j, i] < S["HANG"] and z[j, i] > S["HANG_LOW"] and not top[j, i]:
                    self.hung[j, i], last = True, j
        thing = ~(wall | low | top | self.hung)
        # single cells don't count, and what is small hangs in the air: it is laid onto the wall
        count = sum(cell(thing.astype(int), y, x) for y in (-1, 0, 1) for x in (-1, 0, 1))
        # where no picture is the distance is only a guess from the sides: nothing is said to stand there
        self.shown = self.fine()[..., 3] > 0.5
        thing = (count >= 5) & self.shown
        one = np.arange(q.size).reshape(q.shape)
        x, y = thing & cell(thing, 0, 1), thing & cell(thing, 1, 0)
        size, mark = joined(np.r_[one[x], one[:-1][y[:-1]]], np.r_[cell(one, 0, 1)[x], one[1:][y[:-1]]], q.size)
        self.thing = thing & (size[mark].reshape(q.shape) >= S["ISLAND"])
        self.q = np.where(self.thing, np.maximum(q, self.shell), self.shell)
        self.wall = self.outline

    def layers(self):
        """
        The surfaces of things, one in front and one behind it where two meet. At its edge each goes on for two cells, so that the
        edge itself can be drawn finer than the cells: the shader ends it where [truth] says something else is seen.
        """
        gh, gw = self.gh, self.gw
        l = np.where(self.thing, np.log(self.q), np.nan)
        q = l.copy()
        for step in (1, 2, 4, 1):  # calm, but not over an edge
            s, n = np.nan_to_num(q), self.thing.astype(float)
            for y in (-1, 0, 1):
                for x in (-1, 0, 1):
                    if x or y:
                        o = cell(q, y * step, x * step)
                        c = np.nan_to_num(np.maximum(0, 1 - ((o - q) / S["CALM"]) ** 2) ** 2)
                        s, n = s + np.nan_to_num(o) * c, n + c
            q = np.where(self.thing, s / np.maximum(n, 1e-9), np.nan)
        k = int(S["PAST"])
        around_ = np.stack([cell(q, y, x) for y in range(-k, k + 1) for x in range(-k, k + 1)], -1)
        far = np.array([y * y + x * x for y in range(-k, k + 1) for x in range(-k, k + 1)], float)
        v = np.sort(np.where(np.isnan(around_), -99, around_), -1)[..., ::-1]  # the nearest first
        n = (v > -90).sum(-1)
        step = np.where(v[..., 1:] > -90, v[..., :-1] - v[..., 1:], 0)
        cut = np.where(step.max(-1) > S["APART"], step.argmax(-1) + 1, n)
        w = 1 / (0.3 + far) ** 2
        near_, far_ = np.full(q.shape, np.nan), np.full(q.shape, np.nan)
        level = np.where(np.isnan(around_), -99, around_)
        edge = np.take_along_axis(v, np.minimum(np.maximum(cut - 1, 0), v.shape[-1] - 1)[..., None], -1)
        mine = (level >= edge) & (level > -90)
        other = (level < edge) & (level > -90)
        for m, into in ((mine, near_), (other, far_)):
            t = (m * w).sum(-1)
            into[...] = np.where(m.any(-1), (np.where(m, level, 0) * w).sum(-1) / np.maximum(t, 1e-9), np.nan)
        # where it was seen itself, it is what was seen
        own_near = self.thing & (np.isnan(far_) | (np.abs(q - near_) < np.abs(q - far_)))
        near_ = np.where(own_near, q, near_)
        far_ = np.where(self.thing & ~own_near, q, far_)
        self.front, self.back_ = near_, np.where(np.isnan(far_), near_, far_)
        self.double = ~np.isnan(far_)

        def quads(x, need):
            c = np.stack([x[:-1], cell(x, 0, 1)[:-1], cell(x, 1, 1)[:-1], x[1:]], -1)
            ok = ~np.isnan(c).any(-1)
            c = np.nan_to_num(c)
            return ok & (np.ptp(c, -1) < S["APART"]) & need
        d = self.double
        some = d[:-1] | cell(d, 0, 1)[:-1] | cell(d, 1, 1)[:-1] | d[1:]
        self.quads = quads(self.front, True), quads(self.back_, some)

    def truth(self, full):
        """For each place of the map: how far what one sees there is, on one of the surfaces that are drawn."""
        h, w = full.shape
        d = ways(w, h, False, self.top, self.high)
        col = ((np.arange(w) + 0.5) * self.gw / w).astype(int)
        a = (np.arange(w) + 0.5) * 2 * np.pi / w
        out = np.stack([np.sin(a), np.cos(a)], 1)
        x = (np.arange(w) + 0.5) * self.gw / w - 0.5
        i, f = np.floor(x).astype(int), x % 1
        line = cross(self.corners[~self.hid], out) if self.corners is not None else self.outline[i % self.gw] * (1 - f) + self.outline[(i + 1) % self.gw] * f
        shell = np.log(self.shell_at(d, line))
        seen = np.log(full * self.scale[col])
        y = np.clip((np.arange(h) + 0.5) * (self.gh - 1) / h, 0, self.gh - 1.001)
        j, g = y.astype(int), (y % 1)[:, None]
        most = [np.abs(shell - seen) - S["SHELL_FIRST"]]
        could = [shell]
        i0, i1 = i % self.gw, (i + 1) % self.gw
        for x, ok in zip((self.front, self.back_), self.quads):
            x = np.nan_to_num(x)
            v = (x[j][:, i0] * (1 - f) + x[j][:, i1] * f) * (1 - g) + (x[j + 1][:, i0] * (1 - f) + x[j + 1][:, i1] * f) * g
            could.append(v)
            most.append(np.where(ok[j][:, i0] & (v > shell), np.abs(v - seen), 9))
        which, could, most = np.argmin(most, 0), np.array(could), np.array(most)
        # what most of its neighbours are: no single dots
        votes = np.array([sum(cell((which == k).astype(int), y, x) for y in (-1, 0, 1) for x in (-1, 0, 1)) for k in range(3)])
        which = np.where(most < 9, votes, -1).argmax(0)
        seen = np.take_along_axis(could, which[None], 0)[0]
        self.map = -seen  # ln(metres)
        self.up = seen > shell + S["SHELL_FIRST"]

    def blocks(self):
        """
        Things from above. Only the side that faces the eye was seen, so each stands there as a block on the floor: as high as what
        was seen of it, closed where one thing hides a piece of another, with the picture where it fits and a plain tone elsewhere.
        Where no picture looked there is none.
        """
        step, h, w = S["BLOCK"], *self.map.shape
        c, s = math.cos(self.axis), math.sin(self.axis)
        d = ways(w, h, False, self.top, self.high)
        p = d * np.exp(self.map)[..., None]
        u, v = p[..., 0] * c - p[..., 1] * s, p[..., 0] * s + p[..., 1] * c
        lu, lv = self.line[:, 0] * c - self.line[:, 1] * s, self.line[:, 0] * s + self.line[:, 1] * c
        u0, v0 = lu.min(), lv.min()
        W, H = int((lu.max() - u0) / step) + 1, int((lv.max() - v0) / step) + 1
        self.grid = u0, v0, W, H
        z = p[..., 2] - self.ground
        i, j = np.clip(((u - u0) / step).astype(int), 0, W - 1), np.clip(((v - v0) / step).astype(int), 0, H - 1)
        side = (np.arange(w) + 0.5) * self.gw / w
        side, thing = side.astype(int), self.up
        jj = np.minimum((np.arange(h) + 0.5) * (self.gh - 1) / h + 0.5, self.gh - 1).astype(int)
        shown = self.shown[jj][:, side]
        up = thing & (z > S["BLOCK_LOW"]) & shown
        cy, cx = (np.arange(H) + 0.5) * step + v0, (np.arange(W) + 0.5) * step + u0
        cu, cv = np.meshgrid(cx, cy)
        x, y = cu * c + cv * s, -cu * s + cv * c
        col = (np.arctan2(x, y) / (2 * np.pi) % 1 * self.gw).astype(int) % self.gw
        inside = np.hypot(x, y) < self.outline[col]
        high, low = np.zeros((H, W)), np.zeros((H, W), bool)
        np.maximum.at(high, (j[up], i[up]), z[up])
        flat = ~thing & (z < 0.03) & shown
        low[j[flat], i[flat]] = True
        on = high > 0
        # closed over what is hidden; the walls count as full, so what stands at a wall reaches it
        k = int(S["BLOCK_CLOSE"])
        full = on | ~inside
        for a in range(k):
            full = near4(full, False) if a % 2 else near8(full, False)
        for a in range(k):
            full = near4(full, True) if a % 2 else near8(full, True)
        on = (full & inside & ~(low & ~on)) | (on & inside)
        one = np.arange(W * H).reshape(H, W)
        a, b = on[:, :-1] & on[:, 1:], on[:-1] & on[1:]
        size, mark = joined(np.r_[one[:, :-1][a], one[:-1][b]], np.r_[one[:, 1:][a], one[1:][b]], W * H)
        on &= size[mark].reshape(H, W) >= S["BLOCK_LEAST"]
        # heights: known ones calm, the others from round them
        known = on & (high > 0)
        for _ in range(2):
            q = np.sort([np.where(shift(known, y, x), shift(high, y, x), np.nan) for y in (-1, 0, 1) for x in (-1, 0, 1)], 0)
            n = (~np.isnan(q)).sum(0)
            high = np.where(known, np.take_along_axis(q, np.maximum(n - 1, 0)[None] // 2, 0)[0], 0)
        high = fill_flat(high) if known.any() else high
        # no pits: one can't look into what stands there
        pit, off = np.where(on, high, 0), int(S["BLOCK_PIT"])
        for pick, none in ((np.maximum, 0), (np.minimum, 9)):
            for a in range(off):
                q = pit
                for y, x in ((0, 1), (0, -1), (1, 0), (-1, 0)) + (((1, 1), (1, -1), (-1, 1), (-1, -1)) if a % 2 == 0 else ()):
                    pit = pick(pit, shift(q, y, x, none))
        high = np.where(on & ~known, np.maximum(high, pit), high)
        for _ in range(int(S["BLOCK_CALM"])):
            t, n = high.copy(), np.ones((H, W))
            for y, x in ((0, 1), (0, -1), (1, 0), (-1, 0)):
                o = shift(high, y, x)
                c_ = shift(on, y, x) * np.maximum(0, 1 - ((o - high) / S["BLOCK_STEP"]) ** 2)
                t, n = t + o * c_, n + c_
            high = t / n
        self.on, self.block = on, np.where(on, np.minimum(high, self.cut - self.ground - 0.05), 0)
        # its tone: that of what was seen there
        t, n = np.zeros((H, W, 3)), np.zeros((H, W))
        jj, ii = jj[:, None] + 0 * j, side[None] + 0 * i
        np.add.at(t, (j[up], i[up]), self.tone[jj[up], ii[up]])
        np.add.at(n, (j[up], i[up]), 1)
        t = plain_of(t, n, self.tone[self.thing].mean(0) if self.thing.any() else np.full(3, 0.4), False)
        for _ in range(6):
            t = soften(t)
        self.block_tone = t

    def fine(self):
        """The picture at each cell, RGB and whether it is seen there."""
        img, seen = self.img if self.img is not None else np.full((64, 128, 3), 0.5), self.seen if self.seen is not None else np.ones((64, 128), bool)
        if self.seen is None:
            seen = np.ones(img.shape[:2], bool)
        return cv_rows(img, seen, self.gw, self.gh)

    def colour(self):
        """What is drawn where no picture is: the tone of the wall or the floor next to it, without any detail."""
        gw, gh, p = self.gw, self.gh, self.at()
        fine, known = self.fine(), self.shown
        # the floor, from above
        N, (lo_, hi_) = int(S["PLAN"]), (np.minimum(self.lo[:2], self.middle - self.round) - 0.1, np.maximum(self.hi[:2], self.middle + self.round) + 0.1)
        self.box = lo_, hi_ - lo_
        at = np.clip(((p[..., :2] - lo_) / (hi_ - lo_) * N).astype(int), 0, N - 1)
        z = p[..., 2] - self.ground
        total, n, things = np.zeros((N, N, 3)), np.zeros((N, N)), np.zeros((N, N))
        light = fine[..., :3].mean(-1)
        flat_ = ~self.thing & (z < 0.02) & known
        floor_light = np.median(light[flat_]) if flat_.any() else 0
        ok = flat_ & (light > S["DARK"] * floor_light) & (np.linalg.norm(p[..., :2], axis=-1) < self.outline * 0.95)
        away = int(S["FLOOR_AWAY"])
        for y in range(-away, away + 1):
            for x in range(-away, away + 1):
                ok &= ~cell(self.thing, y, x)
        np.add.at(total, (at[ok][:, 1], at[ok][:, 0]), fine[ok][:, :3])
        np.add.at(n, (at[ok][:, 1], at[ok][:, 0]), 1)
        # a map can put the real floor a little too high, and then nearly nothing is at its height: what is flat and low counts as well
        low_ = (n > 0).sum() * self.box[1][0] * self.box[1][1] / n.size < S["FLOOR_AREA"]
        if low_:
            raised = known & (self.n[..., 2] > S["FLOOR_FLAT"]) & (z >= 0.02) & (z < S["FLOOR_RAISED"])
            np.add.at(total, (at[raised][:, 1], at[raised][:, 0]), fine[raised][:, :3])
            np.add.at(n, (at[raised][:, 1], at[raised][:, 0]), 1)
        up = self.thing & (z > 0.15) & (z < 1.3)
        things[at[up][:, 1], at[up][:, 0]] = 1
        usual = lambda m: np.median(fine[m][:, :3], 0) if m.sum() > 12 else (np.median(fine[known][:, :3], 0) if known.any() else np.full(3, 0.4))
        low = self.floor_tone(total, n, usual(np.zeros_like(ok)), low_)
        for _ in range(3):
            low = soften(low)
        for _ in range(2):
            things = soften(things)
        self.low, self.things = low, things
        # the walls: by direction and height
        W, R = int(S["SIDES"]), int(S["WALL_ROWS"])
        row = np.clip((z / (self.ceiling - self.ground) * R).astype(int), 0, R - 1)
        level = np.sqrt(1 - self.d[..., 2] ** 2)
        ok = ~self.thing & ~self.hung & (z > 0.12) & (p[..., 2] < self.ceiling - 0.05) & known & (level / self.q > self.outline * 0.98)
        # what is much darker than the walls hangs there, or is a window at night: its tone doesn't go on beyond it
        wall_light = np.median(light[ok]) if ok.any() else 0
        ok &= light > S["DARK"] * wall_light
        every = usual(ok)
        total, n = np.zeros((R, W, 3)), np.zeros((R, W))
        side = np.tile(np.arange(gw) * W // gw, (gh, 1))
        np.add.at(total, (row[ok], side[ok]), fine[ok][:, :3])
        np.add.at(n, (row[ok], side[ok]), 1)
        self.wall_tone = plain_of(total, n, every, True)
        # high above everything that was seen it becomes the tone of all walls: a curtain doesn't go on for ever
        top = np.where(n.any(0), R - 1 - (n[::-1] > 0).argmax(0), 0)
        rise = np.clip((np.arange(R)[:, None] - top) / (S["WALL_PLAIN"] / (self.ceiling - self.ground) * R), 0, 1)[..., None]
        self.wall_tone = self.wall_tone * (1 - rise) + every * rise
        for _ in range(int(S["WALL_SOFT"])):
            t = self.wall_tone
            t = (np.concatenate([t[:1], t[:-1]]) + 2 * t + np.concatenate([t[1:], t[-1:]])) / 4
            self.wall_tone = (np.roll(t, 1, 1) + 2 * t + np.roll(t, -1, 1)) / 4
        # the wall and the floor next to a thing go on behind it: for the narrow strip one sees when the eye leans
        ok = known & ~self.hung & (light > S["DARK"] * np.where(z < 0.02, floor_light, wall_light))
        for y in range(-2, 3):
            for x in range(-2, 3):
                ok &= ~cell(self.thing, y, x)
        self.beside = plain_of(fine[..., :3] * ok[..., None], ok.astype(float), every, True)
        t = self.beside
        for _ in range(4):
            t = soften(t)
        self.beside = np.where(ok[..., None], self.beside, t)
        # things: their own colour, softened, for where the picture ends
        t = fine[..., :3] * known[..., None]
        w = known.astype(float)[..., None]
        for _ in range(4):
            t, w = soften(t), soften(w)
        self.tone = t / np.maximum(w, 1e-3) * np.minimum(1, w * 1e3)
        lift = np.clip(z / 0.7, 0, 1)
        self.shade = S["LOW_LIGHT"] + (1 - S["LOW_LIGHT"]) * lift * (2 - lift)
        self.part = np.where(self.thing, 0.85, 1.0)

    def floor_tone(self, total, n, every, raised=False):
        """
        A floor has one colour and shows it in many places: so that colour counts that most places of the plan agree on, a calm one rather
        than a loud one, and what differs from it is something that lies there. The less floor was seen, and the less it agrees, the more
        it becomes the middle tone of the whole picture, darker and with little colour. `every` is that middle tone.
        `raised`: flat places above the floor were counted too; the top of a bed is one, so red, violet or blue is not believed there.
        """
        def calm(c):
            g = c @ np.array([0.3, 0.6, 0.1])
            return (g + (c - g) * S["FLOOR_CALM"])
        flat, i = n.ravel(), np.nonzero(n.ravel())[0]
        other = calm(every) * S["DARK"]
        self.sure = 0.0
        if len(i) == 0:
            return np.tile(other, n.shape + (1,))
        c = total.reshape(-1, 3)[i] / flat[i, None]
        light = c.mean(1)
        hue = np.stack([c[:, 0] - c[:, 1], c[:, 1] - c[:, 2]], 1) / np.maximum(light, 0.02)[:, None]
        off = ((hue[:, None] - hue[None]) ** 2).sum(-1) / S["FLOOR_SAME"] ** 2
        votes = np.maximum(0, 1 - off).sum(1) * (1 - S["FLOOR_MILD"] * np.ptp(c, 1) / np.maximum(c.max(1), 0.02))
        mine = off[votes.argmax()] < 1
        one, usual = np.median(c[mine], 0), np.median(light[mine])
        area = mine.sum() * self.box[1][0] * self.box[1][1] / n.size
        self.sure = min(1, area / S["FLOOR_AREA"]) * clamp((mine.mean() - S["FLOOR_LEAST"]) / (S["FLOOR_MOST"] - S["FLOOR_LEAST"]), 0, 1)
        if raised:
            self.sure *= clamp(2 - ((one[0] + one[2]) / 2 - one[1]) / max(one.max(), 0.02) / S["FLOOR_CLOTH"], 0, 1)
        use = mine & (light > S["DARK"] * usual) & (light < usual / S["DARK"])
        kept, sums = np.zeros(n.size), np.zeros((n.size, 3))
        kept[i[use]], sums[i[use]] = 1, c[use]
        low = (plain_of(sums.reshape(*n.shape, 3), kept.reshape(n.shape), one, False) + one) / 2
        return low * self.sure + other * (1 - self.sure)

    def over(self, xy):
        """Colour of the floor and how close things are, at a place."""
        N = len(self.low)
        u = np.clip((np.asarray(xy) - self.box[0]) / self.box[1] * N - 0.5, 0, N - 1.001)
        b, f = u.astype(int), u % 1
        x, y, fx, fy = b[..., 0], b[..., 1], f[..., :1], f[..., 1:]
        z = np.concatenate([self.low, self.things[..., None]], -1)
        return (z[y, x] * (1 - fx) + z[y, x + 1] * fx) * (1 - fy) + (z[y + 1, x] * (1 - fx) + z[y + 1, x + 1] * fx) * fy

    def clearance(self):
        n = int(S["LEANS"])
        b = np.arange(self.gw) * n // self.gw
        closest = np.array([(1 / self.q[:, b == k]).min() for k in range(n)])
        near = np.min([np.roll(closest, k) for k in range(-7, 8)], 0)
        self.leans = np.mean([np.roll(np.minimum(S["LEAN"], S["LEAN_PART"] * near), k) for k in range(-4, 5)], 0)

    def lean(self, yaw, tilt):
        n = len(self.leans)
        x = (yaw / 360) % 1 * n - 0.5
        i = math.floor(x)
        s = (x - i) ** 2 * (3 - 2 * (x - i))
        return unit(yaw, tilt) * (self.leans[i % n] * (1 - s) + self.leans[(i + 1) % n] * s)

    def far(self, rel, el):
        row, col = (self.top - el) / self.high * (self.gh - 1), (rel / 360) % 1 * self.gw - 0.5
        i = math.floor(col)
        f = col - i
        if row < 0 or row > self.gh - 1:
            s = math.sin(math.radians(el))
            side = self.wall[(i if f < 0.5 else i + 1) % self.gw] / max(math.cos(math.radians(el)), 1e-3)
            return min(side, self.ground / min(s, -1e-6) if s < 0 else self.ceiling / max(s, 1e-6))
        j = min(int(row), self.gh - 2)
        g, a, b = row - j, i % self.gw, (i + 1) % self.gw
        if self.jump[0][j, a] or self.jump[0][j + 1, a] or self.jump[1][j, a] or self.jump[1][j, b]:
            return 1 / self.q[j if g < 0.5 else j + 1, a if f < 0.5 else b]
        q = self.q
        return 1 / ((q[j, a] * (1 - f) + q[j, b] * f) * (1 - g) + (q[j + 1, a] * (1 - f) + q[j + 1, b] * f) * g)

    def place(self, rel, el):
        j, i = round((self.top - el) / self.high * (self.gh - 1)), int((rel / 360) % 1 * self.gw)
        if not 0 <= (self.top - el) / self.high * (self.gh - 1) <= self.gh - 1:
            return unit(rel, el) * self.far(rel, el)
        return unit(rel, el) / np.sort([self.q[clamp(j + y, 0, self.gh - 1), (i + x) % self.gw] for y in range(-2, 3) for x in range(-2, 3)])[12]

    def behind(self, p):
        level = math.hypot(p[0], p[1])
        return math.hypot(level, p[2]) - self.far(math.degrees(math.atan2(p[0], p[1])), math.degrees(math.atan2(p[2], level)))

    def hit(self, start, way):
        t = 0.0
        gap = self.behind(start)
        for _ in range(int(S["HIT_STEPS"])):
            was = t
            t += max(0.03, -0.5 * gap)
            gap = self.behind(start + way * t)
            if gap >= 0:
                a, b = was, t
                for _ in range(12):
                    m = (a + b) / 2
                    a, b = (a, m) if self.behind(start + way * m) >= 0 else (m, b)
                return start + way * b
        return None

    def frame(self, yaw, pitch, d):
        """What the plan of the room covers, seen from above at a distance: left, right, down and up, for a focal length of 1."""
        a, b = math.radians(yaw), math.radians(pitch)
        t = (np.arange(self.gw)[::4] + 0.5) * 2 * np.pi / self.gw
        x, y = np.sin(t) * self.outline[::4] - self.middle[0], np.cos(t) * self.outline[::4] - self.middle[1]
        right, ahead = x * math.cos(a) - y * math.sin(a), x * math.sin(a) + y * math.cos(a)
        aim = self.ground + S["AIM"] * (self.cut - self.ground)
        out = []
        for z in (self.ground - aim, self.cut - aim):
            far = np.maximum(0.1, d + ahead * math.cos(b) - z * math.sin(b))
            out.append((right / far, (ahead * math.sin(b) + z * math.cos(b)) / far))
        u, v = (np.concatenate([o[k] for o in out]) for k in (0, 1))
        return u.min(), u.max(), v.min(), v.max()

    def fit(self, yaw, pitch):
        """How far the camera stands back so that the room fills the width as it opens, and hardly more when it is turned."""
        lo, hi = 0.05 * self.round, 1.2 * self.round
        for _ in range(16):
            m = (lo + hi) / 2
            wide = [2 * max(-b[0], b[1]) * 880 / 393 for b in (self.frame(yaw + k * 15, pitch, 15.2 * m * S["CLOSE"]) for k in range(12))]
            if wide[0] > S["FILL"] or max(wide) > S["FILL_TURNED"]:
                lo = m
            else:
                hi = m
        return hi

    def cell_at(self, p):
        j = clamp(round((self.top - math.degrees(math.atan2(p[2], math.hypot(p[0], p[1])))) / self.high * (self.gh - 1)), 0, self.gh - 1)
        return j, int((math.degrees(math.atan2(p[0], p[1])) / 360) % 1 * self.gw) % self.gw

    def solid(self, p):
        """Is it drawn from behind as well?"""
        return self.part[self.cell_at(p)] < 0.92

    def turned_away(self, mark, start):
        """The wall at `mark` looks away from `start`, so from above it is left out."""
        k = self.cell_at(mark)
        return self.part[k] > 0.92 and self.n[k] @ (start - mark) < 0

    def under_cut(self, mark):
        """The place at the cut straight below a mark that is higher, on the ceiling or at the top of a wall. Any other mark stays."""
        return mark if mark[2] <= self.cut else np.array([mark[0], mark[1], self.cut])

    def cut_away(self, place, start):
        """turned_away for a place at the cut: on a wall that is left out, or in_the_air."""
        k = self.cell_at(place)
        gap = self.outline[k[1]] - np.hypot(*place[:2])
        if in_the_air(place, start, gap):
            return True
        wall = self.part[k] > 0.92 and np.hypot(*self.n[k][:2]) > S["UPRIGHT"] and gap < S["NEAR_WALL"]
        return wall and self.n[k][:2] @ (start - place)[:2] < 0

    def covered(self, mark, start):
        """Do the blocks, as things are drawn from above, stand between the mark and `start`? A mark on a thing begins a little inside its own."""
        way = start - mark
        long, step = np.linalg.norm(way), S["COVER_STEP"]
        t = np.arange(step / 2, min(long, S["COVER_FAR"]), step)
        x, y, z = (mark + way / long * t[:, None]).T
        c, s = math.cos(self.axis), math.sin(self.axis)
        i, j = (np.floor((q - o) / S["BLOCK"]).astype(int) for q, o in ((x * c - y * s, self.grid[0]), (x * s + y * c, self.grid[1])))
        ok = (i >= 0) & (j >= 0) & (i < self.on.shape[1]) & (j < self.on.shape[0])
        i, j, z = i[ok], j[ok], z[ok]
        return (self.on[j, i] & (z - self.ground < self.block[j, i])).sum() * step > S["COVER_MOST"] + 1e-9

    def hides(self, mark, start, top=1e3):
        way = start - mark
        long = np.linalg.norm(way)
        if long < 0.2:
            return False
        step, was, deep, t = S["HIDE_STEP"] / long, -1.0, 0.0, 0.12 / long
        while t < 1:
            p = mark + way * t
            if abs(p[0]) > self.hi[0] - self.lo[0] + 2 or abs(p[1]) > self.hi[1] - self.lo[1] + 2:
                return False
            if p[2] > top:  # cut away: nothing is drawn there
                was, deep, t = -1.0, 0.0, t + step
                continue
            gap = self.behind(p)
            if gap > 0:
                if was <= 0 and was > -4 * S["HIDE_STEP"] and gap < 4 * S["HIDE_STEP"] and self.solid(p):
                    return True
                deep = max(deep, gap)
            else:
                if deep > S["HIDE_LEAST"] and was < 4 * S["HIDE_STEP"] and -gap < 4 * S["HIDE_STEP"]:
                    return True
                deep = 0.0
            was = gap
            t += step
        return False

    # ---- triangles

    def weave(self):
        """The room itself, closed and flat, and in it the surfaces of the things."""
        gw = self.gw
        P, N, K, X, tri, n = [], [], [], [], [], 0

        def put(p, normal, kind, tone):
            nonlocal n
            P.append(p); N.append(np.broadcast_to(normal, p.shape)); K.append(np.full(len(p), kind)); X.append(tone)
            n += len(p)
            return n - len(p)
        line, m = self.line, len(self.line)
        lo_, hi_, R = self.ground, self.ceiling, int(S["WALL_ROWS"])
        s, o = np.arange(m), (np.arange(m) + 1) % m
        flat = np.tile([0, 0, 1.0], (m, 1))
        turn = np.arctan2(line[:, 0], line[:, 1]) / (2 * np.pi) % 1
        ring = lambda xy, z: np.c_[xy, np.full(len(xy), z)]

        def strip(rows, s=s, o=o):
            for e, f in zip(rows[:-1], rows[1:]):
                tri.extend([np.stack([e + s, f + s, f + o], 1), np.stack([e + s, f + o, e + o], 1)])

        def fan(rows):  # from the middle outwards, and the corners that the eye doesn't see
            free = s[~self.hidden]
            strip(rows, free, np.roll(free, -1))
            h = s[self.hidden]
            tri.append(rows[-1] + np.stack([(h - 1) % m, h, (h + 1) % m], 1))
        # the floor: with the picture where it is seen, else its tone
        rows = []
        for f in (0, 0.15, 0.3, 0.45, 0.6, 0.75, 0.88, 1):
            g = self.over(line * f)
            rows.append(put(ring(line * f, lo_), flat, 0.45, np.c_[quiet(g[:, :3]), 1 - S["CONTACT"] * g[:, 3]]))
        fan(rows)
        # the walls: each piece has its own two ends, so that corners are sharp
        a, b = line, line[o]
        v = np.stack([(b - a)[:, 1], -(b - a)[:, 0]], 1)
        v = v / np.maximum(np.linalg.norm(v, axis=1, keepdims=True), 1e-9)
        inward = np.repeat(np.c_[v, np.zeros(m)], 2, 0)
        ends = np.stack([a, b], 1).reshape(-1, 2)
        t = np.stack([turn, turn[o]], 1).ravel()
        rows = []
        for k in range(R + 1):
            f = k / R
            light = S["LOW_LIGHT"] + (1 - S["LOW_LIGHT"]) * min(1, f * 3)
            rows.append(put(ring(ends, lo_ + (hi_ - lo_) * f), inward, 0.35, np.c_[self.wall_at(t, f), np.full(2 * m, light)]))
        two = 2 * s
        for e, f in zip(rows[:-1], rows[1:]):
            tri.extend([np.stack([e + two, f + two, f + two + 1], 1), np.stack([e + two, f + two + 1, e + two + 1], 1)])
        # the ceiling, only from inside
        top = self.wall_at(turn, 1.0) * S["TOP_LIGHT"]
        fan([put(ring(line * f, hi_), -flat, 0.25, np.c_[top * u + top.mean(0) * (1 - u), np.ones(m)]) for f, u in ((0, 0), (0.6, 0.35), (1, 1))])
        # the cut edge of the walls and the plate it all stands on, only from above
        corner = self.outer(S["WALL_THICK"])
        cap = np.tile([S["CAP"], S["CAP"] * 1.02, S["CAP"], 1], (2 * m, 1))
        e = put(ring(ends, self.cut), inward, 0.15, cap)
        f = put(ring(np.stack([corner, corner[o]], 1).reshape(-1, 2), self.cut), inward, 0.15, cap)
        tri.extend([np.stack([e + two, f + two, f + two + 1], 1), np.stack([e + two, f + two + 1, e + two + 1], 1)])
        plate = np.tile([S["PLATE"], S["PLATE"] * 1.08, S["PLATE"] * 1.04, 1], (m, 1))
        strip([put(ring(line, lo_), flat, 0.05, plate * (1.5, 1.5, 1.5, 1)), put(ring(corner, lo_), flat, 0.05, plate * (1.5, 1.5, 1.5, 1))])
        away = np.c_[line - corner, np.zeros(m)]
        away = -away / np.maximum(np.linalg.norm(away, axis=1, keepdims=True), 1e-9)
        strip([put(ring(corner, lo_), away, 0.05, plate), put(ring(corner, lo_ - S["PLATE_THICK"]), away, 0.05, plate)])
        # things from above
        lo2 = np.array(self.grid[:2])
        cs, sn, step = math.cos(self.axis), math.sin(self.axis), S["BLOCK"]
        for corners_, normals_, tones_ in self.block_faces():
            q = corners_[:, :2] * step + lo2
            pts = np.c_[q[:, 0] * cs + q[:, 1] * sn, -q[:, 0] * sn + q[:, 1] * cs, corners_[:, 2] + lo_]
            nn = np.c_[normals_[:, 0] * cs + normals_[:, 1] * sn, -normals_[:, 0] * sn + normals_[:, 1] * cs, normals_[:, 2]]
            at = put(pts, nn, 0.6, tones_)
            f = at + 4 * np.arange(len(pts) // 4)[:, None]
            tri.extend([f + [0, 1, 2], f + [0, 2, 3]])
        # things from inside
        index = np.arange(self.q.size).reshape(self.q.shape)
        tone = np.c_[self.tone.reshape(-1, 3), self.shade.ravel()]
        for x, ok in zip((self.front, self.back_), self.quads):
            c = np.stack([index[:-1], cell(index, 0, 1)[:-1], cell(index, 1, 1)[:-1], index[1:]], -1)[ok]
            if len(c) == 0:
                continue
            use, where = np.unique(c, return_inverse=True)
            where = where.reshape(c.shape)
            p = self.d / np.exp(np.nan_to_num(x))[..., None]
            q = np.exp(np.nan_to_num(x)).ravel()[c]
            first = (np.abs(q[:, 0] - q[:, 2]) < np.abs(q[:, 1] - q[:, 3]))[:, None]
            nor = np.cross(p.reshape(-1, 3)[c[:, 1]] - p.reshape(-1, 3)[c[:, 3]], p.reshape(-1, 3)[c[:, 0]] - p.reshape(-1, 3)[c[:, 2]])
            sums = np.zeros((len(use), 3))
            for k in range(4):
                np.add.at(sums, where[:, k], nor)
            sums /= np.maximum(np.linalg.norm(sums, axis=1, keepdims=True), 1e-12)
            pts = p.reshape(-1, 3)[use]
            sums *= -np.sign((sums * pts).sum(1, keepdims=True))
            at = put(pts, sums, 0.85, tone[use])
            w = where + at
            tri.extend([np.where(first, w[:, [0, 3, 2]], w[:, [0, 3, 1]]), np.where(first, w[:, [0, 2, 1]], w[:, [1, 3, 2]])])
        self.points, self.normal, self.kind, self.tri, self.extra = map(np.concatenate, (P, N, K, tri, X))

    def block_faces(self):
        """The tops and the sides of the blocks, four corners each: place in cells and metres above the floor."""
        on, high = np.pad(self.on, 1), np.pad(self.block, 1)
        H, W = self.on.shape
        # the outline is drawn round, not in steps
        gy, gx = np.meshgrid(np.arange(H + 1.0), np.arange(W + 1.0), indexing="ij")
        around4 = [on[:-1, :-1], on[:-1, 1:], on[1:, :-1], on[1:, 1:]]
        n = sum(a.astype(int) for a in around4)
        rim = (n > 0) & (n < 4)
        # edges of the rim: along x between corner (y, x) and (y, x + 1), along y between (y, x) and (y + 1, x)
        ex, ey = on[:-1, 1:-1] != on[1:, 1:-1], on[1:-1, :-1] != on[1:-1, 1:]
        for _ in range(int(S["BLOCK_ROUND"])):
            tx, ty, m = gx * 2, gy * 2, np.full(gx.shape, 2.0)
            for e, a, b in ((ex, np.s_[:, :-1], np.s_[:, 1:]), (ey, np.s_[:-1], np.s_[1:])):
                for one, two in ((a, b), (b, a)):
                    tx[one] += gx[two] * e
                    ty[one] += gy[two] * e
                    m[one] += e
            gx, gy = np.where(rim, tx / m, gx), np.where(rim, ty / m, gy)
        tone = quiet(self.block_tone)
        j, i = np.nonzero(self.on)
        me = high[j + 1, i + 1]
        # the height of a corner: the mean of the cells there that belong to the same top
        zs = []
        for y, x in ((0, 0), (0, 1), (1, 1), (1, 0)):
            t, m = np.zeros(len(me)), np.zeros(len(me))
            for b in (0, 1):
                for a in (0, 1):
                    o = high[j + y + b, i + x + a]
                    ok = on[j + y + b, i + x + a] & (np.abs(o - me) < S["BLOCK_STEP"])
                    t, m = t + o * ok, m + ok
            zs.append(t / np.maximum(m, 1))
        put = lambda y, x, z: np.stack([gx[y, x], gy[y, x], z], -1)
        order = ((0, 0), (0, 1), (1, 1), (1, 0))
        c = np.stack([put(j + y, i + x, zs[k]) for k, (y, x) in enumerate(order)], 1)
        n = np.cross(c[:, 1] - c[:, 3], c[:, 2] - c[:, 0])
        n = n * np.sign(n[:, 2:] + 1e-9) / (S["BLOCK"], S["BLOCK"], 0.5)  # rather flat: what isn't known shows no facets
        n /= np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-9)
        slope = np.pad(self.on.astype(float), 3)
        for _ in range(3):
            slope = sum(shift(slope, y, x) for y in (-1, 0, 1) for x in (-1, 0, 1)) / 9
        q = slope[2:-2, 2:-2]  # its corners are those of the cells
        sx, sy = q[:-1, :-1] + q[1:, :-1] - q[:-1, 1:] - q[1:, 1:], q[:-1, :-1] + q[:-1, 1:] - q[1:, :-1] - q[1:, 1:]
        yield c.reshape(-1, 3), np.repeat(n, 4, 0), np.repeat(np.c_[tone[j, i], np.ones(len(j))], 4, 0)
        for (dy, dx), (a, b) in zip(((-1, 0), (0, 1), (1, 0), (0, -1)), ((0, 1), (1, 2), (2, 3), (3, 0))):
            o = high[j + 1 + dy, i + 1 + dx] * on[j + 1 + dy, i + 1 + dx]
            m = me - o >= S["BLOCK_STEP"]
            m |= ~on[j + 1 + dy, i + 1 + dx]
            if not m.any():
                continue
            jm, im, om = j[m], i[m], o[m]
            pa, pb = (put(jm + order[k][0], im + order[k][1], zs[k][m]) for k in (a, b))
            qa, qb = pa.copy(), pb.copy()
            qa[:, 2], qb[:, 2] = om, om
            shade = lambda z: S["LOW_LIGHT"] + (1 - S["LOW_LIGHT"]) * np.clip(z / 0.5, 0, 1)
            light = np.stack([shade(pa[:, 2]), shade(pb[:, 2]), shade(qb[:, 2]), shade(qa[:, 2])], 1).ravel()
            sides = []
            for k in (a, b, b, a):
                y, x = jm + order[k][0], im + order[k][1]
                v = np.stack([sx[y, x] + 0.02 * dx, sy[y, x] + 0.02 * dy, 0 * y], -1)
                sides.append(v / np.maximum(np.linalg.norm(v, axis=1, keepdims=True), 1e-9))
            yield (np.stack([pa, pb, qb, qa], 1).reshape(-1, 3), np.stack(sides, 1).reshape(-1, 3),
                   np.c_[np.repeat(tone[jm, im], 4, 0), light])

    def wall_at(self, turn, f):
        """The tone of the wall in a direction (0..1) and at a height (0..1)."""
        t = self.wall_tone
        x, y = np.asarray(turn) * t.shape[1] - 0.5, clamp(f * t.shape[0] - 0.5, 0, t.shape[0] - 1.001)
        i, g, j, u = np.floor(x).astype(int), (x % 1)[:, None], int(y), y % 1
        at = lambda r_: t[r_][i % t.shape[1]] * (1 - g) + t[r_][(i + 1) % t.shape[1]] * g
        return quiet(at(j) * (1 - u) + at(j + 1) * u)

    def outer(self, thick):
        """The outer line of the walls: as thick at the corners as anywhere."""
        a = self.line
        d = np.roll(a, -1, 0) - a
        n = np.stack([-d[:, 1], d[:, 0]], 1) / np.maximum(np.linalg.norm(d, axis=1, keepdims=True), 1e-9)
        b = np.roll(n, 1, 0)
        s = n + b
        return a + s * (thick / np.maximum(0.35, (s * n).sum(1, keepdims=True)))


def fade(seen, high):
    """PanoBox.soften: 0 where no picture is, rising to 1 inside. Its upper and lower edge are made level first."""
    h, w = seen.shape
    p = np.pad(np.hstack([seen[:, -1:], seen, seen[:, :1]]), ((1, 1), (0, 0)))
    ok = np.all([p[1 + y:h + 1 + y, 1 + x:w + 1 + x] for y in (-1, 0, 1) for x in (-1, 0, 1)], 0)
    first = np.where(ok.any(0), ok.argmax(0), 0)
    last = np.where(ok.any(0), h - 1 - ok[::-1].argmax(0), h - 1)
    k = max(1, round(C["LEVEL_EDGE"] / 360 * w))
    first, last = (np.max([np.roll(e, x) for x in range(-k, k + 1)], 0) for e in (first, -last))
    first, last = (np.mean([np.roll(e, x) for x in range(-k, k + 1)], 0) for e in (first, -last))
    y = np.arange(h)[:, None]
    ok = ok & (y >= first) & (y <= last)
    rx, ry = int(clamp(round(C["SOFT_EDGE"] / 360 * w), 1, w // 4)), int(clamp(round(C["SOFT_EDGE"] / high * h), 1, max(1, h // 4)))
    m = np.mean([np.roll(ok.astype(float), x, 1) for x in range(-rx, rx + 1)], 0)
    m = np.sum([cell_or_0(m, y) for y in range(-ry, ry + 1)], 0) / (2 * ry + 1)
    return np.where(ok, np.clip(2 * m - 1, 0, 1), 0)


def cover(img, seen):
    """PanoBox.cover: where no picture is the last colour of its column goes on, so that no smaller step of it mixes with black."""
    h, w = img.shape[:2]
    H, W = seen.shape
    p = np.pad(np.hstack([seen[:, -1:], seen, seen[:, :1]]), ((1, 1), (0, 0)))
    ok = np.all([p[1 + y:H + 1 + y, 1 + x:W + 1 + x] for y in (-1, 0, 1) for x in (-1, 0, 1)], 0)[np.arange(h) * H // h][:, np.arange(w) * W // w]
    row = np.arange(h)[:, None]
    above = np.maximum.accumulate(np.where(ok, row, -1), 0)
    below = np.minimum.accumulate(np.where(ok, row, 10 * h)[::-1], 0)[::-1]
    use = np.where((above >= 0) & ((row - above <= below - row) | (below >= h)), above, below)
    out = np.take_along_axis(img, np.minimum(use, h - 1)[..., None], 0)
    return np.where((use < h)[..., None], out, img[ok].mean(0) if ok.any() else 0.4)


def cell_or_0(m, y):
    out = np.zeros_like(m)
    out[max(0, -y):len(m) - max(0, y)] = m[max(0, y):len(m) + min(0, y)]
    return out


def shift(x, down, right, empty=0):
    """The neighbour of every cell of a plan; there is nothing outside it."""
    h, w = x.shape[:2]
    out = np.full_like(x, empty)
    out[max(0, -down):h - max(0, down), max(0, -right):w - max(0, right)] = x[max(0, down):h - max(0, -down), max(0, right):w - max(0, -right)]
    return out


def near4(x, every):
    """Grown by one cell, or, with `every`, shrunk by one."""
    all_ = [x] + [shift(x, *s, empty=True) for s in ((0, 1), (0, -1), (1, 0), (-1, 0))]
    return np.all(all_, 0) if every else np.any(all_, 0)


def near8(x, every):
    all_ = [shift(x, y, s, empty=True) for y in (-1, 0, 1) for s in (-1, 0, 1)]
    return np.all(all_, 0) if every else np.any(all_, 0)


def fill_flat(q):
    """[fill] for a plan, that doesn't go round."""
    h, w = q.shape
    return fill(np.pad(q, ((0, 0), (0, w))))[:, :w]


def cross(corners, out):
    """How far from the eye a look in each level direction meets a closed line."""
    a, b = corners, np.roll(corners, -1, 0)
    d = b - a
    det = out[:, None, 0] * d[None, :, 1] - out[:, None, 1] * d[None, :, 0]
    safe = np.where(np.abs(det) < 1e-9, 1e-9, det)
    t = (a[None, :, 0] * d[None, :, 1] - a[None, :, 1] * d[None, :, 0]) / safe
    s = (a[None, :, 0] * out[:, None, 1] - a[None, :, 1] * out[:, None, 0]) / safe
    return np.where((np.abs(det) > 1e-9) & (t > 0) & (s > -1e-6) & (s < 1 + 1e-6), t, 1e3).min(1)


def plain_of(total, n, other, round_):
    """Means, and where nothing is known what is round it."""
    if (n > 0).sum() <= 12:
        return np.tile(other, n.shape + (1,))
    return np.stack([fill(np.where(n > 0, np.maximum(total[..., k] / np.maximum(n, 1), 1e-3), 0)) for k in range(3)], -1)


def in_the_air(place, start, gap):
    """Under the ceiling, `gap` metres from the wall, and `start` is over that wall: behind it is the floor, as if it lay there."""
    return gap < S["BEFORE_WALL"] and np.dot(place[:2], start[:2] - place[:2]) > 0


def unit(rel, el):
    a, e = math.radians(rel), math.radians(el)
    return np.array([math.sin(a) * math.cos(e), math.cos(a) * math.cos(e), math.sin(e)])


class Camera:
    """pose(): t = 0 inside, 1 from above. Lengths in px of a view `w` wide, for one of 393 dp."""

    def __init__(self, shape, t, yaw, tilt=0.0, pitch=S['PITCH'], w=393, h=852, distance=1.1, across=52.0):
        s6 = lambda v: (lambda x: x**3 * (x * (x * 6 - 15) + 10))(clamp(v, 0, 1))
        c = np.array([*shape.middle, shape.ground + S["AIM"] * (shape.cut - shape.ground)])
        d = 15.2 * shape.fit(HOME_YAW, pitch) * distance
        go = clamp((t - 0.12) / 0.88, 0, 1) ** 1.5
        e = shape.lean(yaw, tilt)
        self.p = e + (c - unit(yaw, -pitch) * d - e) * go
        self.yaw, self.above, self.w, self.h = math.radians(yaw), t, w, h
        self.pitch = math.radians(tilt + (-pitch - tilt) * s6(2 * t))
        f, f1 = w / 2 / math.tan(math.radians(across / 2)), 880 * w / 393
        self.focal = math.exp(math.log(f) + (math.log(f1) - math.log(f)) * go)
        box = shape.frame(yaw, pitch, d)
        self.off = (box[2] + box[3]) / 2 * self.focal * s6(t)  # the middle of what is drawn is in the middle of what is free
        self.cy = h / 2 + (h * 0.42 - h / 2) * s6(t) + self.off

    def see(self, p):
        """To the right, ahead, up."""
        v = np.atleast_2d(p) - self.p
        ca, sa, cb, sb = math.cos(self.yaw), math.sin(self.yaw), math.cos(self.pitch), math.sin(self.pitch)
        y = v[:, 0] * sa + v[:, 1] * ca
        return np.stack([v[:, 0] * ca - v[:, 1] * sa, y * cb + v[:, 2] * sb, -y * sb + v[:, 2] * cb], 1)

    def onto(self, p):
        q = self.see(p)
        return self.w / 2 + q[:, 0] / q[:, 1] * self.focal, self.cy - q[:, 2] / q[:, 1] * self.focal


class SmallCamera:
    """RoomSmall.kt: from where a small room picture is drawn. `x`, `y`: the outline of what is drawn, from `low` to `high`; `turn`: its yaw, degrees."""
    above, lift = 1, P["LIFT"]

    def __init__(self, x, y, low, high, size=1, turn=L["YAW"]):
        a, b = math.radians(turn), math.radians(L["PITCH"])
        self.turn, self.yaw, self.pitch = turn, a, -b
        self.forward = np.array([math.sin(a) * math.cos(b), math.cos(a) * math.cos(b), -math.sin(b)])
        self.right = np.array([math.cos(a), -math.sin(a), 0])
        self.up = np.array([math.sin(a) * math.sin(b), math.cos(a) * math.sin(b), math.cos(b)])
        q = np.array([(u, v, z) for u, v in zip(x, y) for z in (low, high)], float)
        at, far = (q.min(0) + q.max(0)) / 2, 3 * max(np.ptp(x), np.ptp(y))
        for _ in range(int(L["STEPS"])):
            v = q - at
            ahead = np.maximum(0.1, v @ self.forward + far)
            u, w = v @ self.right / ahead, v @ self.up / ahead
            at = at + (self.right * (u.min() + u.max()) + self.up * (w.min() + w.max())) / 2 * far
            far *= max(np.ptp(u), np.ptp(w)) * L["LONG"] / (1 - 2 * L["MARGIN"])
        self.p, self.w, self.h = at - self.forward * far, size, size
        self.focal, self.cy = L["LONG"] * size, size / 2

    @classmethod
    def of(cls, shape, size=1, marks=()):
        """Of a real shape, turned to `marks`: (rel, elevation), the most important first."""
        x, y = shape.outer(S["WALL_THICK"]).T
        return cls.choose(x, y, shape.ground - S["PLATE_THICK"], shape.cut, marks, lambda c, m: c.dot(shape, m), size)

    @classmethod
    def choose(cls, x, y, low, high, marks, at, size=1):
        """From which side: each mark in turn takes away the yaws that don't show it, unless none would be left; then the nearest to the usual one."""
        n, turn, edge = int(360 / L["TURN"]), L["TURN"], L["EDGE"]
        left = list(range(n))
        if len(marks):
            some = [i for i in range(len(x)) if i % int(L["THIN"]) == 0 or len(x) < 40]
            cams = [cls(np.asarray(x)[some], np.asarray(y)[some], low, high, 1, L["YAW"] + k * turn) for k in left]
            for m in marks:
                on = [at(c, m) for c in cams]
                shows, far = lambda k: on[k % n] is not None, int(L["ROUND"])
                well = [k for k in left if shows(k) and min(on[k]) >= edge and max(on[k]) <= 1 - edge and shows(k - 1) and shows(k + 1)]
                left = [k for k in well if shows(k - far) and shows(k + far)] or well or [k for k in left if shows(k)] or left
        return cls(x, y, low, high, size, L["YAW"] + min(left, key=lambda k: min(k, n - k)) * turn)

    def dot(self, shape, mark):
        """Where a find is on the picture of a real shape. None = on a wall that is left out, or behind something."""
        place = shape.place(*mark)
        on = shape.under_cut(place)
        away = shape.cut_away(on, self.p) if place[2] > shape.cut else shape.turned_away(on, self.p)
        gone = away or shape.hides(on, self.p, shape.cut) or shape.covered(on, self.p)
        return None if gone else self.onto(on)

    def onto(self, q):
        """0..1 of the picture, from its upper left corner."""
        v = np.asarray(q, float) - self.p
        return np.stack([0.5 + v @ self.right / (v @ self.forward) * L["LONG"], 0.5 - v @ self.up / (v @ self.forward) * L["LONG"]], -1)


def on_box(rel, el):
    """RoomPicture.place, from the eye: where a direction meets the assumed room."""
    a, e = np.radians(rel), np.radians(el)
    d = np.stack([np.cos(e) * np.sin(a), np.cos(e) * np.cos(a), np.sin(e)], -1)
    far = np.maximum(np.abs(d), 1e-9)
    room = np.stack([np.full(np.shape(a), P["HALF"])] * 2 + [np.where(d[..., 2] > 0, P["HEIGHT"] - P["EYE"], P["EYE"])], -1)
    return d * (room / far).min(-1)[..., None]


def dot_on_box(cam, mark):
    """Where a find is on the picture of the assumed room. None = on a wall that is left out because we are behind it."""
    q = on_box(*mark)
    away = any(abs(q[k]) > P["HALF"] - 1e-6 and (cam.p[k] >= P["HALF"] if q[k] > 0 else cam.p[k] <= -P["HALF"]) for k in (0, 1))
    air = q[2] + P["EYE"] > L["BOX_CUT"] and in_the_air(q, cam.p, P["HALF"] - max(abs(q[0]), abs(q[1])))
    return None if away or air else cam.onto((q[0], q[1], min(q[2], L["BOX_CUT"] - P["EYE"])))


def bilinear(img, u, t):
    """Between the middles of four px, round from left to right; u and t are 0..1."""
    h, w = img.shape[:2]
    x, y = u * w - 0.5, np.clip(t * h - 0.5, 0, h - 1.001)
    i, j = np.floor(x).astype(int), y.astype(int)
    f, g = (x - i)[..., None], (y - j)[..., None]
    at = lambda a, b: img[a, b % w]
    return (at(j, i) * (1 - f) + at(j, i + 1) * f) * (1 - g) + (at(j + 1, i) * (1 - f) + at(j + 1, i + 1) * f) * g


def small_box(img, soft, top, high, marks=()):
    """RoomSmall.box: the picture of a room without a map of distances. RGBA, 0..1, premultiplied, with every px that is drawn; and its camera.

    `marks`: the finds it turns to, as SmallCamera.of. `img`: the band without black (cover), `soft`: how much of it counts (fade)."""
    half, thick, plate = P["HALF"], S["WALL_THICK"], S["PLATE_THICK"]
    outer, low = half + thick, -P["EYE"]
    cut, size = low + L["BOX_CUT"], int(L["SIZE"] * L["FINE"])
    left_out = lambda c, k, plus: c.p[k] >= half if plus else c.p[k] <= -half
    cam = SmallCamera.choose((-outer, outer, outer, -outer), (-outer, -outer, outer, outer), low - plate, cut, marks, dot_on_box)
    # tones
    h, w = soft.shape
    t, u = np.meshgrid((np.arange(h) + 0.5) / h, (np.arange(w) + 0.5) / w, indexing="ij")
    ok = soft >= 128 / 255
    c, q = bilinear(img, u, t)[ok], on_box(u[ok] * 360, top - t[ok] * high)

    def plain(c):
        """One plain tone from what was seen there: the middle one of the half with the least colour."""
        if len(c) <= L["FEW"]:
            return None
        light, middle = c.sum(1), lambda v: np.sort(v)[len(v) // 2]
        c = c[light >= L["DARK"] * middle(light)]
        c = c[np.ptp(c, 1) <= middle(np.ptp(c, 1))]
        return quiet(np.array([middle(c[:, k]) for k in range(3)]))
    wall = plain(c[(q[:, 2] >= low + 0.01) & (q[:, 2] < low + P["HEIGHT"] - 0.01)])
    # the floor: one tone too, the mean of what lies along the lower edge of the picture, with less colour
    last = np.where(ok.any(0), h - 1 - ok[::-1].argmax(0), 0)
    use = ok & ((last - np.arange(h)[:, None]) * high / h < L["NEXT_TO"]) & (on_box(u * 360, top - t * high)[..., 2] < low + 0.01)
    floor = bilinear(img, u, t)[use].mean(0) if use.sum() > L["FEW"] else None
    wall = wall if wall is not None else floor if floor is not None else np.full(3, 0.4)
    floor = floor if floor is not None else wall * L["DARK"]
    floor = (lambda g: g + (floor - g) * L["CALM"])(floor @ (0.3, 0.6, 0.1))
    # the looks
    sx, sy = np.meshgrid((np.arange(size) + 0.5) / size - 0.5, 0.5 - (np.arange(size) + 0.5) / size)
    way = cam.forward + (sx[..., None] * cam.right + sy[..., None] * cam.up) / L["LONG"]
    out, done = np.zeros((size, size, 4)), np.zeros((size, size), bool)

    def paint(where, colour):
        where = where & ~done
        out[where] = np.concatenate([np.broadcast_to(colour, (*done.shape, 3))[where], np.ones((where.sum(), 1))], 1)
        done[where] = True
    lifted = lambda v: np.clip(v, 0, 1) ** P["LIFT"]
    on = lambda z: cam.p + way * ((z - cam.p[2]) / way[..., 2])[..., None]
    e = on(cut)
    x, y = e[..., 0], e[..., 1]
    far = np.maximum(np.abs(x), np.abs(y))
    paint((far >= half) & (far <= outer) & ~np.where(np.abs(x) > np.abs(y), np.where(x > 0, left_out(cam, 0, True), left_out(cam, 0, False)), np.where(y > 0, left_out(cam, 1, True), left_out(cam, 1, False))), lifted(S["CAP"]) * 0.93)
    v = np.where(np.abs(way) < 1e-9, 1e-9, way)
    one, two = (np.array([-half, -half, low]) - cam.p) / v, (np.array([half, half, cut]) - cam.p) / v
    enter, leave = np.minimum(one, two).max(-1), np.maximum(one, two).min(-1)
    side, inside = np.maximum(one, two).argmin(-1), leave > np.maximum(enter, 0)
    q = cam.p + way * leave[..., None]
    x, y, z = np.moveaxis(q, -1, 0)
    u, t = np.arctan2(x, y) / (2 * np.pi) % 1, (top - np.degrees(np.arctan2(z, np.hypot(x, y)))) / high
    s = bilinear(soft[..., None], u, np.clip(t, 0, 1))
    s = np.where(((t < 0) | (t > 1))[..., None], 0, s * s * (3 - 2 * s))
    f = (z - low) / P["HEIGHT"]
    tone = np.where((side == 2)[..., None], floor, wall)
    light = np.where(side == 2, 1, (S["LOW_LIGHT"] + (1 - S["LOW_LIGHT"]) * np.minimum(1, f * 3)) * np.where(side == 0, 0.926, 0.878))
    paint(inside, lifted(tone * (1 - s) + bilinear(img, u, np.clip(t, 0, 1)) * s) * light[..., None])
    e = on(low)
    paint(np.abs(e[..., :2]).max(-1) <= outer, lifted(S["PLATE"] * 1.5))
    for k in (0, 1):
        if abs(cam.p[k]) <= outer:
            continue
        end = math.copysign(outer, cam.p[k])
        e = cam.p + way * ((end - cam.p[k]) / way[..., k])[..., None]
        paint((e[..., 2] <= low) & (e[..., 2] >= low - plate) & (np.abs(e[..., 1 - k]) <= outer), lifted(S["PLATE"]) * 0.85)
    return out, cam


def small(big):
    """What is stored: FINE x FINE px of a premultiplied picture made into one. RGBA, not premultiplied."""
    n, m = int(L["SIZE"]), int(L["FINE"])
    q = np.asarray(big, float).reshape(n, m, n, m, 4).mean((1, 3))
    return np.concatenate([np.where(q[..., 3:] > 1e-3, q[..., :3] / np.maximum(q[..., 3:], 1e-3), 0), q[..., 3:]], -1)


def raster(shape, cam):
    """Which triangle is in front at each pixel (-1 = none), and the weights of its corners. Near plane 5 cm."""
    out = np.linalg.norm(cam.p)
    x = clamp((out - C["LEAVE_FROM"]) / (C["LEAVE_TO"] - C["LEAVE_FROM"]), 0, 1)
    leave = -1.01 + 1.05 * x * x * (3 - 2 * x)
    middle, n = shape.points[shape.tri].mean(1), shape.normal[shape.tri].mean(1)
    way = cam.p - middle
    n = n / np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-9) * (way / np.linalg.norm(way, axis=1, keepdims=True))
    kind, cl = shape.kind[shape.tri].mean(1), x * x * (3 - 2 * x)
    thing, block = kind > 0.75, (kind > 0.55) & (kind < 0.65)
    # what the shader asks for each pixel is asked here for each triangle: is this what is seen there?
    r = np.linalg.norm(middle, axis=1)
    h, w = shape.map.shape
    j = np.clip(((shape.top - np.degrees(np.arcsin(middle[:, 2] / r))) / shape.high * h).astype(int), 0, h - 1)
    i = (np.degrees(np.arctan2(middle[:, 0], middle[:, 1])) / 360 % 1 * w).astype(int) % w
    other = np.abs(shape.map[j, i] - np.log(r)) > 5 * 0.007
    edge = shape.points[shape.tri]
    e = np.cross(edge[:, 1] - edge[:, 0], edge[:, 2] - edge[:, 0])
    slant = np.abs((e * middle).sum(1)) / np.maximum(np.linalg.norm(e, axis=1) * np.linalg.norm(middle, axis=1), 1e-12)
    out = (kind > 0.2) & (kind < 0.3) & (cl > 0.5) | (kind < 0.2) & (cl < 0.5) | ~thing & ~block & (n.sum(1) < leave) | block & (cl <= 0.5)
    out |= thing & ((cl > 0.5) | other | (slant < 0.1 * cl))
    out |= middle[:, 2] > shape.cut + (1 - cam.above) * (shape.ceiling + 0.6 - shape.cut) + 0.001
    ids = np.nonzero(~out)[0]
    v = cam.see(shape.points)[shape.tri[ids]]
    ahead = v[..., 1] > 0.05
    whole = ahead.all(1)
    parts, weights, who = [v[whole]], [np.tile(np.eye(3), (whole.sum(), 1, 1))], [ids[whole]]
    for k in np.nonzero(ahead.any(1) & ~whole)[0]:  # cut off what is behind us
        poly = []
        for a in range(3):
            b = (a + 1) % 3
            if ahead[k, a]:
                poly.append(np.eye(3)[a])
            if ahead[k, a] != ahead[k, b]:
                s = (0.0501 - v[k, a, 1]) / (v[k, b, 1] - v[k, a, 1])
                poly.append(np.eye(3)[a] * (1 - s) + np.eye(3)[b] * s)
        for a in range(1, len(poly) - 1):
            w = np.array([poly[0], poly[a], poly[a + 1]])
            parts.append((w @ v[k])[None]); weights.append(w[None]); who.append(ids[k:k + 1])
    v, weights, ids = map(np.concatenate, (parts, weights, who))
    sx, sy, inv = cam.w / 2 + v[..., 0] / v[..., 1] * cam.focal, cam.cy - v[..., 2] / v[..., 1] * cam.focal, 1 / v[..., 1]
    back = np.where(shape.kind[shape.tri[ids, 0]] < 0.5, 0.06, 0.0)
    x0, x1 = (np.clip(f, 0, cam.w - 1).astype(int) for f in (np.floor(sx.min(1)), np.ceil(sx.max(1))))
    y0, y1 = (np.clip(f, 0, cam.h - 1).astype(int) for f in (np.floor(sy.min(1)), np.ceil(sy.max(1))))
    area = (sx[:, 1] - sx[:, 0]) * (sy[:, 2] - sy[:, 0]) - (sx[:, 2] - sx[:, 0]) * (sy[:, 1] - sy[:, 0])
    use = (np.abs(area) > 1e-9) & (sx.max(1) >= 0) & (sx.min(1) < cam.w) & (sy.max(1) >= 0) & (sy.min(1) < cam.h)
    z, front, mix = np.zeros(cam.w * cam.h), np.full(cam.w * cam.h, -1), np.zeros((cam.w * cam.h, 3))
    size, done = np.maximum(x1 - x0, y1 - y0) + 1, 0
    for most in (2, 3, 5, 9, 17, 33, 65, 129, 9999):  # those of one size together
        group = np.nonzero(use & (size <= most) & (size > done))[0]
        done = most
        count = max(1, 3_000_000 // min(most, max(cam.w, cam.h)) ** 2)
        for k in (group[s:s + count] for s in range(0, len(group), count)):
            X, Y = np.broadcast_arrays(x0[k][:, None, None] + np.arange((x1[k] - x0[k]).max() + 1), y0[k][:, None, None] + np.arange((y1[k] - y0[k]).max() + 1)[:, None])
            side = lambda a, b: (sx[k, b] - sx[k, a])[:, None, None] * (Y + 0.5 - sy[k, a][:, None, None]) - (sy[k, b] - sy[k, a])[:, None, None] * (X + 0.5 - sx[k, a][:, None, None])
            w = np.stack([side(1, 2), side(2, 0), side(0, 1)], -1) / area[k][:, None, None, None]
            m = (w >= -1e-7).all(-1) & (X < cam.w) & (Y < cam.h)
            t = k[np.nonzero(m)[0]]
            w, at = w[m] * inv[t], (Y * cam.w + X)[m]
            q = w.sum(1)
            near = 1 / (1 / q + back[t])
            if len(at) == 0:
                continue
            order = np.lexsort((near, at))
            order = order[np.r_[at[order][1:] != at[order][:-1], True]]
            order = order[near[order] > z[at[order]]]
            at, t = at[order], t[order]
            z[at], front[at] = near[order], ids[t]
            mix[at] = np.einsum("na,nab->nb", w[order] / q[order][:, None], weights[t])
    return front.reshape(cam.h, cam.w), mix.reshape(cam.h, cam.w, 3)


def places(shape, front, mix):
    """The place on the surface at each pixel; nan where there is nothing."""
    out = np.full((*front.shape, 3), np.nan)
    m = front >= 0
    out[m] = np.einsum("na,nab->nb", mix[m], shape.points[shape.tri[front[m]]])
    return out
