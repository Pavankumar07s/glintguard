"""A room sweep, view by view: the Python twin of RoomProcessor.kt (keep the two in step).

Views come with the phone's direction. Windows of WINDOW views go through pipeline.judge; every glint gets a direction
in the room and is joined with what earlier windows found. ROOM (pipeline.py) = the parameters of a sweep, OLD = version 8.
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field, replace

import cv2
import numpy as np

from pipeline import PARAMS, ROOM, Track, align_input, chain, corners_of, judge, match_to_ref, see

WINDOW = 5
STRIDE = 2
MERGE_DEG = 3.5
MIN_WINDOWS = 2
MIN_LOOK_WINDOWS = 2
MAX_LOOK = 3
MAX_LIST = 20
SURE = 5             # the strongest by the detector alone (look closer in MIN_LOOK_WINDOWS windows) are always in the list
CROP = 120           # half the side of the photo of a glint
SAME_PX = 6.0        # full px: two windows that point here in the same view mean the same thing
APART_PX = 24.0      # full px: and this far apart in the same view they are two things, however close their directions are

LOOK_LIKE = 0.60     # look closer: this much like a lens (Look.like, median over the views)
STOP_LIKE = 0.75     # and to stop the person while turning: more, in STOP_VIEWS views
STOP_VIEWS = 4
UNKNOWN = 0.3        # likeness of what was only seen at the edge of the picture

OLD = {**PARAMS, "persistence_in_frame": True}  # version 8
OLD_RULES = {"max_list": 12, "same_view": False, "look": False, "max_look": 5}
RULES = {"max_list": MAX_LIST, "same_view": True, "look": True, "max_look": MAX_LOOK}


# ----------------------------------------------------------------------------- directions (OrientationTracker.kt)

def to_angles(m, dx: float, dy: float, dz: float) -> tuple[float, float]:
    wx, wy, wz = (m[r] * dx + m[r + 1] * dy + m[r + 2] * dz for r in (0, 3, 6))
    return math.degrees(math.atan2(wx, wy)) % 360, math.degrees(math.atan2(wz, math.hypot(wx, wy)))


def forward(m) -> tuple[float, float]:
    return to_angles(m, 0.0, 0.0, -1.0)


def pixel_to_angles(m, u: float, v: float, w: int, h: int, f: float) -> tuple[float, float]:
    return to_angles(m, (u - w / 2) / f, -(v - h / 2) / f, -1.0)


def angles_to_pixel(m, bearing: float, elevation: float, w: int, h: int, f: float) -> tuple[float, float] | None:
    """None when it is behind the phone. Outside the frame is possible: check against w and h."""
    b, e = math.radians(bearing), math.radians(elevation)
    v = (math.cos(e) * math.sin(b), math.cos(e) * math.cos(b), math.sin(e))
    dx, dy, dz = (m[c] * v[0] + m[3 + c] * v[1] + m[6 + c] * v[2] for c in range(3))
    return None if dz > -1e-6 else (w / 2 + f * dx / -dz, h / 2 - f * dy / -dz)


def angle_diff(a: float, b: float) -> float:
    d = math.fmod(a - b, 360.0)
    return d - 360 if d > 180 else d + 360 if d <= -180 else d


def angular_sep(b1: float, e1: float, b2: float, e2: float) -> float:
    def v(b, e):
        b, e = math.radians(b), math.radians(e)
        return math.cos(e) * math.sin(b), math.cos(e) * math.cos(b), math.sin(e)
    return math.degrees(math.acos(max(-1.0, min(1.0, sum(x * y for x, y in zip(v(b1, e1), v(b2, e2)))))))


# ----------------------------------------------------------------------------- a second look at one glint, in colour

LOOK_R = 40          # full px around it that are looked at
LOOK_REACH = 14      # the detector works at half size and takes neighbours for one: the point may be this far off
MAX_REACH = 24       # and further in a long blob: a lens and the shine beside it are often one blob
SMALL = 80           # full px at half height that a point may have; our 11 labelled lenses have 8 to 40, the webcam in a room 40
SMALL_END = 320
ROUND = 1.8          # length / width; motion makes a point a little longer
DISC_R = 16          # full px: a lens and its black barrel have at most this radius: 16 mm across at 0.45 m and more
DISC_WAYS = 16       # directions in which the edge of the disc is looked for
DISC_MISS = 4        # in so many of them it may be missing: something in front of it, a housing as dark as the lens
DISC_LOW = 0.2       # the disc is this much darker than what is around it: nothing yet
DISC_FULL = 0.5      # half as bright: surely a disc
DISC_STEP = 10.0     # levels: a smaller step can be noise
WEAK_AREA = 4        # full px that such a point has when it is too weak to measure
DISC_PEAK = 6.0      # full px: the point in a disc is at most this far from where the detector saw it (it works at half size)
_YY, _XX = np.mgrid[0:2 * LOOK_R + 1, 0:2 * LOOK_R + 1].astype(np.float32)


def _kernel(sigma: float) -> np.ndarray:
    k = np.exp(-np.arange(-3, 4) ** 2 / (2 * sigma * sigma))
    return k / k.sum()


@dataclass
class Look:
    """What the colour picture says about one glint in one view."""
    like: float      # 0..2: how much like a lens; pin * (1 + colour or disc)
    pin: float       # 0..1: a small, round, bright point with dark all around it
    colour: float    # 0..1: it has a colour that its surroundings don't have. Coatings give many lenses one, not all
    area: int
    aspect: float
    dark: float      # 1 = black around it, 0 = as bright as the point itself
    x: float         # full px of the view
    y: float
    disc: float = 0.0  # 0..1: it lies in a dark round disc with something lighter all around: the black barrel of a lens in its
                       # housing. A lens in a black thing shows none, so like colour it can only lift a point


def _around(m: np.ndarray, cx: float, cy: float, r: float) -> float:
    """How bright it is around a point, 8 directions: the brightest line through it, or the 4th brightest direction. So one
    bright neighbour doesn't count, a line, an edge and a patch do."""
    d = np.hypot(_XX - cx, _YY - cy)
    way = ((np.arctan2(_YY - cy, _XX - cx) + 1.125 * math.pi) / (math.pi / 4)).astype(int) % 8
    ring = (d >= r) & (d < r + 4)
    s = [float(m[g].mean()) if (g := ring & (way == k)).any() else 0.0 for k in range(8)]
    return max(max(min(s[k], s[k + 4]) for k in range(4)), sorted(s, reverse=True)[3])


