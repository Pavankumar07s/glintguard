"""Synthetic scans for testing the pipeline before real data exists.

Scene (object coordinates, upright 960x1280): textured object, plus
  lens  : tiny spot, ONLY with torch, pinned to the object        -> should be flagged
  screw : specular spot with torch that SLIDES across views          -> should be ignored
  gloss : large patch that brightens with torch                      -> should be ignored
  led   : small spot bright with AND without torch                    -> should be ignored
"""
from __future__ import annotations

from dataclasses import dataclass

import cv2
import numpy as np

W, H = 960, 1280


@dataclass
class SView:
    lit: np.ndarray
    unlit: np.ndarray
    lit_bgr: np.ndarray | None = None
    lit2: np.ndarray | None = None


def _spot(img: np.ndarray, x: float, y: float, amp: float, sigma: float) -> None:
    yy, xx = np.mgrid[0:img.shape[0], 0:img.shape[1]]
    img += amp * np.exp(-((xx - x) ** 2 + (yy - y) ** 2) / (2 * sigma ** 2))


def make_scan(n_views: int = 5, seed: int = 0, lens: bool = True, lens_amp: float = 180.0,
              pair_shift: float = 2.0, noise: float = 3.0):
    rng = np.random.default_rng(seed)
    base = cv2.GaussianBlur(rng.uniform(40, 110, (H, W)).astype(np.float32), (0, 0), 6)
    # structure so ORB has corners
    for _ in range(60):
        x, y = rng.integers(0, W - 80), rng.integers(0, H - 80)
        cv2.rectangle(base, (int(x), int(y)), (int(x + rng.integers(20, 80)), int(y + rng.integers(20, 80))),
                      float(rng.uniform(20, 160)), -1)
    lens_xy = (480.0, 600.0)
    led_xy = (300.0, 900.0)
    screen_xy = (200.0, 400.0)  # flickering screen pixel: bright in one torch-on frame only
    gloss = (600, 300, 760, 420)
    views, truth = [], []
    for k in range(n_views):
        # camera moves: perspective-ish warp object -> image
        tx, ty = 25.0 * k, 4.0 * k
        Hm = np.array([[1 + 0.01 * k, 0.01 * k, tx], [-0.005 * k, 1, ty], [1e-5 * k, 0, 1]], np.float64)
        unlit_obj = base.copy()
        lit_obj = base * 1.35  # diffuse torch light
        if lens:
            _spot(lit_obj, *lens_xy, amp=lens_amp, sigma=1.6)
        _spot(lit_obj, 700 + 40 * k, 1000 - 10 * k, amp=150, sigma=2.0)      # screw: slides
        _spot(unlit_obj, 700 + 40 * k, 1000 - 10 * k, amp=40, sigma=2.0)
        lit_obj[gloss[1]:gloss[3], gloss[0]:gloss[2]] += 70                  # glossy panel
        for img in (lit_obj, unlit_obj):
            _spot(img, *led_xy, amp=170, sigma=1.8)                           # LED
        lit2_obj = lit_obj.copy()
        _spot(lit_obj, *screen_xy, amp=160, sigma=1.6)  # present in this torch-on frame only
        lit = cv2.warpPerspective(lit_obj, Hm, (W, H), borderMode=cv2.BORDER_REFLECT)
        lit2 = cv2.warpPerspective(lit2_obj, Hm, (W, H), borderMode=cv2.BORDER_REFLECT)
        lit2 = np.clip(lit2 + rng.normal(0, noise, lit2.shape), 0, 255).astype(np.uint8)
        # small hand shake between lit and unlit of the same view
        Hu = Hm.copy(); Hu[0, 2] += pair_shift; Hu[1, 2] -= pair_shift / 2
        unlit = cv2.warpPerspective(unlit_obj, Hu, (W, H), borderMode=cv2.BORDER_REFLECT)
        lit = np.clip(lit + rng.normal(0, noise, lit.shape), 0, 255).astype(np.uint8)
        unlit = np.clip(unlit + rng.normal(0, noise, unlit.shape), 0, 255).astype(np.uint8)
        views.append(SView(lit, unlit, cv2.cvtColor(lit, cv2.COLOR_GRAY2BGR), lit2))
        truth.append(tuple(Hm @ np.array([*lens_xy, 1.0])))
    t = truth[0]
    return views, ([[t[0] / t[2], t[1] / t[2]]] if lens else [])


# ----------------------------------------------------------------------------- a room, turned in

