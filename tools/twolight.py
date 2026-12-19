"""Two-light lens test: reference analyzer (docs/TWO_LIGHT.md §4, §6; the Review corrections win).

The phone lights the scene from a band next to the front camera (NEAR), from the bottom edge (FAR) and not
at all (DARK), several cycles with the exposure locked. A lens sends the light back toward the light beside
it, so it shows under NEAR and fades under FAR; gloss and matte show under both.

This file is the reference that modules/glint/.../TwoLightAnalyzer.kt mirrors (keep the two in step; the
parameters in P are identical). It also holds the timing helpers the native capture path uses (plan, label,
latency fit, step tail, sync verdict, cycle validity), so the laptop can re-check an exported run.

  python3 -I tools/twolight.py --folder <files/twolight/<id>>   [--compare logcat.txt]

Export format (written by GlintCamera when TwoLightOptions.export is true; one folder per test):
  meta.json            {"version":1, "w":640, "h":480, "sensorOrientation":270, "scale":4, "tonemap":"linear",
                        "L_ms":…, "M_ms":…, "L_source":"sync", "exposureNs":…, "iso":…, "postRawBoost":…,
                        "steps":[[light, holdMs, cycle, role], …], "changes":[[step, light, t_ms], …],
                        "frames":[[ts_ms, span_ms, meanLin, speed, ax, ay, step], …],
                        "cycles":[{"c":0, "valid":true, "why":"", "nN":7, "nF":7, "nD":10,
                                   "gyroDeg":0.1, "gyroShiftPx":[dx, dy]}, …]}
  c<k>_N.pgm c<k>_F.pgm c<k>_D1.pgm c<k>_D2.pgm
                       binary PGM (P5), w×h in sensor orientation. Pixel / scale = linear luma 0..255.
                       maxval > 255 is 16-bit big-endian (the lin×4 ShortArray means as they are, scale 4);
                       maxval ≤ 255 is 8-bit (scale defaults to 1). A single c<k>_D.pgm is used for both darks.
  gyroShiftPx is the shift that moves the F image onto the N image (same sign as the registration shift),
  predicted from the mean gyro angle of the cycle's N frames minus its F frames, times the focal length.
"""
from __future__ import annotations

import argparse
import json
import math
import os
import sys
from dataclasses import dataclass, field

import cv2
import numpy as np

W, H = 640, 480  # work image, sensor orientation


@dataclass(frozen=True)
class P:
    """Analyzer parameters: identical to TwoLightAnalyzer.P (docs/TWO_LIGHT.md §4)."""
    tophatK: int = 11
    dilateDark: int = 3
    minPeak: float = 6.0
    kSigma: float = 6.0
    nms: int = 6
    maxCand: int = 12
    win: int = 5
    farSearch: int = 2
    annIn: int = 6
    annOut: int = 12
    stripLen: int = 24           # (per review 1) far search along the phone's long axis
    stripHalfWidth: int = 2
    gMin: float = 0.3
    gMax: float = 1.5
    maxShiftAcross: float = 12.0  # registration shift above this invalidates the cycle
    minResp: float = 0.15         # (per review 5)
    gyroAgreePx: float = 1.5      # (per review 5)
    gyroZeroDeg: float = 0.3      # (per review 5) offset 0 below this when the phase shift is rejected
    glowPeak: float = 15.0        # (per review 4)
    glowMaxArea: int = 60
    maxGlows: int = 6
    glowWin: int = 15             # half-window for the glow area flood
    cropHalf: int = 32
    crowdRadius: float = 30.0
    areaHalf: int = 7             # 15×15 window for areaPx
    coveredFrac: float = 0.35     # (per review 2) farLift < 0.35·sceneLift = the far band was covered
    minCycles: int = 3
    clipLin: float = 244.6        # N̄ gamma-luma ≥ 250 through the 2.2 LUT; 250 with the linear curve


# ---------------------------------------------------------------------------------------------- timing

@dataclass(frozen=True)
class Step:
    light: str   # BLACK | NEAR | FAR
    hold: float  # ms
    cycle: int   # -1 = sync
    role: str    # N | F | D
    slot: int = 0  # dark steps: 1 or 2 within the cycle (per review 23)


def plan_steps(target_cycles=4, max_cycles=6, lit_ms=300, dark_ms=233, rng=None, jitter_ms=60) -> list[Step]:
    """SYNC (BLACK 300, NEAR 300, BLACK 500) then max_cycles cycles: NDFD for even, FDND for odd cycles.
    Each dark step gets a random 0..jitter_ms extra (per review 23) so a ~1 Hz blinker can't phase-lock."""
    rng = rng if rng is not None else np.random.default_rng(0)
    steps = [Step("BLACK", 300, -1, "D", 1), Step("NEAR", 300, -1, "N"), Step("BLACK", 500, -1, "D", 2)]
    for c in range(max_cycles):
        slot = 0
        for r in ("NDFD" if c % 2 == 0 else "FDND"):
            if r == "D":
                slot += 1
                extra = int(rng.integers(0, jitter_ms + 1)) if jitter_ms > 0 else 0
                steps.append(Step("BLACK", dark_ms + extra, c, "D", slot))
            else:
                steps.append(Step("NEAR" if r == "N" else "FAR", lit_ms, c, r))
    return steps