def look_at(luma: np.ndarray, vu: np.ndarray | None, x: float, y: float, reach: float = LOOK_REACH) -> Look | None:
    """luma: full size torch-on picture; vu: its colour at half size, (V, U) as in NV21, None = not known.
    None = too near the edge to tell."""
    h, w = luma.shape
    x, y = int(round(x)), int(round(y))
    r = LOOK_R
    if x < r or y < r or x >= w - r or y >= h - r:
        return None
    lum = luma[y - r:y + r + 1, x - r:x + r + 1].astype(np.float32)
    if vu is None:
        cr = cb = np.zeros_like(lum)
    else:
        iy, ix = np.arange(y - r, y + r + 1) // 2, np.arange(x - r, x + r + 1) // 2
        c = vu[iy[:, None], ix[None, :]].astype(np.float32) - 128
        cr, cb = c[..., 0], c[..., 1]
    top = np.clip(np.max([lum + 1.402 * cr, lum - 0.344 * cb - 0.714 * cr, lum + 1.772 * cb], axis=0), 0, 255)
    fine, wide = _kernel(1.0), _kernel(1.2)
    top = cv2.sepFilter2D(top.astype(np.float32), cv2.CV_32F, fine, fine, borderType=cv2.BORDER_REPLICATE)
    cr, cb = (cv2.sepFilter2D(m, cv2.CV_32F, wide, wide, borderType=cv2.BORDER_REPLICATE) for m in (cr, cb))
    best = None
    for m in (top, np.hypot(cr, cb)):  # the point may stand out by its light or by its colour
        peaks = (m == cv2.dilate(m, np.ones((5, 5), np.uint8))) & (np.hypot(_XX - r, _YY - r) <= reach) & (top >= 60)
        for cy, cx in zip(*np.nonzero(peaks)):
            one = _one(m, top, cr, cb, int(cx), int(cy))
            if one and (best is None or one.like > best.like):
                best = one
    if best is None:  # nothing stands out of the wider surroundings; in a dark disc the light housing hides a weak point
        best = _weak_point(top, r)
        if best is None:
            return Look(0, 0, 0, 0, 1, 0, x, y)
    else:
        _in_disc(best, top, best.area)
    best.x += x - r
    best.y += y - r
    return best


