"""Where is the thing, seen from somewhere else? The Python twin of SceneLock.kt ("Take me there").

During a scan the app learns the direction of a find from where the person stood. Half a metre further that direction is wrong
by 10 to 30 degrees. This recognises the surroundings of the find in the camera's picture, from the room's own sharp picture
(the band of RoomPano.kt), and says where the find is in the frame, also when it is outside it or can't be recognised itself.

  1. Corners (AKAZE) of the band: all of it coarsely (WHOLE), and round the find finely (NEAR), drawn as flat views.
  2. The corners of a frame against both. A corner that also looks like one somewhere else in the room is not used.
  3. facing: the turn between frame and band that most corners agree on. With a distance map also where the person stands
     (stand), which gives a better turn, and the way to a find that isn't in the picture. With a map a turn alone is not said:
     after a step it is off by about as much as the step shifts things.
  4. find: near things shift against far ones, so there is no one transform for a room. Only corners round the find vote for a
     turn, size and shift of their own. Then the same place is looked at again with that transform in hand, and it only counts
     when enough of what should be there is found again, all over the place. Otherwise: None. It can still be the wall behind a
     plain thing that was found again, so it is only sure when the standing place says the same or, when that isn't known, when
     corners right next to the find are among them.
  5. rivals: when the frame fits another direction of the room nearly as well (tiles, a pattern on every wall), it says nothing.

AKAZE and not ORB or SIFT: on real frames of one room, an earlier state of this with each of them found the place about equally well
from 1x to 2x. ORB took about 9 times as long as AKAZE, SIFT about 12 times, and SIFT found less at 3x.

The sums and the constants are those of SceneLock.kt (tools/test_scenelock.py compares the constants). Angles in degrees, rel to
the right, elevation up, as in the band. Frames are upright and grey, 480 x 640.
"""
from __future__ import annotations

import math
from dataclasses import dataclass

import cv2
import numpy as np