def label(ts: float, span: float, changes: list[tuple[int, str, float]], steps: list[Step], L: float, M: float) -> int:
    """Step index whose light covered the whole frame (plus margin M), or -1.

    changes[i] = (step, light, t) is when step i's content was committed (vsync, camera timebase); L is the
    display latency. A frame [ts, ts+span] belongs to step i only if ts - M >= c_i + L and
    ts + span + M <= min(c_i + hold_i, c_{i+1}) + L: Choreographer can switch up to 2 ms before the planned
    hold, so the next recorded change also bounds the step."""
    idx = -1
    for k, (s, _, t) in enumerate(changes):
        if t + L <= ts - M:
            idx = k
        else:
            break
    if idx < 0:
        return -1
    s, _, t = changes[idx]
    end = t + steps[s].hold
    if idx + 1 < len(changes):
        end = min(end, changes[idx + 1][2])
    return s if ts + span + M <= end + L else -1


@dataclass
class Frame:
    ts: float          # ms, start of the first row's exposure
    span: float        # ms, skew + exposure
    meanLin: float
    speed: float = 0.0
    ax: float = 0.0
    ay: float = 0.0


@dataclass
class LatencyFit:
    L: float | None
    contrast: float
    litMean: float
    darkMean: float
    plateau: tuple[float, float]
    nN: int = 0
    nD: int = 0


def fit_latency(frames: list[Frame], changes, steps: list[Step], M: float, lo=-60, hi=200, step_ms=4,
                which="sync", refine: tuple[float, float] | None = (33.0, 30.0)) -> LatencyFit:
    """contrast(L) = mean(clean NEAR meanLin) - mean(clean DARK meanLin) over the SYNC (or cycle) frames; the
    middle of the plateau within 2% of the maximum. Each mean needs >= 2 frames. refine = (E, skew) ms: then
    the SYNC L is refined inside the plateau (refine_latency); None keeps the plain plateau middle."""
    want = (lambda st: st.cycle == -1) if which == "sync" else (lambda st: st.cycle >= 0)
    best = None
    rows = []
    for L in range(lo, hi + 1, step_ms):
        lit, dark = [], []
        for f in frames:
            i = label(f.ts, f.span, changes, steps, L, M)
            if i < 0 or not want(steps[i]):
                continue
            (lit if steps[i].role == "N" else dark if steps[i].role == "D" else []).append(f.meanLin)
        if len(lit) >= 2 and len(dark) >= 2:
            c = float(np.mean(lit) - np.mean(dark))
            rows.append((L, c, float(np.mean(lit)), float(np.mean(dark)), len(lit), len(dark)))
            if best is None or c > best[1]:
                best = rows[-1]
        else:
            rows.append((L, None, 0.0, 0.0, 0, 0))
    if best is None:
        return LatencyFit(None, 0.0, 0.0, 0.0, (0, 0))
    tol = 0.02 * abs(best[1])
    k = next(i for i, r in enumerate(rows) if r[0] == best[0])
    a = b = k
    while a - 1 >= 0 and rows[a - 1][1] is not None and rows[a - 1][1] >= best[1] - tol:
        a -= 1
    while b + 1 < len(rows) and rows[b + 1][1] is not None and rows[b + 1][1] >= best[1] - tol:
        b += 1
    mid = (rows[a][0] + rows[b][0]) / 2.0
    if refine is not None and which == "sync":
        r = refine_latency(frames, changes, steps, rows[a][0], rows[b][0], best[2], best[3], *refine)
        mid = r if r is not None else mid
    return LatencyFit(mid, best[1], best[2], best[3], (rows[a][0], rows[b][0]), best[4], best[5])


def lit_fraction(ts: float, E: float, skew: float, intervals: list[tuple[float, float]]) -> float:
    """Share of the central 50% rows' exposure ([ts + r·skew, +E], r in 0.25..0.75) inside lit intervals."""
    tot = 0.0
    for r in (0.25, 0.375, 0.5, 0.625, 0.75):
        a = ts + r * skew
        tot += sum(max(0.0, min(a + E, t1) - max(a, t0)) for t0, t1 in intervals) / E
    return tot / 5