def _weak_point(top: np.ndarray, r: int) -> Look | None:
    """Of the peaks that are at most DISC_PEAK from the middle, the one that is most like a lens in its dark disc."""
    best = None
    for cy, cx in zip(*np.nonzero((top == cv2.dilate(top, np.ones((5, 5), np.uint8))) & (np.hypot(_XX - r, _YY - r) <= DISC_PEAK))):
        k = Look(0, 0, 0, 0, 1, 0, int(cx), int(cy))
        if _in_disc(k, top, WEAK_AREA) and (best is None or k.like > best.like):
            best = k
    return best


def _in_disc(k: Look, top: np.ndarray, area: int) -> bool:
    """Does the point k lie in a dark round disc? Then its darkness is that of the disc: the ring that `dark` looks at can
    already lie on the housing. Looks for one radius at which it gets lighter in nearly all directions."""
    n = 2 * LOOK_R
    radii = np.arange(DISC_R + 4)
    ways = np.arange(DISC_WAYS) * (2 * math.pi / DISC_WAYS)
    xs = np.rint(k.x + np.outer(np.cos(ways), radii)).astype(int)
    ys = np.rint(k.y + np.outer(np.sin(ways), radii)).astype(int)
    ok = (xs >= 0) & (ys >= 0) & (xs <= n) & (ys <= n)
    ray = np.where(ok, top[np.clip(ys, 0, n), np.clip(xs, 0, n)], 0).astype(np.float64)  # outside is never a housing
    first = math.ceil(math.sqrt(area / math.pi) + 1.5)  # where the point itself has ended
    best, inside = 0.0, 0.0
    for edge in range(first + 1, DISC_R + 1):
        # dark as a whole and dark right up to the edge: in a dark stripe the edge is nowhere at one distance
        disc = np.maximum(ray[:, first:edge].mean(1), ray[:, max(first, edge - 2):edge].mean(1))
        house = ray[:, edge + 1:edge + 4].mean(1)
        step = float(np.sort(house - disc)[DISC_MISS])
        if step <= 0:
            continue
        darker = float(np.sort((house - disc) / np.maximum(house, 1))[DISC_MISS]) * min(1.0, step / DISC_STEP)
        if darker > best:
            best, inside = darker, float(np.sort(disc)[DISC_WAYS - 1 - DISC_MISS])
    k.disc = min(1.0, max(0.0, (best - DISC_LOW) / (DISC_FULL - DISC_LOW)))
    if k.disc > 0:
        k.pin = max(k.pin, k.disc * max(0.0, 1 - inside / max(1.0, float(ray[:, :2].max()))))
        k.like = k.pin * (1 + 1 - (1 - k.colour) * (1 - k.disc))
    return k.disc > 0


