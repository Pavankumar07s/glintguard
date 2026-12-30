"""GlintGuard vision pipeline (reference implementation, mirrored in Kotlin later).

scan (views of lit/unlit luma) ->
  per view : align unlit->lit (phase correlation), diff = lit - unlit, top-hat, blobs
  across   : ORB + RANSAC homography view_k -> view_0 (on UNLIT frames, which have no glints)
  tracks   : blobs mapped into view-0 coords, greedily clustered; each track re-probed in every view
  features : torch_gain, drift, persistence, shape (size/roundness)
  score    : weighted fusion -> band  (look_closer / uncertain / ordinary)
Also: brightness_baseline() = what a plain torch / single-frame app would flag.
"""
from __future__ import annotations

import math
from dataclasses import dataclass, field, replace

import cv2
import numpy as np

PARAMS = {
    "work_scale": 0.5,          # process at half resolution (480x640 for a 960x1280 frame)
    "tophat_kernel": 15,        # px at work scale; glints are smaller than this
    "diff_thresh_min": 18.0,    # min top-hat response (0..255) to be a candidate
    "diff_thresh_k": 6.0,       # or mean + k*std of the top-hat image, whichever is larger
    "min_area": 1,
    "max_area": 400,            # px at work scale
    "max_region": 300,          # px at work scale: blobs inside a bigger torch-lit region are gloss
    "track_radius": 10.0,       # px at work scale, after homography
    "probe_radius": 4,          # px, when re-probing a track in a view
    "probe_thresh_frac": 0.5,   # seen in a view if probe >= frac * diff threshold
    "orb_features": 2000,
    "min_inliers": 15,          # per consecutive pair (views are chained back to view 0)
    "match_ratio": 0.8,
    "drift_norm": 8.0,          # px at work scale that counts as "fully drifting"
    "gain_norm": 120.0,         # torch gain that counts as "fully lens-like"
    "w_gain": 0.30,
    "w_drift": 0.25,
    "w_persist": 0.30,
    "w_shape": 0.15,
    "min_persistence": 0.5,     # physics gate: seen in at least half of the views
    "band_look": 0.70,
    "band_uncertain": 0.50,
    "min_peak_look": 90.0,      # a lens retroreflects strongly (real lenses: 123-165); weaker -> "uncertain" at most
    "crowd_radius": 60.0,       # work-scale px (~120 full-res)
    "max_crowd": 2,             # a lens is alone; many look-alike glints nearby = textured glossy surface (keyboard)
    "max_isolation": 4.0,       # raw-residual region / blob area; edges & glossy strips are >> this
    "min_aligned_views": 2,     # fewer aligned views -> persistence is meaningless -> cap at "uncertain"
    "nms_radius": 12.0,
    "max_instability": 0.5,
    "persistence_in_frame": False,  # room scans: count only views where the glint is inside the frame
    "near_radius": 8,           # work-scale px around a glint checked in the torch-off frame
    "max_unlit_near": 150,      # a light source next to it (lamp, LED, screen) -> not a reflection (lenses: <= 17)     # share of the glint that changes between two torch-on frames (screens, flicker)
    "max_area_look": 75,        # work-scale px (~300 full-res px): bigger blobs are never "look closer"         # px at work scale: overlapping tracks are merged (keep the best)
    # Only for a room sweep (ROOM below). False / 0 = as an object scan has always done it.
    "own_region": False,        # region = what is at least half as bright as the glint itself, not as the threshold
    "min_line_region": 0,       # work-scale px: a region up to this size is a pinpoint whatever its isolation says
    "max_aspect": 0.0,          # longer than this many times its width = a line, not a pinpoint
    "crowd_same_view": False,   # only glints that were seen in the same view are a crowd
    "crowd_drops": True,        # False: one of a crowd is "uncertain" with the reason, not dropped
    # Only for an object scan: a near lens in its barrel (barrel_finds). barrel_max 0 = off, as in a room sweep.
    "barrel_min": 10,           # work-scale px: radius of the dark round barrel. All numbers here are of ONE webcam, in 12 close-ups:
                                # 10-19 from further away, 19-24 near
    "barrel_max": 32,
    "barrel_dark": 0.5,         # its inside is at most half as bright as what is around it (webcam: 0.16-0.38 of it)
    "barrel_miss": 3,           # in so many of BARREL_WAYS directions it may be otherwise: a shine, a narrow housing
    "barrel_middle": 0.1,       # share of the radius: the point is at most this far from the middle (webcam: 0.01-0.1)
    "barrel_point": 0.2,        # area of the point / radius^2 at most: the print on a key is bigger (webcam: up to 0.07)
    "barrel_views": 3,          # in at least so many views, and in all but one: the highlight on a round button wanders off
}


# A room sweep, the same as in RoomProcessor.kt. On white cloth or a lit wall everything around a lens is above half the
# threshold, so the lens counted as "part of a larger shiny area" and was dropped without a word. Its region is measured at its
# own strength here.
# The arm moves the phone, so a lens at 1 m slides about 12 work-scale px per view against a wall at 2.5 m, more than
# track_radius: it became one track per view, and those counted each other as a crowd and were dropped. A real crowd (sequins,
# keys) is in the same view.
# With its own region measured, more small shiny things around a lens stay candidates, and on public pictures that made a crowd
# around lens-like points that version 8 had listed. A doubt about the neighbours must not take a lens away without a word.
ROOM = {**PARAMS, "persistence_in_frame": True, "own_region": True, "min_line_region": 12, "max_aspect": 3.5, "crowd_same_view": True,
        "crowd_drops": False, "barrel_max": 0}