def refine_latency(frames, changes, steps, lo, hi, lit_mean, dark_mean, E, skew):
    """Inside the plateau, the L (1 ms grid) whose two-level model D + (N - D)·litFraction best explains every
    SYNC frame, including the ones that straddle a change. The plateau alone is only good to about half a
    frame interval (±17 ms at 30 fps), because its edges depend on where the frames happen to fall."""
    sync = [i for i, s in enumerate(steps) if s.cycle == -1]
    if not sync or lit_mean <= dark_mean:
        return None
    # changes holds step -1 entries too (the app's countdown BLACK and metering NEAR come first in meta.json):
    # find each planned step's change by its step number, as TwoLightLabel.refineLatency does (indexOfFirst)
    ci = {}
    for k, c in enumerate(changes):
        if c[0] >= 0 and c[0] not in ci:
            ci[c[0]] = k
    if sync[0] not in ci:
        return None

    def end_of(i):
        k = ci.get(i)
        if k is None:
            return None
        return changes[k + 1][2] if k + 1 < len(changes) else changes[k][2] + steps[i].hold

    t_first = changes[ci[sync[0]]][2]
    t_end = end_of(sync[-1])
    if t_end is None:
        return None
    lit = [(changes[ci[i]][2], end_of(i)) for i in sync if steps[i].role == "N" and i in ci]
    best = None
    for L in range(int(math.floor(lo)), int(math.ceil(hi)) + 1):
        err = 0.0
        n = 0
        for f in frames:
            if f.ts < t_first + L or f.ts + skew + E > t_end + L:
                continue
            pred = dark_mean + (lit_mean - dark_mean) * lit_fraction(f.ts, E, skew, [(a + L, b + L) for a, b in lit])
            err += (f.meanLin - pred) ** 2
            n += 1
        if n and (best is None or err < best[1]):
            best = (L, err)
    return float(best[0]) if best else None


def step_tail(frames: list[Frame], changes, steps: list[Step], L: float, M: float, contrast: float) -> bool:
    """(per review 9) True when the first clean DARK frame after the SYNC NEAR is above the later DARK
    frames by more than 5% of the contrast: temporal processing carries a step into the next."""
    after = [i for i, s in enumerate(steps) if s.cycle == -1 and s.role == "D" and i > 0 and steps[i - 1].role == "N"]
    if not after or contrast <= 0:
        return False
    vals = [f.meanLin for f in frames if label(f.ts, f.span, changes, steps, L, M) == after[0]]
    if len(vals) < 3:
        return False
    return vals[0] - float(np.mean(vals[1:])) > 0.05 * contrast


def sync_verdict(fit: LatencyFit, default_L: float | None, M: float, min_dark: float = 4.0) -> dict:
    """§4 early stop: too_bright above ambientRatio 0.5; low contrast (< 1.5 lin) uses the stored device
    default L with M = 20 ms and no luma check (per review 11), or fails with timing without one."""
    ambient = fit.darkMean / fit.litMean if fit.litMean > 0 else 0.0
    # A dark room seen from far gives a high ratio too (both means are near the black level), so too_bright
    # also needs the room to be visibly lit without the screen (min_dark lin, to be set in T0/T6).
    if fit.L is not None and ambient > 0.5 and fit.darkMean >= min_dark:
        return {"verdict": "too_bright", "ok": False, "reason": "too_bright", "ambientRatio": ambient}
    if fit.L is None or fit.contrast < 1.5:
        if default_L is None:
            return {"verdict": "low_contrast", "ok": False, "reason": "timing", "ambientRatio": ambient}
        return {"verdict": "low_contrast", "ok": True, "L": default_L, "M": 20.0, "L_source": "default",
                "lumaCheck": False, "ambientRatio": ambient}
    return {"verdict": "ok", "ok": True, "L": fit.L, "M": M, "L_source": "sync", "lumaCheck": True,
            "ambientRatio": ambient}


def luma_ok(role: str, meanLin: float, Dn: float, Ln: float) -> bool:
    """Per-cycle-frame sanity check against the SYNC references (lit ≥ 40%, dark ≤ 25% of the step)."""
    if role == "D":
        return meanLin <= Dn + 0.25 * (Ln - Dn)
    return meanLin >= Dn + 0.4 * (Ln - Dn)


def cycle_valid(frames: list[dict], locked: dict, touches: int = 0, max_speed=0.15, max_deg=0.6,
                max_roll=0.5, focal=472.0) -> tuple[bool, str, dict]:
    """Native cycle rules (§4, per review 6, 8, 2). frames: {role, clean, speed, exp, iso, boost, ax, ay, az}
    (angles in rad). Returns (valid, why, info); why is one of gyro|shaky|expMoved|covered|timing|''."""
    def moved(f, k):
        return abs(f[k] - locked[k]) > 0.02 * abs(locked[k]) if locked.get(k) else False
    if any(moved(f, k) for f in frames for k in ("exp", "iso", "boost") if k in f):
        return False, "expMoved", {}
    if touches:
        return False, "covered", {}
    steady = [f for f in frames if f.get("clean", True) and f.get("speed", 0.0) <= max_speed]
    shaky = sum(1 for f in frames if f.get("clean", True) and f.get("speed", 0.0) > max_speed)
    n = {r: [f for f in steady if f["role"] == r] for r in "NFD"}
    if any(len(n[r]) < 2 for r in "NFD"):
        return False, ("shaky" if shaky else "timing"), {"shaky": shaky}
    mean = lambda fs, k: float(np.mean([f.get(k, 0.0) for f in fs]))
    dx, dy = mean(n["N"], "ax") - mean(n["F"], "ax"), mean(n["N"], "ay") - mean(n["F"], "ay")
    deg = math.degrees(math.hypot(dx, dy))
    roll = math.degrees(abs(mean(n["N"], "az") - mean(n["F"], "az")))
    info = {"dAngDeg": deg, "roll": roll, "shiftPx": math.radians(deg) * focal, "shaky": shaky}
    if deg > max_deg or roll > max_roll:
        return False, "gyro", info
    return True, "", info