def _one(m, top, cr, cb, cx: int, cy: int) -> Look | None:
    near = np.sort(m[np.hypot(_XX - cx, _YY - cy) < 18])
    low, high = float(near[len(near) // 4]), float(m[cy, cx])
    if high - low < 15:
        return None
    _, lab = cv2.connectedComponents((m >= (low + high) / 2).astype(np.uint8), connectivity=8)
    core = lab == lab[cy, cx]
    area = int(core.sum())
    if area > 600:
        return None
    ys, xs = np.nonzero(core)
    mx, my = float(xs.mean()), float(ys.mean())
    a, b, c = float(xs.var()) + 1 / 12, float(ys.var()) + 1 / 12, float(((xs - mx) * (ys - my)).mean())
    off = math.hypot((a - b) / 2, c)
    aspect = math.sqrt(((a + b) / 2 + off) / max((a + b) / 2 - off, 1 / 12))
    r = 1.6 * math.sqrt(area / math.pi) + 2
    dark = max(0.0, 1 - _around(top, mx, my, r) / float(top[core].mean()))
    d = np.hypot(_XX - mx, _YY - my)
    ring = (d >= r) & (d < r + 4)
    u, v = float(np.sort(cr[ring])[ring.sum() // 2]), float(np.sort(cb[ring])[ring.sum() // 2])
    differs = math.hypot(float(cr[core].mean()) - u, float(cb[core].mean()) - v)
    size = min(1.0, max(0.0, 1 - (area - SMALL) / (SMALL_END - SMALL)))
    colour = min(1.0, max(0.0, (differs - _around(np.hypot(cr - u, cb - v), mx, my, r) - 10) / 50)) * size
    pin = dark * size * min(1.0, max(0.0, 1 - (aspect - ROUND) / 2))
    return Look(pin * (1 + colour), pin, colour, area, aspect, dark, mx, my)


# ----------------------------------------------------------------------------- the sweep

@dataclass
class Spot:
    bearing: float
    elevation: float
    score: float
    view: int
    px: float
    py: float
    features: dict
    reasons: list[str]
    last_window: int
    windows: int = 1
    look_windows: int = 0
    seen: dict[int, list[tuple[float, float]]] = field(default_factory=dict)  # view -> work-scale positions of its blobs
    joined: list[tuple[int, int]] = field(default_factory=list)               # (window, track id), only for room_replay
    looks: dict[int, Look | None] = field(default_factory=dict)               # view -> the second look; None = at the edge
    at: dict[int, tuple[float, float]] = field(default_factory=dict)          # view -> where it is there, full px
    photo: float = -1.0   # how good the view is that px, py, the direction and the crops come from

    @property
    def like(self) -> float:
        got = sorted(k.like for k in self.looks.values() if k)
        return UNKNOWN if not got else (got[(len(got) - 1) // 2] + got[len(got) // 2]) / 2

    @property
    def rank(self) -> float:
        """The score of the result, 0..1. The detector's own score is above 0.9 for half of everything in a room."""
        return 0.35 * self.score + 0.65 * min(1.0, self.like) if self.looks else self.score


@dataclass
class Window:
    start: int
    n: int
    result: object
    live: list[tuple[int, float, float]]  # spots that would stop the person after this window: (index, bearing, elevation)


def windows_of(n: int) -> list[tuple[int, int]]:
    """(first view, how many): what add() and finish() make of n views."""
    out, start = [], 0
    while start + WINDOW <= n:
        out.append((start, WINDOW))
        start += STRIDE
    covered = 0 if start == 0 else start - STRIDE + WINDOW
    if n > covered and n - start >= 2:
        out.append((start, n - start))
    return out


class Sweep:
    """views: (view with .lit/.unlit, matrix or None). focal in px of the full frame."""

    def __init__(self, views, focal: float, p=ROOM, rules=RULES):
        self.focal, self.p, self.rules, self.matrices = focal, p, rules, [m for _, m in views]
        self.spots: list[Spot] = []
        self.windows: list[Window] = []
        self.n = len(views)
        self._ahead = [forward(m) if m is not None else None for _, m in views]
        s = p["work_scale"]
        seen, corners, pairs = {}, {}, {}
        for start, n in windows_of(len(views)):
            for i in range(start, start + n):
                if i not in seen:
                    seen[i] = see(0, views[i][0], p)
                    corners[i] = corners_of(align_input(seen[i].lit), p)
            for i in [i for i in seen if i < start]:
                del seen[i], corners[i]
            h, w = seen[start].lit.shape
            self.size = (w / s, h / s)

            def match(a, b):
                ia, ib = start + a, start + b
                if (ia, ib) not in pairs:
                    pairs[ia, ib] = match_to_ref(corners[ia], corners[ib], p)
                return pairs[ia, ib]

            # copies: a blob says which view of the window it is in, and where it lies in the first one
            now = [replace(seen[start + k], blobs=[replace(b, view=k) for b in seen[start + k].blobs]) for k in range(n)]
            r = judge(now, chain(n, match), p)
            self.windows.append(Window(start, n, r, []))
            # in the order of the turn: a near thing that slid is one track per view, and each is compared with the view next to it
            for t in sorted(r.tracks, key=lambda t: min(b.view for b in t.blobs)):
                if t.dropped is None and t.band != "ordinary":
                    self._join(start, t, s, views)
            self.windows[-1].live = [(self.spots.index(q), q.bearing, q.elevation) for q in self.stops()]

    def _join(self, window: int, t: Track, s: float, views) -> None:
        best = max(t.blobs, key=lambda b: b.peak)
        view = window + best.view
        if self.matrices[view] is None:
            return
        b, el = self._direction(view, best.x / s, best.y / s)
        look = t.band == "look_closer"
        looks = {window + c.view: self._look(window + c.view, c, s, views) for c in t.blobs} if self.rules["look"] else {}
        at = {window + c.view: (one.x, one.y) if (one := looks.get(window + c.view)) else (c.x * 2, c.y * 2) for c in t.blobs}
        if self.rules["same_view"]:
            near = self._same(at)
        else:
            near = min(self.spots, key=lambda q: angular_sep(q.bearing, q.elevation, b, el), default=None)
            if near and angular_sep(near.bearing, near.elevation, b, el) >= MERGE_DEG:
                near = None
        if near is None:
            near = Spot(b, el, t.score, view, best.x / s, best.y / s, t.features, t.reasons, window, look_windows=int(look))
            self.spots.append(near)
        else:
            if near.last_window != window:
                near.windows += 1
                near.look_windows += int(look)
                near.last_window = window
            elif look and near.look_windows == 0:
                near.look_windows = 1
            if t.score > near.score:
                near.score, near.features, near.reasons = t.score, t.features, t.reasons
                if not self.rules["look"]:
                    near.bearing, near.elevation, near.view, near.px, near.py = b, el, view, best.x / s, best.y / s
        for c in t.blobs:
            near.seen.setdefault(window + c.view, []).append((c.x, c.y))
            had, one = near.looks.get(window + c.view), looks.get(window + c.view)
            if window + c.view not in near.at or one and (had is None or one.like > had.like):
                near.at[window + c.view] = at[window + c.view]
        near.joined.append((window, t.id))
        for c in t.blobs:
            if self.rules["look"]:
                self._photo(near, window + c.view, looks[window + c.view], c.x / s, c.y / s)

    def _same(self, at: dict[int, tuple[float, float]]) -> Spot | None:
        """Which spot is this? A near thing changes its direction while the arm turns (up to a degree per view), and a shine
        beside a lens has nearly its direction. So first by the views that both were seen in: the same place there = the same
        thing, clearly another place = another thing. Only without such views by direction, from where the phone pointed most alike."""
        best, best_d = None, 1.0
        for q in self.spots:
            both = [math.dist(q.at[k], xy) for k, xy in at.items() if k in q.at]
            if both:
                d = min(both) / SAME_PX * 0.5 if min(both) < SAME_PX else 0.5 + 0.5 * float(np.median(both)) / APART_PX
            else:
                i, j = min(((i, j) for i in q.at if self._ahead[i] for j in at if self._ahead[j]), key=lambda x: angular_sep(*self._ahead[x[0]], *self._ahead[x[1]]))
                d = 0.5 + 0.5 * angular_sep(*self._direction(i, *self._px(q.at[i])), *self._direction(j, *self._px(at[j]))) / MERGE_DEG
            if d < best_d:
                best, best_d = q, d
        return best

    def _px(self, xy: tuple[float, float]) -> tuple[float, float]:
        z = 1 if self.p["work_scale"] < 1 else 2
        return xy[0] / z, xy[1] / z

    def _look(self, k: int, blob, s: float, views) -> Look | None:
        v = views[k][0]
        lit = v.lit if s < 1 else cv2.resize(v.lit, None, fx=2, fy=2, interpolation=cv2.INTER_LINEAR)  # made-up rooms are half size
        return look_at(lit, getattr(v, "vu", None), blob.x * 2, blob.y * 2, min(MAX_REACH, max(LOOK_REACH, 2 * blob.half + 6)))

    def _photo(self, q: Spot, k: int, one: Look | None, x: float, y: float) -> None:
        """Keeps the best look at each view. The best view gives the photo, the place and the direction: the point clear, and
        so far from the edge that the whole photo fits."""
        had = q.looks.get(k)
        if had and (one is None or one.like <= had.like):
            return
        q.looks[k] = one
        z = 1 if self.p["work_scale"] < 1 else 2
        if one:
            x, y = one.x / z, one.y / z
        w, h = self.size
        inside = min(1.0, max(0.0, min(x, y, w - 1 - x, h - 1 - y) * z / CROP))
        good = inside * (0.05 + (one.like if one else 0.0))
        if self.matrices[k] is not None and good > q.photo:
            q.photo, q.view, q.px, q.py = good, k, x, y
            q.bearing, q.elevation = self._direction(k, x, y)

    def _direction(self, view: int, x: float, y: float) -> tuple[float, float]:
        return pixel_to_angles(self.matrices[view], x, y, *self.size, self.focal)

    def kept(self) -> list[Spot]:
        """Seen in one window only: mostly chance, unless it looks like a lens."""
        return [q for q in self.spots if q.windows >= MIN_WINDOWS or len(self.windows) < MIN_WINDOWS or q.looks and q.like >= LOOK_LIKE]

    def strong(self) -> list[Spot]:
        ok = [q for q in self.spots if q.windows >= MIN_WINDOWS and q.look_windows >= MIN_LOOK_WINDOWS and (not self.rules["look"] or q.like >= LOOK_LIKE)]
        return sorted(ok, key=lambda q: -q.rank)[:self.rules["max_look"]]

    def stops(self) -> list[Spot]:
        """What is worth stopping the person for, while the sweep runs."""
        if not self.rules["look"]:
            return self.strong()
        return [q for q in self.strong() if q.like >= STOP_LIKE and sum(1 for k in q.looks.values() if k) >= STOP_VIEWS]

    def listed(self) -> list[Spot]:
        """What the result holds, in its order. len(spots) - len(listed()) is said with it."""
        strong, kept = {id(q) for q in self.strong()}, self.kept()
        order = lambda qs: sorted(qs, key=lambda q: (id(q) not in strong, -q.rank))  # noqa: E731
        # The second look orders the list; it never takes out what the detector itself found strongest
        ok = [q for q in kept if q.look_windows >= MIN_LOOK_WINDOWS]
        sure = {id(q) for q in sorted(ok, key=lambda q: -q.score)[:SURE] if self.rules["look"]} | strong
        rest = order(q for q in kept if id(q) not in sure)[:max(0, self.rules["max_list"] - len(sure))]
        return order([q for q in kept if id(q) in sure] + rest)