"""A made-up room for the sweep (tools/room.py): box room, bed, cupboard; light, distances and the arm's circle are real geometry.

Rendered at work scale (480x640, focal 480), so give it to the pipeline with work_scale 1. Strength of a lens: `flux` =
its light in full-resolution px, times the brightness of white paper at the same place, seen from 0.25 m. Our labelled
scans (torch 13 mm from the camera, 0.2 to 0.25 m, laptop webcam and phone cameras) gave roughly 30 to 90. A lens shrinks
with distance and paper doesn't, so the ratio falls with distance squared. NOT measured: how the ratio changes with the
angle between torch, lens and camera, which is smaller further away; that would make real lenses stronger than here.
"""
RW, RH, RF = 480, 640, 480.0


def pose(bearing: float, pitch: float) -> np.ndarray:
    """Rotation device -> world, row by row, as Android gives it (x east, y north, z up; the camera looks along -z)."""
    b, p = np.radians(bearing), np.radians(pitch)
    f = np.array([np.cos(p) * np.sin(b), np.cos(p) * np.cos(b), np.sin(p)])
    x = np.array([np.cos(b), -np.sin(b), 0.0])
    return np.stack([x, np.cross(-f, x), -f], 1)


@dataclass
class Glint:
    at: np.ndarray        # world, metres
    flux: float           # see above
    lens: bool = False
    body: float = 0.0     # metres: radius of the dark thing around it
    size: float = 0.0     # metres: a patch of glare instead of a point
    glow: float = 0.0     # light of its own, times white paper under the room light