@dataclass
class Blob:
    view: int
    x: float          # work-scale coords in its own view
    y: float
    area: int
    peak: float       # max top-hat diff
    gain: float       # mean(lit - unlit) inside blob
    lit_peak: float
    unlit_mean: float
    circularity: float
    instability: float = -1.0  # -1 = unknown (no second torch-on frame)
    unlit_near: float = 0.0    # brightest torch-off pixel around the glint
    region: int = 0   # area of the surrounding raw-residual region (big = glossy surface)
    x0: float = 0.0   # mapped into view-0 coords
    y0: float = 0.0
    aspect: float = 1.0        # length / width
    half: float = 0.0          # work-scale px: half its longer side


@dataclass
class Track:
    id: int
    blobs: list[Blob] = field(default_factory=list)
    x0: float = 0.0
    y0: float = 0.0
    seen_views: list[int] = field(default_factory=list)
    features: dict = field(default_factory=dict)
    score: float = 0.0
    band: str = "ordinary"
    reasons: list[str] = field(default_factory=list)
    dropped: str | None = None


@dataclass
class Result:
    tracks: list[Track]
    n_views: int
    aligned_views: list[int]
    homographies: list[np.ndarray | None]
    scale: float
    debug: dict = field(default_factory=dict)


# ----------------------------------------------------------------------------- helpers

def _resize(img: np.ndarray, s: float) -> np.ndarray:
    if s == 1.0:
        return img
    return cv2.resize(img, None, fx=s, fy=s, interpolation=cv2.INTER_AREA)


def align_pair(lit: np.ndarray, unlit: np.ndarray) -> tuple[np.ndarray, tuple[float, float]]:
    """Shift unlit onto lit (the phone moves a little between the two frames)."""
    a = cv2.GaussianBlur(lit.astype(np.float32), (0, 0), 2)
    b = cv2.GaussianBlur(unlit.astype(np.float32), (0, 0), 2)
    # normalise brightness so the torch's global brightening doesn't bias the correlation
    a = (a - a.mean()) / (a.std() + 1e-6)
    b = (b - b.mean()) / (b.std() + 1e-6)
    win = cv2.createHanningWindow(a.shape[::-1], cv2.CV_32F)
    (dx, dy), resp = cv2.phaseCorrelate(b, a, win)
    if resp < 0.05 or abs(dx) > 40 or abs(dy) > 40:
        return unlit, (0.0, 0.0)
    m = np.float32([[1, 0, dx], [0, 1, dy]])
    moved = cv2.warpAffine(unlit, m, unlit.shape[::-1], borderMode=cv2.BORDER_REPLICATE)
    return moved, (float(dx), float(dy))


