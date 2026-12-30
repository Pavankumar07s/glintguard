"""The join of a floor lap, as FloorPano.kt does it on the phone (docs/ROOMVIEW.md, 5.12). picture(lap) is the way in.

The Kotlin is a copy of this, function by function; tools/test_floor.py holds the constants of both together and joins a made-up lap.
 - The sensor is the measure. Corners seen in two views, the joints between tiles and the room picture move the views from there.
 - A place seen in two views is only told to lie ON the floor if it behaves like floor. Otherwise its height is left open, and only the part of
   the miss that no height can explain counts: a bed, a desk and chairs would pull the views apart.
 - A place of the room picture counts only as well as its distance is known: tight on the floor, loose on furniture and walls.
 - Which view may show a place, and whether a place is floor at all, is judged for each view on its own.
 - Where nobody saw floor there is a plain tone that fits beside it, never a made-up pattern.
 - The check looks for steps that somebody would see, and compares two halves of the measurements where floor is painted.
Lengths in metres, origin = the eye, x to the right of the turn's start, y ahead, z up. Pixel centres at + 0.5.
"""
import math, time
import cv2, numpy as np

RAD = math.pi / 180
ARM, REACH, LEAST, FAR, EDGE = 0.33, 3.2, 0.34, 3.3, 14
NEAR = 0.27  # m from the middle: as near to the feet as floor is shown (the solve begins at LEAST: there are feet)
SIDE = 5.6
NOISY = 0.007
AGAIN = 0.15
LIKE = 0.25  # from here on the likeness to the band says where the lap begins
GREY = np.array([0.3, 0.6, 0.1], np.float32)
SD = np.array([1.0 * RAD, 0.5 * RAD, 0.4 * RAD, 0.07, 0.07, 0.05])          # yaw, tilt, roll, x, y, z against the sensor and the arm
SMOOTH = np.array([0.3 * RAD, 0.5 * RAD, 0.4 * RAD, 0.03, 0.03, 0.02])      # from view to view
# what all views share, and how far it may be from nothing: arm longer, hand aside, phone higher, everything turned, tilted, rolled, the turn's
# middle elsewhere (x, y), and the sensor drifting on the way round
COMMON = np.array([0.15, 0.06, 0.12, 1.2 * RAD, 0.8 * RAD, 0.5 * RAD, 0.12, 0.12, 1.5 * RAD])
APART = 14.0  # mm


