"""Load GlintGuard debug scans exported by the app.

Layout:  data/scans/<scan_id>/meta.json
         data/scans/<scan_id>/v<k>_lit.y, v<k>_unlit.y   raw 8-bit luma, width*height
         data/scans/<scan_id>/v<k>_lit.jpg, v<k>_unlit.jpg  colour previews
"""
from __future__ import annotations

import json
import os
from dataclasses import dataclass, field
from pathlib import Path

import cv2
import numpy as np

DATA = Path(os.environ.get("GG_DATA") or Path(__file__).resolve().parent.parent / "data").resolve()
SCANS = DATA / "scans"
LABELS = DATA / "labels.json"


@dataclass
class View:
    index: int
    lit: np.ndarray          # uint8 HxW luma, torch on
    unlit: np.ndarray        # uint8 HxW luma, torch off
    lit_bgr: np.ndarray | None
    meta: dict = field(default_factory=dict)
    lit2: np.ndarray | None = None   # second torch-on frame (newer scans only)


@dataclass
class Scan:
    id: str
    path: Path
    meta: dict
    views: list[View]


def _read_y(p: Path, w: int, h: int) -> np.ndarray:
    return np.fromfile(p, dtype=np.uint8, count=w * h).reshape(h, w)


def load_scan(scan_dir: Path) -> Scan:
    meta = json.loads((scan_dir / "meta.json").read_text())
    w, h = meta["width"], meta["height"]
    views = []
    for v in meta["views"]:
        k = v["index"]
        jpg = scan_dir / f"v{k}_lit.jpg"
        views.append(View(
            index=k,
            lit=_read_y(scan_dir / f"v{k}_lit.y", w, h),
            unlit=_read_y(scan_dir / f"v{k}_unlit.y", w, h),
            lit_bgr=cv2.imread(str(jpg)) if jpg.exists() else None,
            meta=v,
            lit2=_read_y(scan_dir / f"v{k}_lit2.y", w, h) if (scan_dir / f"v{k}_lit2.y").exists() else None,
        ))
    return Scan(id=scan_dir.name, path=scan_dir, meta=meta, views=views)


def all_scans() -> list[Scan]:
    if not SCANS.exists():
        return []
    return [load_scan(d) for d in sorted(SCANS.iterdir()) if (d / "meta.json").exists()]


def load_labels() -> dict:
    """{scan_id: {"host": "clock", "lenses": [[x, y], ...]}} with points in view-0 pixels.
    Labels tapped in the app (scans/<id>/label.json) are merged; data/labels.json wins on conflict."""
    labels = {}
    if SCANS.exists():
        for d in SCANS.iterdir():
            f = d / "label.json"
            if f.exists():
                labels[d.name] = json.loads(f.read_text())
    if LABELS.exists():
        labels.update(json.loads(LABELS.read_text()))
    return labels


def save_labels(labels: dict) -> None:
    LABELS.write_text(json.dumps(labels, indent=2))