def torch_residual(lit: np.ndarray, unlit: np.ndarray, k: int) -> tuple[np.ndarray, np.ndarray]:
    """What the torch adds that diffuse reflection can't explain.

    A matte surface brightens by a smooth factor:  lit ~= gain(x, y) * unlit,  with gain varying
    slowly across the object (torch falloff / ambient level). Texture cancels in that model, so the
    residual  lit - gain * unlit  is ~0 everywhere except true glints: retroreflections and
    specular highlights. A top-hat then keeps only the small ones.
    """
    litf = lit.astype(np.float32)
    unf = unlit.astype(np.float32)
    ratio = (litf + 8.0) / (unf + 8.0)
    # robust smooth gain map: median on a coarse grid (glints are tiny outliers), then upsample
    h, w = lit.shape
    small = cv2.resize(ratio, (max(1, w // 16), max(1, h // 16)), interpolation=cv2.INTER_AREA)
    small8 = np.clip(np.rint(small * 32.0), 0, 255).astype(np.uint8)  # round, like Kotlin convertTo
    small8 = cv2.medianBlur(small8, 5)
    gain = cv2.resize(small8.astype(np.float32) / 32.0, (w, h), interpolation=cv2.INTER_LINEAR)
    # compare against the brightest unlit pixel nearby, so a 1-2 px hand shake between the two
    # frames can't create residue along edges (a lens is dark around its glint without the torch)
    unf_max = cv2.dilate(unf, cv2.getStructuringElement(cv2.MORPH_RECT, (5, 5)))
    resid = np.clip(np.rint(litf - gain * unf_max), 0, 255).astype(np.uint8)  # round, like Kotlin
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k, k))
    return cv2.morphologyEx(resid, cv2.MORPH_TOPHAT, kernel), resid


def own_region(raw: np.ndarray, x: int, y: int, level: float, limit: int) -> int:
    """How many connected pixels around (x, y) are at least `level`. Stops at `limit`."""
    r = int(math.sqrt(limit)) + 2
    y0, x0 = max(0, y - r), max(0, x - r)
    part = (raw[y0:y + r + 1, x0:x + r + 1] >= level).astype(np.uint8)
    if not part[y - y0, x - x0]:
        return 0
    n, lab, st, _ = cv2.connectedComponentsWithStats(part, connectivity=8)
    return min(limit, int(st[lab[y - y0, x - x0], cv2.CC_STAT_AREA]))


def detect_blobs(view_idx: int, lit: np.ndarray, unlit: np.ndarray, th: np.ndarray, p=PARAMS,
                 raw: np.ndarray | None = None, lit2: np.ndarray | None = None, at: float | None = None) -> tuple[list[Blob], float]:
    """at: a threshold to use in place of the one of the whole picture."""
    thr = at if at is not None else max(p["diff_thresh_min"], float(th.mean() + p["diff_thresh_k"] * th.std()))
    mask = (th >= thr).astype(np.uint8)
    # regions of the raw (pre-top-hat) residual: a big one = a glossy surface lit by the torch
    region_area = None
    if raw is not None:
        rmask = (raw >= 0.5 * thr).astype(np.uint8)
        _, rlabels, rstats, _ = cv2.connectedComponentsWithStats(rmask, connectivity=8)
        region_area = rstats[:, cv2.CC_STAT_AREA][rlabels]
    n, labels, stats, cents = cv2.connectedComponentsWithStats(mask, connectivity=8)
    blobs: list[Blob] = []
    diff = lit.astype(np.int16) - unlit.astype(np.int16)
    # instability: how much of the glint is missing from the OTHER torch-on frame (dilated, so a 1-2 px
    # hand shake doesn't count). A reflection repeats; a screen / flickering LED doesn't.
    lost = None
    if lit2 is not None:
        lit2_max = cv2.dilate(lit2, cv2.getStructuringElement(cv2.MORPH_RECT, (5, 5)))
        lost = np.clip(lit.astype(np.int16) - lit2_max.astype(np.int16), 0, 255)
    for i in range(1, n):
        area = int(stats[i, cv2.CC_STAT_AREA])
        if area < p["min_area"] or area > p["max_area"]:
            continue
        bx, by, bw, bh = (int(v) for v in stats[i, :4])
        comp = labels[by:by + bh, bx:bx + bw] == i
        ys, xs = np.nonzero(comp)
        ys, xs = ys + by, xs + bx
        w = th[ys, xs].astype(np.float32)
        cx = float((xs * w).sum() / w.sum())
        cy = float((ys * w).sum() / w.sum())
        if area >= 5:
            cnts, _ = cv2.findContours(cv2.copyMakeBorder(comp.astype(np.uint8), 1, 1, 1, 1, cv2.BORDER_CONSTANT, value=0), cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
            per = cv2.arcLength(cnts[0], True) if cnts else 0
            circ = float(4 * math.pi * area / (per * per)) if per > 0 else 1.0
        else:
            circ = 1.0  # tiny blobs are as round as we can measure
        region = int(region_area[int(round(cy)), int(round(cx))]) if region_area is not None else area
        if p["own_region"] and raw is not None:
            top = int(np.argmax(raw[ys, xs]))
            region = own_region(raw, int(xs[top]), int(ys[top]), 0.5 * float(raw[ys[top], xs[top]]), p["max_region"] + 1)
        blobs.append(Blob(
            view=view_idx, x=cx, y=cy, area=area,
            peak=float(th[ys, xs].max()),
            gain=float(diff[ys, xs].mean()),
            lit_peak=float(lit[ys, xs].max()),
            unlit_mean=float(unlit[ys, xs].mean()),
            circularity=min(circ, 1.0),
            region=region,
            aspect=_aspect(xs, ys) if p["max_aspect"] > 0 else 1.0,
            half=max(bw, bh) / 2,
            instability=(float(lost[ys, xs].mean()) / max(float(diff[ys, xs].mean()), 1.0)) if lost is not None else -1.0,
            unlit_near=float(unlit[max(0, int(cy) - p["near_radius"]):int(cy) + p["near_radius"] + 1,
                                   max(0, int(cx) - p["near_radius"]):int(cx) + p["near_radius"] + 1].max()),
        ))
    return blobs, thr


def _aspect(xs: np.ndarray, ys: np.ndarray) -> float:
    """Length / width of the pixels of a blob, from their spread; 1/12 is the spread of a single pixel."""
    a = float(xs.var()) + 1 / 12
    b = float(ys.var()) + 1 / 12
    c = float(((xs - xs.mean()) * (ys - ys.mean())).mean())
    mid, off = (a + b) / 2, math.hypot((a - b) / 2, c)
    return math.sqrt((mid + off) / max(mid - off, 1 / 12))


_CLAHE = cv2.createCLAHE(clipLimit=3.0, tileGridSize=(8, 8))


def align_input(lit: np.ndarray) -> np.ndarray:
    """Frames used for view-to-view alignment: torch-lit (has texture even in a dark room),
    contrast-equalised, lightly blurred so sensor noise doesn't become keypoints."""
    return cv2.GaussianBlur(_CLAHE.apply(lit), (3, 3), 0)


def corners_of(img: np.ndarray, p=PARAMS):
    return cv2.ORB_create(p["orb_features"]).detectAndCompute(img, None)


def match_to_ref(ref, img, p=PARAMS) -> np.ndarray | None:
    """Corners of two views -> homography img -> ref."""
    (k1, d1), (k2, d2) = ref, img
    if d1 is None or d2 is None or len(k1) < 10 or len(k2) < 10:
        return None
    matcher = cv2.BFMatcher(cv2.NORM_HAMMING)
    pairs = matcher.knnMatch(d2, d1, k=2)
    good = [m for m, *rest in pairs if rest and m.distance < p["match_ratio"] * rest[0].distance]
    if len(good) < p["min_inliers"]:
        return None
    src = np.float32([k2[m.queryIdx].pt for m in good]).reshape(-1, 1, 2)
    dst = np.float32([k1[m.trainIdx].pt for m in good]).reshape(-1, 1, 2)
    H, inl = cv2.findHomography(src, dst, cv2.RANSAC, 3.0)
    if H is None or inl is None or int(inl.sum()) < p["min_inliers"]:
        return None
    return H


def _map(H: np.ndarray, x: float, y: float) -> tuple[float, float]:
    v = H @ np.array([x, y, 1.0])
    return float(v[0] / v[2]), float(v[1] / v[2])


def _probe(th: np.ndarray, x: float, y: float, r: int) -> float:
    h, w = th.shape
    xi, yi = int(round(x)), int(round(y))
    if xi < 0 or yi < 0 or xi >= w or yi >= h:
        return -1.0  # outside this view
    return float(th[max(0, yi - r):yi + r + 1, max(0, xi - r):xi + r + 1].max())


# ----------------------------------------------------------------------------- main

@dataclass
class Seen:
    """What one view gives by itself, whatever window it is part of."""
    tophat: np.ndarray
    threshold: float
    blobs: list[Blob]
    shift: tuple[float, float]
    lit: np.ndarray
    weaker: list[Blob] | None = None  # only for barrels: the glints from min_peak_look on that lie in a dark disc, when the threshold is above that


def see(i: int, view, p=PARAMS) -> Seen:
    s = p["work_scale"]
    lit, unlit = _resize(view.lit, s), _resize(view.unlit, s)
    unlit_al, shift = align_pair(lit, unlit)
    th, raw = torch_residual(lit, unlit_al, p["tophat_kernel"])
    lit2 = getattr(view, "lit2", None)
    lit2 = align_pair(lit, _resize(lit2, s))[0] if lit2 is not None else None
    blobs, thr = detect_blobs(i, lit, unlit_al, th, p, raw, lit2)
    # The threshold is one for the whole picture, and a cloth with a strong pattern lifts it over the point of a lens (webcam on
    # a black and white check: threshold 200-206, its point 152-189). In its dark barrel that point is alone whatever lies
    # around the thing, so there it needs no more than any lens point needs.
    look = p["min_peak_look"]
    weaker = None
    if p["barrel_max"] > 0 and thr > look:
        weaker = in_dark(lit, detect_blobs(i, lit, unlit_al, th, p, raw, lit2, look)[0], p)
    return Seen(th, thr, blobs, shift, lit, weaker)


def chain(n: int, match) -> list[np.ndarray | None]:
    """View k -> view 0. match(a, b) = view b -> view a, None when they don't match.
    Chains consecutive views (they overlap far more than view k vs view 0), composed back to view 0;
    if a link fails, tries matching directly to view 0 so one bad pair doesn't drop the rest."""
    Hs: list[np.ndarray | None] = [np.eye(3)]
    for i in range(1, n):
        H = None
        if Hs[i - 1] is not None:
            Hc = match(i - 1, i)
            if Hc is not None:
                H = Hs[i - 1] @ Hc
        if H is None:
            H = match(0, i)
        Hs.append(H)
    return Hs


def analyze(views, p=PARAMS) -> Result:
    """views: list of objects with .lit and .unlit uint8 luma arrays (same size, upright)."""
    seen = [see(i, v, p) for i, v in enumerate(views)]
    corners = [corners_of(align_input(x.lit), p) for x in seen]
    res = judge(seen, chain(len(views), lambda a, b: match_to_ref(corners[a], corners[b], p)), p)
    if p["barrel_max"] > 0:
        add_barrels(res, seen, p)
    return res


def _cluster(pool: list[Blob], p) -> list[Track]:
    """Greedy clustering in view-0 coordinates, strongest blobs first."""
    tracks: list[Track] = []
    for b in pool:
        best, best_d = None, p["track_radius"]
        for t in tracks:
            if b.view in t.seen_views:
                continue
            d = math.hypot(b.x0 - t.x0, b.y0 - t.y0)
            if d < best_d:
                best, best_d = t, d
        if best is None:
            best = Track(id=len(tracks), x0=b.x0, y0=b.y0)
            tracks.append(best)
        best.blobs.append(b)
        best.seen_views.append(b.view)
        n = len(best.blobs)
        best.x0 += (b.x0 - best.x0) / n
        best.y0 += (b.y0 - best.y0) / n
    return tracks


def judge(views: list[Seen], Hs: list[np.ndarray | None], p=PARAMS) -> Result:
    """From the blobs of each view to what the app may say about them."""
    s = p["work_scale"]
    tophats, thresholds, all_blobs = [v.tophat for v in views], [v.threshold for v in views], [v.blobs for v in views]
    aligned = [i for i, H in enumerate(Hs) if H is not None]

    # map blobs into view-0 coordinates
    for i in aligned:
        for b in all_blobs[i]:
            b.x0, b.y0 = _map(Hs[i], b.x, b.y)

    pool = sorted((b for i in aligned for b in all_blobs[i]), key=lambda b: -b.peak)
    tracks = _cluster(pool, p)

    # features + score
    n_aligned = max(1, len(aligned))
    for t in tracks:
        # re-probe the track in every aligned view (detection threshold can miss weak repeats)
        seen = 0
        in_view = 0  # views where the glint's position is inside the frame (edge glints aren't penalised)
        probes = []
        for i in aligned:
            Hinv = np.linalg.inv(Hs[i])
            x, y = _map(Hinv, t.x0, t.y0)
            val = _probe(tophats[i], x, y, p["probe_radius"])
            probes.append(val)
            if val < 0 and p["persistence_in_frame"]:
                continue
            in_view += 1
            if val >= p["probe_thresh_frac"] * thresholds[i]:
                seen += 1
        persistence = seen / max(1, in_view)
        pts = np.array([[b.x0, b.y0] for b in t.blobs])
        drift = float(np.linalg.norm(pts - pts.mean(0), axis=1).mean()) if len(pts) > 1 else 0.0
        gain = float(np.median([b.gain for b in t.blobs]))
        area = float(np.median([b.area for b in t.blobs]))
        circ = float(np.median([b.circularity for b in t.blobs]))
        unlit_level = float(np.median([b.unlit_mean for b in t.blobs]))
        region = float(np.median([b.region for b in t.blobs]))
        peak = float(np.median([b.peak for b in t.blobs]))
        isolation = region / max(area, 1.0)
        aspect = float(np.median([b.aspect for b in t.blobs]))
        unlit_near = float(np.median([b.unlit_near for b in t.blobs]))
        inst_vals = [b.instability for b in t.blobs if b.instability >= 0]
        instability = float(np.median(inst_vals)) if inst_vals else -1.0
        # a lens is small and round; big patches are glossy surfaces
        # (work-scale px) a 2 mm lens at 0.3-1 m is ~5-60 full-res px; saturated bloom can double it
        size_term = 1.0 if area <= 15 else max(0.0, 1.0 - (area - 15) / 85)
        shape = 0.5 * circ + 0.5 * size_term
        # a lens is dark without the torch (it's a hole); a bright unlit spot is an LED / lamp
        dark_term = 1.0 if unlit_level < 120 else max(0.0, 1.0 - (unlit_level - 120) / 100)

        g = min(1.0, max(0.0, gain / p["gain_norm"]))
        # drift needs >= 2 detections; with one, it is unknown -> half credit
        d = min(1.0, drift / p["drift_norm"]) if len(t.blobs) >= 2 else 0.5
        score = (p["w_gain"] * g + p["w_drift"] * (1 - d) + p["w_persist"] * persistence + p["w_shape"] * shape) * dark_term
        if len(t.blobs) == 1 and n_aligned > 1:
            drift_note = "seen as a blob in one view only"
        else:
            drift_note = f"moved {drift / p['work_scale']:.1f} px on the object"

        t.features = {
            "torch_gain": round(gain, 1),
            "drift_px": round(drift / p["work_scale"], 2),
            "persistence": round(persistence, 2),
            "views_seen": seen,
            "views_total": in_view,
            "area_px": round(area / (p["work_scale"] ** 2), 1),
            "circularity": round(circ, 2),
            "unlit_level": round(unlit_level, 1),
            "shape": round(shape, 2),
            "region_px": round(region / (p["work_scale"] ** 2), 1),
            "peak": round(peak, 1),
            "isolation": round(isolation, 1),
            "instability": round(instability, 2),
            "probes": [round(v, 1) for v in probes],
        }
        t.score = round(float(score), 3)
        t.reasons = [
            f"brightens by {gain:.0f}/255 with the torch on",
            f"seen in {seen} of {in_view} views",
            drift_note,
            f"{'small and round' if shape > 0.7 else 'large or irregular'} ({area / p['work_scale'] ** 2:.0f} px)",
        ]
        if region > p["max_region"]:
            t.dropped = "part of a larger shiny area (glossy surface, not a pinpoint)"
        elif isolation > p["max_isolation"] and region > p["min_line_region"] or p["max_aspect"] > 0 and aspect > p["max_aspect"]:
            t.dropped = "part of a bright line or edge (glossy edge highlight, not a pinpoint)"
        elif instability > p["max_instability"]:
            t.dropped = "changes brightness on its own (a screen or flickering light, not a reflection)"
        elif dark_term < 1 or unlit_near > p["max_unlit_near"]:
            t.dropped = "bright even without the torch (a light or LED, not a reflection)"
        elif persistence < p["min_persistence"]:
            t.dropped = "appears in too few views (glare from a shiny surface)"
        t.band = (
            "ordinary" if t.dropped else
            "look_closer" if t.score >= p["band_look"] and peak >= p["min_peak_look"]
            and len(aligned) >= p["min_aligned_views"] and (in_view >= p["min_aligned_views"] or not p["persistence_in_frame"]) and area <= p["max_area_look"] else
            "uncertain" if t.score >= p["band_uncertain"] else "ordinary"
        )

    # merge overlapping tracks: keep the best-scoring one in each neighbourhood
    tracks.sort(key=lambda t: (t.dropped is not None, BAND_RANK[t.band], -t.score))
    kept: list[Track] = []
    for t in tracks:
        if any(math.hypot(t.x0 - k.x0, t.y0 - k.y0) < p["nms_radius"] for k in kept):
            continue
        kept.append(t)
    tracks = kept
    # crowding: a real lens is alone; a cluster of look-alike glints is a textured glossy surface
    cands = [t for t in tracks if t.dropped is None]  # after NMS: duplicates of one glint are not "a crowd"
    for t in cands:
        crowd = sum(1 for u in cands if u is not t and math.hypot(u.x0 - t.x0, u.y0 - t.y0) < p["crowd_radius"]
                    and (not p["crowd_same_view"] or set(u.seen_views) & set(t.seen_views)))
        t.features["crowd"] = crowd
        if crowd > p["max_crowd"] and t.band != "ordinary":
            # keycaps, sequins, glossy textures: many look-alike glints together are not a lens
            if not p["crowd_drops"]:
                t.band, t.score = "uncertain", round(0.9 * t.score, 3)
                t.reasons.append(f"One of {crowd + 1} similar reflections close together")
                continue
            t.band = "ordinary"
            t.dropped = f"one of {crowd + 1} similar reflections close together (e.g. keyboard, glossy texture)"
    tracks.sort(key=lambda t: (t.dropped is not None, BAND_RANK[t.band], -t.score))

    return Result(
        tracks=tracks, n_views=len(views), aligned_views=aligned, homographies=Hs, scale=s,
        debug={"thresholds": thresholds, "pair_shifts": [v.shift for v in views]},
    )


# ----------------------------------------------------------------------------- a near lens in its barrel (object scans only)
#
# Near by, a light housing is one big lit region, and the lens in it was dropped as part of a shiny surface or edge. But then
# the barrel can be seen: a dark round disc with something lighter all around, and the lens's point in the middle of it. The
# point stays in the middle while the phone moves; the highlight on a domed button wanders over it. A shiny dark BALL also
# keeps its highlight in the middle (a knob in a public picture does), and so does a white dot printed on a black disc: this
# can't tell them from a lens.

BARREL_WAYS = 16                    # directions
BARREL_INSIDE = (0.72, 0.8, 0.88)   # shares of the radius: here it is dark in nearly all directions; nearer in are glass and its rings
BARREL_AROUND = (1.1, 1.18)         # and here is the housing, which can be narrow
BARREL_NEAR = 0.15                  # share of the radius: how far from the middle a glint can be to be tried (in_dark)
BARREL_STEP = 15.0                  # levels: a smaller step can be noise
BARREL_SAME = 1.3                   # the same barrel in the next view: its radius is at most this many times bigger or smaller
BARREL_MOVE = 3.0                   # radii per view that it moves against what is behind it (webcam: up to 2.2)
_WAYS = [(math.cos(k * 2 * math.pi / BARREL_WAYS), math.sin(k * 2 * math.pi / BARREL_WAYS)) for k in range(BARREL_WAYS)]


@dataclass
class Barrel:
    view: int
    x: float          # its middle, work-scale coords in its own view
    y: float
    r: int
    point: Blob | None = None  # the glint in its middle
    px: float = 0.0            # where that is, from the middle
    py: float = 0.0


def _ring(lit: np.ndarray, xs: np.ndarray, ys: np.ndarray, r: int, shares, ways=slice(None)) -> np.ndarray:
    """Light on circles around many middles: [middle, direction, share]. Outside the picture it is dark."""
    h, w = lit.shape
    way, sh = np.array(_WAYS)[ways], np.array(shares) * r
    x = np.floor(xs[:, None, None] + way[None, :, 0, None] * sh + 0.5).astype(int)
    y = np.floor(ys[:, None, None] + way[None, :, 1, None] * sh + 0.5).astype(int)
    ok = (x >= 0) & (y >= 0) & (x < w) & (y < h)
    return np.where(ok, lit[np.clip(y, 0, h - 1), np.clip(x, 0, w - 1)], 0).astype(np.float64)


def find_barrel(view: int, lit: np.ndarray, x: float, y: float, p=PARAMS) -> Barrel | None:
    """The dark round disc whose middle is within 0.3 radii of (x, y), the darkest one against its surroundings."""
    best, found = 1 - p["barrel_dark"], None
    for r in range(p["barrel_min"], p["barrel_max"] + 1):
        reach = int(0.3 * r)
        off = [(dx, dy) for dy in range(-reach, reach + 1) for dx in range(-reach, reach + 1) if dx * dx + dy * dy <= 0.09 * r * r]
        xs, ys = np.array([x + dx for dx, _ in off]), np.array([y + dy for _, dy in off])
        inside = _ring(lit, xs, ys, r, BARREL_INSIDE).max(-1)
        around = _ring(lit, xs, ys, r, BARREL_AROUND).mean(-1)
        darker = np.where(around - inside >= BARREL_STEP, (around - inside) / np.maximum(around, 1.0), 0.0)
        darker = np.sort(darker, 1)[:, p["barrel_miss"]]
        k = int(np.argmax(darker))
        if darker[k] > best:
            best, found = float(darker[k]), Barrel(view, float(xs[k]), float(ys[k]), r)
    return found


def in_dark(lit: np.ndarray, blobs: list[Blob], p=PARAMS) -> list[Blob]:
    """The blobs that have a dark round disc around them: a quick look, because a patterned cloth has 1000 of them in each view."""
    near = [False] * len(blobs)
    for r in range(p["barrel_min"], p["barrel_max"] + 1):
        far = max(1.5, BARREL_NEAR * r)
        reach = int(far)
        off = [(dx, dy) for dy in range(-reach, reach + 1) for dx in range(-reach, reach + 1) if dx * dx + dy * dy <= far * far]
        rest = [k for k, q in enumerate(blobs) if not near[k] and q.area <= p["barrel_point"] * r * r]
        if not rest:
            continue
        xs, ys = np.array([blobs[k].x + dx for k in rest for dx, _ in off]), np.array([blobs[k].y + dy for k in rest for _, dy in off])
        at = np.arange(len(xs))
        for ways in (slice(0, None, 3), slice(None)):  # first in 6 directions: that ends it for nearly all
            inside = _ring(lit, xs[at], ys[at], r, BARREL_INSIDE, ways).max(-1)
            around = _ring(lit, xs[at], ys[at], r, BARREL_AROUND, ways).mean(-1)
            darker = np.where(around - inside >= BARREL_STEP, (around - inside) / np.maximum(around, 1.0), 0.0)
            at = at[(darker <= 1 - p["barrel_dark"]).sum(1) <= p["barrel_miss"]]
        for k in at // len(off):
            near[rest[k]] = True
    return [q for q, yes in zip(blobs, near) if yes]


def _point_in(b: Barrel, s: Seen, p) -> None:
    """The brightest small peak of light in the middle of a barrel, if there is one: sets b.point."""
    h, w = s.lit.shape
    far = max(1.5, p["barrel_middle"] * b.r)
    best = -1
    for y in range(max(1, math.ceil(b.y - far)), min(h - 2, math.floor(b.y + far)) + 1):
        for x in range(max(1, math.ceil(b.x - far)), min(w - 2, math.floor(b.x + far)) + 1):
            v = int(s.lit[y, x])
            if math.hypot(x - b.x, y - b.y) > far or v <= best or s.tophat[y, x] < p["min_peak_look"] or v < s.lit[y - 1:y + 2, x - 1:x + 2].max():
                continue
            # the glint that it belongs to: the lens's point and a shine on the glass are often one blob
            of = min((q for q in s.blobs if math.hypot(q.x - x, q.y - y) <= q.half + 1), key=lambda q: math.hypot(q.x - x, q.y - y), default=None)
            if of is not None and of.area <= p["barrel_point"] * b.r * b.r:
                best, b.point, b.px, b.py = v, of, x - b.x, y - b.y


def barrels_in(view: int, s: Seen, p=PARAMS) -> list[Barrel]:
    """All barrels of one view that have a glint in them, with or without one in the middle."""
    found: list[Barrel] = []
    for q in sorted(s.blobs, key=lambda q: -q.peak):
        if q.peak < p["min_peak_look"] or any(math.hypot(q.x - b.x, q.y - b.y) < b.r for b in found):
            continue
        b = find_barrel(view, s.lit, q.x, q.y, p)
        if b is not None:
            _point_in(b, s, p)
            found.append(b)
    return found


def barrel_finds(views: list[Seen], Hs: list[np.ndarray | None], p=PARAMS) -> list[list[Barrel]]:
    """Barrels that keep a point in their middle: one list for each, a barrel per view."""
    aligned = [i for i, H in enumerate(Hs) if H is not None]
    rows: list[list[Barrel]] = []
    for i in aligned:
        for b in barrels_in(i, views[i], p):
            best, best_d = None, 1.0
            for row in rows:
                a = row[-1]
                if a.view == i or max(a.r, b.r) > BARREL_SAME * min(a.r, b.r):
                    continue
                # against what is behind it a near thing moves far from view to view, so not by track_radius
                (x, y), (u, v) = _map(Hs[i], b.x, b.y), _map(Hs[a.view], a.x, a.y)
                d = math.hypot(x - u, y - v) / (BARREL_MOVE * a.r * (i - a.view))
                if d < best_d:
                    best, best_d = row, d
            if best is None:
                rows.append([b])
            else:
                best.append(b)
    need = max(p["barrel_views"], len(aligned) - 1)
    return [row for row in rows if sum(b.point is not None for b in row) >= need]


def _barrel_track(id: int, row: list[Barrel], Hs, p) -> Track | None:
    """A barrel with a point in its middle as a track. None = the point is a light of its own."""
    s = p["work_scale"]
    with_point = [b for b in row if b.point is not None]
    pts = [b.point for b in with_point]
    med = lambda f: float(np.median([f(b) for b in pts]))  # noqa: E731
    gain, area, circ, peak, region = med(lambda b: b.gain), med(lambda b: b.area), med(lambda b: b.circularity), med(lambda b: b.peak), med(lambda b: b.region)
    unlit_level, unlit_near = med(lambda b: b.unlit_mean), med(lambda b: b.unlit_near)
    inst = [b.instability for b in pts if b.instability >= 0]
    instability = float(np.median(inst)) if inst else -1.0
    if instability > p["max_instability"] or unlit_level >= 120 or unlit_near > p["max_unlit_near"]:
        return None
    # how far the point moves in its barrel, not on what is behind it
    mx, my = float(np.mean([b.px for b in with_point])), float(np.mean([b.py for b in with_point]))
    drift = float(np.mean([math.hypot(b.px - mx, b.py - my) for b in with_point]))
    total = sum(H is not None for H in Hs)
    size_term = 1.0 if area <= 15 else max(0.0, 1.0 - (area - 15) / 85)
    shape = 0.5 * circ + 0.5 * size_term
    score = (p["w_gain"] * min(1.0, max(0.0, gain / p["gain_norm"])) + p["w_drift"] * (1 - min(1.0, drift / p["drift_norm"]))
             + p["w_persist"] * len(pts) / total + p["w_shape"] * shape)
    t = Track(id=id, blobs=pts, seen_views=[b.view for b in with_point], score=round(float(score), 3))
    t.x0, t.y0 = _map(Hs[row[0].view], row[0].x, row[0].y)  # where it is in view 0, not a mean: it moves far from view to view
    t.features = {
        "torch_gain": round(gain, 1), "drift_px": round(drift / s, 2), "persistence": round(len(pts) / total, 2), "views_seen": len(pts),
        "views_total": total, "area_px": round(area / s ** 2, 1), "circularity": round(circ, 2), "unlit_level": round(unlit_level, 1),
        "shape": round(shape, 2), "region_px": round(region / s ** 2, 1), "peak": round(peak, 1), "isolation": round(region / max(area, 1.0), 1),
        "instability": round(instability, 2), "crowd": 0, "barrel_px": round(float(np.median([b.r for b in row])) / s, 1),
    }
    t.reasons = [
        f"brightens by {gain:.0f}/255 with the torch on",
        f"seen in {len(pts)} of {total} views",
        "stays in the middle of a dark round disc while you move, as the point in a lens does",
        f"{'small and round' if shape > 0.7 else 'large or irregular'} ({area / s ** 2:.0f} px)",
    ]
    t.band = "look_closer" if t.score >= p["band_look"] and peak >= p["min_peak_look"] and area <= p["max_area_look"] else \
        "uncertain" if t.score >= p["band_uncertain"] else "ordinary"
    return t


def add_barrels(res: Result, views: list[Seen], p=PARAMS) -> None:
    """Adds the near lenses that judge() took for a part of their housing. What it already calls "look closer" stays as it is."""
    rows = barrel_finds(views, res.homographies, p)
    if not rows and any(v.weaker is not None for v in views):
        rows = barrel_finds([v if v.weaker is None else replace(v, blobs=v.weaker) for v in views], res.homographies, p)
    if len(rows) > p["max_crowd"] + 1:
        return  # many alike: rivets, a grille, a keyboard
    for row in rows:
        at = {b.view: b for b in row}

        def inside(t: Track) -> bool:
            n = sum(b.view in at and math.hypot(b.x - at[b.view].x, b.y - at[b.view].y) < at[b.view].r for b in t.blobs)
            return 2 * n > len(t.blobs)

        mine = [t for t in res.tracks if inside(t)]
        if any(t.band == "look_closer" for t in mine):
            continue
        new = _barrel_track(1 + max((t.id for t in res.tracks), default=-1), row, res.homographies, p)
        if new is not None and new.band != "ordinary":
            res.tracks = [t for t in res.tracks if not inside(t)] + [new]
    res.tracks.sort(key=lambda t: (t.dropped is not None, BAND_RANK[t.band], -t.score))


BAND_RANK = {"look_closer": 0, "uncertain": 1, "ordinary": 2}


def brightness_baseline(view, p=PARAMS, max_spots: int = 10) -> list[dict]:
    """What a single torch-on frame shows: the brightest small spots, no physics checks."""
    s = p["work_scale"]
    lit = _resize(view.lit, s)
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (p["tophat_kernel"],) * 2)
    th = cv2.morphologyEx(lit, cv2.MORPH_TOPHAT, kernel)
    thr = max(p["diff_thresh_min"], float(th.mean() + p["diff_thresh_k"] * th.std()))
    mask = (th >= thr).astype(np.uint8)
    n, labels, stats, cents = cv2.connectedComponentsWithStats(mask, connectivity=8)
    spots = []
    for i in range(1, n):
        area = int(stats[i, cv2.CC_STAT_AREA])
        if area > p["max_area"]:
            continue
        ys, xs = np.nonzero(labels == i)
        spots.append({"x0": float(cents[i][0]), "y0": float(cents[i][1]), "peak": float(th[ys, xs].max())})
    spots.sort(key=lambda d: -d["peak"])
    return spots[:max_spots]


def flagged(result: Result, bands=("look_closer",)) -> list[Track]:
    return [t for t in result.tracks if t.band in bands]


def draw(result: Result, view0_bgr: np.ndarray) -> np.ndarray:
    """Debug overlay on view 0 (full resolution)."""
    img = view0_bgr.copy()
    s = result.scale
    colors = {"look_closer": (0, 140, 255), "uncertain": (0, 220, 220), "ordinary": (160, 160, 160)}
    for t in result.tracks:
        x, y = int(t.x0 / s), int(t.y0 / s)
        c = (90, 90, 90) if t.dropped else colors[t.band]
        cv2.circle(img, (x, y), 22, c, 2)
        cv2.putText(img, f"{t.score:.2f}", (x + 24, y + 6), cv2.FONT_HERSHEY_SIMPLEX, 0.6, c, 2)
    return img