def run_reason(whys: list[str]) -> str:
    """(per review 17) the most common invalidity of a run with too few valid cycles."""
    m = {"gyro": "moved", "shaky": "moved", "expMoved": "exposure", "covered": "covered", "timing": "timing",
         "lumaRej": "timing"}
    counts: dict[str, int] = {}
    for w in whys:
        if w:
            counts[m.get(w, "timing")] = counts.get(m.get(w, "timing"), 0) + 1
    if not counts:
        return "timing"
    order = ["moved", "exposure", "covered", "timing"]
    return max(order, key=lambda r: (counts.get(r, 0), -order.index(r)))


# ---------------------------------------------------------------------------------------------- analysis

@dataclass
class Cycle:
    """One valid cycle's step means in linear luma (0..255), sensor orientation (the native TlCycle / 4)."""
    index: int
    near: np.ndarray
    far: np.ndarray
    dark1: np.ndarray
    dark2: np.ndarray
    nN: int = 7
    nF: int = 7
    nD: int = 10
    gyroDeg: float = 0.0
    gyroShiftPx: tuple[float, float] = (0.0, 0.0)  # moves F onto N


def register(ref: np.ndarray, img: np.ndarray) -> tuple[float, float, float]:
    """Shift that moves img onto ref, and the phase-correlation response (pipeline.py align_pair)."""
    def norm(x):
        x = cv2.GaussianBlur(x.astype(np.float32), (0, 0), 2)
        return (x - x.mean()) / (x.std() + 1e-6)
    a, b = norm(ref), norm(img)
    win = cv2.createHanningWindow(a.shape[::-1], cv2.CV_32F)
    (dx, dy), resp = cv2.phaseCorrelate(b, a, win)
    return float(dx), float(dy), float(resp)


def shift(img: np.ndarray, dx: float, dy: float) -> np.ndarray:
    if dx == 0 and dy == 0:
        return img
    m = np.float32([[1, 0, dx], [0, 1, dy]])
    return cv2.warpAffine(img, m, img.shape[::-1], flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)


def tophat(x: np.ndarray, k: int) -> np.ndarray:
    return cv2.morphologyEx(x, cv2.MORPH_TOPHAT, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k, k)))


def box(x: np.ndarray, k: int) -> np.ndarray:
    return cv2.boxFilter(x, -1, (k, k), normalize=False)


def residuals(n, f, d, p: P):
    """Rn, Rf = max(0, light - dilate3(dark)): shake can't create edge residue, and errors go the safe way."""
    dd = cv2.dilate(d, cv2.getStructuringElement(cv2.MORPH_RECT, (p.dilateDark, p.dilateDark)))
    return np.maximum(0, n - dd), np.maximum(0, f - dd)


def maxima(img: np.ndarray, thr: float, nms: int) -> list[tuple[int, int, float]]:
    """Local maxima >= thr, greedy NMS (radius nms), strongest first. Ties: row-major order."""
    dil = cv2.dilate(img, cv2.getStructuringElement(cv2.MORPH_RECT, (2 * nms + 1, 2 * nms + 1)))
    ys, xs = np.nonzero((img >= dil) & (img >= thr))
    vals = img[ys, xs]
    order = sorted(range(len(vals)), key=lambda i: (-float(vals[i]), int(ys[i]), int(xs[i])))
    kept: list[tuple[int, int, float]] = []
    for i in order:
        x, y = int(xs[i]), int(ys[i])
        if all((x - kx) ** 2 + (y - ky) ** 2 > nms * nms for kx, ky, _ in kept):
            kept.append((x, y, float(vals[i])))
    return kept


def flood_area(img: np.ndarray, x: int, y: int, thr: float, half: int) -> int:
    """8-connected pixels >= thr containing (x, y), inside the (2·half+1)² window."""
    h, w = img.shape
    x0, x1, y0, y1 = max(0, x - half), min(w - 1, x + half), max(0, y - half), min(h - 1, y + half)
    if img[y, x] < thr:
        return 0
    seen = {(x, y)}
    stack = [(x, y)]
    while stack:
        cx, cy = stack.pop()
        for ny in (cy - 1, cy, cy + 1):
            for nx in (cx - 1, cx, cx + 1):
                if x0 <= nx <= x1 and y0 <= ny <= y1 and (nx, ny) not in seen and img[ny, nx] >= thr:
                    seen.add((nx, ny))
                    stack.append((nx, ny))
    return len(seen)