class RoomScene:
    def __init__(self, seed: int = 0, ambient: float = 0.03, bed: str = "white", texture: float = 1.0, arm: float = 0.45,
                 eye: float = 1.45, noise: float = 2.0):
        self.rng = rng = np.random.default_rng(seed)
        self.ambient, self.arm, self.eye, self.noise = ambient, arm, eye, noise
        self.glints: list[Glint] = []
        # (low corner, high corner); the first is the room itself, seen from inside
        self.boxes = [((-1.9, -1.6, 0.0), (2.1, 3.0, 2.6)), ((-0.9, 0.95, 0.0), (0.9, 2.95, 0.5)), ((1.5, -1.5, 0.0), (2.1, 0.0, 2.0))]
        self.tex = {(i, a): self._texture(texture, "wall") for i in (0, 2) for a in range(3)}
        self.tex.update({(1, a): self._texture(texture, bed) for a in range(3)})

    def _texture(self, amount: float, kind: str) -> np.ndarray:
        """Albedo on a grid of 5 mm."""
        rng, n = self.rng, 1000
        t = np.full((n, n), 0.85 if kind == "white" else 0.6, np.float32)
        t += cv2.GaussianBlur(rng.normal(0, 1, (n, n)).astype(np.float32), (0, 0), 12) * 0.9 * amount
        if kind == "pattern":  # printed cloth: flowers about 3 cm wide, dark and light
            for x, y in rng.integers(0, n, (5000, 2)):
                cv2.circle(t, (int(x), int(y)), int(rng.integers(2, 5)), float(rng.choice([0.08, 0.2, 0.9])), -1)
        if kind == "wall":
            for _ in range(int(130 * amount)):
                x, y = rng.integers(0, n, 2)
                w, h = rng.integers(6, 60, 2)
                cv2.rectangle(t, (int(x), int(y)), (int(x + w), int(y + h)), float(rng.uniform(0.05, 0.9)), -1)
        return cv2.GaussianBlur(np.clip(t, 0.03, 0.95), (0, 0), 0.8)

    def _cast(self, o: np.ndarray, d: np.ndarray):
        """Distance, texture value and cos of the angle for rays o + t d."""
        best = np.full(d.shape[1:], np.inf, np.float32)
        alb = np.zeros_like(best)
        cos = np.zeros_like(best)
        for i, (lo, hi) in enumerate(self.boxes):
            for a in range(3):
                u, v = [k for k in range(3) if k != a]
                for side in (lo[a], hi[a]):
                    with np.errstate(divide="ignore", invalid="ignore"):
                        t = (side - o[a]) / d[a]
                    pu, pv = o[u] + t * d[u], o[v] + t * d[v]
                    ok = (t > 0.05) & (t < best) & (pu >= lo[u]) & (pu <= hi[u]) & (pv >= lo[v]) & (pv <= hi[v])
                    if not ok.any():
                        continue
                    mu, mv = ((pu + 2) * 200) % 999, ((pv + 2) * 200) % 999
                    tex = cv2.remap(self.tex[i, a], np.nan_to_num(mu).astype(np.float32), np.nan_to_num(mv).astype(np.float32), cv2.INTER_LINEAR)
                    best = np.where(ok, t, best)
                    alb = np.where(ok, tex, alb)
                    cos = np.where(ok, np.abs(d[a]), cos)
        return best, alb, cos

    def on_surface(self, bearing: float, elevation: float) -> np.ndarray:
        d = pose(bearing, elevation) @ np.array([0, 0, -1.0])
        o = np.array([0, 0, self.eye])
        t, _, _ = self._cast(o, d.reshape(3, 1, 1).astype(np.float32))
        return o + d * (float(t[0, 0]) - 0.01)

    def sweep(self, bearings, pitch: float = -18.0, exposure: float | None = None):
        """-> [(view, matrix as the sensor gives it)], and where each glint lies in each view."""
        rng = self.rng
        xs, ys = np.meshgrid(np.arange(RW) + 0.5 - RW / 2, np.arange(RH) + 0.5 - RH / 2)
        cam = np.stack([xs / RF, -ys / RF, -np.ones_like(xs)]).astype(np.float32)
        length = np.linalg.norm(cam, axis=0)
        cam /= length
        beam = (1 / length) ** 2  # the torch is weaker towards the corners
        views, where = [], []
        for b in bearings:
            p = pitch + rng.normal(0, 1.0)
            frames = {}
            turn = rng.uniform(-0.6, 0.6)  # between the torch-on and the torch-off frame
            blur = rng.uniform(0, 1.2)
            for lit, bb in ((True, b), (False, b + turn)):
                R = pose(bb, p)
                o = np.array([0, 0, self.eye]) + self.arm * np.array([np.sin(np.radians(bb)), np.cos(np.radians(bb)), 0])
                t, alb, cos = self._cast(o, np.tensordot(R, cam, 1).astype(np.float32))
                room_light = self.ambient * (0.6 + 0.4 * cos)
                torch = beam * cos / np.maximum(t, 0.1) ** 2 if lit else 0
                img = alb * (room_light + torch)
                spots = []
                for g in self.glints:
                    v = R.T @ (g.at - o)
                    dist = float(np.linalg.norm(g.at - o))
                    if v[2] > -0.05:
                        spots.append(None)
                        continue
                    x, y = RW / 2 + RF * v[0] / -v[2], RH / 2 - RF * v[1] / -v[2]
                    hidden = float(self._cast(o, ((g.at - o) / dist).reshape(3, 1, 1).astype(np.float32))[0][0, 0]) < dist - 0.05
                    spots.append((x, y) if 0 <= x < RW and 0 <= y < RH and not hidden else None)
                    if spots[-1] is None:
                        continue
                    wide = g.size * RF / dist
                    r = 14 + int(3 * wide)
                    x0, y0 = max(0, int(x) - r), max(0, int(y) - r)
                    part = img[y0:int(y) + r + 1, x0:int(x) + r + 1]
                    yy, xx = np.mgrid[y0:y0 + part.shape[0], x0:x0 + part.shape[1]] + 0.5
                    if g.body:
                        part *= 1 - 0.93 / (1 + np.exp((np.hypot(xx - x, yy - y) - g.body * RF / dist) * 3))
                    sx, sy = np.hypot(np.hypot(0.65, blur * 0.3), wide), np.hypot(0.65, wide)
                    psf = np.exp(-((xx - x) ** 2 / (2 * sx * sx) + (yy - y) ** 2 / (2 * sy * sy))) / (2 * np.pi * sx * sy)
                    white = 1 / dist ** 2 if lit else 0.0
                    part += psf * (g.flux * (0.25 / dist) ** 2 / 4 * white + g.glow * self.ambient)
                if exposure is None:  # metered with the torch on, once, where the sweep starts; then it stays
                    c = img[RH // 4:3 * RH // 4, RW // 4:3 * RW // 4]
                    exposure = (110 / 255) ** 2.2 / float(c.mean())
                luma = 255 * np.clip(img * exposure, 0, 1) ** (1 / 2.2)
                frames[lit] = np.clip(luma + rng.normal(0, self.noise, luma.shape), 0, 255).astype(np.uint8)
                if lit:
                    where.append(spots)
            views.append((SView(frames[True], frames[False]), pose(b + rng.normal(0, 0.4), p + rng.normal(0, 0.3)).ravel()))
        return views, where, exposure


def turn_bearings(start: float, degrees: float, rng) -> list[float]:
    """Where the views of a turn are taken: every 6 degrees was asked for, 5.1 is what the test of 28 December had."""
    out = [start]
    while out[-1] < start + degrees:
        out.append(out[-1] + float(rng.uniform(4.6, 6.4)))
    return out