# --- the frame
FRAME_H = 640
# --- corners
LEAST_BRIGHT = 0.0003       # AKAZE's threshold
OCTAVES = 4
LAYERS = 3
FRAME_CORNERS = 900
CELL = 40                   # px
FRAME_CELL = 12             # corners in a cell of the frame
ROOM_CELL = 60
EDGE = 15                   # px without corners
# --- the band
PIECE = 480                 # px: AKAZE takes 100 bytes a pixel for a moment
AROUND = 32
SEEN_BY = 16                # the band this much smaller,
SEEN = 2                    # and the least grey that a camera saw
WHOLE_PPD = 11.4            # px a degree
WHOLE_ACROSS = 36.0         # degrees of a flat view
WHOLE_DOWN = 34.0
WHOLE_CORNERS = 420
NEAR_HALF = 26.0            # degrees round the find
NEAR_FINE = 22.0            # px a degree
NEAR_COARSE = 11.4
FINE_CORNERS = 1600         # of a piece
COARSE_CORNERS = 2400
CUT_CORNERS = 900
SAME_FAR = 1.35             # with a distance map only corners about as far away as the find, give or take this factor
FAR_LEAST = 60              # when so many are left
# --- comparing
BITS_MOST = 130             # of 486
RATIO = 0.82                # against the best one in another place
APART = 2.5                 # degrees: another place
# --- facing
FACE_NEAR = 7.0             # degrees: agrees with a turn
FACE_ROLL = 30.0
FACE_LEAST = 12
FACE_SPREAD = 5.0
FACE_TRIES = 200
FACE_ROUNDS = 8
FACE_SOFT = 2.5
# --- standing elsewhere
STAND_SAME = 24.0           # degrees: what a step may shift
STAND_ROLL = 35.0
STAND_LEAST = 25
STAND_TRIES = 200
STAND_NEAR = 0.02           # tan units: 1.1 degrees
STAND_PART = 0.5
STAND_FAR = 4.0             # metres
STAND_HIGH = 0.9
AHEAD = 0.26                # cos 75: further aside there is no place on the frame's plane
# --- the find
TURN_MOST = 50.0            # how far the phone may be tilted sideways
SIZE_LEAST = 0.45           # frame against band: 1 = from where the scan was made
SIZE_MOST = 6.0
OWN_TURN = 35.0             # a corner's own turn and size against the transform's
OWN_SIZE = 1.8
PAIRS = 90                  # the corners that make pairs
PAIR_APART = 2.0            # degrees
PAIR_PX = 8.0
NEAR_PX = 7.0               # how far off a corner may be: px,
NEAR_PART = 0.07            # and a part of its distance from the find (parallax)
CLOSE = 5.0                 # degrees: corners this near to the find count twice as much as far ones
BEND = 1.5                  # degrees: with fewer or nearer corners than this it isn't bent out of its shape
VOTES_LEAST = 5
PLACE = 1.0                 # degrees: corners nearer to each other are one
AGAIN_TURN = 25.0
AGAIN_SIZE = 1.5
AGAIN_PART = 0.05
AGAIN_BITS = 130
AGAIN_LEAST = 8
SMALL = 4.5                 # px: sizes a frame can show
BIG = 60.0
SURE_AGAIN = 10
SURE_OFF = 20.0             # degrees from the find to the middle of the corners: what is further is a guess
SURE_OUT = 22.0             # when it is outside the frame only the way there matters,
SURE_OUT_AGAIN = 20         # but the corners have to say it more clearly
BESIDE = 6.0                # degrees: right beside the find. When hardly any corner there is found again, it was the wall behind it that was
BESIDE_LEAST = 6            # recognised and not the thing: up to 14 degrees off. Asked when so many should be there,
BESIDE_PART = 0.1           # and this part has to be
NEXT = 4.0                  # degrees: without a standing place so many have to be found again this near to the find. On a plain thing there are
NEXT_LEAST = 3              # none, and then nothing tells it from the wall behind it: up to 26 degrees off
STAND_AGREE = 4.0           # degrees: where the find is as seen from the standing place, against the place that was recognised
# --- patterns: does the frame fit another direction of the room nearly as well?
RIVAL_BITS = 12             # nearly as alike as the best one
RIVAL_TRIES = 200
RIVAL_AWAY = 30.0           # degrees
RIVAL_PART = 0.2
RIVAL_LEAST = 25            # so few agree by chance: up to 22 in real rooms, from 46 on with patterns


def rad(a: float) -> float:
    return math.radians(a)


def wrap(a):
    return (np.asarray(a, float) + 180) % 360 - 180


def unit(rel: float, el: float) -> np.ndarray:
    a, e = rad(rel), rad(el)
    return np.array([math.cos(e) * math.sin(a), math.cos(e) * math.cos(a), math.sin(e)])


def axes(rel: float, el: float) -> np.ndarray:
    """right, down and forward (rows) of a level view that looks there."""
    f, a = unit(rel, el), rad(rel)
    r = np.array([math.cos(a), -math.sin(a), 0.0])
    return np.stack([r, np.cross(f, r), f])


def triple(f: np.ndarray, turn: np.ndarray) -> np.ndarray:
    """Rays (x, y, 1) with the turn of their corner: rows along it, across it and ahead."""
    a = np.radians(turn)
    s = np.column_stack([np.cos(a), np.sin(a), np.zeros(len(a))])
    f = f / np.linalg.norm(f, axis=1, keepdims=True)
    s = s - (s * f).sum(1, keepdims=True) * f
    s /= np.linalg.norm(s, axis=1, keepdims=True)
    return np.stack([s, np.cross(f, s), f], 1)


