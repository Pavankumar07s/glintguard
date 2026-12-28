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
C, V, M, S = constants(BOX), constants(VIEW), constants(MOTION), constants(MESH)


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
        self.shut_windows()
        self.hang()
        self.normals()
        self.find_jumps()
        if self.lay_islands():
            self.normals()
            self.find_jumps()
        self.colour()
        self.clearance()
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
        high = self.given[1] or max([f for n, f in self.planes if n[2] < -0.5] or [z[int(len(z) * 0.995)]])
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

    def hang(self):
        """Clothes on hooks, a bag, a shelf: what has the wall itself right below it is put onto the wall."""
        level = np.sqrt(1 - self.d[..., 2] ** 2)
        gap, z = self.outline - level / self.q, self.d[..., 2] / self.q
        under = self.d[..., 2] / level * self.outline < self.ceiling - 0.05  # the ceiling at a wall is no shelf
        for i in np.nonzero(~self.open)[0]:
            wall = -99  # the last row, from below, where the wall was seen
            for j in range(self.gh - 1, -1, -1):
                if gap[j, i] < S["HANG_WALL"]:
                    wall = j
                elif under[j, i] and gap[j, i] < S["HANG"] and z[j, i] > S["HANG_LOW"] and wall - j <= 4 and wall > 0:
                    self.q[j, i], wall = level[j, i] / self.outline[i], j

    def lay_islands(self):
        """A small piece that is cut off all round hangs in the air: it moves along the look until it touches what is next to it."""
        x, y = self.jump
        n = self.q.size
        one = np.arange(n).reshape(self.q.shape)
        size, mark = joined(np.r_[one[~x], one[:-1][~y[:-1]]], np.r_[cell(one, 0, 1)[~x], one[1:][~y[:-1]]], n)
        mark = mark.reshape(self.q.shape)
        small = size < S["ISLAND"]
        if not small[mark].any():
            return False
        a = np.concatenate([one[x], cell(one, 0, 1)[x], one[:-1][y[:-1]], one[1:][y[:-1]]])
        b = np.concatenate([cell(one, 0, 1)[x], one[x], one[1:][y[:-1]], one[:-1][y[:-1]]])
        l, m = np.log(self.q).ravel(), mark.ravel()
        keep = small[m[a]] & ~small[m[b]]
        a, b = a[keep], b[keep]
        best = {}
        for p, r in zip(a, b):
            best.setdefault(m[p], []).append(l[r] - l[p])
        for k, v in best.items():
            v = sorted(v, key=abs)
            l[m == k] += v[len(v) // 4]  # to the nearer side
        self.q = np.exp(l).reshape(self.q.shape)
        return True

    def even(self):
        """The floor is level, so it shows where the map is too large or too small: that is evened out, direction by direction."""
        d, q = self.d, self.q
        z = d[..., 2] / q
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
        self.q = q * np.exp(s * w / (w + 1.5))

    def shut_windows(self):
        """What is seen through a window or a mirror lies flat on the wall. Only where the floor goes on, one can go on."""
        level = np.sqrt(1 - self.d[..., 2] ** 2)
        r = level / self.q
        z = self.d[..., 2] / self.q
        far = r > self.outline * 1.02 + 0.06
        out = ((r > self.outline * 1.03 + 0.15) & (r < self.outline + 1.1) & (z < self.ground + 0.2)).sum(0) >= 3
        gw, wide = self.gw, S["DOOR"]
        long = self.outline * 2 * np.pi / gw
        for want, least in ((False, 0.25), (True, wide)):  # small gaps in a door are part of it, narrow doors are none
            for k in range(gw):
                if out[k] == want and out[k - 1] != want:
                    run = next((t for t in range(gw) if out[(k + t) % gw] != want), gw)
                    at = (k + np.arange(run)) % gw
                    if long[at].sum() < least:
                        out[at] = not want
        self.open = out
        most = np.where(out, self.outline + S["OUT_MOST"], self.outline)
        self.q = np.where(far, np.maximum(self.q, level / most), self.q)
        self.wall = np.minimum(self.wall, most) * 1.03 + 0.12  # the shell stays behind the picture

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

    def colour(self):
        """What is drawn where no picture is: a quiet tone taken from what was seen next to it. And how much light is left."""
        gw, gh, p = self.gw, self.gh, self.at()
        rows = np.arange(gh) * 32 // gh
        img, seen = self.img if self.img is not None else np.full((64, 128, 3), 0.5), self.seen if self.seen is not None else np.ones((64, 128), bool)
        # a picture of 128 x 32, only from what was seen
        h, w, _ = img.shape
        j, i = np.arange(0, h, 4) * 32 // h, np.arange(0, w, 4) * 128 // w
        total, n = np.zeros((32, 128, 3)), np.zeros((32, 128))
        jj, ii = np.meshgrid(j, i, indexing="ij")
        np.add.at(total, (jj, ii), (img * seen[..., None])[::4, ::4])
        np.add.at(n, (jj, ii), seen[::4, ::4])
        small = np.stack([fill(np.where(n > 0, np.maximum(total[..., k] / np.maximum(n, 1), 1e-3), 0)) for k in range(3)], -1)
        self.small = small
        x = (np.arange(gw) + 0.5) * 128 / gw - 0.5
        a, f = np.floor(x).astype(int), (x % 1)[None, :, None]
        tone = (small[rows][:, a % 128] * (1 - f) + small[rows][:, (a + 1) % 128] * f)
        # the floor and the ground under everything, seen from above
        N, (lo_, hi_) = int(S["PLAN"]), (np.minimum(self.lo[:2], self.middle - self.round) - 0.1, np.maximum(self.hi[:2], self.middle + self.round) + 0.1)
        self.box = lo_, hi_ - lo_
        at = np.clip(((p[..., :2] - lo_) / (hi_ - lo_) * N).astype(int), 0, N - 1)
        on = p[..., 2] < self.ground + 0.09
        fine = cv_rows(img, seen, gw, gh)
        total, n, things = np.zeros((N, N, 3)), np.zeros((N, N)), np.zeros((N, N))
        ok = on & (fine[..., 3] > 0.5)
        np.add.at(total, (at[ok][:, 1], at[ok][:, 0]), fine[ok][:, :3])
        np.add.at(n, (at[ok][:, 1], at[ok][:, 0]), 1)
        up = (p[..., 2] > self.ground + 0.15) & (p[..., 2] < self.ground + 1.3)
        things[at[up][:, 1], at[up][:, 0]] = 1
        if (n > 0).sum() > 12:
            low = np.stack([fill(np.where(n > 0, np.maximum(total[..., k] / np.maximum(n, 1), 1e-3), 0)) for k in range(3)], -1)
        else:
            low = np.tile(small[-6:].reshape(-1, 3).mean(0), (N, N, 1))
        for _ in range(3):
            low = soften(low)
        for _ in range(2):
            things = soften(things)
        self.low, self.things = low, things
        g = self.over(p[..., :2])
        near_floor = np.clip(1 - (p[..., 2] - self.ground) / 0.25, 0, 1)[..., None]
        tone = tone * (1 - near_floor) + g[..., :3] * near_floor
        lift = np.clip((p[..., 2] - self.ground) / 0.7, 0, 1)
        self.shade = np.where(on, 1 - S["CONTACT"] * g[..., 3], S["LOW_LIGHT"] + (1 - S["LOW_LIGHT"]) * lift * (2 - lift))
        self.tone = quiet(tone)
        near = fine[..., :3]
        for _ in range(2):
            near = soften(near)
        self.near_tone = np.where(fine[..., 3:] > 0.5, near, tone)
        # things that aren't part of a wall keep a quiet back; what stands high at a wall goes with it
        gap = self.outline - np.hypot(p[..., 0], p[..., 1])
        wallish = np.isin(self.flat, self.walls) | (gap < 0.25) | ((gap < S["TALL_NEAR"]) & (p[..., 2] > self.ground + S["TALL"]))
        thing = ~wallish & (self.n[..., 2] > -0.8) & ~on
        self.part = np.where(thing, 0.85, 1.0)
        # the colour of the walls, by direction
        ok = (gap < 0.2) & (p[..., 2] > self.ground + 0.3) & (np.abs(self.n[..., 2]) < 0.4) & (fine[..., 3] > 0.5)
        w = ok.sum(0).astype(float)
        c3 = (fine[..., :3] * ok[..., None]).sum(0)
        k = int(gw * 0.02)
        for _ in range(3):
            w, c3 = np.mean([np.roll(w, t) for t in range(-k, k + 1)], 0), np.mean([np.roll(c3, t, 0) for t in range(-k, k + 1)], 0)
        mean = c3.sum(0) / max(w.sum(), 1e-6) if w.sum() > 1 else small.reshape(-1, 3).mean(0)
        self.wall_tone = (c3 + mean * 0.5) / (w + 0.5)[:, None]
        # past the edge of the pictures it goes over into the plain wall and floor
        f = np.arange(gh) * self.high / (gh - 1) / S["FADE_OUT"]
        up, down = (np.clip(1 - x, 0, 1)[:, None, None] for x in (f, f[::-1]))
        s = np.minimum(self.d[..., 2], -0.05)
        ground = quiet(self.over(self.d[..., :2] * (self.ground / s)[..., None])[..., :3])
        self.tone = self.tone * (1 - up) + quiet(self.wall_tone)[None] * up
        self.tone = self.tone * (1 - down) + ground * down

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

    def solid(self, p):
        """Is it drawn from behind as well?"""
        j = clamp(round((self.top - math.degrees(math.atan2(p[2], math.hypot(p[0], p[1])))) / self.high * (self.gh - 1)), 0, self.gh - 1)
        return self.part[j, int((math.degrees(math.atan2(p[0], p[1])) / 360) % 1 * self.gw) % self.gw] < 0.92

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

    def way(self, row, column):
        return unit((column + 0.5) * 360 / self.gw, self.top - row * self.high / (self.gh - 1))

    def crossing(self, j, i, down, right):
        h, w = self.soft.shape

        def look(row, column):
            y, x = clamp(row * h / (self.gh - 1) - 0.5, 0, h - 1.001), (column + 0.5) * w / self.gw - 0.5
            b, a = int(y), math.floor(x)
            g, f, l, r, q = y - b, x - a, a % w, (a + 1) % w, self.soft
            return (q[b, l] * (1 - f) + q[b, r] * f) * (1 - g) + (q[b + 1, l] * (1 - f) + q[b + 1, r] * f) * g

        a, b = self.q[j, i % self.gw], self.q[j + down, (i + right) % self.gw]
        half, up = (a + b) / 2, 1 if b > a else -1
        was = (look(j, i) - half) * up
        if was > 0:
            return 0.1
        for k in range(1, 5):
            v = (look(j + down * k / 4, i + right * k / 4) - half) * up
            if v > 0:
                return clamp((k - 1 + was / min(was - v, -1e-9)) / 4, 0.1, 0.9)
            was = v
        return 0.9

    def weave(self):
        gh, gw = self.gh, self.gw
        p, tone, shade = self.at(), self.tone, self.shade
        P, N, K, X, tri = [p.reshape(-1, 3)], [self.n.reshape(-1, 3)], [self.part.ravel()], [np.c_[tone.reshape(-1, 3), shade.ravel()]], []
        k = np.arange(gh * gw).reshape(gh, gw)
        a, b, c, d = k[:-1], cell(k, 0, 1)[:-1], cell(k, 1, 1)[:-1], k[1:]
        x, y = self.jump
        cuts = x[:-1].astype(int) + cell(y, 0, 1)[:-1] + x[1:] + y[:-1]
        whole, q = cuts < 2, self.q.ravel()
        a, b, c, d = a[whole], b[whole], c[whole], d[whole]
        first = (np.abs(q[a] - q[c]) < np.abs(q[b] - q[d]))[:, None]
        tri += [np.where(first, np.stack([a, d, c], 1), np.stack([a, d, b], 1)), np.where(first, np.stack([a, c, b], 1), np.stack([b, d, c], 1))]
        self.cuts = np.argwhere(~whole)
        soft = self.q
        for _ in range(5):
            soft = np.mean([cell(soft, v, u) for v in (-1, 0, 1) for u in (-1, 0, 1)], 0)
        self.across, self.along = cell(soft, 0, 2) - cell(soft, 0, -2), cell(soft, 2, 0) - cell(soft, -2, 0)
        new, new_n, new_k, new_x, new_t, n = [], [], [], [], [], gh * gw
        for j, i in self.cuts:
            corner = [(j, i), (j, i + 1), (j + 1, i + 1), (j + 1, i)]
            cut = [x[j, i], y[j, (i + 1) % gw], x[j + 1, i], y[j, i]]
            group = [0, 1, 2, 3]
            for s in range(4):
                if not cut[s]:
                    u, v = group[s], group[(s + 1) % 4]
                    group = [min(u, v) if g in (u, v) else g for g in group]
            sides = [(j, i, 0, 1), (j, i + 1, 1, 0), (j + 1, i, 0, 1), (j, i, 1, 0)]
            part = [self.crossing(*o) if cut[s] else 0.5 for s, o in enumerate(sides)]
            on = [(o[0] + o[2] * t, o[1] + o[3] * t) for o, t in zip(sides, part)]
            mid = np.mean(on, 0)
            middle_ = self.way(*mid)

            def side(s, me):
                r, m = corner[me], corner[(s + 1) % 4 if me == s else s]
                if not cut[s]:
                    return (p[r[0], r[1] % gw] + p[m[0], m[1] % gw]) / 2
                mine = self.q[r[0], r[1] % gw]
                grows = mine - self.q[clamp(2 * r[0] - m[0], 0, gh - 1), (2 * r[1] - m[1]) % gw]
                t = abs(on[s][0] - r[0]) + abs(on[s][1] - r[1])
                return self.way(*on[s]) / (mine + (t * grows if abs(grows) < 0.06 * mine else 0))

            mean = [np.mean([self.q[corner[o][0], corner[o][1] % gw] for o in range(4) if group[o] == group[me]]) for me in range(4)]

            def add(at_, o, kind, x_):
                nonlocal n
                new.append(at_); new_n.append(self.n[o]); new_k.append(kind); new_x.append(x_)
                n += 1
                return n - 1

            cells = [(c_[0], c_[1] % gw) for c_ in corner]
            centre, ends = {}, {}
            for me in range(4):
                o = cells[me]
                if group[me] not in centre:
                    centre[group[me]] = add(middle_ / mean[me], o, self.part[o], np.r_[tone[o], shade[o]])
                for s in ((me + 3) % 4, me):
                    key = (s, me if cut[s] else -1)
                    if key not in ends:
                        ends[key] = add(side(s, me), o, self.part[o], np.r_[tone[o], shade[o]])
                m = centre[group[me]]
                new_t += [(k[o], ends[((me + 3) % 4, me if cut[(me + 3) % 4] else -1)], m), (k[o], m, ends[(me, me if cut[me] else -1)])]
            # what is near ends in a quiet side, not in the air
            sides_ = {}
            for s in range(4):
                if not cut[s]:
                    continue
                one, two = s, (s + 1) % 4
                me, other = (one, two) if mean[one] > mean[two] else (two, one)
                if group[me] == group[other]:
                    continue
                o = cells[me]
                e, m = side(s, me), middle_ / mean[me]
                kind = 0.6 if self.part[o] < 0.9 else 0.68
                x1, x2 = np.r_[self.near_tone[o], shade[o] * S["SIDE_TONE"]], np.r_[self.near_tone[o], shade[o] * S["SIDE_TONE"] * 0.85]
                if group[me] not in sides_:
                    sides_[group[me]] = (add(m, o, kind, x1), add(self.back(m, mid, 1 / mean[me], 1 / mean[other]), o, kind, x2))
                # From inside, where the eye leans, a plain cloth from the near edge to the far one: the colours of both
                t = [np.r_[self.near_tone[cells[v]], shade[cells[v]]] for v in (me, other)]
                for v, w in ((me, 0), (other, 1)):
                    if ("cloth", group[v]) not in centre:
                        centre["cloth", group[v]] = add(middle_ / mean[v], cells[v], 0.72, t[w])
                u = [add(e, o, 0.72, t[0]), centre["cloth", group[me]], centre["cloth", group[other]], add(side(s, other), cells[other], 0.72, t[1])]
                new_t += [(u[0], u[1], u[2]), (u[0], u[2], u[3])]
                a_, b_ = sides_[group[me]]
                c_, d_ = add(e, o, kind, x1), add(self.back(e, on[s], np.linalg.norm(e), 1 / mean[other]), o, kind, x2)
                new_t += [(c_, a_, b_), (c_, b_, d_)]
        if new:
            P.append(np.array(new)); N.append(np.array(new_n)); K.append(np.array(new_k)); X.append(np.array(new_x)); tri.append(np.array(new_t))
        self.behind_all(P, N, K, X, tri, n)
        self.points, self.normal, self.kind, self.tri = map(np.concatenate, (P, N, K, tri))
        self.extra = np.concatenate(X)

    def back(self, e, on, near, far):
        """Where the side of a thing ends that begins at `e`: straight back at its left and right, level above the eye, down below it."""
        j, i = clamp(int(round(on[0])), 0, self.gh - 1), int(round(on[1])) % self.gw
        gx, gy = abs(self.across[j, i]), self.along[j, i]
        r = np.linalg.norm(e)
        d, flat = e / r, np.array([e[0], e[1], 0]) / max(math.hypot(e[0], e[1]), 1e-6)
        long = max(0.0, min(S["SIDE"], far - near))
        below = d[2] * far  # how low what is behind it is: down to there, a thing on a table not to the floor
        below = max(below, self.ground) if below < e[2] - 0.03 else self.ground
        ray = d * long
        if gy > 0:  # what is behind is seen over it
            other = flat * long if e[2] > 0 else np.array([0, 0, -min(max(0, e[2] - below), S["DROP"])])
        else:
            other = ray if e[2] > 0 else flat * long
        w = gx / max(gx + abs(gy), 1e-9)
        out = e + ray * w + other * (1 - w)
        out[2] = max(out[2], self.ground)
        # From the eye it must stay hidden behind the thing itself
        l = np.linalg.norm(out)
        if self.far(math.degrees(math.atan2(out[0], out[1])), math.degrees(math.asin(clamp(out[2] / l, -1, 1)))) > l - 0.02:
            return e + ray
        return out

    def behind_all(self, P, N, K, X, tri, n):
        """Floor, walls and ceiling behind everything, for inside; from above the floor, the walls where no picture is, their edge and the ground plate."""
        m = int(S["SIDES"])
        t = np.radians((np.arange(m) + 0.5) * 360 / m)
        way = np.stack([np.sin(t), np.cos(t)], 1)
        far = way * self.wall.reshape(m, -1).max(1)[:, None]
        line = way * self.outline.reshape(m, -1).mean(1)[:, None]
        # its corners exactly where two walls meet
        which = self.which.reshape(m, -1)[:, self.gw // m // 2]
        for k in range(m):
            a_, b_ = which[k], which[(k + 1) % m]
            if a_ == b_ or a_ < 0 or b_ < 0:
                continue
            (n1, f1), (n2, f2) = self.planes[a_], self.planes[b_]
            det = n1[0] * n2[1] - n1[1] * n2[0]
            if abs(det) < 0.3:
                continue
            at_ = np.array([-f1 * n2[1] + f2 * n1[1], -f2 * n1[0] + f1 * n2[0]]) / det
            o_ = k if np.linalg.norm(at_ - line[k]) < np.linalg.norm(at_ - line[(k + 1) % m]) else (k + 1) % m
            if np.linalg.norm(at_ - line[o_]) < 0.3:
                line[o_] = at_
        openings = self.open.reshape(m, -1).any(1)
        lo_, hi_, cut = self.ground, self.ceiling, self.cut
        s, o = np.arange(m), (np.arange(m) + 1) % m

        def inwards(out):
            v = np.roll(out, -1, 0) - np.roll(out, 1, 0)
            v = np.stack([-v[:, 1], v[:, 0]], 1)
            return v * -np.sign((v * out).sum(1, keepdims=True)) / np.maximum(np.linalg.norm(v, axis=1, keepdims=True), 1e-6)

        ring = lambda xy, z: np.c_[xy, np.full(m, z)]

        def strip(rows, normals, kind, colours, keep=None):
            nonlocal n
            for r in range(len(rows) - 1):
                e, f = n + r * m, n + (r + 1) * m
                q = np.ones(m, bool) if keep is None else keep
                tri.extend([np.stack([e + s, f + s, f + o], 1)[q], np.stack([e + s, f + o, e + o], 1)[q]])
            P.extend(rows); N.extend(normals); K.append(np.full(m * len(rows), kind)); X.extend(colours)
            n += m * len(rows)

        up, down = np.tile([0, 0, 1.0], (m, 1)), np.tile([0, 0, -1.0], (m, 1))
        rings = (0, 0.15, 0.3, 0.45, 0.6, 0.75, 0.88, 1)

        def floor_colour(xy):
            g = self.over(xy)
            return np.c_[quiet(g[:, :3]), 1 - S["CONTACT"] * g[:, 3]]

        strip([ring(line * f, lo_) for f in rings], [up] * 8, 0.45, [floor_colour(line * f) for f in rings])
        # inside only: as far as anything was seen
        side = quiet(self.wall_tone.reshape(m, -1, 3).mean(1))
        top = quiet(np.tile(self.wall_tone.mean(0), (m, 1)))  # nobody saw the ceiling: the walls go on
        v = np.c_[inwards(far), np.zeros(m)]
        strip([ring(far, lo_), ring(far, hi_)], [v] * 2, 0.35, [np.c_[side, np.full(m, 0.8)], np.c_[side, np.ones(m)]])
        strip([ring(far * f, hi_) for f in (0, 0.6, 1)], [down] * 3, 0.35, [np.c_[top * (1 - f) + side * f, np.ones(m)] for f in (0, 0.4, 1)])
        strip([ring(line, lo_), ring(far, lo_)], [up] * 2, 0.35, [np.c_[side * 0.8, np.ones(m)]] * 2)
        # from above only
        v = np.c_[inwards(line), np.zeros(m)]
        shut = ~(openings | openings[o])
        for k in range(m):  # no lonely posts
            if shut[k] and not shut[k - 1]:
                run = next((z for z in range(m) if not shut[(k + z) % m]), m)
                if run < m and np.linalg.norm(line[(k + run) % m] - line[k]) < S["POST"]:
                    shut[(k + np.arange(run)) % m] = False
        low = S["LOW_LIGHT"]
        strip([ring(line, lo_), ring(line, lo_ + 0.7), ring(line, cut)], [v] * 3, 0.25, [np.c_[side, np.full(m, z)] for z in (low, 1, 1)], shut)
        edge = line - v[:, :2] * S["WALL_THICK"]
        cap = np.tile([S["CAP"], S["CAP"] * 1.02, S["CAP"], 1], (m, 1))
        strip([ring(line, cut), ring(edge, cut)], [v] * 2, 0.15, [cap] * 2, shut)
        plate = np.tile([S["PLATE"], S["PLATE"] * 1.08, S["PLATE"] * 1.04, 1], (m, 1))
        strip([ring(line, lo_), ring(edge, lo_)], [up] * 2, 0.05, [plate * (1.5, 1.5, 1.5, 1)] * 2)
        strip([ring(edge, lo_), ring(edge, lo_ - S["PLATE_THICK"])], [-v] * 2, 0.05, [plate] * 2)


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


def raster(shape, cam):
    """Which triangle is in front at each pixel (-1 = none), and the weights of its corners. Near plane 5 cm."""
    out = np.linalg.norm(cam.p)
    x = clamp((out - C["LEAVE_FROM"]) / (C["LEAVE_TO"] - C["LEAVE_FROM"]), 0, 1)
    leave = -1.01 + 1.05 * x * x * (3 - 2 * x)
    middle, n = shape.points[shape.tri].mean(1), shape.normal[shape.tri].mean(1)
    way = cam.p - middle
    n = n / np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-9) * (way / np.linalg.norm(way, axis=1, keepdims=True))
    kind, cl = shape.kind[shape.tri].mean(1), x * x * (3 - 2 * x)
    thing = ((kind > 0.75) & (kind < 0.92)) | ((kind > 0.5) & (kind < 0.64))
    edge = shape.points[shape.tri]
    e = np.cross(edge[:, 1] - edge[:, 0], edge[:, 2] - edge[:, 0])
    slant = np.abs((e * middle).sum(1)) / np.maximum(np.linalg.norm(e, axis=1) * np.linalg.norm(middle, axis=1), 1e-12)
    out = (kind > 0.3) & (kind < 0.4) & (cl > 0.02) | (kind < 0.3) & (cl < 0.5) | ~thing & (n.sum(1) < leave) | thing & (kind > 0.75) & (slant < 0.16 * cl)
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
    back = np.where(shape.kind[shape.tri[ids, 0]] < 0.75, 0.06, 0.0)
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
