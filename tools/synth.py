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