def corners(img: np.ndarray, most: int, each: int, mask: np.ndarray | None = None):
    """x, y, size, turn (n x 4) and the 64 bytes of each corner: the strongest, but not more than `each` in a cell."""
    kp, d = cv2.AKAZE_create(threshold=LEAST_BRIGHT, nOctaves=OCTAVES, nOctaveLayers=LAYERS).detectAndCompute(img, None)
    count: dict[tuple[int, int], int] = {}
    keep = []
    for n in sorted(range(len(kp)), key=lambda n: -kp[n].response):
        x, y = kp[n].pt
        c = (int(x // CELL), int(y // CELL))
        if (mask is not None and not mask[int(y), int(x)]) or count.get(c, 0) >= each:
            continue
        count[c] = count.get(c, 0) + 1
        keep.append(n)
        if len(keep) == most:
            break
    if not keep:
        return np.zeros((0, 4)), np.zeros((0, 64), np.uint8)
    # 64 bytes and not 61: compared three times as fast
    return np.array([(*kp[n].pt, kp[n].size, kp[n].angle) for n in keep]), np.pad(d[keep], ((0, 0), (0, 3)))


@dataclass
class Corners:
    xy: np.ndarray      # tan units from the middle of its view, right and down
    size: np.ndarray    # tan units
    turn: np.ndarray    # degrees, clockwise
    bits: np.ndarray
    own: np.ndarray     # `triple`, in the room's frame

    def __len__(self):
        return len(self.size)

    def only(self, k):
        return Corners(self.xy[k], self.size[k], self.turn[k], self.bits[k], self.own[k])


def join(cs: list[Corners]) -> Corners:
    return Corners(*(np.concatenate([getattr(c, n) for c in cs]) for n in ("xy", "size", "turn", "bits", "own")))


class Room:
    """What is kept of a band (grey, `top` = elevation of its first row, `high` degrees) for one find."""

    def __init__(self, band, top, high, rel, el, metres=None):
        """metres: from unit vectors (n x 3) to distances, 0 = not known."""
        self.band, self.top, self.high = band, top, high
        self.half = cv2.resize(band, None, fx=.5, fy=.5, interpolation=cv2.INTER_AREA)
        self.some = cv2.resize(band, None, fx=1 / SEEN_BY, fy=1 / SEEN_BY, interpolation=cv2.INTER_AREA)
        self.to = axes(rel, el)
        self.near = join([self.flat(rel, el, NEAR_HALF, NEAR_HALF, p, n) for p, n in ((NEAR_FINE, FINE_CORNERS), (NEAR_COARSE, COARSE_CORNERS))])
        across, down = round(360 / WHOLE_ACROSS), max(1, math.ceil(high / WHOLE_DOWN))
        self.whole = join([self.flat((i + .5) * WHOLE_ACROSS, top - (j + .5) * high / down, WHOLE_ACROSS / 2, high / down / 2, WHOLE_PPD, WHOLE_CORNERS)
                           for j in range(down) for i in range(across)])
        self.metres = metres(self.whole.own[:, 2]) if metres else np.zeros(len(self.whole))
        self.mapped = bool((self.metres > 0).any())
        self.far = float(metres(self.to[2:])[0]) if metres else 0.0
        self.level = True       # False: `near` is known to be of things at other distances than the find
        if self.far > 0:
            m = metres(self.near.own[:, 2])
            k = (m > self.far / SAME_FAR) & (m < self.far * SAME_FAR)
            self.level = bool(k.sum() >= FAR_LEAST)
            if self.level:
                self.near = self.near.only(k)
        self.band = self.half = self.some = None

    def flat(self, rel, el, half_w, half_h, ppd, most) -> Corners:
        """The band as a flat view that looks at (rel, el), and its corners; `most` of each piece of it."""
        f = math.degrees(ppd)
        w, h = (math.ceil(2 * f * math.tan(rad(a))) for a in (half_w, half_h))
        nx, ny = math.ceil(w / PIECE), math.ceil(h / PIECE)
        ax = axes(rel, el)
        return join([self.piece(ax, f, w, h, i * w // nx, (i + 1) * w // nx, j * h // ny, (j + 1) * h // ny, most) for j in range(ny) for i in range(nx)])

    def piece(self, ax, f, w, h, x0, x1, y0, y1, most) -> Corners:
        x, y = np.meshgrid((np.arange(x0 - AROUND, x1 + AROUND) + .5 - w / 2) / f, (np.arange(y0 - AROUND, y1 + AROUND) + .5 - h / 2) / f)
        v = np.stack([x, y, np.ones_like(x)], -1) @ ax
        bh, bw = self.band.shape
        u = np.degrees(np.arctan2(v[..., 0], v[..., 1])) % 360 / 360 * bw
        t = (self.top - np.degrees(np.arctan2(v[..., 2], np.hypot(v[..., 0], v[..., 1])))) / self.high * bh
        src = self.band if rad(f) * 1.3 > bw / 360 else self.half
        k = src.shape[1] / bw
        img, some = (cv2.remap(a, (u * z - .5).astype(np.float32), (t * z - .5).astype(np.float32), how, borderMode=edge, borderValue=0)
                     for a, z, how, edge in ((src, k, cv2.INTER_LINEAR, cv2.BORDER_WRAP), (self.some, 1 / SEEN_BY, cv2.INTER_NEAREST, cv2.BORDER_CONSTANT)))
        seen = cv2.erode((some >= SEEN).astype(np.uint8), np.ones((2 * EDGE + 1,) * 2, np.uint8), borderValue=1)
        seen[:AROUND] = seen[-AROUND:] = 0
        seen[:, :AROUND] = seen[:, -AROUND:] = 0
        p, d = corners(img, most, ROOM_CELL, seen)
        xy = np.stack([(p[:, 0] + x0 - AROUND + .5 - w / 2) / f, (p[:, 1] + y0 - AROUND + .5 - h / 2) / f], 1)
        return Corners(xy, p[:, 2] / f, p[:, 3], d, triple(np.column_stack([xy, np.ones(len(xy))]), p[:, 3]) @ ax)


def cut_out(img: np.ndarray, x: float, y: float, focal: float) -> Corners:
    """The photo of the find itself, full size: its corners round (x, y). Not in the room's frame: that isn't kept with a photo."""
    p, d = corners(img, CUT_CORNERS, ROOM_CELL)
    ok = (p[:, 0] > EDGE) & (p[:, 1] > EDGE) & (p[:, 0] < img.shape[1] - EDGE) & (p[:, 1] < img.shape[0] - EDGE)
    p, d = p[ok], d[ok]
    xy = (p[:, :2] - (x, y)) / focal
    return Corners(xy, p[:, 2] / focal, p[:, 3], d, triple(np.column_stack([xy, np.ones(len(xy))]), p[:, 3]))


# ---------------------------------------------------------------------------------------------- comparing

def best_two(d: np.ndarray, room: Corners):
    """For each corner of the frame the most alike one of the room, its bits, and the bits of the best one in another place. And all
    pairs (corner of the frame, of the room) that are nearly as alike."""
    i, b, o = np.zeros(len(d), int), np.full(len(d), 999.0), np.full(len(d), 999.0)
    pairs = []
    if not len(room) or not len(d):
        return i, b, o, np.zeros((0, 2), int)
    near = math.cos(rad(APART))
    dist, which = cv2.batchDistance(d, room.bits, cv2.CV_32S, normType=cv2.NORM_HAMMING, K=min(5, len(room)))
    for q in range(len(d)):
        i[q], b[q] = which[q, 0], dist[q, 0]
        o[q] = next((z for t, z in zip(which[q, 1:], dist[q, 1:]) if room.own[t, 2] @ room.own[i[q], 2] < near), dist[q, -1])
        pairs += [(q, t) for t, z in zip(which[q], dist[q]) if z < BITS_MOST and z <= b[q] + RIVAL_BITS]
    return i, b, o, np.array(pairs, int).reshape(-1, 2)


def good(b, o) -> np.ndarray:
    """The clear ones, the clearest first."""
    r = b / np.maximum(o, 1)
    k = np.nonzero((r < RATIO) & (b < BITS_MOST))[0]
    return k[np.argsort(r[k], kind="stable")]


# ---------------------------------------------------------------------------------------------- which way the camera looks

@dataclass
class Facing:
    rel: float
    el: float
    matches: int
    rows: np.ndarray            # right, down, forward of the camera, in the room's frame
    at: np.ndarray | None       # metres from the eye of the scan. None = not known


def rot(t: np.ndarray) -> np.ndarray:
    return cv2.Rodrigues(np.asarray(t, float))[0]


def agree(cam, own, r, near, roll):
    return (((cam[:, 2] @ r) * own[:, 2]).sum(1) > math.cos(rad(near))) & (((cam[:, 0] @ r) * own[:, 0]).sum(1) > math.cos(rad(roll)))


def rivals(cam, own, which, ray, to) -> tuple[int, int]:
    """How many corners of the frame agree on a turn that brings `ray` of the camera near the direction `to`, and on the best one that
    brings it elsewhere. cam, own: `triple`s of the pairs; which: the frame's corner of each."""
    here = there = 0
    n = min(len(cam), RIVAL_TRIES)
    for k in range(n):
        j = k * len(cam) // n
        r = cam[j].T @ own[j]
        yes = len(set(which[agree(cam, own, r, FACE_NEAR, FACE_ROLL)].tolist()))
        if (ray @ r) @ to > math.cos(rad(RIVAL_AWAY)):
            here = max(here, yes)
        else:
            there = max(there, yes)
    return here, there


def alone(here: int, there: int) -> bool:
    return there <= max(RIVAL_LEAST, RIVAL_PART * here)


def look_way(r, matches, at=None) -> Facing:
    return Facing(math.degrees(math.atan2(r[2, 0], r[2, 1])), math.degrees(math.asin(max(-1.0, min(1.0, r[2, 2])))), matches, r, at)


def facing(cam: np.ndarray, own: np.ndarray, w: np.ndarray, metres: np.ndarray) -> Facing | None:
    """cam, own: `triple`s of the same corners, of the camera and of the room; each pair alone says a whole turn."""
    if len(cam) < FACE_LEAST:
        return None
    r, top = None, 0.0
    for k in range(min(len(cam), FACE_TRIES)):
        t = cam[k].T @ own[k]
        s = w[agree(cam, own, t, FACE_NEAR, FACE_ROLL)].sum()
        if s > top:
            r, top = t, s
    for _ in range(FACE_ROUNDS):
        ok = agree(cam, own, r, FACE_NEAR, FACE_ROLL)
        if ok.sum() < FACE_LEAST:
            return None
        p, q = cam[ok, 2] @ r, own[ok, 2]
        off = np.degrees(np.linalg.norm(p - q, axis=1))
        g = (w[ok] / (1 + (off / FACE_SOFT) ** 2))[:, None]
        t = np.linalg.solve(np.eye(3) * g.sum() - (p * g).T @ p, (np.cross(p, q) * g).sum(0))
        r = r @ rot(t).T
    ok = agree(cam, own, r, FACE_NEAR, FACE_ROLL)
    f = cam[ok, 2]
    if ok.sum() < FACE_LEAST or thin(f[:, :2] / f[:, 2:]) < FACE_SPREAD:
        return None
    ok2 = np.nonzero(agree(cam, own, r, STAND_SAME, STAND_ROLL) & (metres > 0))[0]
    return stand(cam[ok2, 2], own[ok2, 2] * metres[ok2, None]) or look_way(r, int(ok.sum()))


def stand(ray: np.ndarray, x: np.ndarray) -> Facing | None:
    """Where the person stands and which way the camera looks, from rays of the camera to places in the room."""
    n = len(ray)
    if n < STAND_LEAST:
        return None
    y = ray[:, :2] / ray[:, 2:]
    got, rv, tv, ok = cv2.solvePnPRansac(x, y, np.eye(3), None, iterationsCount=STAND_TRIES, reprojectionError=STAND_NEAR, confidence=.999, flags=cv2.SOLVEPNP_SQPNP)
    if not got or ok is None or len(ok) < max(STAND_LEAST, STAND_PART * n):
        return None
    ok = ok[:, 0]
    rv, tv = cv2.solvePnPRefineLM(x[ok], y[ok], np.eye(3), None, rv, tv)
    r = rot(rv)
    at = -(r.T @ tv)[:, 0]
    if np.hypot(at[0], at[1]) > STAND_FAR or abs(at[2]) > STAND_HIGH:
        return None
    return look_way(r, len(ok), at)


def thin(xy: np.ndarray) -> float:
    """How far corners spread the narrower way, degrees."""
    if len(xy) < 3:
        return 0.0
    c = np.cov(xy.T)
    m, d = (c[0, 0] + c[1, 1]) / 2, math.hypot((c[0, 0] - c[1, 1]) / 2, c[0, 1])
    return math.degrees(math.sqrt(max(0.0, m - d)))


# ---------------------------------------------------------------------------------------------- the find

@dataclass
class Lock:
    x: float            # px of the frame; may lie outside
    y: float
    size: float         # frame against scan: 2 = twice as large
    again: int          # places found again with the transform in hand
    ought: int          # of so many that should be in the frame
    off: float          # degrees from the find to the middle of the corners
    sure: bool
    next: int = 0       # of the places found again, those within NEXT of the find
    by: str = "scene"   # or "thing": by its own photo


def fit(x, q, w, plain: bool) -> np.ndarray:
    """2 x 3: q = m (x, 1). plain: turn, size and shift; else also a flat piece seen from the side."""
    s = w.sum()
    a, b = (x * w[:, None]).sum(0) / s, (q * w[:, None]).sum(0) / s
    dx, dq = x - a, q - b
    n = max((w * (dx ** 2).sum(1)).sum(), 1e-12)
    c, d = (w * (dx * dq).sum(1)).sum() / n, (w * (dx[:, 0] * dq[:, 1] - dx[:, 1] * dq[:, 0])).sum() / n
    r = np.array([[c, -d], [d, c]])
    if not plain:
        left = dq - dx @ r.T
        keep = np.eye(2) * math.tan(rad(BEND)) ** 2 * s
        r = r + np.linalg.solve((dx * w[:, None]).T @ dx + keep, (dx * w[:, None]).T @ left).T
    return np.column_stack([r, b - r @ a])


def put(m, x):
    return x @ m[:, :2].T + m[:, 2]


def loose(m, x, part):
    """How far from its place a corner may be, px."""
    v = x @ m[:, :2].T
    return NEAR_PX + part * np.hypot(v[:, 0], v[:, 1])


def polish(x, q, m):
    ok = np.zeros(len(x), bool)
    for k in range(6):
        e, t = np.hypot(*(put(m, x) - q).T), loose(m, x, NEAR_PART)
        ok = e < 1.5 * t
        if ok.sum() < 4:
            break
        w = 1 / (1 + (2 * e[ok] / t[ok]) ** 2) / (1 + (x[ok] ** 2).sum(1) / math.tan(rad(CLOSE)) ** 2)
        m = fit(x[ok], q[ok], w, k < 2 or ok.sum() < 8)
    return m, ok


def places(x) -> int:
    """How many of them are really apart."""
    return len({(int(a), int(b)) for a, b in np.floor(x / math.tan(rad(PLACE)))})


def beside(x, within=BESIDE) -> int:
    return places(x[np.hypot(x[:, 0], x[:, 1]) < math.tan(rad(within))])


COUNT = np.array([bin(k).count("1") for k in range(256)], np.uint16)


def first_guess(c: Corners, p, i, b, o, focal):
    """The turn, size and shift that most corners round the find agree on, from pairs of them."""
    k = good(b, o)
    if len(k) < VOTES_LEAST:
        return None
    x, q, r = c.xy[i[k]], p[k, :2], b[k] / np.maximum(o[k], 1)
    turn, size = wrap(p[k, 3] - c.turn[i[k]]), p[k, 2] / c.size[i[k]]
    worth = (1.05 - r) / (1 + (x ** 2).sum(1) / math.tan(rad(CLOSE)) ** 2)
    xc, qc = x[:, 0] + 1j * x[:, 1], q[:, 0] + 1j * q[:, 1]
    e, f = np.triu_indices(min(len(k), PAIRS), 1)
    dx, dq = xc[f] - xc[e], qc[f] - qc[e]
    ok = (np.abs(dx) > math.tan(rad(PAIR_APART))) & (np.abs(dq) > PAIR_PX)
    e, f, z = e[ok], f[ok], dq[ok] / dx[ok]
    s, a = np.abs(z), np.degrees(np.angle(z))
    ok = (s > SIZE_LEAST * focal) & (s < SIZE_MOST * focal) & (np.abs(a) < TURN_MOST)
    for g in (e, f):
        ok &= (np.abs(wrap(turn[g] - a)) < OWN_TURN) & (np.abs(np.log(size[g] / s)) < math.log(OWN_SIZE))
    e, z, s, a = e[ok], z[ok], s[ok], a[ok]
    top, best = 0.0, None
    for n in range(0, len(z), 512):
        zz, ss, aa, ee = z[n:n + 512, None], s[n:n + 512, None], a[n:n + 512, None], e[n:n + 512]
        shift = qc[ee][:, None] - zz * xc[ee][:, None]
        yes = (np.abs(zz * xc + shift - qc) < NEAR_PX + NEAR_PART * ss * np.abs(xc)) & (np.abs(wrap(turn - aa)) < OWN_TURN) \
            & (np.abs(np.log(size / ss)) < math.log(OWN_SIZE))
        v = (yes * worth).sum(1)
        j = int(v.argmax())
        if v[j] > top:
            top, best = v[j], (zz[j, 0], shift[j, 0], yes[j])
    if best is None or places(x[best[2]]) < VOTES_LEAST:
        return None
    z, t, yes = best
    return polish(x[yes], q[yes], np.array([[z.real, -z.imag, t.real], [z.imag, z.real, t.imag]]))[0]


def find(c: Corners, p, d, i, b, o, focal, w, h) -> Lock | None:
    m = first_guess(c, p, i, b, o, focal)
    if m is None:
        return None
    for _ in range(2):      # look again, with the transform in hand
        size = math.sqrt(abs(np.linalg.det(m[:, :2])))
        turn = math.degrees(math.atan2(m[1, 0] - m[0, 1], m[0, 0] + m[1, 1]))
        at, big = put(m, c.xy), c.size * size
        due = np.nonzero((at[:, 0] > EDGE) & (at[:, 1] > EDGE) & (at[:, 0] < w - EDGE) & (at[:, 1] < h - EDGE) & (big > SMALL) & (big < BIG))[0]
        if len(due) < AGAIN_LEAST:
            return None
        may = np.hypot(p[None, :, 0] - at[due, None, 0], p[None, :, 1] - at[due, None, 1]) < loose(m, c.xy[due], AGAIN_PART)[:, None]
        may &= (np.abs(wrap(p[None, :, 3] - c.turn[due, None] - turn)) < AGAIN_TURN) & (np.abs(np.log(p[None, :, 2] / big[due, None])) < math.log(AGAIN_SIZE))
        g, f = np.nonzero(may)
        bits = COUNT[c.bits[due[g]] ^ d[f]].sum(1)
        gs, fs = [], []
        for e in np.argsort(bits, kind="stable"):       # each corner of the room and of the frame once
            if bits[e] >= AGAIN_BITS:
                break
            if g[e] not in gs and f[e] not in fs:
                gs.append(g[e])
                fs.append(f[e])
        if len(gs) < AGAIN_LEAST:
            return None
        x, q = c.xy[due[gs]], p[fs, :2]
        m, ok = polish(x, q, m)
        x = x[ok]
    again = places(x)
    if again < AGAIN_LEAST:
        return None
    off = math.degrees(math.hypot(*np.median(x, 0)))
    a, b = m[0, 2], m[1, 2]
    if 0 <= a < w and 0 <= b < h:
        there = beside(c.xy[due])
        sure = again >= SURE_AGAIN and off <= SURE_OFF and (there < BESIDE_LEAST or beside(x) >= BESIDE_PART * there)
    else:
        sure = again >= SURE_OUT_AGAIN and off <= SURE_OUT
    return Lock(a, b, math.sqrt(abs(np.linalg.det(m[:, :2]))) / focal, again, places(c.xy[due]), off, sure, beside(x, NEXT))


# ---------------------------------------------------------------------------------------------- a frame

@dataclass
class Seen:
    lock: Lock | None = None
    facing: Facing | None = None


def look(frame: np.ndarray, focal: float, room: Room | None = None, cut: Corners | None = None) -> Seen:
    """frame: grey, 640 high; focal in px of that. room: the band; cut: the photo of the find itself."""
    h, w = frame.shape
    p, d = corners(frame, FRAME_CORNERS, FRAME_CELL)
    if len(p) < AGAIN_LEAST:
        return Seen()

    def inside(x, y):
        return 0 <= x < w and 0 <= y < h
    face = lock = way = spot = None     # way: ray of the camera to the find, by the standing place; spot: that in the frame
    against = False                     # the standing place says something else than what was recognised
    if room is not None:
        i, b, o, pairs = best_two(d, room.whole)
        rays = triple(np.column_stack([(p[:, 0] + .5 - w / 2) / focal, (p[:, 1] + .5 - h / 2) / focal, np.ones(len(p))]), p[:, 3])
        cam, own = rays[pairs[:, 0]], room.whole.own[pairs[:, 1]]
        k = good(b, o)
        face = facing(rays[k], room.whole.own[i[k]], 1.05 - b[k] / np.maximum(o[k], 1), room.metres[i[k]])
        if face is not None and (room.mapped and face.at is None or not alone(*rivals(cam, own, pairs[:, 0], np.array([0, 0, 1.0]), face.rows[2]))):
            face = None
        if face is not None and face.at is not None and room.far > 0:
            v = face.rows @ (room.to[2] * room.far - face.at)
            much = room.far / np.linalg.norm(v)
            way = v / np.linalg.norm(v)
            if way[2] > AHEAD:
                spot = w / 2 - .5 + focal * v[0] / v[2], h / 2 - .5 + focal * v[1] / v[2]
        if len(room.near):
            ni, nb, no, _ = best_two(d, room.near)
            same = (room.near.own[ni, 2] * room.whole.own[i, 2]).sum(1) > math.cos(rad(APART)) if len(room.whole) else np.ones(len(p), bool)
            lock = find(room.near, p, d, ni, nb, np.minimum(no, np.where(same, o, b)), focal, w, h)
            if lock is not None and lock.sure:
                v = np.array([(lock.x + .5 - w / 2) / focal, (lock.y + .5 - h / 2) / focal, 1.0])
                v /= np.linalg.norm(v)
                if not alone(*rivals(cam, own, pairs[:, 0], v, room.to[2])):
                    lock = None
                elif way is None:
                    lock.sure = room.level and lock.next >= NEXT_LEAST
                elif inside(lock.x, lock.y) or (spot is not None and inside(*spot)):
                    against = v @ way < math.cos(rad(STAND_AGREE))
                    lock.sure = not against
    if (lock is None or not lock.sure) and cut is not None and len(cut):
        ci, cb, co, _ = best_two(d, cut)
        if room is not None and len(room.whole):        # what looks more like another place of the room
            there = room.whole.own[i, 2] @ room.to[2] > math.cos(rad(2 * CLOSE))
            co = np.minimum(co, np.where(there, o, b))
        own = find(cut, p, d, ci, cb, co, focal, w, h)
        if own is not None and own.sure and own.next >= NEXT_LEAST:
            own.by = "thing"
            lock = own
    if spot is not None:
        if lock is None or not lock.sure:
            if against or not inside(*spot):    # what should be in the picture has to be recognised there
                lock = Lock(*spot, much, face.matches, face.matches, 0.0, not against)
        elif not inside(lock.x, lock.y) and not inside(*spot):
            lock.x, lock.y = spot       # outside, near corners say the way less well than the whole room
    return Seen(lock, face)