def win_max(img, x, y, rx, ry):
    h, w = img.shape
    return img[max(0, y - ry):min(h, y + ry + 1), max(0, x - rx):min(w, x + rx + 1)]


def strip_search(sf: np.ndarray, x: int, y: int, along_x: bool, p: P) -> tuple[float, int]:
    """Max 5×5 far sum along the phone's long axis (±stripLen) and ±stripHalfWidth across, and its shift."""
    h, w = sf.shape
    best, best_s = -1.0, 0
    for s in range(-p.stripLen, p.stripLen + 1):
        for a in range(-p.stripHalfWidth, p.stripHalfWidth + 1):
            xx, yy = (x + s, y + a) if along_x else (x + a, y + s)
            if 0 <= xx < w and 0 <= yy < h and sf[yy, xx] > best:
                best, best_s = float(sf[yy, xx]), s
    return max(best, 0.0), best_s


def ring_mask(p: P) -> np.ndarray:
    r = p.annOut
    yy, xx = np.mgrid[-r:r + 1, -r:r + 1]
    d2 = xx * xx + yy * yy
    return (d2 >= p.annIn * p.annIn) & (d2 <= p.annOut * p.annOut)


def ring_median(img: np.ndarray, x: int, y: int, p: P) -> float:
    r = p.annOut
    h, w = img.shape
    m = ring_mask(p)
    vals = [img[y + dy - r, x + dx - r] for dy, dx in zip(*np.nonzero(m))
            if 0 <= y + dy - r < h and 0 <= x + dx - r < w]
    return float(np.median(vals)) if vals else 0.0