class Lap:
    """views: list of RGB uint8 (upright); told: rows of the sensor; spin: rad the camera turns on while one picture is read, left to right.
    band: RGB uint8, seen: bool, far: metres on any grid of the whole band; ground: height of the floor (-1.5)."""

    def __init__(self, views, told, spin, focal, band, seen, far, top, high, ground, outline=None):
        self.views, self.told, self.spin, self.focal = views, np.asarray(told, float), np.asarray(spin, float), float(focal)
        self.band, self.seen, self.far, self.top, self.high, self.ground, self.outline = band, seen, far, top, high, float(ground), outline
        self.h, self.w = views[0].shape[:2]
        self.m = len(views)
        self.shiny = True  # the floor shows the torch itself
        self.loose = np.zeros(self.m, bool)  # views that hang on nothing: they show no floor (see groups)
        self.black, self.white = np.zeros(3, np.float32), np.ones(3, np.float32)  # what the dark adds to every colour, see even
        self.b = np.arctan2(self.told[:, 2, 0], self.told[:, 2, 1])
        self.p = np.stack([0 * self.b, 0 * self.b, 0 * self.b, ARM * np.sin(self.b), ARM * np.cos(self.b), 0 * self.b], 1)
        self.free = np.zeros(len(COMMON))
        c, s_, o, e = np.cos(self.b), np.sin(self.b), 0 * self.b, 0 * self.b + 1
        when = np.arange(self.m) / max(1, self.m - 1) - 0.5
        # [m, 6, common]: how the poses follow what all share
        self.J = np.stack([np.stack(q, 1) for q in ((o, o, o, e, o, o, o, o, when), (o, o, o, o, e, o, o, o, o), (o, o, o, o, o, e, o, o, o),
                                                    (s_, c, o, ARM * c, o, o, e, o, o), (c, -s_, o, -ARM * s_, o, o, o, e, o), (o, o, e, o, o, o, o, o, o))], 1)
        self.halves = [np.float32(cv2.resize(v, (self.w // 2, self.h // 2), interpolation=cv2.INTER_AREA) @ GREY) / 255 for v in views]
        # how noisy the pictures are; against noise they are looked at a little softer
        v = np.concatenate([cv2.resize((g - cv2.GaussianBlur(g, (0, 0), 2)) ** 2, (g.shape[1] // 16, g.shape[0] // 16), interpolation=cv2.INTER_AREA).ravel() for g in self.halves[::3]])
        self.noise = float(np.sqrt(np.quantile(v, 0.25)))
        self.fine = [cv2.GaussianBlur(g, (0, 0), 1.1) for g in self.halves] if self.noise > NOISY else self.halves

    # ---- geometry, for many points at once: k = the view of each point (or one view), p = the poses of all views
    def rows(self, p):
        r, u, f = self.told[:, 0], self.told[:, 1], self.told[:, 2]
        ct, st, cr, sr = (q[:, None] for q in (np.cos(p[:, 1]), np.sin(p[:, 1]), np.cos(p[:, 2]), np.sin(p[:, 2])))
        u, f = u * ct - f * st, f * ct + u * st
        r, u = r * cr + u * sr, u * cr - r * sr
        return np.stack([r, u, f], 1)

    def ray(self, k, px, py, p, m=None):
        """Where the camera stood, and how far to the side its look goes for one metre up: place = at + slope * (z - z of the camera)."""
        m = self.rows(p) if m is None else m
        x, y = (px + 0.5 - self.w / 2) / self.focal, -(py + 0.5 - self.h / 2) / self.focal
        q = m[k]
        d = [x * q[..., 0, c] + y * q[..., 1, c] + q[..., 2, c] for c in range(3)]
        a = p[k, 0] + self.spin[k] * ((px + 0.5) / self.w - 0.5)
        c, s = np.cos(a), np.sin(a)
        z = np.minimum(d[2], -1e-3)
        return np.stack([(d[0] * c + d[1] * s) / z, (d[1] * c - d[0] * s) / z], -1)

    def lobes(self, k, px, py):
        """How near a pixel looks to straight down: there a shiny floor shows the torch, sharply or as a wide glow."""
        z = self.rows(self.p)[k][:, 2]
        x, y = (px + 0.5 - self.w / 2) / self.focal, -(py + 0.5 - self.h / 2) / self.focal
        d = np.arccos(np.clip(-(x * z[0] + y * z[1] + z[2]) / np.sqrt(x * x + y * y + 1), -1, 1)) / RAD
        return np.exp(-0.5 * (d / 4) ** 2), np.exp(-0.5 * (d / 9) ** 2), np.exp(-0.5 * (d / 18) ** 2)

    def onto(self, k, px, py, p, z):
        s = self.ray(k, px, py, p)
        return p[k][..., 3:5] + s * (np.asarray(z) - p[k][..., 5])[..., None]

    def back(self, k, x, y, z, p, m=None):
        """Places of the room into the view: px, py, distance (negative = behind)."""
        m = self.rows(p) if m is None else m
        q, pk, sp = m[k], p[k], self.spin[k]
        dx, dy, dz = x - pk[..., 3], y - pk[..., 4], z - pk[..., 5]
        px = np.full(np.shape(dx), self.w / 2 - 0.5)
        for _ in range(3):
            a = -(pk[..., 0] + sp * (np.clip((px + 0.5) / self.w, 0, 1) - 0.5))
            c, s = np.cos(a), np.sin(a)
            ex, ey = dx * c + dy * s, dy * c - dx * s
            v = [ex * q[..., j, 0] + ey * q[..., j, 1] + dz * q[..., j, 2] for j in range(3)]
            w = np.where(v[2] > 0.05, v[2], 0.05)
            px = self.w / 2 + self.focal * v[0] / w - 0.5
        return px, self.h / 2 - self.focal * v[1] / w - 0.5, np.where(v[2] > 0.05, np.sqrt(dx * dx + dy * dy + dz * dz), -1)

    def box(self, k, n):
        """The part of a square of n pixels that this view can reach: rows and columns."""
        t = np.linspace(EDGE, 1, 9)
        x = np.concatenate([np.linspace(EDGE, self.w - EDGE, 9), np.full(9, EDGE), np.full(9, self.w - EDGE), np.linspace(EDGE, self.w - EDGE, 9)])
        y = np.concatenate([np.full(9, EDGE), np.linspace(EDGE, self.h - EDGE, 9), np.linspace(EDGE, self.h - EDGE, 9), np.full(9, self.h - EDGE)])
        s = self.ray(k, x, y, self.p)
        drop = self.ground - self.p[k, 5]
        far = np.hypot(*s.T)
        s = s * np.minimum(1, math.sqrt(FAR ** 2 - drop ** 2) / np.maximum(-drop * far, 1e-6))[:, None]
        q = self.p[k, 3:5] + s * drop
        # the far edge is a bow, not a line
        lo, hi = q.min(0) - 0.12, q.max(0) + 0.12
        a = np.clip(np.floor((lo / SIDE + 0.5) * n).astype(int), 0, n)
        b = np.clip(np.ceil((hi / SIDE + 0.5) * n).astype(int), 0, n)
        a = a // 4 * 4
        return slice(a[1], b[1]), slice(a[0], b[0])

    def lay(self, k, X, Y, Z, img, how=cv2.INTER_LINEAR, every=4):
        """The view at these places: colours, where it has any, px, py. Every 4th place is worked out, between them straight on."""
        h, w = X.shape
        if every > 1 and min(h, w) > 4 * every:
            t = lambda a: a if np.ndim(a) == 0 else np.pad(a, ((0, every), (0, every)), "edge")[::every, ::every]
            u, v = np.meshgrid(np.arange(w, dtype=np.float32) / every, np.arange(h, dtype=np.float32) / every)
            px, py, far = (cv2.remap(np.float32(a), u, v, cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE) for a in self.back(k, t(X), t(Y), t(Z), self.p))
        else:
            px, py, far = (np.float32(a) for a in self.back(k, X, Y, Z, self.p))
        ok = (far > 0) & (far < FAR) & (px > EDGE) & (px < self.w - EDGE) & (py > EDGE) & (py < self.h - EDGE)
        if self.loose[k]:
            ok = np.zeros_like(ok)
        s = img.shape[1] / self.w
        return cv2.remap(img, np.float32((px + 0.5) * s - 0.5), np.float32((py + 0.5) * s - 0.5), how, borderMode=cv2.BORDER_REPLICATE), ok, px, py


def axis(n):
    return ((np.arange(n) + 0.5) / n - 0.5) * SIDE


def small_blur(a, s):
    """A wide blur done on a smaller picture."""
    k = max(1, int(s / 3))
    if k == 1:
        return cv2.GaussianBlur(a, (0, 0), s)
    h, w = a.shape[:2]
    q = cv2.resize(a, (max(1, w // k), max(1, h // k)), interpolation=cv2.INTER_AREA)
    return cv2.resize(cv2.GaussianBlur(q, (0, 0), s / k), (w, h), interpolation=cv2.INTER_LINEAR)


def calm(g, ok, s=12.0, least=0.006):
    """Only the detail, equally strong everywhere: light doesn't count. Nothing weaker than [least] is made strong: that is noise."""
    m = ok.astype(np.float32)
    w = np.maximum(small_blur(m, s), 1e-3)
    d = (g - small_blur(g * m, s) / w) * m
    v = np.sqrt(small_blur(d * d, s) / w)
    return np.float32(np.clip(d / np.maximum(v, least), -4, 4) * m)


def bytes_of(c):
    return np.uint8(np.clip(c * 32 + 128, 0, 255))


def follow(A, B, mask, many, gap, win, deep, reach):
    """Corners of A found again in B, there and back."""
    q = cv2.goodFeaturesToTrack(A, many, 0.02, gap, mask=mask, blockSize=7)
    if q is None:
        return np.zeros((0, 2)), np.zeros((0, 2))
    t, s1, _ = cv2.calcOpticalFlowPyrLK(A, B, q, None, winSize=(win, win), maxLevel=deep)
    b, s2, _ = cv2.calcOpticalFlowPyrLK(B, A, t, None, winSize=(win, win), maxLevel=deep)
    q, t, b = q[:, 0], t[:, 0], b[:, 0]
    i = np.round(t).astype(int)
    ok = (s1[:, 0] > 0) & (s2[:, 0] > 0) & (np.hypot(*(q - b).T) < 0.7) & (np.hypot(*(q - t).T) < reach)
    ok &= (i[:, 0] >= 0) & (i[:, 0] < A.shape[1]) & (i[:, 1] >= 0) & (i[:, 1] < A.shape[0])
    return q[ok], t[ok]


class Band:
    """The lower part of the band in grey, 2048 wide, and where in the room each of its pixels is."""
    W = 2048

    def __init__(self, lap):
        W, top, high = self.W, lap.top, lap.high
        h = int(high / 360 * W)
        j0 = int(max(0.0, (top + 8) / high) * h)  # nothing above -8 degrees is in a view that looks down
        el = (top - (np.arange(j0, h) + 0.5) / h * high) * RAD
        rel, el = np.meshgrid((np.arange(W) + 0.5) / W * 2 * np.pi, el)
        g = cv2.resize(np.float32(lap.band @ GREY) / 255, (W, h), interpolation=cv2.INTER_AREA)[j0:]
        s = cv2.resize(lap.seen.astype(np.uint8), (W, h), interpolation=cv2.INTER_NEAREST)[j0:]
        r = cv2.resize(np.float32(lap.far), (W, h), interpolation=cv2.INTER_NEAREST)[j0:]
        self.p = np.stack([np.sin(rel) * np.cos(el), np.cos(rel) * np.cos(el), np.sin(el)], -1) * r[..., None]
        self.ok = (cv2.erode(np.pad(s, ((0, 1), (0, 0))), np.ones((9, 9), np.uint8))[:-1] > 0) & (r > 0)
        self.floor = self.p[..., 2] < lap.ground + 0.03
        # next to an edge in distance nobody knows on which side a corner lies
        l = np.log(np.maximum(r, 0.05))
        k = np.ones((9, 9), np.uint8)
        self.edge = cv2.dilate(l, k) - cv2.erode(l, k) > 0.25
        # in which directions something stands at the band's lower end: 720 parts of the turn, how high above the floor (m)
        s2, z = np.pad(self.ok, ((0, 1), (0, 0))), np.pad(self.p[..., 2], ((0, 1), (0, 0)))
        last = len(s2) - 1 - np.argmax(s2[::-1], 0)
        up = np.where(s2.any(0), z[np.maximum(last - 2, 0), np.arange(W)] - lap.ground, 0)
        up = np.sort(up[np.arange(720)[:, None] * W // 720 + np.arange(3)], 1)[:, 1]
        self.thing = cv2.blur(np.float32(np.concatenate([up[-8:], up, up[:8]]) > 0.15)[None], (9, 1))[0, 8:-8]
        self.calm = calm(g, self.ok, 14)
        self.grey = bytes_of(self.calm)

    def for_floor(self, x, y):
        """What speaks for floor at a place of the floor's plane, before the views are asked: near the feet and where the band shows floor
        something, where a thing stands in the band the less the nearer to it."""
        t = self.thing[(np.arctan2(x, y) / (2 * np.pi) % 1 * 720).astype(int) % 720]
        return 1.2 - t * 3.0 * np.clip((np.hypot(x, y) - 0.9) / 1.1, 0, 1)

    def cols(self, lap, k, wide):
        mid = int((lap.b[k] + lap.p[k, 0]) / (2 * np.pi) * self.W) % self.W
        return (mid + np.arange(-wide, wide)) % self.W

    def match(self, lap, k, first):
        """Corners of the band found again in a view laid on the band's surface: places, pixels of the view, on the floor or not."""
        c = self.cols(lap, k, 420)
        P, ok = self.p[:, c], self.ok[:, c]
        g, mine, px, py = lap.lay(k, P[..., 0], P[..., 1], P[..., 2], lap.halves[k])  # places beside an edge in distance come out wrong; they aren't used
        both = cv2.erode((mine & ok & ~self.edge[:, c]).astype(np.uint8), np.ones((7, 7), np.uint8))
        none = np.zeros((0, 3)), np.zeros((0, 2)), np.zeros(0, bool)
        if both.sum() < 600:
            return none
        q, t = follow(self.grey[:, c], bytes_of(calm(g, mine, 14)), both, 120, 9, 31 if first else 21, 3 if first else 1, 45 if first else 12)
        if not len(q):
            return none
        i, j = np.round(t).astype(int), np.round(q).astype(int)
        good = mine[i[:, 1], i[:, 0]]
        q, t, j = q[good], t[good], j[good]
        if not len(q):
            return none
        at = lambda a: cv2.remap(np.float32(a), np.float32(t[:, :1]), np.float32(t[:, 1:]), cv2.INTER_LINEAR)[:, 0]
        return P[j[:, 1], j[:, 0]], np.stack([at(px), at(py)], 1), self.floor[:, c][j[:, 1], j[:, 0]]


class Start:
    """How much the views look like the band where they would lie, for a turn and a step of the whole lap (and a drift of the sensor on the way)."""

    def __init__(self, lap, band):
        pts, val, idx = [], [], []
        soft = cv2.GaussianBlur(band.calm, (0, 0), 3)
        for k in range(lap.m):
            c = band.cols(lap, k, 208)[k % 2 * 6::12]
            s = band.ok[4::11, c]
            pts.append(band.p[4::11, c][s]); idx.append(np.full(int(s.sum()), k)); val.append(soft[4::11, c][s])
        self.pts, self.val, self.idx = np.concatenate(pts), np.concatenate(val), np.concatenate(idx)
        whole = np.ones((lap.h // 8, lap.w // 8), bool)
        self.look = np.concatenate([cv2.GaussianBlur(calm(cv2.resize(h, (lap.w // 8, lap.h // 8), interpolation=cv2.INTER_AREA), whole, 8), (0, 0), 1.0) for h in lap.halves])
        self.lap, self.start, self.tried = lap, lap.p.copy(), 0
        self.when = np.arange(lap.m) / max(1, lap.m - 1) - 0.5

    def moved(self, a, x, y, drift=0.0, arm=0.0):
        q, s = self.start.copy(), self.start.copy()
        s[:, 3] += arm * np.sin(self.lap.b); s[:, 4] += arm * np.cos(self.lap.b)
        q[:, 0] += a + drift * self.when
        q[:, 3], q[:, 4] = s[:, 3] * math.cos(a) + s[:, 4] * math.sin(a) + x, s[:, 4] * math.cos(a) - s[:, 3] * math.sin(a) + y
        return q

    def alike(self, q, each=False):
        """q: turn, two steps, drift; or, for [each], the poses of all views: then what every view says, and how much of the band it sees."""
        lap, H = self.lap, self.lap.h // 8
        self.tried += 1
        px, py, far = lap.back(self.idx, self.pts[:, 0], self.pts[:, 1], self.pts[:, 2], q if each else self.moved(*q))
        m = (far > 0) & (px > 20) & (px < lap.w - 20) & (py > 20) & (py < lap.h - 20)
        if not m.any():  # the band and the views have nothing in common
            return (np.zeros(lap.m), np.zeros(lap.m)) if each else -1.0
        c = cv2.remap(self.look, np.float32((px[m] + 0.5) / 8 - 0.5)[:, None], np.float32((py[m] + 0.5) / 8 - 0.5 + H * self.idx[m])[:, None], cv2.INTER_LINEAR)[:, 0]
        b, k = self.val[m], self.idx[m]
        bc, cc, bb = (np.bincount(k, x, minlength=lap.m) for x in (b * c, c * c, b * b))
        r = bc / np.sqrt(np.maximum(cc * bb, 1e-9))
        n = np.minimum(np.bincount(k, minlength=lap.m) / 150, 1)
        if each:
            return r, n
        # every view has the same say, however strong its pattern; and nobody jumps: 0.25 m or 2.5 degrees cost as much as 0.03 of likeness
        return float((r * n).sum() / max(n.sum(), 1)) - 0.03 * ((q[1] ** 2 + q[2] ** 2) / 0.0625 + (q[0] / (2.5 * RAD)) ** 2 * 0.5 + (q[3] / (3 * RAD)) ** 2 * 0.5 + (q[4] / 0.15) ** 2 * 0.3)


def begin(lap, band, say, like=None):
    """One turn, one step and one drift for the whole lap: whoever holds the phone may have stepped aside. Coarse first, then a few steps downhill."""
    s = Start(lap, band)
    still = s.alike((0, 0, 0, 0, 0))
    ones = []
    for a in (-4, -2, 0, 2, 4):
        for x in range(-2, 3):
            for y in range(-2, 3):
                q = (a * RAD, x * 0.2, y * 0.2, 0.0, 0.0)
                ones.append((s.alike(q), *q))
    ends = []
    for best in sorted(ones)[-2:]:
        d = np.array([1.0 * RAD, 0.1, 0.1, 1.5 * RAD, 0.1])
        for _ in range(4):
            for _ in range(2):
                was = best
                for ax in range(5):
                    for g in (-1, 1):
                        q = np.array(best[1:]); q[ax] += g * d[ax]
                        best = max(best, (s.alike(q), *q))
                if best is was:
                    break
            d = d / 2
        ends.append(best)
    best = max(ends)
    sure = best[0] >= (LIKE if like is None else max(like, still + 0.05))  # else the views don't look like the band at all (another light, nearly no overlap): the sensor stays the start
    if sure:
        lap.p = s.moved(*best[1:])
    say(f"  start: alike {still:.2f}, best {best[0]:.2f} (turned {best[1] / RAD:.1f}, drift {best[4] / RAD:.1f} deg, moved {100 * best[2]:.0f}, {100 * best[3]:.0f} cm, arm {ARM + best[5]:.2f} m), {s.tried} tries of {len(s.pts)} points; others",
        [round(e[0], 2) for e in ends], "" if sure else "- not believed, the sensor alone is the start")
    return sure


def one_tile_on(lap, band, say):
    """On tiles a few neighbouring views can hang together well and yet lie one tile further on: every joint meets, only the band knows better.
    Would a group of neighbours look clearly more like the band if it were moved, all by the same step? Then it is moved."""
    s = Start(lap, band)
    r0, n = s.alike(lap.p, True)
    low = (r0 < 0.5) & (n > 0.5)
    if not (low & np.roll(low, 1)).any():
        return False
    g, c = np.arange(-11, 12), 0.03
    to = [(x * c, y * c) for y in g for x in g if x * x + y * y <= 130]
    s.pts, s.val, s.idx = s.pts[::2], s.val[::2], s.idx[::2]
    R = np.full((len(g), len(g), lap.m), -1.0)
    for x, y in to:
        q = lap.p.copy(); q[:, 3] += x; q[:, 4] += y
        R[int(round(y / c)) + 11, int(round(x / c)) + 11] = s.alike(q, True)[0]
    # neighbours need not agree to the last 3 cm
    R = np.stack([cv2.dilate(R[..., k], np.ones((3, 3))) for k in range(lap.m)], -1)
    away = np.hypot(*np.meshgrid(g, g)) * c
    gain = ((R - np.maximum(r0, 0)) * n - 0.10).reshape(-1, lap.m)  # against staying where it is; moving costs
    gain[(away < 0.08).ravel()] = -1.0
    gain = np.concatenate([np.zeros((1, lap.m)), gain])  # state 0: stays
    # the best state for every view round the circle, a change of state costs 0.3
    best, frm = np.zeros(len(gain)), []
    for k in list(range(lap.m)) * 2:
        top = int(best.argmax())
        change = best[top] - 0.3 > best
        frm.append(np.where(change, top, np.arange(len(gain))))
        best = np.where(change, best[top] - 0.3, best) + gain[:, k]
    at, state = int(best.argmax()), np.zeros(2 * lap.m, int)
    for t in range(2 * lap.m - 1, -1, -1):
        state[t] = at
        at = int(frm[t][at])
    half = lap.m // 2
    state = np.array([state[k + lap.m] if k < half else state[k] for k in range(lap.m)])  # from the middle of the two rounds
    moved = False
    for q in set(state.tolist()) - {0}:
        v = np.nonzero(state == q)[0]
        y, x = (q - 1) // len(g), (q - 1) % len(g)
        new = R[y, x, v]
        if len(v) < 2 or new.mean() < 0.5 or (new - r0[v]).mean() < 0.25:
            continue
        lap.p[v, 3] += (x - 11) * c; lap.p[v, 4] += (y - 11) * c
        moved = True
        say(f"  views {v.tolist()} lay {100 * math.hypot(x - 11, y - 11) * c:.0f} cm off, moved: they look like the band now ({r0[v].mean():.2f} -> {new.mean():.2f})")
    return moved


class Points:
    """What the solve hangs on.
    at3: the same corner in a view and the two after it, (n, 3, 2) px, and has: which of the two were found; i: the first view.
    on: what speaks for floor there before the views are asked.
    k, room, at, floor: view, place in the room, pixel, on the floor or not, for corners of the band.
    lines: pieces of long straight lines on the floor (joints), see Lines."""

    def __init__(self, i, at3, has, on, k, room, at, floor, lines=None):
        self.i, self.at3, self.has, self.on, self.k, self.room, self.at, self.floor = i, at3, has, on, k, room, at, floor
        self.lines = lines or Lines()

    def some(self, a, b, c=None):
        l = self.lines
        if c is not None and len(l.k):
            l = Lines(l.k[c], l.px[c], l.sd[c], l.c[c], l.at)
        return Points(self.i[a], self.at3[a], self.has[a], self.on[a], self.k[b], self.room[b], self.at[b], self.floor[b], l)


class Lines:
    """Pieces of straight lines: k = the view, px = where in it, sd = m across the line, c = which line. at: the lines, angle of the normal and how
    far from the middle."""

    def __init__(self, k=(), px=(), sd=(), c=(), at=()):
        self.k, self.px, self.sd, self.c = np.asarray(k, int), np.asarray(px, float).reshape(-1, 2), np.asarray(sd, float), np.asarray(c, int)
        self.at = np.asarray(at, float).reshape(-1, 2)


def tiles(at, weight):
    """Do the lines make a grid of squares? angle, first line of each way, side (m), and for every line its way (0, 1; -1 = not in it) and its
    number. None if not at least three lines more than the grid itself needs agree."""
    if len(at) < 5:
        return None
    a = at[:, 0] % (np.pi / 2)
    best = None
    for q in a:  # the direction most of them have, up to quarter turns
        d = (a - q + np.pi / 4) % (np.pi / 2) - np.pi / 4
        s = (weight * (np.abs(d) < 4 * RAD)).sum()
        if best is None or s > best[0]:
            best = s, (q + (d * weight * (np.abs(d) < 4 * RAD)).sum() / max(s, 1e-9)) % (np.pi / 2)
    turn = best[1]
    k = np.round((at[:, 0] - turn) / (np.pi / 2)).astype(int)
    fits = np.abs(at[:, 0] - turn - k * np.pi / 2) < 4 * RAD
    way = np.where(fits, k % 2, -1)
    rho = np.where(k % 4 >= 2, -at[:, 1], at[:, 1])  # the normal the other way round
    good = None
    for g in np.arange(1.30, 0.249, -0.01):
        num, off, first = np.zeros(len(at), int), np.full(len(at), 9.0), [0.0, 0.0]
        for w in (0, 1):
            m = way == w
            if not m.any():
                continue
            z = np.exp(2j * np.pi * rho[m] / g) * weight[m]
            r0 = np.angle(z.sum()) / (2 * np.pi) * g
            num[m] = np.round((rho[m] - r0) / g).astype(int)
            off[m], first[w] = np.abs(rho[m] - r0 - num[m] * g), r0
        in_ = off < min(0.09 * g, 0.05)
        ways = [len(set(num[in_ & (way == w)])) for w in (0, 1)]
        free = sum(ways) - sum(q > 0 for q in ways) - 1
        share = weight[in_].sum() / max(weight.sum(), 1e-9)
        if free < 3 or share < 0.8 or max(ways) < 3:
            continue
        miss = float((off[in_] * weight[in_]).sum() / weight[in_].sum() / g)
        if good is None or miss < 0.4 * good[0]:  # the largest squares that fit; smaller ones only if they fit much better
            good = miss, g, first, np.where(in_, way, -1), num
    if good is None:
        return None
    _, g, first, way, num = good
    return np.array([turn, first[0], first[1], g]), way, num, k


GRID = 0.4 * RAD, 0.006  # how exactly tiles are laid


def held(lap):
    """What keeps the poses near the sensor: a matrix over (the poses less the first ones, what all share)."""
    m, g = lap.m, len(COMMON)
    D = np.concatenate([np.eye(6 * m), -lap.J.reshape(6 * m, g)], 1)
    S = np.zeros((6 * m - 6, 6 * m))
    S[np.arange(6 * m - 6), np.arange(6 * m - 6)], S[np.arange(6 * m - 6), np.arange(6, 6 * m)] = -1, 1
    Q = (D.T * np.tile(1 / SD ** 2, m)) @ D + ((S @ D).T * np.tile(1 / SMOOTH ** 2, m - 1)) @ (S @ D)
    Q[np.arange(6 * m, 6 * m + g), np.arange(6 * m, 6 * m + g)] += 1 / COMMON ** 2
    return Q


def solve(lap, first, p, pts, wide, px_wide, rounds=12):
    """Gauss-Newton over all views, what they share, and the lines of the floor. Gives the poses, and for every corner how surely it is floor."""
    m, small = lap.m, 1e-5
    G, li = 6 * m, 6 * m + len(COMMON)
    ln = pts.lines
    # joints of tiles: all at right angles and equally far apart
    net = tiles(ln.at, np.sqrt(np.bincount(ln.c, minlength=len(ln.at)))) if len(ln.at) else None
    size = li + 2 * len(ln.at) + (4 if net else 0)
    A, y0 = np.zeros((0, size - li)), np.zeros(0)
    if net:
        x_net, way, num, quarter = net
        A, y0 = [], []
        o = 2 * len(ln.at)
        for i in np.nonzero(way >= 0)[0]:
            r = np.zeros(size - li); r[2 * i], r[o] = 1 / GRID[0], -1 / GRID[0]
            A.append(r); y0.append(quarter[i] * np.pi / 2 / GRID[0])
            r = np.zeros(size - li); r[2 * i + 1] = (-1 if quarter[i] % 4 >= 2 else 1) / GRID[1]; r[o + 1 + way[i]], r[o + 3] = -1 / GRID[1], -num[i] / GRID[1]
            A.append(r); y0.append(0.0)
        A, y0 = np.array(A), np.array(y0)
    Q = held(lap)
    free, at = lap.free.copy(), ln.at.copy()
    who = (pts.i[:, None] + np.arange(3)) % m  # n, 3
    n = len(pts.i)
    has = np.repeat(pts.has, 2, 1).astype(float)  # n, 4
    ground = np.full(len(ln.k), lap.ground)

    def parts(q):
        r = lap.rows(q)
        P, S = [], []
        for c in range(3):
            s = lap.ray(who[:, c], pts.at3[:, c, 0], pts.at3[:, c, 1], q, r)
            P.append(q[who[:, c], 3:5] + s * (lap.ground - q[who[:, c], 5])[:, None]); S.append(s)
        px, py, _ = lap.back(pts.k, *pts.room.T, q, r)
        return P, S, np.stack([px, py], 1) - pts.at, lap.onto(ln.k, ln.px[:, 0], ln.px[:, 1], q, ground)
    spread = np.where(pts.floor, 0.02, 0.12)
    p = p.copy()
    for it in range(rounds):
        P, S, c, V = parts(p)
        e = np.concatenate([P[0] - P[1], P[0] - P[2]], 1) / wide * has
        g = np.concatenate([S[0] - S[1], S[0] - S[2]], 1) * has
        long = np.maximum(np.linalg.norm(g, axis=1, keepdims=True), 1e-9)
        g /= long
        off = e - g * (e * g).sum(1, keepdims=True)  # what no height can explain
        up = -(e * g).sum(1)  # how high above the floor, in widths of its own doubt; nothing is below the floor
        rf, rp = (e * e).sum(1), (off * off).sum(1) + np.minimum(0, up + 0.05 * long[:, 0] / wide) ** 2
        # two ways to see a corner, on the floor or at any height, each with its own Cauchy weight, softly mixed
        w = 1 / (1 + np.exp(np.clip(2.5 * (np.log1p(rf) - np.log1p(rp) - pts.on), -30, 30)))
        wf, wp = 0.64 * w / (1 + rf), 0.64 * (1 - w) / (1 + rp)
        # the miss of a place of the band, less whatever its distance may be wrong
        px, py, _ = lap.back(pts.k, *(pts.room * 1.01).T, p)
        l = (np.stack([px, py], 1) - pts.at - c) / 0.01 * spread[:, None] / px_wide
        s = c / px_wide
        W2 = np.eye(2)[None] - np.einsum("na,nb->nab", l, l) / (1 + (l * l).sum(1))[:, None, None]
        rs = np.einsum("na,nab,nb->n", s, W2, s)
        wc = 1 / (1 + rs)
        # the lines: how far a piece lies beside its line
        nx, ny = np.cos(at[ln.c, 0]), np.sin(at[ln.c, 0])
        v = (V[:, 0] * nx + V[:, 1] * ny - at[ln.c, 1]) / ln.sd
        wl = 1 / (1 + (v / 2) ** 2)
        de, dC, dV = np.zeros((n, 18, 4)), np.zeros((len(c), 6, 2)), np.zeros((len(v), 6))
        for q in range(6):
            t = p.copy(); t[:, q] += small
            P1, _, c1, V1 = parts(t)
            d = [(x - y) / small / wide for x, y in zip(P1, P)]
            de[:, q, :2], de[:, q, 2:], de[:, 6 + q, :2], de[:, 12 + q, 2:] = d[0], d[0], -d[1], -d[2]
            dC[:, q] = (c1 - c) / small / px_wide
            dV[:, q] = ((V1 - V) / small * np.stack([nx, ny], 1)).sum(1) / ln.sd
        de *= has[:, None]
        dn = de - np.einsum("nqa,na->nq", de, g)[..., None] * g[:, None]
        z = np.concatenate([(p - first).ravel(), free])
        N, b = np.zeros((size, size)), np.zeros(size)
        N[:li, :li] = Q
        b[:li] = -Q @ z
        cost = 0.64 * np.minimum(np.log1p(rf), np.log1p(rp) + pts.on).sum() + np.log1p(rs).sum() + 4 * np.log1p((v / 2) ** 2).sum() + z @ Q @ z
        for k in range(m):
            f = pts.i == k
            to = np.concatenate([6 * ((k + c_) % m) + np.arange(6) for c_ in range(3)])
            x, y = (de[f] * np.sqrt(wf[f])[:, None, None]).transpose(1, 0, 2).reshape(18, -1), (dn[f] * np.sqrt(wp[f])[:, None, None]).transpose(1, 0, 2).reshape(18, -1)
            N[np.ix_(to, to)] += x @ x.T + y @ y.T
            b[to] -= np.einsum("n,nqa,na->q", wf[f], de[f], e[f]) + np.einsum("n,nqa,na->q", wp[f], dn[f], off[f])
            f = pts.k == k
            dw = np.einsum("nqa,nab->nqb", dC[f], W2[f])
            to = slice(6 * k, 6 * k + 6)
            N[to, to] += np.einsum("n,nqa,nra->qr", wc[f], dw, dC[f])
            b[to] -= np.einsum("n,nqa,na->q", wc[f], dw, s[f])
        for o in range(len(v)):
            to = np.r_[6 * ln.k[o]:6 * ln.k[o] + 6, li + 2 * ln.c[o], li + 2 * ln.c[o] + 1]
            j = np.r_[dV[o], (V[o, 1] * nx[o] - V[o, 0] * ny[o]) / ln.sd[o], -1 / ln.sd[o]]
            N[np.ix_(to, to)] += wl[o] * np.outer(j, j)
            b[to] -= wl[o] * j * v[o]
        N[np.arange(li, size), np.arange(li, size)] += 1e-3
        if net:
            x = np.concatenate([at.ravel(), x_net])
            N[li:, li:] += A.T @ A
            b[li:] -= A.T @ (A @ x - y0)
        step = np.linalg.solve(N, b)
        p = p + step[:G].reshape(m, 6)
        free = free + step[G:li]
        at = at + step[li:li + 2 * len(at)].reshape(-1, 2)
        if net:
            x_net = x_net + step[-4:]
        if np.abs(step[:G].reshape(m, 6) / SD).max() < 2e-3:
            break
    return p, dict(w=w, e=e, rf=rf, rp=rp, rs=rs, N=N, it=it + 1, cost=cost, free=free, at=at, v=v * ln.sd, net=(x_net, way, num) if net else None)


MAP = 0.008  # m a pixel, where views are compared


def corners_of(lap, turn):
    """The same corners in three views that follow each other, looked for on the floor's plane: first view, pixels (n, 3, 2), found (n, 2)."""
    n = int(round(SIDE / MAP))
    ax = axis(n)
    win, deep, reach, many = ((25, 2, 0.15, 120), (25, 2, 0.12, 120), (21, 1, 0.05, 160))[min(turn, 2)]
    laid = []
    for k in range(lap.m):
        ys, xs = lap.box(k, n)
        X, Y = np.meshgrid(ax[xs], ax[ys])
        g, ok, _, _ = lap.lay(k, X, Y, lap.ground, lap.halves[k])
        ok &= X * X + Y * Y > LEAST ** 2
        laid.append((ys.start, xs.start, bytes_of(calm(g, ok)), ok))
    out = []
    for i in range(lap.m):
        ya, xa, A, oa = laid[i]
        both = [np.zeros(oa.shape, np.uint8), np.zeros(oa.shape, np.uint8)]
        there = [np.full(oa.shape, 128, np.uint8), np.full(oa.shape, 128, np.uint8)]
        for c in range(2):
            yb, xb, B, ob = laid[(i + 1 + c) % lap.m]
            y0, y1, x0, x1 = max(ya, yb), min(ya + A.shape[0], yb + B.shape[0]), max(xa, xb), min(xa + A.shape[1], xb + B.shape[1])
            if y1 - y0 > 20 and x1 - x0 > 20:
                a, b = (slice(y0 - ya, y1 - ya), slice(x0 - xa, x1 - xa)), (slice(y0 - yb, y1 - yb), slice(x0 - xb, x1 - xb))
                there[c][a], both[c][a] = B[b], ob[b]
        fits = [cv2.erode(np.uint8(oa & (q > 0)), np.ones((9, 9), np.uint8)) for q in both]
        far = np.maximum(fits[0], fits[1])
        if far.sum() < 800:
            continue
        q = cv2.goodFeaturesToTrack(A, many, 0.02, 9, mask=far, blockSize=7)
        if q is None:
            continue
        at3, has = np.zeros((len(q), 3, 2)), np.zeros((len(q), 2), bool)
        at = lambda t: ((t + 0.5 + (xa, ya)) / n - 0.5) * SIDE
        P = at(q[:, 0])
        at3[:, 0] = np.stack(lap.back(i, P[:, 0], P[:, 1], lap.ground, lap.p)[:2], 1)
        for c in range(2):
            k = (i + 1 + c) % lap.m
            r = np.round(q[:, 0]).astype(int)
            mine = np.nonzero(fits[c][r[:, 1], r[:, 0]])[0]
            if not len(mine):
                continue
            t, s1, _ = cv2.calcOpticalFlowPyrLK(A, there[c], q[mine], None, winSize=(win, win), maxLevel=deep)
            b, s2, _ = cv2.calcOpticalFlowPyrLK(there[c], A, t, None, winSize=(win, win), maxLevel=deep)
            good = (s1[:, 0] > 0) & (s2[:, 0] > 0) & (np.hypot(*(q[mine, 0] - b[:, 0]).T) < 0.7) & (np.hypot(*(q[mine, 0] - t[:, 0]).T) < reach / MAP * (1 + 0.5 * c))
            r = np.round(t[:, 0]).astype(int)
            good &= (r[:, 0] >= 0) & (r[:, 0] < A.shape[1]) & (r[:, 1] >= 0) & (r[:, 1] < A.shape[0])
            r = np.where(good[:, None], r, 0)
            good &= both[c][r[:, 1], r[:, 0]] > 0
            P = at(t[:, 0])
            at3[mine, 1 + c] = np.stack(lap.back(k, P[:, 0], P[:, 1], lap.ground, lap.p)[:2], 1)
            has[mine, c] = good
        s = has.any(1)
        at3 = np.where(np.isfinite(at3), at3, 0)
        out.append((np.full(int(s.sum()), i), at3[s], has[s]))
    if not out:
        return np.zeros(0, int), np.zeros((0, 3, 2)), np.zeros((0, 2), bool)
    return tuple(np.concatenate(q) for q in zip(*out))


# ------------------------------------------------------------------------------------------------ what each view shows as one calm surface

GROW, DARK = 256, 0.02  # the grid (2.2 cm); what is added before a logarithm, against the noise of the dark


def tint(img):
    """Brightness and two colour differences, as logarithms: light changes the first and hardly the others."""
    q = np.log(img + DARK)
    return np.stack([q @ GREY, q[..., 0] - q[..., 1], q[..., 2] - q[..., 1]], -1).astype(np.float32)


def grow(lap, least=LEAST):
    """For every view the surface that begins at the feet and goes on without a jump in brightness or colour: a floor with few marks, up to
    the first thing that stands on it. (box, seen, surface) on the grid N."""
    ax, axn = axis(GROW), axis(N)
    px = SIDE / GROW
    small = [cv2.GaussianBlur(np.float32(cv2.resize(v, (lap.w // 4, lap.h // 4), interpolation=cv2.INTER_AREA)) / 255, (0, 0), 1.2) for v in lap.views]
    laid = []
    for k in range(lap.m):
        ys, xs = lap.box(k, GROW)
        X, Y = np.meshgrid(ax[xs], ax[ys])
        g, ok, qx, qy = lap.lay(k, X, Y, lap.ground, small[k])
        r = np.hypot(X, Y)
        ok &= r > least
        t = tint(cv2.GaussianBlur(g, (0, 0), 0.7))
        spot = lap.lobes(k, qx, qy)[0]
        ring = ok & (r > 0.42) & (r < 0.85) & (spot < 0.2)
        laid.append((ys, xs, ok, t, ring, spot, qx, qy))
    # the floor's own colour: the middle of what all views show near the feet
    all_ = np.concatenate([q[3][q[4]] for q in laid])
    usual = np.median(all_, 0)
    rough = 1.48 * np.median(np.abs(all_ - usual), 0)
    # how the light falls off over the picture is the same in every view: the torch is part of the phone. Learned from what is floor so far
    m = lap.m
    lum = [np.exp(q[3][..., 0]) for q in laid]
    tol = [np.stack([np.clip(0.07 + 0.005 / l, 0, 0.18) + 0.6 * min(rough[0], 0.15) + 1.5 * q[5], *(np.clip(0.05 + 0.006 / l, 0, 0.25) + 0.7 * min(rough[c], 0.08) + 0.4 * q[5] for c in (1, 2))], -1) for l, q in zip(lum, laid)]
    like = [q[2] & (np.abs(q[3] - usual)[..., 1:] < np.stack([np.clip(0.10 + 0.012 / l, 0, 0.5) + 1.5 * min(rough[c], 0.08) + 0.6 * q[5] for c in (1, 2)], -1)).all(-1) for l, q in zip(lum, laid)]
    have = [q[4] & a & (np.abs(q[3] - usual) < 3 * np.maximum(rough, 0.06)).all(-1) for q, a in zip(laid, like)]
    form = [np.stack([u, u * u, v, v * v, v * v * v, u * u * v], -1) for u, v in (((q[6] - lap.w / 2) / (lap.h / 2), (q[7] - lap.h / 2) / (lap.h / 2)) for q in laid)]
    near_ = lambda t, o: (lambda w: (w, cv2.GaussianBlur(t * o[..., None], (0, 0), 2.0) / np.maximum(w, 1e-4)[..., None]))(cv2.GaussianBlur(o, (0, 0), 2.0))
    for stage in range(6):
        # one shape for all views, and each a little brighter or darker
        A, y, who = [], [], []
        for k in range(m):
            f = have[k] & (laid[k][5] < 0.05)
            A.append(form[k][f][::3]); y.append(laid[k][3][..., 0][f][::3]); who.append(np.full(len(A[-1]), k))
        A, y, who = np.concatenate(A), np.concatenate(y), np.concatenate(who)
        X_ = np.concatenate([A, np.ones((len(A), 1)), np.zeros((len(A), m))], 1)
        X_[np.arange(len(A)), 7 + who] = 1
        hold = np.r_[np.full(6, 1e-3 * len(A) + 1), 1e-3, np.full(m, 0.004 * len(A) + 10)]
        w = np.ones(len(A))
        for _ in range(4):
            x = np.linalg.solve((X_ * w[:, None]).T @ X_ + np.diag(hold), (X_ * w[:, None]).T @ y)
            w = 1 / (1 + ((y - X_ @ x) / 0.12) ** 2)
        grown = 0
        for k in range(m):
            t = laid[k][3]
            d = t[..., 0] - (form[k] @ x[:6] + x[6] + x[7 + k])
            fits = like[k] & (d < 0.20 + min(rough[0], 0.15) + 3 * laid[k][5]) & (d > -0.30 - 1.2 * min(rough[0], 0.15) - 0.004 / lum[k])
            for _ in range(14):
                w_, near = near_(t, have[k].astype(np.float32))
                more = fits & (w_ > 0.03) & (np.abs(t - near) < tol[k]).all(-1) & ~have[k]
                n_ = int(more.sum())
                have[k] |= more
                if n_ < 3:
                    break
                grown += n_
            if stage > 2:
                have[k] &= fits
        if grown < 60 and stage > 2:
            break
    out = []
    for k, (ys, xs, ok, t, ring, spot, _, _) in enumerate(laid):
        # back to the finer grid: each place against the surface round it
        w, near = near_(t, have[k].astype(np.float32))
        ya, xa = lap.box(k, N)
        X, Y = np.meshgrid(axn[xa], axn[ya])
        g, okn, _, _ = lap.lay(k, X, Y, lap.ground, small[k])
        okn &= np.hypot(X, Y) > least
        u, v = np.float32((X / SIDE + 0.5) * GROW - 0.5 - xs.start), np.float32((Y / SIDE + 0.5) * GROW - 0.5 - ys.start)
        up = lambda q: cv2.remap(np.float32(q), u, v, cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
        fine = okn & (up(w) > 0.2) & (np.abs(tint(g) - up(near)) < 1.25 * up(tol[k])).all(-1)
        fine = cv2.morphologyEx(np.pad(np.uint8(fine), 8, mode="edge"), cv2.MORPH_CLOSE, round_(3))  # joints and specks are floor
        fine = cv2.morphologyEx(fine, cv2.MORPH_OPEN, round_(3))[8:-8, 8:-8] > 0
        out.append((ya, xa, okn, fine & okn))
    return out, dict(usual=usual, rough=rough, fall=x)


# ------------------------------------------------------------------------------------------------ long lines: joints of tiles, boards

LMAP, TURNS = 0.008, 180  # m a pixel, directions


def ridges(lap, surface):
    """Thin dark or bright marks of every view on the floor's plane, only where it shows the surface at the feet."""
    n = int(round(SIDE / LMAP))
    ax = axis(n)
    out = []
    for k in range(lap.m):
        ys, xs = lap.box(k, n)
        X, Y = np.meshgrid(ax[xs], ax[ys])
        g, ok, px, py = lap.lay(k, X, Y, lap.ground, lap.fine[k])
        r = np.hypot(X, Y)
        ya, xa, _, calm_ = surface[k]
        inner = cv2.erode(np.pad(np.uint8(calm_), 1), round_(3))[1:-1, 1:-1]
        m = cv2.remap(inner, np.float32((X / SIDE + 0.5) * N - 0.5 - xa.start), np.float32((Y / SIDE + 0.5) * N - 0.5 - ya.start), cv2.INTER_NEAREST, borderValue=0) > 0
        m &= ok & (r > LEAST + 0.04) & (r < 2.6) & (lap.lobes(k, px, py)[0] < 0.3)
        o = m.astype(np.float32)
        soft = lambda s: cv2.GaussianBlur(g * o, (0, 0), s) / np.maximum(cv2.GaussianBlur(o, (0, 0), s), 1e-3)
        d = (soft(0.9) - soft(3.0)) * o
        big = small_blur(o, 14)
        v = np.sqrt(small_blur(np.minimum(d * d, 0.02 ** 2), 14) / np.maximum(big, 1e-3))
        out.append((ys.start, xs.start, np.float32(np.clip(d / np.maximum(v, 0.0015), -2.5, 2.5) * o), m))
    return out


def rays_of(rid, n):
    """The strongest straight lines of one view: angle of the normal, distance from the middle (m), sign, how far above the noise."""
    ya, xa, d, m = rid
    y, x = np.nonzero(m)
    if len(y) < 1500:
        return []
    v = d[y, x]
    X, Y = np.float32(x + xa + 0.5 - n / 2), np.float32(y + ya + 0.5 - n / 2)
    R = int(n * 0.72)
    z = np.zeros((TURNS, 2 * R), np.float32)
    for i in range(TURNS):
        a = i * np.pi / TURNS
        q = X * math.cos(a) + Y * math.sin(a) + R
        j = q.astype(np.int32)
        c = np.bincount(j, minlength=2 * R)
        z[i] = np.where(c > 45, np.bincount(j, v, 2 * R) / np.sqrt(np.maximum(c, 45)), 0)
    z = z - cv2.blur(z, (41, 1))
    on = z != 0
    noise = 1.48 * np.median(np.abs(z[on]))
    z = np.abs(z) / max(noise, 1e-6) * on
    sgn = z.copy()
    out = []
    for _ in range(14):
        i, j = np.unravel_index(sgn.argmax(), sgn.shape)
        if sgn[i, j] < 6:
            break
        out.append((i * np.pi / TURNS, (j - R + 0.5) * LMAP, float(z[i, j])))
        for w in range(-14, 15):
            jj = j if 0 <= i + w < TURNS else 2 * R - 1 - j
            e = 6 + abs(w) * 2
            sgn[(i + w) % TURNS, max(0, jj - e):jj + e + 1] = 0
    return out


PIECE = 0.24  # m
ONE = 0.18  # m: nearer to each other than this two lines may be one


def pieces(lap, rid, n, line, wide, k):
    """Where exactly a line runs in one view, for every 24 cm of it by itself: pixels of the view and their doubt in m."""
    ya, xa, d, m = rid
    a, rho = line
    c, s = math.cos(a), math.sin(a)
    half = 3.0
    st = LMAP
    u, t = np.arange(-half, half, st), np.arange(-wide - 0.05, wide + 0.05 + st / 2, st / 2)
    U, T_ = np.meshgrid(u, t)
    X, Y = c * (rho + T_) - s * U, s * (rho + T_) + c * U
    mx, my = np.float32(X / LMAP + n / 2 - 0.5 - xa), np.float32(Y / LMAP + n / 2 - 0.5 - ya)
    v = cv2.remap(d, mx, my, cv2.INTER_LINEAR, borderValue=0)
    o = cv2.remap(np.float32(m), mx, my, cv2.INTER_LINEAR, borderValue=0) > 0.9
    step = int(PIECE / st)
    out = []
    inside_ = np.abs(t) <= wide
    for q in range(0, len(u) - step + 1, step):
        oo, vv = o[:, q:q + step], v[:, q:q + step]
        cnt = oo.sum(1)
        if cnt.min() < 0.55 * step:
            continue
        prof = (vv * oo).sum(1) / np.sqrt(cnt)
        prof = prof - np.median(prof)
        noise = max(1.48 * np.median(np.abs(prof)), 0.8)
        prof = np.abs(prof)
        i = int(np.where(inside_, prof, 0).argmax())
        if prof[i] < 3.6 * noise or i < 1 or i > len(t) - 2:
            continue
        rest = prof.copy(); rest[max(0, i - 6):i + 7] = 0
        if rest[inside_].max(initial=0) > 0.75 * prof[i]:
            continue
        l, mid, r = prof[i - 1], prof[i], prof[i + 1]
        top = t[i] + 0.5 * (l - r) / min(l - 2 * mid + r, -1e-6) * st / 2 if l + r < 2 * mid else t[i]
        us = u[q:q + step][oo[i]].mean()
        out.append((c * (rho + top) - s * us, s * (rho + top) + c * us, max(0.0015, 0.010 * noise / prof[i])))
    if not out:
        return np.zeros((0, 2)), np.zeros(0)
    P = np.array(out)
    px, py, _ = lap.back(np.full(len(P), k), P[:, 0], P[:, 1], np.full(len(P), lap.ground), lap.p)
    return np.stack([px, py], 1), P[:, 2]


def lines_of(lap, rid, known, turn, search):
    """The lines all views share. First every view is searched, afterwards only looked at where a line should be."""
    n = int(round(SIDE / LMAP))
    near = 0.10 if search else (0.10, 0.05, 0.03)[min(turn, 2)]
    if search:
        one = []
        for k in range(lap.m):
            for a, rho, z in rays_of(rid[k], n):
                # how far along it is seen
                px, sd = pieces(lap, rid[k], n, (a, rho), 0.02, k)
                if len(sd) >= 2:
                    P = lap.onto(np.full(len(sd), k), px[:, 0], px[:, 1], lap.p, np.full(len(sd), lap.ground))
                    one.append((z, k, a, rho, P.mean(0), len(sd)))
        one.sort(key=lambda q: -q[0] * math.sqrt(q[5]))
        known, votes = [], []
        for z, k, a, rho, mid, num in one:
            best = None
            for q, (b, r2) in enumerate(known):
                da = (a - b + np.pi / 2) % np.pi - np.pi / 2
                off = abs(mid[0] * math.cos(b) + mid[1] * math.sin(b) - r2)
                if abs(da) < 4 * RAD and off < near and (best is None or off < best[0]):
                    best = off, q
            if best is None:
                # too near to another one that runs the same way: nobody could tell them apart
                if any(abs((a - b + np.pi / 2) % np.pi - np.pi / 2) < 6 * RAD and abs(mid[0] * math.cos(b) + mid[1] * math.sin(b) - r2) < 2.2 * near for b, r2 in known):
                    continue
                known.append((a, rho)); votes.append({k})
            else:
                votes[best[1]].add(k)
        known = [q for q, v in zip(known, votes) if len(v) >= 2]
    K, PX, SDS, C, keep = [], [], [], [], []
    alone = []
    for a, rho in known:
        same = lambda b, r2: abs((a - b + np.pi / 2) % np.pi - np.pi / 2) < 3 * RAD and abs(rho - r2 * (1 if abs(a - b) < np.pi / 2 else -1)) < 0.04
        if not any(same(*q) for q in alone):
            alone.append((a, rho))
    known = alone
    found = []
    for line in known:
        got = []
        for k in range(lap.m):
            px, sd = pieces(lap, rid[k], n, line, near, k)
            if len(sd) >= 2:
                got.append((k, px, sd))
        if len(got) >= 2:
            found.append([line, got])
    # Two lines side by side that no view shows both of are one line, and the views that show it lie apart. Not so on a floor whose lines run
    # that close anyway
    turn_of = lambda p, q: (p[0] - q[0] + np.pi / 2) % np.pi - np.pi / 2
    def gap(p, q):  # at the middle of the pieces of q
        P = np.concatenate([lap.onto(np.full(len(g[2]), g[0]), g[1][:, 0], g[1][:, 1], lap.p, np.full(len(g[2]), lap.ground)) for g in q[1]]).mean(0)
        return P[0] * math.cos(p[0][0]) + P[1] * math.sin(p[0][0]) - p[0][1]
    pairs = [(abs(gap(p, q)), i, j, bool({g[0] for g in p[1]} & {g[0] for g in q[1]})) for i, p in enumerate(found) for j, q in enumerate(found) if i < j and abs(turn_of(p[0], q[0])) < 6 * RAD]
    if not any(both and d < 2 * ONE for d, _, _, both in pairs):
        for d, i, j, _ in sorted(pairs):
            if d > ONE or found[i] is None or found[j] is None:
                continue
            p, q = found[i], found[j]
            if {g[0] for g in p[1]} & {g[0] for g in q[1]}:
                continue
            if sum(len(g[2]) for g in q[1]) > sum(len(g[2]) for g in p[1]):
                p, q = q, p
            found[i], found[j] = [p[0], p[1] + q[1]], None
    for q in found:
        if q is None:
            continue
        (a, rho), got = q
        for k, px, sd in got:
            K.append(np.full(len(sd), k)); PX.append(px); SDS.append(sd); C.append(np.full(len(sd), len(keep)))
        keep.append((a, rho))
    if not keep:
        return Lines()
    return Lines(np.concatenate(K), np.concatenate(PX), np.concatenate(SDS), np.concatenate(C), np.array(keep))


def join(lap, band, say, sure=True):
    first = lap.p.copy()
    known, moved, nets = [], False, []
    turns = [0, 1, 2] if sure else [0, 1, 1, 2]
    for nr, turn in enumerate(turns):
        got = [band.match(lap, k, nr == 0 or moved) for k in range(lap.m)]
        k = np.concatenate([np.full(len(g[0]), q) for q, g in enumerate(got)])
        i, at3, has = corners_of(lap, turn)
        if nr == 0 or moved:
            surface, look = grow(lap)
            lap.rough = look["rough"][0]  # later the views move by a few cm only; for finding lines that is near enough
        lines = lines_of(lap, ridges(lap, surface), known, turn, not known or moved)
        moved = False
        on = band.for_floor(*lap.onto(i, at3[:, 0, 0], at3[:, 0, 1], lap.p, np.full(len(i), lap.ground)).T)
        pts = Points(i, at3, has, on, k, *(np.concatenate([g[q] for g in got]) for q in range(3)), lines)
        how = dict(wide=0.012, px_wide=8.0) if turn < 2 else dict(wide=0.006, px_wide=5.0)
        lap.p, about = solve(lap, first, lap.p, pts, **how)
        lap.free, known = about["free"], [tuple(q) for q in about["at"]]
        pts.lines.at = about["at"]
        w = about["w"]
        say(f"  round {turn}: band {len(k)} points, {100 * np.mean(about['rs'] < 4) if len(k) else 0:.0f} % fit; corners {len(w)} ({100 * pts.has.all(1).mean() if len(w) else 0:.0f} % in three views), floor {100 * w.mean() if len(w) else 0:.0f} %, "
            f"their miss {1000 * how['wide'] * np.median(np.sqrt(about['rf'][w > .5])) if (w > .5).any() else -1:.1f} mm; lines {len(lines.at)} with {len(lines.k)} pieces in {len(np.unique(lines.k))} views, beside them {1000 * np.median(np.abs(about['v'])) if len(lines.k) else -1:.1f} mm; {about['it']} steps")
        if about["net"]:
            say(f"    tiles of {100 * about['net'][0][3]:.1f} cm, turned {about['net'][0][0] / RAD:.1f} deg; {(about['net'][1] >= 0).sum()} of {len(lines.at)} lines are their joints")
        say("    shared: arm %.2f, aside %.2f, up %.2f m, turned %.1f, tilted %.1f, rolled %.1f deg, x %.2f, y %.2f m, drift %.1f deg" % tuple(np.r_[ARM + lap.free[0], lap.free[1:3], lap.free[3:6] / RAD, lap.free[6:8], lap.free[8] / RAD]))
        nets.append(about["net"] is not None)
        last = nr == len(turns) - 1
        if last and len(turns) == (3 if sure else 4) and nets[-1] and not nets[-2]:
            turns.append(2)  # the tiles were understood only now: once more with them (the loop goes on with it)
        if not sure and (nr == 1 or last and len(turns) < 5):
            # now that the views fit each other, the lap as a whole is looked for in the band once more
            was = lap.p.copy()
            moved = begin(lap, band, say, AGAIN)
            first = first + lap.p - was
            if moved and last:
                turns += [1, 2]
        if nr == 1 or last and len(turns) < 7:
            if one_tile_on(lap, band, say):
                if last:
                    turns += [1, 2]
                moved = True
    return first, pts, how, about


def groups(m, pts, about):
    """Views that hang together by corners they share. A group of its own must hang on the room picture by itself, else nobody knows where it lies."""
    w = (about["w"] > 0.5) & (about["rf"] < 9)
    name = np.arange(m)
    for c in (0, 1):
        n = np.bincount(pts.i[w & pts.has[:, c]], minlength=m)
        for i in np.nonzero(n >= LINK)[0]:
            a, b = name[i], name[(i + 1 + c) % m]
            name[name == b] = a
    held = np.bincount(name[pts.k[about["rs"] < 4]], minlength=m)
    return name, held[name] < HOLD


def halves(lap, first, pts, how, cuts=2, rounds=5, seed=1):
    """How far two answers lie apart that each know only half of the points: poses of both, for each cut."""
    rng = np.random.default_rng(seed)
    out = []
    for _ in range(cuts):
        a, b, c = (rng.random(len(q)) < 0.5 for q in (pts.i, pts.k, pts.lines.k))
        out.append([solve(lap, first, lap.p, pts.some(x, y, t), rounds=rounds, **how)[0] for x, y, t in ((a, b, c), (~a, ~b, ~c))])
    return out


# ------------------------------------------------------------------------------------------------ what is floor

N = 512          # the grid on which floor is judged: 1.1 cm
TALL = 0.045     # m: higher than this doesn't lie on the floor
LINK, HOLD = 6, 20  # corners that tie two views, band corners that hold a group of views
GLARE = 9 * RAD  # straight below the phone a shiny floor shows the torch itself


def heights(lap):
    """How high every place stands, looked at on the floor's plane: the shift between two views that stood in different places. Gives the
    middle of all pairs, how many pairs, and for every view (box, seen, stands): whether what IT sees there stands up."""
    ax, cell = axis(N), SIDE / N
    dis = cv2.DISOpticalFlow_create(cv2.DISOPTICAL_FLOW_PRESET_MEDIUM)
    dis.setFinestScale(0)
    laid = []
    for k in range(lap.m):
        ys, xs = lap.box(k, N)
        X, Y = np.meshgrid(ax[xs], ax[ys])
        g, ok, _, _ = lap.lay(k, X, Y, lap.ground, lap.fine[k])
        ok &= X * X + Y * Y > NEAR ** 2
        laid.append((ys.start, xs.start, bytes_of(calm(g, ok, 8, max(0.006, lap.noise))), ok))
    every = np.full((2 * lap.m, N, N), np.nan, np.float16)
    sure = np.zeros((2, N, N), np.float32)  # pairs in which a pattern was really found again: lying flat, standing
    mine = [np.zeros((2,) + q[3].shape, np.float32) for q in laid]  # pairs that say it stands, pairs in all
    for i in range(lap.m):
        ya, xa, A, oa = laid[i]
        for c in range(2):
            j = (i + 1 + c) % lap.m
            yb, xb, B, ob = laid[j]
            y0, y1, x0, x1 = max(ya, yb), min(ya + A.shape[0], yb + B.shape[0]), max(xa, xb), min(xa + A.shape[1], xb + B.shape[1])
            if y1 - y0 < 32 or x1 - x0 < 32:
                continue
            a, b = (slice(y0 - ya, y1 - ya), slice(x0 - xa, x1 - xa)), (slice(y0 - yb, y1 - yb), slice(x0 - xb, x1 - xb))
            both = oa[a] & ob[b]
            f = dis.calc(np.where(both, A[a], 128).astype(np.uint8), np.where(both, B[b], 128).astype(np.uint8), None)
            X, Y = np.meshgrid(ax[x0:x1], ax[y0:y1])
            si, sj = (((X - lap.p[k, 3]) / (lap.ground - lap.p[k, 5]), (Y - lap.p[k, 4]) / (lap.ground - lap.p[k, 5])) for k in (i, j))
            g0, g1 = si[0] - sj[0], si[1] - sj[1]
            gg = np.maximum(g0 * g0 + g1 * g1, 0.03 ** 2)
            h = np.float32((f[..., 0] * g0 + f[..., 1] * g1) * cell / gg)
            both = cv2.erode(both.astype(np.uint8), np.ones((5, 5), np.uint8)) > 0
            every[2 * i + c][y0:y1, x0:x1] = np.where(both, h, np.nan)
            up = (np.abs(cv2.medianBlur(h, 5)) > 0.10) & both
            # is it the same pattern, or only noise that the shift was fitted to?
            u, v = np.meshgrid(np.arange(x1 - x0, dtype=np.float32), np.arange(y1 - y0, dtype=np.float32))
            p, q = np.float32(np.where(both, A[a], 128)) - 128, cv2.remap(np.float32(np.where(ob[b], B[b], 128)), u + f[..., 0], v + f[..., 1], cv2.INTER_LINEAR, borderValue=128) - 128
            mean = lambda t: cv2.blur(t, (11, 11))
            mp, mq = mean(p), mean(q)
            pp, qq, pq = mean(p * p) - mp * mp, mean(q * q) - mq * mq, mean(p * q) - mp * mq
            same = both & (pq > 0.75 * np.sqrt(np.maximum(pp * qq, 1))) & (np.minimum(pp, qq) > 8 ** 2)
            for q, w in ((mine[i], a), (mine[j], b)):
                q[0][w] += up & same; q[1][w] += same
            sure[0][y0:y1, x0:x1] += same & (np.abs(h) < TALL)
            sure[1][y0:y1, x0:x1] += same & (np.abs(h) >= 0.07)
    # the middle of what the pairs say, without the empty ones
    count = np.isfinite(every).sum(0)
    s = np.sort(np.where(np.isfinite(every), every, np.inf), 0)[:9].astype(np.float32)  # no place is in more than 9 pairs worth asking
    take = lambda q: np.take_along_axis(s, np.clip(q, 0, 8)[None], 0)[0]
    n = np.minimum(count, 9)
    mid = np.where(count > 0, (take((n - 1) // 2) + take(n // 2)) / 2, np.nan)
    return mid, count, [(slice(q[0], q[0] + q[3].shape[0]), slice(q[1], q[1] + q[3].shape[1]), q[3], m[0] > 0.6 * np.maximum(m[1], 1)) for q, m in zip(laid, mine)], sure


def round_(d):
    return cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * d + 1, 2 * d + 1))


def pieces_of(mask, least):
    """Without connected pieces smaller than [least] cells."""
    n, what, about, _ = cv2.connectedComponentsWithStats(np.uint8(mask), connectivity=4)
    keep = about[:, 4] >= least
    keep[0] = False
    return keep[what]


SURE = 0.8  # share of the views that see a place as calm surface
FRINGE = 0.15  # m from floor that nothing speaks against


def known_floor(sure, surface, plain):
    """Floor: a pattern that was found again lying flat, or the calm surface that goes on from the feet; never what was found again standing.
    It hangs together with the floor round the feet by more than a narrow bridge."""
    r = np.hypot(*np.meshgrid(axis(N), axis(N)))
    yes, asked = np.zeros((N, N), np.float32), np.zeros((N, N), np.float32)
    for ya, xa, ok, s in surface:
        yes[ya, xa] += s; asked[ya, xa] += ok
    grown = (yes >= 1) & (yes >= 0.5 * asked)
    flat, stands = (sure[0] > 0) & (sure[0] >= sure[1]), sure[1] > sure[0]
    if plain:  # the height of a thing smears a hand's width over the floor beside it, and a mirror image lies below the floor. Calm in nearly every view: floor
        calm_ = (yes >= 3) & (yes >= SURE * asked)
        far = np.minimum(np.float64(cv2.distanceTransform(np.uint8(~(calm_ & ~stands)), cv2.DIST_L2, 5)), N) * SIDE / N  # without any such floor: far
        n, what, about, _ = cv2.connectedComponentsWithStats(np.uint8(calm_ & stands), connectivity=4)
        fringe = np.bincount(what.ravel(), np.float64(far.ravel() < FRINGE), minlength=n) / np.maximum(about[:, 4], 1)
        fringe[0] = 0
        stands &= ~(fringe[what] > 0.7)  # a fringe is narrow; what is calm and broad and stands is a sofa
    stands = pieces_of(cv2.morphologyEx(np.uint8(stands), cv2.MORPH_CLOSE, round_(2)), 90)  # small ones are glints and specks: they wander with the torch
    flat = pieces_of(flat & ~stands, 60)
    if not plain:  # a floor with a pattern can be found again nearly everywhere: where it is not, and nothing near it, it isn't floor
        grown &= cv2.dilate(np.uint8(flat), round_(10)) > 0
    open_ = cv2.morphologyEx(np.uint8(flat | grown), cv2.MORPH_CLOSE, round_(5)) > 0
    m = open_ & ~cv2.dilate(np.uint8(stands), round_(1)).astype(bool) & (asked > 0)
    n, what, about, _ = cv2.connectedComponentsWithStats(np.uint8(~m & (r > 0.7)), connectivity=4)
    for k in range(1, n):  # specks
        x, y, w, h, a = about[k]
        if a < 60 and x > 0 and y > 0 and x + w < N and y + h < N:
            m[what == k] = True
    core = cv2.erode(np.uint8(m), round_(6))
    n, what, about, _ = cv2.connectedComponentsWithStats(core, connectivity=4)
    keep = np.zeros(n, bool)
    for k in range(1, n):
        keep[k] = about[k][4] > max(600, 0.1 * about[1:, 4].max()) and r[what == k].min() < 0.95
    m &= cv2.dilate(np.uint8(keep[what]), round_(8)) > 0
    return cv2.morphologyEx(np.uint8(m), cv2.MORPH_OPEN, round_(3)) > 0


# ------------------------------------------------------------------------------------------------ light, cuts, colour

def shiny(lap, light, floor):
    """Does the floor show the torch itself, straight below the phone? Then that spot is no floor; on a dull floor it is."""
    if light[1][4] < -0.06:  # the spot of 4 degrees that the views agree on, ln
        return True
    n, top = 128, []
    X, Y = np.meshgrid(axis(n), axis(n))
    f = cv2.resize(np.uint8(floor), (n, n), interpolation=cv2.INTER_NEAREST) > 0
    for k in range(lap.m):
        g, ok, px, py = lap.lay(k, X, Y, lap.ground, cv2.resize(lap.views[k], (lap.w // 8, lap.h // 8), interpolation=cv2.INTER_AREA), every=1)
        q = ok & f & (lap.lobes(k, px, py)[0] > SPOT)
        if q.sum() > 5:
            top.append(float(np.quantile(np.float32(g[q]) @ GREY / 255, 0.9)))
    return len(top) > 2 and float(np.median(top)) > 0.85


SPOT = 0.22


def fall(lap, light, k, px, py):
    each, off = light
    x, y = (px - lap.w / 2) / (lap.h / 2), (py - lap.h / 2) / (lap.h / 2)
    r = x * x + y * y
    o = r * off[0] + r * r * off[1] + y * off[2] + y * y * off[3]
    if np.abs(off[4:]).max() > 0.01:
        o = o + sum(c * g for c, g in zip(off[4:], lap.lobes(k, px, py)))
    return np.clip(np.float32(each[k]) + np.float32(o)[..., None], -1.6, 1.2)


PLAIN = 0.11  # how much the brightness at the feet may vary for a floor to be of one colour


def ln(lap, g):
    return np.log(np.maximum((np.float32(g) - lap.black) * lap.white, 0.012))


def even(lap, floor, seen, plain, say):
    """How bright each view is, and how the torch falls off towards its corners: only from floor that two views see. ln."""
    n, m = 160, lap.m
    X, Y = np.meshgrid(axis(n), axis(n))
    fl = cv2.erode(cv2.resize(np.uint8(floor), (n, n), interpolation=cv2.INTER_NEAREST), np.ones((3, 3), np.uint8)) > 0
    y, x = np.nonzero(fl)
    if len(y) < 50:
        return np.zeros((m, 3)), np.zeros(7)
    PX, PY = X[y, x][None], Y[y, x][None]
    L, O, F_ = [], [], []
    for k in range(m):
        img = cv2.GaussianBlur(cv2.resize(lap.views[k], (lap.w // 8, lap.h // 8), interpolation=cv2.INTER_AREA), (0, 0), 1.5)
        g, ok, px, py = lap.lay(k, PX, PY, lap.ground, np.float32(img) / 255, every=1)
        g, ok, px, py = g[0], ok[0] & (g[0].max(-1) < 0.95) & (g[0].min(-1) > 0.005), px[0], py[0]
        ys, xs, _, stands = seen[k]
        j, i = (y * N + N // 2) // n - ys.start, (x * N + N // 2) // n - xs.start
        inside = (j >= 0) & (i >= 0) & (j < stands.shape[0]) & (i < stands.shape[1])
        ok &= inside & ~stands[np.where(inside, j, 0), np.where(inside, i, 0)]
        u, v = (px - lap.w / 2) / (lap.h / 2), (py - lap.h / 2) / (lap.h / 2)
        r = u * u + v * v
        L.append(g); O.append(ok); F_.append(np.stack([r, r * r, v, v * v, *lap.lobes(k, px, py)], -1))
    if plain:
        # one colour from bright to dark: whatever red and blue keep where green is gone was never light
        g = np.concatenate([q[o] for q, o in zip(L, O)])
        g = g[g[:, 1] < 0.6]
        for c in (0, 2) if len(g) >= 100 else ():
            w = np.ones(len(g))
            for _ in range(8):
                x, y, u = g[:, 1], g[:, c], w / w.sum()
                mx, my = (u * x).sum(), (u * y).sum()
                a = (u * (x - mx) * (y - my)).sum() / max((u * (x - mx) ** 2).sum(), 1e-9)
                w = 1 / (1 + ((y - a * x - (my - a * mx)) / 0.012) ** 2)
            lap.black[c] = np.clip(my - a * mx, -0.04, 0.08)
            y0 = a * np.quantile(g[:, 1], 0.8) + my - a * mx  # where it is bright the colour stays as the camera gave it
            lap.white[c] = y0 / max(y0 - lap.black[c], 0.05)
        say("  what the dark adds: red %.3f, blue %.3f" % (lap.black[0], lap.black[2]))
    L = [ln(lap, q) for q in L]
    A, C, W = [], [], []
    for i in range(m):
        for j in ((i + 1) % m, (i + 2) % m):
            f = O[i] & O[j]
            if f.sum() < 12:
                continue
            row = np.zeros((int(f.sum()), m + 7))
            row[:, i], row[:, j], row[:, m:] = 1, -1, F_[i][f] - F_[j][f]
            A.append(row); C.append(L[j][f] - L[i][f])
    if not A:
        return np.zeros((m, 3)), np.zeros(7)
    A, C = np.concatenate(A), np.concatenate(C)
    hold = np.diag(np.r_[np.full(m, 4.0), np.full(4, 40.0), np.full(3, 4.0)])
    w = np.ones(len(A))
    for _ in range(4):
        s = np.linalg.solve((A * w[:, None]).T @ A + hold, (A * w[:, None]).T @ C)
        w = 1 / (1 + (np.abs(C - A @ s).max(1) / 0.06) ** 2)
    # the torch has one colour, and so has the picture's middle and its corner: only a little is left to each view
    grey = s.mean(1)
    own_ = np.linalg.solve((A[:, :m] * w[:, None]).T @ A[:, :m] + np.diag(np.full(m, 0.02 * len(A) + 40.0)), (A[:, :m] * w[:, None]).T @ (C - C.mean(1, keepdims=True)))
    return grey[:m, None] + own_, grey[m:]


def seam(cost):
    """The cheapest way down through a table, at most one column a row (PanoMath.path)."""
    h, w = cost.shape
    c, frm = cost[0].copy(), np.zeros((h, w), int)
    for y in range(1, h):
        p = np.pad(c, 1, constant_values=1e9)
        t = np.stack([p[1:-1], p[:-2] + 0.01, p[2:] + 0.01])
        k = t.argmin(0)
        frm[y] = np.arange(w) + np.array([0, -1, 1])[k]
        c = np.take_along_axis(t, k[None], 0)[0] + cost[y]
    out = np.zeros(h, int)
    out[-1] = c.argmin()
    for y in range(h - 1, 0, -1):
        out[y - 1] = frm[y, out[y]]
    return out


NA, NR = 1080, 200


def own(lap, light, floor, seen):
    """Which view shows which place: round the eye in angle and distance. Between two neighbours the cut goes where they differ least, and never
    through a place where one of them has something standing in the way."""
    m = lap.m
    r = NEAR + (np.arange(NR) + 0.5) / NR * (REACH - NEAR)
    a = (np.arange(NA) + 0.5) / NA * 2 * np.pi
    turn = np.array([math.atan2(q[3] + 0.8 * math.sin(b + q[0]), q[4] + 0.8 * math.cos(b + q[0])) % (2 * np.pi) for q, b in zip(lap.p, lap.b)])
    half = NA * 42 // 360
    cols = [(int(t / (2 * np.pi) * NA) + np.arange(-half, half)) % NA for t in turn]
    grid_ = lambda x, y: (np.clip(((y / SIDE + 0.5) * N).astype(int), 0, N - 1), np.clip(((x / SIDE + 0.5) * N).astype(int), 0, N - 1))
    margin, col = np.full((m, NR, NA), -1.0, np.float32), []
    for k in range(m):
        R, T = np.meshgrid(r, a[cols[k]], indexing="ij")
        X, Y = R * np.sin(T), R * np.cos(T)
        im = cv2.GaussianBlur(cv2.resize(lap.views[k], (lap.w // 4, lap.h // 4), interpolation=cv2.INTER_AREA), (0, 0), 0.8)
        g, ok, px, py = lap.lay(k, X, Y, lap.ground, np.float32(im) / 255)
        full = np.zeros((NR, NA, 3), np.float32)
        full[:, cols[k]] = ln(lap, g) + fall(lap, light, k, px, py)
        ys, xs, _, stands = seen[k]
        j, i = grid_(X, Y)
        inside = (j >= ys.start) & (j < ys.stop) & (i >= xs.start) & (i < xs.stop)
        st = np.zeros(X.shape, bool)
        st[inside] = stands[j[inside] - ys.start, i[inside] - xs.start]
        below = lap.shiny & (np.hypot(X - lap.p[k, 3], Y - lap.p[k, 4]) < math.tan(GLARE) * (lap.p[k, 5] - lap.ground))
        e = np.minimum(np.minimum(px, lap.w - px), np.minimum(py, lap.h - py))
        margin[k][:, cols[k]] = np.where(ok, np.where(st | below, 0.5, e), -1)
        col.append(full)
    order = [k for k in np.argsort(turn) if not lap.loose[k]] or [0]
    label = np.full((NR, NA), -1)
    on = floor[grid_(np.outer(r, np.sin(a)), np.outer(r, np.cos(a)))]
    for q in range(len(order)):
        i, j = order[q], order[(q + 1) % len(order)]
        wide = (turn[j] - turn[i]) % (2 * np.pi)
        c = (int(turn[i] / (2 * np.pi) * NA) + np.arange(max(2, int(wide / (2 * np.pi) * NA) + 1))) % NA
        d = np.minimum(np.abs(col[i][:, c] - col[j][:, c]).max(-1), 1)
        poor = lambda k: np.where(margin[k][:, c] < 1, 0.6, 0)
        d = cv2.GaussianBlur(np.float32(d), (0, 0), 1.2) + 0.02
        # left of the cut shows i, right of it j: a poor place costs on the side where it would be shown
        pi, pj = np.cumsum(poor(i) * on[:, c], 1), poor(j) * on[:, c]
        pj = pj.sum(1, keepdims=True) - np.cumsum(pj, 1)
        edge = seam((d + 0.15 * (pi + pj)) * np.where(on[:, c], 1, 0.05))
        label[:, c] = np.where(np.arange(len(c))[None] <= edge[:, None], i, j)
    has = np.take_along_axis(margin, label[None], 0)[0]
    best = margin.argmax(0)
    label = np.where(has >= 1, label, np.where(margin.max(0) > 0, best, -1))
    # a few pixels of one view inside another are only noise
    lone = cv2.medianBlur(np.uint8(np.pad(label + 1, ((0, 0), (8, 8)), "wrap")), 5)[:, 8:-8].astype(int) - 1
    ok = np.take_along_axis(margin, np.maximum(lone, 0)[None], 0)[0] >= 1
    return np.where((lone >= 0) & ok, lone, label)


def joints(lap, light, about, poor, floor):
    """Every joint, as strong as ALL views together show it, along its whole length: a joint is hardly stronger than the noise of one view. Also
    those of the tiles that no single view was sure of. For every line (angle, distance from the middle, and for each 5.5 mm along it how much light
    it takes: the share, summed across the line, in m; 0 where nothing is measured)."""
    if not len(about["at"]):
        return []
    all_ = [tuple(q) for q in about["at"]]
    if about["net"]:
        (turn, r0, r1, g), _, _ = about["net"]
        for way, first in ((0, r0), (1, r1)):
            for j in range(-12, 13):
                a, rho = turn + way * np.pi / 2, first + j * g
                same = [abs((a - b + np.pi / 2) % np.pi - np.pi / 2) < 3 * RAD and min(abs(rho - r), abs(rho + r)) < 0.06 and abs(abs(math.cos(a - b)) * rho - math.copysign(1, math.cos(a - b)) * r) < 0.06 for b, r in all_]
                if abs(rho) < REACH and not any(same):
                    all_.append((a, rho))
    t, u = np.arange(-12, 13) * STEP * 0.5, np.arange(-FAR, FAR, STEP)
    floor = cv2.erode(np.uint8(floor), round_(4)) > 0  # the dark foot of a wall is no joint
    out = []
    for a, rho in all_:
        c, s = math.cos(a), math.sin(a)
        U, T_ = np.meshgrid(u, t)
        X, Y = c * (rho + T_) - s * U, s * (rho + T_) + c * U
        i, j = ((Y / SIDE + 0.5) * N).astype(int), ((X / SIDE + 0.5) * N).astype(int)
        inside_ = (i >= 0) & (i < N) & (j >= 0) & (j < N)
        fl = inside_ & floor[np.where(inside_, i, 0), np.where(inside_, j, 0)]
        over, under = np.zeros(X.shape, np.float32), np.zeros(X.shape, np.float32)
        for k in range(lap.m):
            g, ok, px, py = lap.lay(k, X, Y, lap.ground, lap.halves[k], every=1)
            ys, xs, st = poor[k]
            box = (i >= ys.start) & (i < ys.stop) & (j >= xs.start) & (j < xs.stop)
            bad = np.ones(X.shape, bool)
            bad[box] = st[i[box] - ys.start, j[box] - xs.start]
            ok = ok & fl & ~bad & (lap.lobes(k, px, py)[0] < SPOT)
            ok = np.repeat(ok.all(0, keepdims=True), len(t), 0)
            if ok.sum() < 200:
                continue
            o = np.float32(ok)
            low = cv2.blur(g * o, (9, 1)) / np.maximum(cv2.blur(o, (9, 1)), 1e-3)
            side = (low[:5].mean(0) + low[-5:].mean(0)) / 2  # what lies 3 cm beside it
            v = np.clip(g / np.maximum(side, 0.02) - 1, -0.3, 0.3)
            # the dark is noisier
            q = o * np.minimum(side, 0.3)
            over += v * q; under += q
        if not (under > 0).any():
            continue
        w = np.minimum(under, 0.3)
        bl = lambda z, e: cv2.blur(z, (2 * int(e / STEP) + 1, 1))
        v = np.where(under > 0, over / np.maximum(under, 1e-6), 0)
        long = lambda e: bl(v * w, e) / np.maximum(bl(w, e), 0.05 * w.max())
        short, wide = long(LONG[0]), long(LONG[1])
        across = lambda z: z - (z[:7].mean(0) + z[-7:].mean(0)) / 2
        short, wide = across(short), across(wide)
        # the noise: what the rows beside the line do, 2 to 3 cm away
        rest = lambda z: np.sqrt((np.concatenate([z[:7], z[-7:]]) ** 2).mean() + 1e-12)
        core = slice(9, 16)  # +- 8 mm: the views lie a few mm apart
        s1, s2 = short[core].mean(0), wide[core].mean(0)
        sure = smooth((np.abs(s2) / rest(wide) - 0.9) / 1.0)
        # where the short piece alone is not sure, the long one speaks for it
        own_ = smooth((np.abs(s1) / rest(short) - 1.5) / 1.5) * (np.sign(s1) == np.sign(s2))
        what = (s2 + own_ * (s1 - s2)) * sure
        what = np.where(w[len(t) // 2] > 0, what, 0) * (7 * STEP * 0.5)
        if np.abs(what).max() > 0:
            out.append((a, rho, np.float32(what)))
    if not out:
        return out
    # joints of one floor are alike; what is much stronger is the foot of a wall, what is bright is no joint among dark ones
    usual = float(np.median(np.concatenate([q[2][q[2] != 0] for q in out])))
    out = [(a, rho, np.where((q / usual > 0) & (q / usual < 2.5), q, 0)) for a, rho, q in out]
    return [q for q in out if (q[2] != 0).sum() * STEP > 0.15]


STEP = SIDE / 1024
LONG = 0.10, 0.30  # m to each side
STRONG = 3.0  # joints are drawn this much stronger than measured: the camera smooths thin lines away together with its noise


def draw(lines, n):
    """The joints as a picture (share of the light), 1 cm wide and soft, and where they are."""
    px = SIDE / n
    out, took = np.zeros((n, n), np.float32), np.zeros((n, n), np.float32)
    X, Y = np.meshgrid(np.float32(axis(n)), np.float32(axis(n)))
    s = 0.85 * px
    for a, rho, what in lines:
        c, sn = math.cos(a), math.sin(a)
        q = X * c + Y * sn - rho
        near = np.abs(q) < 4 * px
        iu = np.float32((Y[near] * c - X[near] * sn + FAR) / STEP)
        v = cv2.remap(what[None], iu[:, None], np.zeros((len(iu), 1), np.float32), cv2.INTER_LINEAR)[:, 0]
        d = STRONG * v / (s * math.sqrt(2 * np.pi)) * np.exp(-0.5 * (q[near] / s) ** 2)
        out[near] = np.where(np.abs(d) > np.abs(out[near]), d, out[near])  # where two cross, the stronger one
        took[near] = np.maximum(took[near], np.where(v != 0, np.clip((4 * px - np.abs(q[near])) / (1.5 * px), 0, 1), 0))
    return out, took


GRAIN = 0.12


def quiet(D, w, n, lines, plain):
    """Detail without noise: what is not stronger than the noise round it goes, what is (joints, specks, scratches) stays. D: n, n, 3"""
    o = (w > 1e-3).astype(np.float32)
    L = D @ GREY
    # how strong the noise is here: the middle of what is there, strong marks count little
    wide = 0.12 / SIDE * n
    big = np.maximum(small_blur(o, wide), 1e-3)
    v = small_blur(L * L * o, wide) / big
    for _ in range(3):
        v = small_blur(np.minimum(L * L, 4 * v) * o, wide) / big * 1.15
    base = L * o
    for r, k in ((3, 1.6), (7, 0.5)):
        a = np.maximum(cv2.blur(o, (r, r)), 1e-3)
        m = cv2.blur(base, (r, r)) / a
        q = np.maximum(cv2.blur(base * base, (r, r)) / a - m * m, 1e-9)
        base = (m + np.maximum(1 - k * v / q, 0) * (base - m)) * o
    base *= smooth((np.abs(cv2.GaussianBlur(base, (0, 0), 1.0)) / np.sqrt(np.maximum(v, 1e-9)) - 0.25) / 0.5)  # clouds of noise go too
    if plain:  # on a floor of one colour a bright streak is the mirror image of a light: it wanders from view to view
        base = np.where(base > 0, 0.3 * base, base)
    line, took = draw(lines, n)
    # a breath of what was there stays, or the floor looks like plastic and shows bands
    return ((base * (1 - took) + line + GRAIN * (L - base) * (1 - took)) * o)[..., None].repeat(3, 2)


def paint(lap, light, label, floor, n, poor, lines, noisy, plain):
    """The picture itself, from the full views and only where floor is known: detail changes over 1 cm at a cut, light over a hand's width."""
    ax = axis(n)
    top, bottom, tw, bw = (np.zeros((n, n, c), np.float32) for c in (3, 3, 1, 1))
    bad = np.zeros((n, n), np.uint8)  # the view that would have to show the place shows something else there
    near = cv2.dilate(np.uint8(floor), round_(7))
    want = cv2.resize(near, (n, n), interpolation=cv2.INTER_NEAREST) > 0
    who = np.full((n, n), -1, np.int16)
    X, Y = np.meshgrid(np.float32(ax), np.float32(ax))
    r = np.hypot(X, Y)
    j = np.floor((r - NEAR) / (REACH - NEAR) * NR).astype(np.int32)
    s = want & (j >= 0) & (j < NR)
    a = np.arctan2(X[s], Y[s]) / (2 * np.pi) % 1
    who[s] = label[j[s], (a * NA).astype(int) % NA]
    px_m = n / SIDE
    pad = int(0.16 * px_m)
    for k in range(lap.m):
        q = who == k
        rows, cols = np.nonzero(q.any(1))[0], np.nonzero(q.any(0))[0]
        if not len(rows):
            continue
        y0, y1, x0, x1 = max(0, rows[0] - pad) // 4 * 4, min(n, rows[-1] + pad), max(0, cols[0] - pad) // 4 * 4, min(n, cols[-1] + pad)
        box = slice(y0, y1), slice(x0, x1)
        img, ok, px, py = lap.lay(k, X[box], Y[box], lap.ground, lap.views[k])
        o = np.float32(ok)
        bx, by = np.float32((X[box] / SIDE + 0.5) * N - 0.5 - poor[k][1].start), np.float32((Y[box] / SIDE + 0.5) * N - 0.5 - poor[k][0].start)
        st = cv2.remap(np.uint8(poor[k][2]), bx, by, cv2.INTER_NEAREST, borderValue=1)
        if lap.shiny:
            st |= np.uint8(lap.lobes(k, px, py)[0] > SPOT)
        bad[box] |= st & np.uint8(q[box])
        o *= 1 - 0.999 * st
        img = (np.float32(img) / 255 - lap.black) * lap.white * np.exp(fall(lap, light, k, px, py))
        mine = np.float32(q[box])
        low = small_blur(img * o[..., None], 0.05 * px_m) / np.maximum(small_blur(o, 0.05 * px_m), 1e-3)[..., None]
        w1 = (cv2.GaussianBlur(mine, (0, 0), max(0.005 * px_m, 0.8)) * o)[..., None]
        w2 = (small_blur(mine, 0.06 * px_m) * o)[..., None]
        top[box] += (img - low) * w1; tw[box] += w1
        bottom[box] += low * w2; bw[box] += w2
    seen = (who >= 0) & (bw[..., 0] > 1e-3) & (tw[..., 0] > 1e-3)
    detail = top / np.maximum(tw, 1e-3)
    under = bottom / np.maximum(bw, 1e-3)
    if noisy:
        share = detail / np.maximum(under, 0.02)
        detail = quiet(share, np.float32(seen), n, lines, plain) * under
    out = np.where(seen[..., None], under + detail, 0)
    bad = cv2.dilate(cv2.morphologyEx(bad, cv2.MORPH_OPEN, np.ones((2, 2), np.uint8)), round_(int(0.012 * px_m)))
    return np.clip(out, 0, 1), seen & (bad == 0), who


def band_down(lap, n):
    """The band looked at straight down from the eye, where it shows floor."""
    X, Y = np.meshgrid(axis(n), axis(n))
    u, el = np.arctan2(X, Y) / (2 * np.pi) % 1, np.degrees(np.arctan2(lap.ground, np.hypot(X, Y)))
    h, w = lap.band.shape[:2]
    v = (lap.top - el) / lap.high
    img = np.hstack([lap.band, lap.band[:, :4]])
    out = cv2.remap(img, np.float32(u * w - 0.5), np.float32(v * h - 0.5), cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
    seen = cv2.erode(np.pad(lap.seen.astype(np.uint8), ((0, 1), (0, 0))), np.ones((9, 9), np.uint8))[:-1]
    ok = (v > 0) & (v < 1) & (seen[np.clip((v * h).astype(int), 0, h - 1), (u * w).astype(int) % w] > 0)
    fh, fw = lap.far.shape
    z = lap.far[np.clip((v * fh).astype(int), 0, fh - 1), (u * fw).astype(int) % fw] * np.sin(el * RAD)
    return np.float32(out) / 255, ok & (np.abs(z - lap.ground) < 0.06)


WIDE = 1.0  # m: how far the light of the band's own floor is spread over a plain floor


def shade(lap, pic, floor, band, band_ok, level=None, n=256):
    """The last difference in light to the band, seen where both show floor; further in it is the middle of what was found."""
    wide = 0.35 if level is None else WIDE
    small = lambda q: cv2.resize(np.float32(q), (n, n), interpolation=cv2.INTER_AREA)
    f = small(floor) > 0.95
    both = f & band_ok
    s = 0.08 / SIDE * n
    m = np.float32(both)
    w = cv2.GaussianBlur(m, (0, 0), s)
    p, g = small(pic), band
    bl = lambda q: cv2.GaussianBlur(q * m[..., None], (0, 0), s) / np.maximum(w, 1e-3)[..., None]
    ratio = np.log(np.maximum(bl(g), 1e-3) / np.maximum(bl(p), 1e-3))
    good = both & (w > 0.3)
    if good.sum() < 80:
        return np.zeros((n, n, 3), np.float32) + (0 if level is None else level), 0
    if level is None:
        mean = np.median(ratio[good], 0)
        good &= np.abs(ratio - mean).max(-1) < 0.5
    else:
        mean = level
        # towards the band's own floor only the brightness follows, its colour in the dark is not to be trusted
        ratio = np.clip((ratio - mean).mean(-1, keepdims=True), -0.9, 0.5) + mean
    q = np.float32(good)
    s2 = wide / SIDE * n
    b = cv2.GaussianBlur(q, (0, 0), s2)
    d = cv2.GaussianBlur(np.float32((ratio - mean) * q[..., None]), (0, 0), s2) / np.maximum(b, 1e-4)[..., None]
    X, Y = np.meshgrid(axis(n), axis(n))
    t = np.clip((np.hypot(X, Y) - 0.6) / 1.4, 0, 1)
    return np.float32(mean + d * (np.clip(b / (0.15 if level is None else 0.3), 0, 1) * t * t * (3 - 2 * t))[..., None]), int(good.sum())


def exposure(lap, band):
    """How much brighter the band is than the views where both see the same places, whatever they are: ln, three colours."""
    s = Start(lap, band)
    small = [cv2.GaussianBlur(np.float32(cv2.resize(v, (lap.w // 8, lap.h // 8), interpolation=cv2.INTER_AREA)) / 255, (0, 0), 1.5) for v in lap.views]
    px, py, far = lap.back(s.idx, *s.pts.T, lap.p)
    m = (far > 0) & (px > 20) & (px < lap.w - 20) & (py > 20) & (py < lap.h - 20)
    H = lap.h // 8
    if m.sum() < 200:
        return np.zeros(3, np.float32)
    v = cv2.remap(np.concatenate(small), np.float32((px[m] + 0.5) / 8 - 0.5)[:, None], np.float32((py[m] + 0.5) / 8 - 0.5 + H * s.idx[m])[:, None], cv2.INTER_LINEAR)[:, 0]
    q = s.pts[m]
    h, w = lap.band.shape[:2]
    j = np.clip((lap.top - np.degrees(np.arctan2(q[:, 2], np.hypot(q[:, 0], q[:, 1])))) / lap.high * h, 0, h - 1).astype(int)
    b = np.float32(lap.band[j, (np.arctan2(q[:, 0], q[:, 1]) / (2 * np.pi) % 1 * w).astype(int) % w]) / 255
    ok = (v.max(1) < 0.9) & (b.max(1) < 0.9) & (v.min(1) > 0.08) & (b.min(1) > 0.05)
    if ok.sum() < 200:
        return np.zeros(3, np.float32)
    d = np.median((np.log(b[ok]) - ln(lap, v[ok])) @ GREY)  # the colour stays: the white balance is locked for turn and lap
    return np.full(3, np.clip(d, -0.4, 0.4), np.float32)


EVEN = 0.08  # m: shades wider than this are light, not floor
LIFT = 0.15
KEEP = 0.4  # how much of the wide unevenness of the light stays


def one_colour(pic, floor, n, h=512):
    """A floor of one colour: what isn't it goes, and the light on it becomes even. Gives the picture, what is left of the floor, and the plain
    tone everywhere."""
    small = cv2.resize(pic, (h, h), interpolation=cv2.INTER_AREA)
    f = cv2.resize(np.float32(floor), (h, h), interpolation=cv2.INTER_AREA) > 0.99
    px = SIDE / h
    q = tint(small)
    o = np.float32(cv2.erode(np.uint8(f), round_(1)))
    if o.sum() < 1500:
        return pic, floor, None
    usual = np.median(q[o > 0], 0)
    wide = lambda t, w, s: small_blur(t * w[..., None], s / px) / np.maximum(small_blur(w, s / px), 1e-5)[..., None]
    w = o * (np.abs(q - usual)[..., 1:].max(-1) < 0.2)
    for _ in range(3):
        near = wide(q, w, 0.22)
        d = q - near
        odd = np.maximum(np.maximum(np.abs(d[..., 1]), np.abs(d[..., 2])) / 0.10, np.where(d[..., 0] < 0, -d[..., 0] / 0.17, d[..., 0] / 0.20))
        w = o * (odd < 1)
    gone = np.uint8((odd >= 1) & f)
    # a joint is dark too, but thin
    gone = cv2.dilate(cv2.morphologyEx(gone, cv2.MORPH_OPEN, round_(1)), round_(2)) > 0
    left = pieces_of(f & ~gone, 100)
    if left.sum() < 1500:
        return pic, floor, None
    w = np.float32(left) * w
    t = np.log(np.maximum(small, 0.004))
    grey = t @ GREY
    # the tone is that of the well lit part, a little brighter still: the torch looks along the floor, but straight at the walls
    middle = float(np.quantile(grey[w > 0], 0.75))
    lit = (w > 0) & (np.abs(grey - middle) < 0.2)
    tone = np.median(t[lit], 0)
    tone += middle - tone @ GREY + LIFT
    # near a place its own surroundings, further out what lies further on
    over, under, share = np.zeros((h, h)), np.zeros((h, h)), 1.0
    for s_ in (0.45, 0.9, 1.8):
        over += share * small_blur((grey - middle) * w, s_ / px); under += share * small_blur(w, s_ / px); share *= 0.05
    want = np.float32(tone + (KEEP * over / np.maximum(under, 1e-9))[..., None])
    big = lambda a: cv2.resize(np.float32(a), (n, n), interpolation=cv2.INTER_LINEAR)
    k = big(np.where(small_blur(w, EVEN / px)[..., None] > 1e-3, want - wide(t, w, EVEN), 0))
    out = np.exp(np.log(np.maximum(pic, 0.004)) + k)
    return np.float32(np.clip(out, 0, 1)), floor & (big(left) > 0.5), big(np.exp(want))


def cut_off(pic, floor, n, h=512):
    """On a floor with a pattern: what looks unlike the floor and is cut off by the edge of what is shown (the leg of a chair and its shadow, the hem
    of a curtain, half a rug) goes: it would lie there like a sticker. What is unlike the floor and lies on it whole stays. Gives the floor that is
    left, and how much went (share of the floor)."""
    small = cv2.resize(pic, (h, h), interpolation=cv2.INTER_AREA)
    f = cv2.resize(np.float32(floor), (h, h), interpolation=cv2.INTER_AREA) > 0.99
    px = SIDE / h
    o = np.float32(f)
    if o.sum() < 1500:
        return floor, 0.0
    wide = lambda t, w, c: small_blur(t * w[..., None], c) / np.maximum(small_blur(w, c), 1e-5)[..., None]
    q = tint(wide(small, o, 1.2))
    # a fourth measure: how lively the pattern is, within 4 cm
    one = lambda t, w, c: small_blur(t * w, c) / np.maximum(small_blur(w, c), 1e-5)
    l = np.log(small @ GREY + DARK)
    fine = np.float32(np.minimum(np.abs(l - one(l, o, 3.0)), 0.5))
    q = np.concatenate([q, np.log(one(fine, o, 3.5) + 0.02)[..., None]], -1)
    usual = np.median(q[f], 0)
    spread = 1.48 * np.median(np.abs(q[f] - usual), 0)
    w = o * (np.abs(q - usual) < 2.5 * np.maximum(spread, 0.05)).all(-1)
    for _ in range(4):
        c = 0.30 / px
        b = small_blur(w, c)[..., None]
        d = q - (wide(q, w, c) * b + 0.05 * usual) / (b + 0.05)
        sp = 1.48 * np.median(np.abs(d[w > 0]), 0)
        t = [np.clip(3.5 * s, a, 1.5 * a) for s, a in zip(sp, (ODD[1], ODD[0], ODD[0], ODD[3]))]
        each = np.stack([np.where(d[..., 0] < 0, -d[..., 0] / t[0], d[..., 0] / ODD[2]), np.abs(d[..., 1]) / t[1], np.abs(d[..., 2]) / t[2], d[..., 3] / t[3]], -1)
        w = o * (each.max(-1) < 1)
    m = cv2.morphologyEx(np.uint8((each[..., :3].max(-1) >= 1) & f), cv2.MORPH_OPEN, round_(1))  # joints are thin: they stay
    m |= cv2.morphologyEx(np.uint8((each[..., 3] >= 1) & f), cv2.MORPH_OPEN, round_(5))  # and lively along a narrow band only
    m = pieces_of(m, 12)
    # what is clearly odd takes the less odd round it with it
    weak = cv2.morphologyEx(np.uint8((np.maximum(each[..., :3].max(-1), 0.8 * each[..., 3]) >= 0.7) & f), cv2.MORPH_OPEN, round_(1)) > 0
    near = np.uint8(m)
    for _ in range(5):
        near = np.uint8(m | (weak & (cv2.dilate(near, round_(2)) > 0)))
    m = cv2.morphologyEx(near, cv2.MORPH_CLOSE, round_(3))
    k, what, about, _ = cv2.connectedComponentsWithStats(m, connectivity=8)
    rim = cv2.dilate(np.uint8(~f), round_(4)) > 0
    touch = (np.bincount(what[rim], minlength=k) > 0) & (about[:, 4] >= 25)
    touch[0] = False
    gone = cv2.dilate(np.uint8(touch[what]), round_(3)) > 0
    left = pieces_of(cv2.morphologyEx(np.uint8(f & ~gone), cv2.MORPH_OPEN, round_(5)), 800)
    big = cv2.resize(np.float32(left), (n, n), interpolation=cv2.INTER_LINEAR) > 0.5
    return floor & big, 1 - float(left.sum()) / float(f.sum())


ODD = 0.12, 0.26, 0.60, 0.7  # how unlike the floor round it: in colour, darker, brighter, livelier (ln)


def tone_of(pic, floor):
    """The plain tone beside the floor: what lies near a place counts most, what lies further on only where there is nothing nearer. No detail."""
    m, n = 128, pic.shape[0]
    w = cv2.resize(np.float32(floor), (m, m), interpolation=cv2.INTER_AREA)
    q = cv2.resize(np.float32(pic * floor[..., None]), (m, m), interpolation=cv2.INTER_AREA)
    if w.sum() < 5:
        return np.zeros((n, n, 3), np.float32)
    wide = lambda a, s: cv2.GaussianBlur(a, (0, 0), s, borderType=cv2.BORDER_CONSTANT)
    # a dark rug or the foot of a chair doesn't set the tone: what is unlike the floor further round counts little
    own_ = np.log(np.maximum(q / np.maximum(w, 1e-3)[..., None], 0.01))
    count = np.where(w > 0.3, w, 0)
    usual = np.median(own_[w > 0.3], 0)
    for s in (20, 14):
        round_about = (wide(np.float32(own_ * count[..., None]), s) + 0.02 * usual) / (wide(np.float32(count), s) + 0.02)[..., None]
        d = own_ - round_about
        light = d.mean(-1)
        odd = np.linalg.norm(d - light[..., None], axis=-1) / 0.12, np.minimum(0, light + 0.15) / 0.25  # another colour, or much darker; brighter is only light
        count = np.float32(w / (1 + odd[0] ** 2 + odd[1] ** 2) ** 2)
    count = np.float32(count)
    q = np.float32(np.exp(own_) * count[..., None])
    over, under, share = np.zeros((m, m, 3)), np.zeros((m, m)), 1.0
    for s in (2.5, 5, 9, 16, 28):
        over += share * wide(q, s)
        under += share * wide(count, s)
        share *= 0.12
    return cv2.resize(np.float32(over / np.maximum(under, 1e-7)[..., None]), (n, n), interpolation=cv2.INTER_CUBIC)


def smooth(t):
    t = np.clip(t, 0, 1)
    return t * t * (3 - 2 * t)


def inside(lap, n):
    """How far inside the walls a place of the floor's plane lies, m: beyond a wall's foot that plane is the wall itself."""
    X, Y = np.meshgrid(np.float32(axis(n)), np.float32(axis(n)))
    r = np.hypot(X, Y)
    if lap.outline is None:
        return np.full((n, n), 9.0, np.float32), r
    m = len(lap.outline)
    a = np.arctan2(X, Y) / (2 * np.pi) % 1 * m - 0.5
    i = np.floor(a).astype(int)
    f = a % 1
    return np.float32(lap.outline[i % m] * (1 - f) + lap.outline[(i + 1) % m] * f - r), r


def picture(lap, n=1024, say=print, solved=None):
    """All of it. What the entry gets: rgb and on (how much of it to show, 0..1); and what the checks need.
    solved: only for trying things out, what [solved_of] gave for the same lap: the slow half is not done again."""
    t0 = [time.process_time()]
    times = {}

    def tick(name):
        t = time.process_time()
        times[name] = round(t - t0[0], 2)
        t0[0] = t
    band = Band(lap)
    if solved is None:
        sure = begin(lap, band, say); tick("begin")
        first, pts, how, about = join(lap, band, say, sure); tick("join")
        two = halves(lap, first, pts, how)
    else:
        (lap.p, lap.free, lap.rough), first, pts, how, about, two = solved
        lap.p = lap.p.copy()
    keep = (lap.p.copy(), lap.free, lap.rough), first, pts, how, about, two
    plain = lap.rough < PLAIN
    group, lap.loose = groups(lap.m, pts, about)
    if lap.loose.any():
        # on a floor of one colour nobody sees a few cm: such views stay where the sensor and their neighbours put them. On a pattern they'd show
        if plain:
            lap.loose[:] = False
        else:
            say(f"  views {np.nonzero(lap.loose)[0].tolist()} hang on nothing: left out")
    mid, count, seen, sure_ = heights(lap)
    surface, _ = grow(lap, NEAR)
    floor = known_floor(sure_, surface, plain); tick("check")
    if floor.sum() * (SIDE / N) ** 2 < 0.3:  # nothing that can be believed to be floor
        none = np.zeros((n, n), np.float32)
        return dict(rgb=none[..., None].repeat(3, 2), on=none, shown=none > 0, floor=none > 0, who=np.full((n, n), -1, np.int16), first=first, pts=pts, about=about, halves=two, times=times, mid=mid, solved=keep,
                    pic=none[..., None].repeat(3, 2), signs=dict(area=0.0), why="little")
    light = even(lap, floor, seen, plain, say)
    lap.shiny = shiny(lap, light, floor)
    # a view that shows something else where another one shows the floor must not have the say there
    calm_, sure_flat = np.zeros((N, N), bool), pieces_of((sure_[0] > 0) & (sure_[0] >= sure_[1]), 60)
    for ya, xa, _, q in surface:
        calm_[ya, xa] |= q
    other = [~q & calm_[ya, xa] & ~sure_flat[ya, xa] for ya, xa, _, q in surface]
    seen = [(a[0], a[1], a[2], a[3] | b) for a, b in zip(seen, other)]
    label = own(lap, light, floor, seen); tick("own")
    noisy, poor = lap.noise > NOISY, [(a[0], a[1], b) for a, b in zip(seen, other)]
    lines = joints(lap, light, about, poor, floor) if noisy else []
    if lines:
        say("  joints:", len(lines), "of them drawn, m:", [round(float((q[2] != 0).sum()) * STEP, 1) for q in lines], "strength mm:", [round(1000 * float(np.median(q[2][q[2] != 0])), 2) for q in lines])
    tick("joints")
    pic, ok, who = paint(lap, light, label, floor, n, poor, lines, noisy, plain)
    flat, flat_ok = band_down(lap, 256)
    big = cv2.resize(np.uint8(floor), (n, n), interpolation=cv2.INTER_LINEAR) > 0
    big &= ok
    level = tone = None
    went = 0.0
    if plain:
        pic, big, tone = one_colour(pic, big, n)
        level = exposure(lap, band)
        say("  the band is brighter by", np.round(level, 2))
    else:
        big, went = cut_off(pic, big, n)
        say(f"  cut off by the edge and left out: {100 * went:.0f} % of the floor")
    gain, shared = shade(lap, pic, big, flat, flat_ok, level)
    gain = cv2.resize(np.exp(gain), (n, n), interpolation=cv2.INTER_LINEAR)
    pic = np.clip(pic * gain, 0, 1)
    inner = cv2.distanceTransform(np.uint8(big), cv2.DIST_L2, 5) * SIDE / n
    tone = tone_of(pic, inner > 0.04) if tone is None else np.clip(tone * gain, 0, 1)
    a = smooth((inner - 0.03) / 0.08)[..., None]
    rgb = pic * a + tone * (1 - a)
    away = cv2.distanceTransform(np.uint8(~big), cv2.DIST_L2, 5) * SIDE / n
    within, r = inside(lap, n)
    on = (1 - smooth((away - 1.8) / 0.8)) * smooth((within + 0.014) / 0.016) * (1 - smooth((r - 2.5) / 0.25))
    tick("paint")
    say("  cpu", times, "sum", round(sum(times.values()), 1))
    res = dict(rgb=np.clip(rgb, 0, 1), on=on, shown=a[..., 0] > 0.05, floor=big, who=np.where(big, who, -1), first=first, pts=pts, about=about, halves=two, times=times, mid=mid, shared=shared, light=light, pic=pic, quiet=noisy and plain, lines=lines, went=went, solved=keep)
    res["signs"] = signs(lap, band, res)
    tick("signs")
    res["why"] = why_not(lap, res["signs"])
    return res


# ------------------------------------------------------------------------------------------------ may it be shown?

def signs(lap, band, res):
    """What the phone itself can know about how right a floor is."""
    m, n = lap.m, res["who"].shape[0]
    step = n // 128
    who = res["who"][step // 2::step, step // 2::step]
    ax = axis(n)[step // 2::step]
    y, x = np.nonzero(who >= 0)
    k = who[y, x]
    out = dict(area=float(len(k) * (SIDE / 128) ** 2))
    if len(k) < 30:
        return dict(out, went=0.0, apart=999.0, apart_mid=999.0, step=999.0, held=0.0, fit=0.0, off_band=None, chain=0, alone=m)
    X, Y = ax[x], ax[y]
    px, py, _ = lap.back(k, X, Y, np.full(len(k), lap.ground), lap.p)
    z = np.full(len(k), lap.ground)
    d = np.array([np.hypot(*(lap.onto(k, px, py, a, z) - lap.onto(k, px, py, b, z)).T) for a, b in res["halves"]]) * 1000
    out.update(apart=float(np.quantile(d, .9)), apart_mid=float(np.median(d)))
    # the band: how many corners fit, and what each view hangs on
    a, pts = res["about"], res["pts"]
    good = a["rs"] < 4
    out["fit"], out["held"] = float(good.mean()) if len(good) else 0.0, int(good.sum())
    per = np.bincount(pts.k[good], minlength=m) >= 6
    out["views"] = int(per.sum())
    w = (a["w"] > 0.5) & (a["rf"] < 9)
    link = np.zeros(m, int)
    for i in range(m):
        s = w & (pts.i == i)
        link[i] = (s & pts.has[:, 0]).sum()
    used = np.isin(np.arange(m), np.unique(k))
    # a view that shows floor needs corners in common with a neighbour, or the band
    out["alone"] = int(sum(used[i] and link[i] < 6 and link[i - 1] < 6 and not per[i] for i in range(m)))
    # the floor against the band's own floor, where both show it: what one would see as a step
    n2 = 640
    flat, ok = band_down(lap, n2)
    mine = cv2.resize(np.float32(res["pic"]), (n2, n2), interpolation=cv2.INTER_AREA)
    f = cv2.resize(np.uint8(res["floor"]), (n2, n2), interpolation=cv2.INTER_NEAREST) > 0
    both = cv2.erode(np.uint8(f & ok), np.ones((9, 9), np.uint8))
    out["off_band"], out["off_n"] = None, 0
    if both.sum() > 500:
        A, B = bytes_of(calm(np.float32(mine @ GREY), f, 10)), bytes_of(calm(np.float32(flat @ GREY), ok, 10))
        q, t = follow(A, B, both, 300, 8, 31, 2, 0.25 / SIDE * n2)
        out["off_n"] = len(q)
        if len(q) >= 10:
            v = (t - q) * SIDE / n2
            out["off_band"] = float(1000 * np.median(np.hypot(*v.T)))
            out["off_band90"] = float(1000 * np.quantile(np.hypot(*v.T), .8))
    out["loose"] = int(lap.loose.sum())
    out["went"] = float(res["went"])
    st, broken, looked = steps(lap, res)
    out.update(seen_n=len(st), seen_mid=float(np.median(st)) if len(st) else 0.0, seen90=float(np.quantile(st, 0.9)) if len(st) else 0.0, seen_broken=int(broken), seen_looked=int(looked))
    # floor that lies beyond the room's own walls: then the lap as a whole lies wrong, or the walls do
    within, _ = inside(lap, n)
    f_ = res["floor"]
    out["beyond"] = float((f_ & (within < -0.10)).sum() / max(1, f_.sum()))
    s = Start(lap, band)
    r, c = s.alike(lap.p, True)
    out["alike"] = float((r * c).sum() / max(c.sum(), 1))
    return out


def steps(lap, res, n=1024, many=260, half=12, reach=8, note=None):
    """How large the steps are that somebody SEES: at places all along the cuts the two views that meet there are laid over each other. Where both
    show something (a joint, a speck, a pattern), how far is it moved? Across a line only, for along it nobody sees a step. mm, one number for each
    place with something to see; and how many places there were where the two show something, but not the same."""
    who, floor = res["who"], res["floor"]
    edge = []
    for ax_ in (0, 1):
        o = np.roll(who, -1, ax_)
        t = (who != o) & (who >= 0) & (o >= 0) & floor
        t[-1], t[:, -1] = False, False
        y, x = np.nonzero(t)
        edge.append(np.stack([y, x, who[y, x], o[y, x]], 1))
    edge = np.concatenate(edge)
    if len(edge) < 20:
        return np.zeros(0), 0, 0
    # one place every 5 cm or so
    cell, keep, used = 0.05 / SIDE * n, [], set()
    for q in edge[np.lexsort((edge[:, 1], edge[:, 0]))]:
        key = (int(q[0] / cell), int(q[1] / cell))
        if key not in used:
            used.add(key); keep.append(q)
    keep = np.array(keep)[:: max(1, len(keep) // many + 1)] if len(keep) > many else np.array(keep)
    px = SIDE / n
    big = half + reach
    g = np.arange(-big - 6, big + 7)
    dx, dy = np.meshgrid(g, g)
    out, broken, looked = [], 0, 0
    g_ = cv2.GaussianBlur(np.float32(res["pic"] @ GREY), (0, 0), 1.5)
    shown_ = g_ / np.maximum(small_blur(g_, 7), 0.02) - 1
    drawn = draw(res["lines"], n)[1] > 0.5 if res["quiet"] else None
    for y, x, i, j in keep:
        if floor[max(0, y - half):y + half, max(0, x - half):x + half].mean() < 0.98:
            continue
        looked += 1
        X, Y = ((x + dx + 0.5) / n - 0.5) * SIDE, ((y + dy + 0.5) / n - 0.5) * SIDE
        two, fine = [], True
        for k in (i, j):
            v, ok, _, _ = lap.lay(k, X, Y, lap.ground, lap.fine[k], every=1)
            fine &= ok.mean() > 0.97
            lum = max(float(np.median(v)), 0.02)
            two.append((v - cv2.GaussianBlur(v, (0, 0), 7))[6:-6, 6:-6] / lum)
        if not fine:
            continue
        a, b = two[0][reach:-reach, reach:-reach], np.float32(two[1])
        a = np.float32(a - a.mean())
        # is there anything to see? the noise of both is what doesn't agree when they lie best on each other
        r = cv2.matchTemplate(b, a, cv2.TM_CCOEFF_NORMED)
        best = float(r.max())
        soft = cv2.GaussianBlur(a, (0, 0), 1.5)
        see = float(np.sort(np.abs(soft).ravel())[-len(soft.ravel()) // 25:].mean())
        if see < max(SEEN, 2.5 * float(soft.std())):  # noise is everywhere alike, a mark is not
            continue
        if res["quiet"]:
            # a drawn joint is one line for all views and can't be broken at a cut; how far the views lie beside it is counted below
            if drawn[max(0, y - half):y + half, max(0, x - half):x + half].any():
                continue
            # noise and mirror images were taken out: is the mark still there in what is shown?
            q = shown_[max(0, y - half):y + half, max(0, x - half):x + half]
            if float(np.sort(np.abs(q).ravel())[-len(q.ravel()) // 25:].mean()) < SEEN / 2:
                continue
        if best < 0.45:
            broken += 1
            if note is not None:
                note.append((x, y, -1, best, see, a, b))
            continue
        yy, xx = np.nonzero(r > best - 0.06)
        out.append(float(np.hypot(yy - reach, xx - reach).min() * px * 1000))
        if note is not None:
            note.append((x, y, out[-1], best, see, a, b))
    # and the long lines: how far each view's pieces lie beside the line all share, against the next view that shows it
    l, v = res["pts"].lines, res["about"]["v"]
    for c in range(len(l.at)):
        beside = [1000 * v[(l.c == c) & (l.k == k)].mean() for k in range(lap.m) if ((l.c == c) & (l.k == k)).any()]
        out += np.abs(np.diff(beside)).tolist()
    return np.array(out), broken, looked


SEEN = 0.035  # a mark has to be this much darker or brighter than the floor round it before anybody sees it broken
LIMITS = dict(area=2.5, went=0.3, seen=12.0, broken=0.15, apart=60.0, alike=0.10, fit=0.45, held=60, band=45.0, band90=80.0, beyond=0.4)


def why_not(lap, s):
    """None, or why this floor must not be shown. Said for the log, never for the user. The first question is what somebody would SEE."""
    q = LIMITS
    if s["area"] < q["area"]:
        return "little"
    if s["went"] > q["went"]:
        return "cut"  # rugs, chairs or their shadows are cut off by the edge: what is left is patchwork
    if s["seen_n"] >= 5 and s["seen90"] > q["seen"]:
        return "step"  # joints or marks are moved at the cuts
    if s["seen_broken"] >= 5 and s["seen_broken"] > q["broken"] * (s["seen_n"] + s["seen_broken"]):
        return "broken"  # what two neighbours show there isn't the same at all
    if s["apart"] > q["apart"]:
        return "apart"  # the measurements contradict each other
    if s["alike"] < q["alike"] or s["fit"] < q["fit"] or s["held"] < q["held"]:
        return "band"  # nobody knows where in the room it lies
    if s["off_n"] >= 25 and (s["off_band"] > q["band"] or s["off_band90"] > q["band90"]):
        return "place"
    if s["beyond"] > q["beyond"]:
        return "walls"
    return None