def central(img: np.ndarray) -> np.ndarray:
    h, w = img.shape
    return img[h // 4:3 * h // 4, w // 4:3 * w // 4]


def upright(x: float, y: float, w: int, h: int, orient: int) -> tuple[float, float, int, int]:
    """Work (x, y) -> upright (not mirrored) pixel and the upright size: rotate clockwise by orient."""
    o = orient % 360
    if o == 90:
        return h - 1 - y, x, h, w
    if o == 180:
        return w - 1 - x, h - 1 - y, w, h
    if o == 270:
        return y, w - 1 - x, h, w
    return x, y, w, h


def analyze(cycles: list[Cycle], sensor_orientation: int = 270, p: P = P()) -> dict:
    """Stages A-C of §6. Returns {ok, reason?, sceneLift, farLift, spots[], glows[], …}; spots are raw
    measures, decided by decide_spot (src/lib/twolight.ts in the app)."""
    out: dict = {"ok": True, "spots": [], "glows": [], "regCycles": 0, "sceneLift": 0.0, "farLift": 0.0}
    if not cycles:
        out.update(ok=False, reason="timing")
        return out
    h, w = cycles[0].near.shape
    along_x = sensor_orientation % 180 == 90  # both bands lie on the phone's long axis (per review 1)

    # A.2 same-light registration only (per review 5): N_c -> N_0, F_c -> F_0; darks take the N shift
    ref = cycles[0]
    reg = []
    shifts = []
    for c in cycles:
        if c is ref:
            sn = sf = (0.0, 0.0, 1.0)
        else:
            sn, sf = register(ref.near, c.near), register(ref.far, c.far)
        ok = all(s[2] >= p.minResp and math.hypot(s[0], s[1]) <= p.maxShiftAcross for s in (sn, sf))
        shifts.append({"c": c.index, "n": [round(sn[0], 2), round(sn[1], 2)], "f": [round(sf[0], 2), round(sf[1], 2)],
                       "resp": round(min(sn[2], sf[2]), 3), "ok": ok})
        if ok:
            reg.append((c, shift(c.near, sn[0], sn[1]), shift(c.far, sf[0], sf[1]),
                        shift(c.dark1, sn[0], sn[1]), shift(c.dark2, sn[0], sn[1])))
    out["regShifts"] = shifts
    out["regCycles"] = len(reg)
    if len(reg) < p.minCycles:
        out.update(ok=False, reason="moved")
        return out

    Nm = np.mean([r[1] for r in reg], axis=0).astype(np.float32)
    Fm = np.mean([r[2] for r in reg], axis=0).astype(np.float32)
    D1 = np.mean([r[3] for r in reg], axis=0).astype(np.float32)
    D2 = np.mean([r[4] for r in reg], axis=0).astype(np.float32)

    # A.3 the N̄ <-> F̄ offset: phase correlation only when it agrees with the gyro (per review 5)
    dx, dy, resp = register(Nm, Fm)
    gx, gy = ref.gyroShiftPx
    if resp >= p.minResp and math.hypot(dx - gx, dy - gy) <= p.gyroAgreePx:
        off, src = (dx, dy), "phase"
    elif ref.gyroDeg <= p.gyroZeroDeg:
        off, src = (0.0, 0.0), "zero"
    else:
        out.update(ok=False, reason="moved", offset=[round(dx, 2), round(dy, 2)], offsetResp=round(resp, 3),
                   gyroShiftPx=[gx, gy])
        return out
    out.update(offset=[round(off[0], 2), round(off[1], 2)], offsetSource=src, offsetResp=round(resp, 3),
               phaseShift=[round(dx, 2), round(dy, 2)])
    Fm = shift(Fm, off[0], off[1])
    Fc = [shift(r[2], off[0], off[1]) for r in reg]

    # B.0 the brighter of the two dark steps (per review 23)
    Dm = np.maximum(D1, D2)
    Dlift = (D1 + D2) / 2
    scene = float(central(Nm - Dlift).mean())
    farl = float(central(Fm - Dlift).mean())
    out["sceneLift"], out["farLift"] = round(scene, 3), round(farl, 3)
    if farl < p.coveredFrac * scene:  # (per review 2) a thumb or palm over the far band
        out.update(ok=False, reason="covered")
        return out

    # B.1-B.2 residuals and top-hats on the means
    Rn, Rf = residuals(Nm, Fm, Dm, p)
    thn, thf, thd = tophat(Rn, p.tophatK), tophat(Rf, p.tophatK), tophat(Dm, p.tophatK)
    Sn, Sf, Sd = box(thn, p.win), box(thf, p.win), box(thd, p.win)
    # per-cycle top-hats at the same positions (qCycles, cv)
    per = []
    for (c, n, _, d1, d2), f in zip(reg, Fc):
        rn, rf = residuals(n, f, np.maximum(d1, d2), p)
        per.append((box(tophat(rn, p.tophatK), p.win), box(tophat(rf, p.tophatK), p.win)))

    # B.3 candidates
    thr = max(p.minPeak, float(thn.mean() + p.kSigma * thn.std()))
    allmax = maxima(thn, thr, p.nms)
    cands = allmax[:p.maxCand]

    # g fallback: global median ratio over the central 50%
    mrn, mrf = float(np.median(central(Rn))), float(np.median(central(Rf)))
    if mrn >= 1.0:
        g_global = mrf / mrn
    else:
        g_global = farl / scene if scene > 0.05 else 0.0

    h_, w_ = h, w
    for i, (x, y, peak) in enumerate(cands):
        near_sum = float(Sn[y, x])
        far_local = float(win_max(Sf, x, y, p.farSearch, p.farSearch).max())
        far_strip, strip_shift = strip_search(Sf, x, y, along_x, p)
        far_sum = max(far_local, far_strip)
        # the strip (plus the 5×5 window) runs out of the frame along the long axis: a highlight that moved under
        # the far light may have moved out of view, so a low q here can't tell a lens from rounded gloss
        pos, span = (x, w) if along_x else (y, h)
        edge = pos - p.stripLen - p.win // 2 < 0 or pos + p.stripLen + p.win // 2 >= span
        mn = ring_median(Rn, x, y, p)
        g_raw = ring_median(Rf, x, y, p) / mn if mn >= 1.0 else g_global
        g = min(max(g_raw, p.gMin), p.gMax)
        q = far_sum / (g * near_sum) if near_sum > 0 else 99.0
        qc, ns = [], []
        for psn, psf in per:
            n_c = float(psn[y, x])
            f_c = max(float(win_max(psf, x, y, p.farSearch, p.farSearch).max()), strip_search(psf, x, y, along_x, p)[0])
            ns.append(n_c)
            qc.append(f_c / (g * n_c) if n_c > 1e-6 else 99.0)
        mean_ns = float(np.mean(ns))
        cv = float(np.std(ns) / mean_ns) if mean_ns > 0 else 9.99
        area = flood_area(thn, x, y, 0.5 * peak, p.areaHalf)
        crowd = sum(1 for (ox, oy, op) in allmax if (ox, oy) != (x, y)
                    and math.hypot(ox - x, oy - y) <= p.crowdRadius and op >= 0.5 * peak)
        ux, uy, uw, uh = upright(x, y, w_, h_, sensor_orientation)
        out["spots"].append({
            "id": i + 1, "x": round(ux / uw, 4), "y": round(uy / uh, 4), "wx": x, "wy": y,
            "nearSum": round(near_sum, 2), "nearPeak": round(peak, 2), "farSum": round(far_sum, 2),
            "farLocal": round(far_local, 2), "farStrip": round(far_strip, 2), "stripShiftPx": strip_shift,
            "g": round(g, 3), "gRaw": round(g_raw, 3), "q": round(q, 4), "qCycles": [round(v, 4) for v in qc],
            "areaPx": area, "crowd": crowd, "darkSum": round(float(Sd[y, x]), 2),
            "darkPeak": round(float(win_max(thd, x, y, p.win // 2, p.win // 2).max()), 2),
            "clipped": bool(win_max(Nm, x, y, p.win // 2, p.win // 2).max() >= p.clipLin), "cv": round(cv, 3),
            "edgeClipped": bool(edge),
        })

    # B.4 glows on the dark frame (per review 4)
    for (x, y, peak) in maxima(thd, p.glowPeak, p.nms):
        area = flood_area(thd, x, y, 0.5 * peak, p.glowWin)
        if area > p.glowMaxArea:
            continue
        ux, uy, uw, uh = upright(x, y, w_, h_, sensor_orientation)
        out["glows"].append({"id": len(out["glows"]) + 1, "x": round(ux / uw, 4), "y": round(uy / uh, 4),
                             "wx": x, "wy": y, "peak": round(peak, 2), "areaPx": area})
        if len(out["glows"]) >= p.maxGlows:
            break
    out["images"] = {"N": Nm, "F": Fm, "D": Dm}
    return out


# ---------------------------------------------------------------------------------------------- decision (mirrors src/lib/twolight.ts)

TL = dict(MIN_NEAR_SUM=60, Q_LENS=0.30, Q_SHINY=0.55, Q_CYCLE_AGREE=0.45, MIN_AGREE=3, AGREE_FRAC=0.75,
          MAX_AREA=40, MAX_CROWD=2, MAX_CV=0.6, EMISSIVE_FRAC=0.5, EMISSIVE_PEAK=15, G_MIN_LENS=0.3, MAX_SHOWN=6)


def decide_spot(s: dict, valid: int, t=TL) -> dict | None:
    """Band and reason key for one spot; same rules and order as decideSpot in src/lib/twolight.ts."""
    if s["nearSum"] < t["MIN_NEAR_SUM"]:
        return None
    if s["darkPeak"] >= t["EMISSIVE_PEAK"] or s["darkSum"] >= t["EMISSIVE_FRAC"] * s["nearSum"]:
        return {"band": "glows", "why": "glows"}
    agree = sum(1 for v in s["qCycles"] if v <= t["Q_CYCLE_AGREE"])
    need = max(t["MIN_AGREE"], math.ceil(t["AGREE_FRAC"] * valid))
    q = s["q"]
    g = s["g"] if s["g"] > 0 else t["G_MIN_LENS"]
    q_local = s["farLocal"] / (g * s["nearSum"]) if s["nearSum"] > 0 else 99.0
    if (q <= t["Q_LENS"] and s["gRaw"] >= t["G_MIN_LENS"] and agree >= need and s["areaPx"] <= t["MAX_AREA"]
            and s["crowd"] <= t["MAX_CROWD"] and s["cv"] <= t["MAX_CV"]):
        if s.get("edgeClipped"):  # the far search left the frame: never lens (shiny stays shiny below)
            return {"band": "unclear", "why": "edge", "agree": agree}
        return {"band": "lens", "why": "lens", "agree": agree}
    if q >= t["Q_SHINY"]:
        return {"band": "shiny", "why": "shiny", "agree": agree}
    if q_local <= t["Q_LENS"] < q:
        why = "moved"
    elif q > t["Q_LENS"]:
        why = "between"
    elif agree < need:
        why = "cycles"
    elif s["areaPx"] > t["MAX_AREA"]:
        why = "big"
    elif s["crowd"] > t["MAX_CROWD"]:
        why = "crowd"
    elif s["cv"] > t["MAX_CV"]:
        why = "flicker"
    else:
        why = "far_weak"
    return {"band": "unclear", "why": why, "agree": agree}


def verdict(res: dict, valid: int) -> str:
    if not res.get("ok", True):
        return "failed"
    bands = {d["band"] for s in res["spots"] if (d := decide_spot(s, valid))}
    for b in ("lens", "unclear", "shiny"):
        if b in bands:
            return b
    return "glows" if ("glows" in bands or res["glows"]) else "not_seen"


# ---------------------------------------------------------------------------------------------- export folder

def read_pgm(path: str) -> tuple[np.ndarray, int]:
    with open(path, "rb") as fh:
        data = fh.read()
    toks, i = [], 0
    while len(toks) < 4:
        while data[i:i + 1].isspace():
            i += 1
        if data[i:i + 1] == b"#":
            while data[i:i + 1] not in (b"\n", b""):
                i += 1
            continue
        j = i
        while not data[j:j + 1].isspace():
            j += 1
        toks.append(data[i:j])
        i = j
    i += 1  # one whitespace byte after maxval
    if toks[0] != b"P5":
        raise ValueError(f"{path}: not a binary PGM")
    w, h, maxval = int(toks[1]), int(toks[2]), int(toks[3])
    dt = np.dtype(">u2") if maxval > 255 else np.uint8
    img = np.frombuffer(data, dtype=dt, count=w * h, offset=i).reshape(h, w)
    return img.astype(np.float32), maxval


def write_pgm(path: str, img: np.ndarray, maxval: int = 1020) -> None:
    h, w = img.shape
    with open(path, "wb") as fh:
        fh.write(f"P5\n{w} {h}\n{maxval}\n".encode())
        dt = ">u2" if maxval > 255 else np.uint8
        fh.write(np.clip(np.rint(img), 0, maxval).astype(dt).tobytes())


def load_folder(folder: str) -> tuple[list[Cycle], dict]:
    with open(os.path.join(folder, "meta.json")) as fh:
        meta = json.load(fh)
    cycles = []
    for c in meta.get("cycles", []):
        if not c.get("valid", True):
            continue
        k = c["c"]

        def img(name):
            path = os.path.join(folder, f"c{k}_{name}.pgm")
            if not os.path.exists(path):
                return None
            a, maxval = read_pgm(path)
            return a / float(meta.get("scale", 4 if maxval > 255 else 1))
        n, f = img("N"), img("F")
        d1, d2 = img("D1"), img("D2")
        if d1 is None:
            d1 = d2 = img("D")
        if n is None or f is None or d1 is None:
            continue
        cycles.append(Cycle(k, n, f, d1, d2 if d2 is not None else d1, c.get("nN", 0), c.get("nF", 0),
                            c.get("nD", 0), float(c.get("gyroDeg", 0.0)), tuple(c.get("gyroShiftPx", [0.0, 0.0]))))
    return cycles, meta


def check_timing(meta: dict) -> dict | None:
    """Re-run the latency fit on exported frames, when the export has them."""
    if not meta.get("steps") or not meta.get("changes") or not meta.get("frames"):
        return None
    steps = [Step(s[0], float(s[1]), int(s[2]), s[3]) for s in meta["steps"]]
    changes = [(int(c[0]), c[1], float(c[2])) for c in meta["changes"]]
    frames = [Frame(float(f[0]), float(f[1]), float(f[2])) for f in meta["frames"]]
    M = float(meta.get("M_ms", 12))
    fit = fit_latency(frames, changes, steps, M)
    return {"L_ms": fit.L, "plateau": fit.plateau, "contrast": round(fit.contrast, 3), "nN": fit.nN, "nD": fit.nD,
            "L_app": meta.get("L_ms"), "tail": step_tail(frames, changes, steps, fit.L, M, fit.contrast) if fit.L is not None else None}


def compare_log(spots: list[dict], log_path: str, tol=0.05) -> int:
    """Diff our spots against the `GLINT_2L spot {json}` lines of the same run (q, nearSum, area within ±5%)."""
    theirs = []
    with open(log_path, errors="replace") as fh:
        for line in fh:
            k = line.find("spot {")
            if k >= 0:
                try:
                    theirs.append(json.loads(line[k + 5:]))
                except json.JSONDecodeError:
                    pass
    bad = 0
    for s in spots:
        best = min(theirs, key=lambda t: math.hypot(t["x"] - s["x"], t["y"] - s["y"]), default=None)
        if best is None or math.hypot(best["x"] - s["x"], best["y"] - s["y"]) > 0.01:
            print(f"  spot {s['id']} ({s['x']:.3f},{s['y']:.3f}): no matching device spot")
            bad += 1
            continue
        diffs = []
        for k_py, k_kt in (("q", "q"), ("nearSum", "nearSum"), ("areaPx", "area")):
            a, b = float(s[k_py]), float(best.get(k_kt, best.get(k_py, float("nan"))))
            if not (abs(a - b) <= tol * max(abs(a), abs(b), 1e-9)):
                diffs.append(f"{k_py} py={a:g} device={b:g}")
        print(f"  spot {s['id']}: {'OK' if not diffs else 'DIFF ' + ', '.join(diffs)}")
        bad += bool(diffs)
    return bad


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--folder", required=True, help="an exported files/twolight/<id> folder")
    ap.add_argument("--compare", help="logcat dump with the GLINT_2L spot lines of the same run")
    a = ap.parse_args(argv)
    cycles, meta = load_folder(a.folder)
    orient = int(meta.get("sensorOrientation", 270))
    p = P(clipLin=250.0 if meta.get("tonemap") == "linear" else 244.6)
    t = check_timing(meta)
    if t:
        print("timing " + json.dumps(t))
    res = analyze(cycles, orient, p)
    valid = res.get("regCycles", 0)
    print("analyze " + json.dumps({k: v for k, v in res.items() if k not in ("spots", "glows", "images")}))
    for s in res["spots"]:
        d = decide_spot(s, valid)
        print("spot " + json.dumps({**s, "band": d["band"] if d else None, "why": d["why"] if d else None}))
    for g in res["glows"]:
        print("glow " + json.dumps(g))
    print(f"verdict {verdict(res, valid)} ({valid} cycles)")
    if a.compare:
        bad = compare_log(res["spots"], a.compare)
        print("parity " + ("OK" if not bad else f"{bad} DIFF"))
        return 1 if bad else 0
    return 0


if __name__ == "__main__":
    sys.exit(main())
