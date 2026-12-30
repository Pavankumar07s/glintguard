"""The lens memory: stored examples, and the ONE rule that compares a glint with them. Nothing else decides.

A frozen picture encoder turns a small crop around a glint into a row of numbers. The memory is a JSON file with one line per stored
example. Learning a new thing = new lines and one limit (M) set again; the encoder never changes (tools/add_examples.py does it).

  crop      64 px at a focal length of 904.84 px, and half of that; torch on, torch off (shifted onto torch on), on minus off
  compare   u = (v - mean) / length. For a view and size: L = best product with a lens example, O90 = the 90% value over the decoy THINGS,
            O1 = the best decoy thing. a = L - O90, b = L - O1. Larger of the two sizes, then the second best view: p from a, q from b
  answer    like a known lens: p > M and q > -V. Everything else, and every error, is "not known"

LiteRT or torch is imported only when a crop is encoded, so CI tests the rule without them.
"""
from __future__ import annotations

import base64
import hashlib
import json
import math
import os
import sys
from dataclasses import dataclass, field
from pathlib import Path

sys.path.insert(0, __file__.rsplit("/", 1)[0])
import cv2  # noqa: E402
import numpy as np  # noqa: E402

FOCAL = 904.84      # px, the phone the sizes were chosen on
SIZES = (64, 32)    # px at that focal length
VIEWS = 3           # the strongest views of a glint that are looked at, and stored
FIRST = 12          # places of the detector's sorted list that count
VETO = 0.2          # V: a decoy this much nearer than the nearest lens takes the answer back. A stored decoy that looks like a lens can still pass
SHARE = 0.9         # the "usual" decoy: 90% of the decoy things are less alike than this
FALSE_SHARE = 0.25  # M is the smallest limit with a false mark in at most this share of the reference close-ups
NEAR = 40.0         # px: a tap means the best placed glint within this distance
SAME = 0.995        # two stored crops this alike are the same spot of the same picture (different glints: at most 0.990 on our scans)
NONE = -9.0         # "no value": below every real one


# ---- the crop

def focal_of(meta: dict, given: float | None = None) -> float:
    """Focal length in px of a stored close-up, zoom included (the app writes it so). `given` is for scans from before it was written."""
    f = meta.get("focalPx", given)
    if f is None:
        raise ValueError("this scan has no focalPx: give its focal length by hand (--focal, 904.84 for the A52s)")
    if not (math.isfinite(f) and f > 0):
        raise ValueError(f"focalPx is {f}")
    return float(f)


def halves(focal: float) -> tuple[int, int]:
    """Half the side of the two crops, in px of this phone."""
    return tuple(max(2, math.floor(s / 2 * focal / FOCAL + 0.5)) for s in SIZES)


def cut(on: np.ndarray, off: np.ndarray, x: float, y: float, half: int) -> np.ndarray:
    """2*half px square around floor(x + 0.5), edges repeated -> uint8, channels on, off, on minus off."""
    x, y = math.floor(x + 0.5), math.floor(y + 0.5)
    a, b = (cv2.copyMakeBorder(p, half, half, half, half, cv2.BORDER_REPLICATE)[y:y + 2 * half, x:x + 2 * half] for p in (on, off))
    return np.dstack([a, b, cv2.subtract(a, b)])


class Shifted:
    """The torch-off picture of each view, shifted onto torch on, made when it is first needed."""

    def __init__(self, views):
        self.views, self._off = views, {}

    def off(self, k: int) -> np.ndarray:
        if k not in self._off:
            from pipeline import align_pair
            self._off[k] = align_pair(self.views[k].lit, self.views[k].unlit)[0]  # gives the picture back unshifted when it can't tell
        return self._off[k]


def crops_of(track, scale: float, shifted: Shifted, focal: float) -> list[tuple[int, int, np.ndarray]]:
    """(view, nominal size, crop) of the strongest views of one glint of pipeline.analyze()."""
    out = []
    for b in sorted(track.blobs, key=lambda b: -b.peak)[:VIEWS]:
        for size, half in zip(SIZES, halves(focal)):
            out.append((b.view, size, cut(shifted.views[b.view].lit, shifted.off(b.view), b.x / scale, b.y / scale, half)))
    return out


def track_at(res, x: float, y: float):
    """The best placed glint within NEAR px of a tap in view 0 -> (place from 0, track), or (None, None).
    Not the nearest one: near a lens there are often dropped shines that lie closer to the tap."""
    return next(((i, t) for i, t in enumerate(res.tracks) if math.dist((t.x0 / res.scale, t.y0 / res.scale), (x, y)) < NEAR), (None, None))


# ---- the encoder

def sha256(file) -> str:
    return hashlib.sha256(Path(file).read_bytes()).hexdigest()


def _as_torchvision(state: dict) -> dict:
    """timm's names for mobilenetv3_small_100 -> torchvision's for the same network. Heads are left out."""
    out, first = {}, [0, 1, 3, 6, 8, 11]  # blocks before each of timm's stages
    for name, v in state.items():
        p = name.split(".")
        if p[0] in ("conv_stem", "bn1"):
            out[f"features.0.{int(p[0] == 'bn1')}.{p[-1]}"] = v
        elif p[0] == "blocks" and p[1] == "5":
            out[f"features.12.{int(p[3] == 'bn1')}.{p[-1]}"] = v
        elif p[0] == "blocks":
            n = first[int(p[1])] + int(p[2])  # block 0 doesn't widen, blocks 1 and 2 have no squeeze part
            se = n not in (1, 2)
            order = (["conv_dw", "bn1", "se", "conv_pw", "bn2"] if n == 0 else
                     ["conv_pw", "bn1", "conv_dw", "bn2"] + ["se"] * se + ["conv_pwl", "bn3"])
            parts, at = {}, 0
            for o in order:
                if o == "se":
                    parts[o] = f"{at}"
                    at += 1
                elif o.startswith("conv"):
                    parts[o] = f"{at}.0"
                else:
                    parts[o] = f"{at}.1"
                    at += 1
            deep = {"conv_reduce": ".fc1", "conv_expand": ".fc2"}.get(p[4], "") if p[3] == "se" else ""
            out[f"features.{n + 1}.block.{parts[p[3]]}{deep}.{p[-1]}"] = v
    return out


class Encoder:
    """Crops -> vectors. A .tflite file (224 px, 0..1), or a PyTorch checkpoint: timm's mobilenetv3_small_100 (128 px, 0..1, the 576 pooled
    numbers before the head), or torchvision's mobilenet_v3_small (224 px, ImageNet mean and spread, 576 numbers)."""

    def __init__(self, file):
        self.file, self.sha256 = Path(file), sha256(file)
        self.side = self.dims = self._run = None

    def _load(self) -> None:
        if self.file.suffix == ".tflite":
            from ai_edge_litert.interpreter import Interpreter
            it = Interpreter(str(self.file), num_threads=2)
            it.allocate_tensors()
            i, o = it.get_input_details()[0], it.get_output_details()[0]["index"]

            def one(c):
                it.set_tensor(i["index"], c[None])
                it.invoke()
                return it.get_tensor(o)[0].copy()
            self.side, self._run = int(i["shape"][1]), lambda x: np.stack([one(c) for c in x])
            return
        import torch
        import torchvision
        from functools import partial
        torch.set_num_threads(2)
        state = torch.load(self.file, map_location="cpu", weights_only=True)
        for key in ("ema", "model", "state_dict"):  # averaged weights first
            state = state[key] if isinstance(state.get(key), dict) else state
        for start in ("module.", "_orig_mod.", "encoder.", "body.", "net."):
            state = {k.removeprefix(start): v for k, v in state.items()}
        ours = "conv_stem.weight" in state
        net = torchvision.models.mobilenet_v3_small(weights=None, norm_layer=partial(torch.nn.BatchNorm2d, eps=1e-5 if ours else 1e-3)).eval()
        state = _as_torchvision(state) if ours else {k: v for k, v in state.items() if k.startswith("features.")}
        wrong = net.load_state_dict(state, strict=False)
        if wrong.unexpected_keys or any(k.startswith("features.") for k in wrong.missing_keys):
            raise ValueError(f"{self.file.name} is not a mobilenetv3_small_100: {wrong}")
        mean, std = (np.zeros(3), np.ones(3)) if ours else (np.array([.485, .456, .406]), np.array([.229, .224, .225]))

        def run(x):
            with torch.no_grad():
                t = torch.from_numpy(((x - mean) / std).astype(np.float32).transpose(0, 3, 1, 2))
                return net.features(t).mean((2, 3)).numpy()
        self.side, self._run = 128 if ours else 224, run

    def __call__(self, crops: list[np.ndarray]) -> np.ndarray:
        if self._run is None:
            self._load()
        out = []
        for i in range(0, len(crops), 32):
            x = [cv2.resize(c.astype(np.float32), (self.side, self.side), interpolation=cv2.INTER_LINEAR) / 255 for c in crops[i:i + 32]]
            out.append(self._run(np.stack(x).astype(np.float32)))
        out = np.concatenate(out)
        self.dims = out.shape[1]
        return out

    def about(self) -> dict:
        return {"file": self.file.name, "sha256": self.sha256, "side": self.side, "dims": self.dims}


# ---- the memory

def unit(v: np.ndarray, mean: np.ndarray) -> np.ndarray:
    u = v - mean
    return u / np.maximum(np.linalg.norm(u, axis=-1, keepdims=True), 1e-9)


def pack(u: np.ndarray) -> tuple[float, str]:
    """A vector as int8 -> (scale, base64)."""
    scale = max(float(np.abs(u).max()), 1e-9) / 127
    return scale, base64.b64encode(np.rint(u / scale).astype(np.int8).tobytes()).decode()


def unpack(e: dict) -> np.ndarray:
    return np.frombuffer(base64.b64decode(e["v"]), np.int8).astype(np.float32) * np.float32(e["scale"])


@dataclass
class Memory:
    encoder: dict
    mean: np.ndarray
    limits: dict = field(default_factory=lambda: {"M": None, "V": VETO, "scans": 0, "lens_things": 0})
    examples: list[dict] = field(default_factory=list)

    @staticmethod
    def read(file) -> "Memory":
        d = json.loads(Path(file).read_text())
        if d.get("format") != 2:
            raise ValueError("not a lens memory of format 2")
        return Memory(d["encoder"], np.frombuffer(base64.b64decode(d["mean"]), "<f4"), d["limits"], d["examples"])

    def text(self) -> str:
        head = {"format": 2, "encoder": self.encoder, "mean": base64.b64encode(self.mean.astype("<f4").tobytes()).decode(), "limits": self.limits}
        lines = ",\n".join(" " + json.dumps(e) for e in self.examples)
        return json.dumps(head)[:-1] + ',\n"examples": [\n' + lines + "\n]}\n"

    def write(self, file) -> int:
        """-> bytes. Under another name first: a half written file never stands there."""
        file = Path(file)
        file.parent.mkdir(parents=True, exist_ok=True)
        new = file.with_name(file.name + ".new")
        new.write_text(self.text())
        os.replace(new, file)
        return file.stat().st_size

    def add(self, v: np.ndarray, view: int, size: int, *, is_: str, kind: str, thing: str, scan: str, phone=None, metres=None) -> dict:
        scale, text = pack(unit(v, self.mean))
        e = {"id": f"{thing}@{scan}-{view}-{size}", "is": is_, "kind": kind, "thing": thing, "scan": scan, "phone": phone, "metres": metres,
             "view": view, "size": size, "scale": scale, "v": text}
        self.examples.append(e)
        return e

    def bank(self) -> "Bank":
        if not self.examples:
            raise ValueError("the memory is empty")
        e = self.examples
        return Bank(np.stack([unpack(x) for x in e]), [x["thing"] for x in e], [x["scan"] for x in e], [x["is"] == "lens" for x in e])


class Bank:
    """The stored vectors, sorted by place. A place is one thing in one scan; a thing can have several."""

    def __init__(self, U, thing, scan, lens):
        thing, scan, lens = np.asarray(thing, str), np.asarray(scan, str), np.asarray(lens, bool)
        self.order = np.lexsort((scan, thing))
        t, s = thing[self.order], scan[self.order]
        self.start = np.flatnonzero(np.r_[True, (t[1:] != t[:-1]) | (s[1:] != s[:-1])])
        self.U, self.thing, self.scan, self.lens = np.asarray(U, np.float32)[self.order], t[self.start], s[self.start], lens[self.order][self.start]

    def likes(self, Q: np.ndarray) -> np.ndarray:
        """Unit vectors -> best product of each with each place."""
        return np.maximum.reduceat(np.asarray(Q, np.float32) @ self.U.T, self.start, axis=1)

    def others(self, scan: str) -> np.ndarray:
        """Places that are neither of this scan nor a thing that is also in it."""
        return ~np.isin(self.thing, self.thing[self.scan == scan]) & (self.scan != scan)


# ---- the rule

def compare(likes: np.ndarray, bank: Bank, keep: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """a and b of every row (one view, one size), from the places in `keep`."""
    lens, decoy = keep & bank.lens, np.flatnonzero(keep & ~bank.lens)
    best = likes[:, lens].max(1)
    others, thing = likes[:, decoy], bank.thing[decoy]  # places are sorted by thing
    start = np.flatnonzero(np.r_[True, thing[1:] != thing[:-1]])
    if len(start) < len(thing):  # each thing counts once
        others = np.maximum.reduceat(others, start, axis=1)
    return best - np.quantile(others, SHARE, axis=1), best - others.max(1)


def second_best(values: np.ndarray, view: np.ndarray) -> float:
    """The larger one of each view's sizes, then the second best view (the only one, if there is one)."""
    return float(np.sort([values[view == w].max() for w in np.unique(view)])[-2:].min())


def is_known(p: float, q: float, M: float | None, V: float = VETO) -> bool:
    return M is not None and p > M and q > -V


def limit_of(worst: list[float]) -> float | None:
    """M from the best unflagged non-lens of every reference close-up (NONE where there is nothing to mark)."""
    if not worst or max(worst) <= NONE:
        return None
    s = sorted(worst, reverse=True)
    M = s[int(FALSE_SHARE * len(s))]
    return M if M > NONE else min(w for w in s if w > NONE)


def answer(memory: Memory, V: np.ndarray, view, sha: str, bank: Bank | None = None) -> dict:
    """What the memory says about one glint. V = one encoder row for each view and size, sha = of the encoder that made them.
    bank = memory.bank(), if several are asked."""
    no = {"known": False, "p": None, "q": None, "nearest": None}
    try:
        if sha != memory.encoder["sha256"]:
            return {**no, "why": "another encoder"}
        V, view = np.asarray(V, np.float32), np.asarray(view)
        if not len(V) or len(V) != len(view) or not np.isfinite(V).all():
            return {**no, "why": "no numbers"}
        bank = bank or memory.bank()
        if memory.limits["M"] is None or bank.lens.all() or not bank.lens.any():
            return {**no, "why": "no limit, no lens or no decoy in the memory"}
        likes = bank.likes(unit(V, memory.mean))
        a, b = compare(likes, bank, np.ones(len(bank.lens), bool))
        p, q = second_best(a, view), second_best(b, view)
        near = int(np.where(bank.lens, likes.max(0), NONE).argmax())
        return {"known": is_known(p, q, memory.limits["M"], memory.limits["V"]), "p": p, "q": q, "nearest": str(bank.thing[near]), "why": ""}
    except Exception as e:  # noqa: BLE001 - every error is "not known"
        return {**no, "why": f"{type(e).__name__}: {e}"}


# ---- the reference close-ups: they set M, and they show what a change does

@dataclass
class References:
    """Encoder rows of the glints of old close-ups. Private: the file stays in data/ (not in git)."""
    V: np.ndarray        # row x dims, as the encoder gave them
    scan: np.ndarray
    place: np.ndarray    # in the detector's sorted list, from 0
    lens: np.ndarray
    flagged: np.ndarray  # marked by the rules already
    view: np.ndarray
    size: np.ndarray
    sha256: str

    @staticmethod
    def read(file) -> "References":
        d = np.load(file)
        return References(**{k: d[k] for k in ("V", "scan", "place", "lens", "flagged", "view", "size")}, sha256=str(d["sha256"]))

    def write(self, file) -> None:
        Path(file).parent.mkdir(parents=True, exist_ok=True)
        np.savez(file, **self.__dict__)

    def first(self) -> "References":
        """Only the places that can be marked."""
        m = self.place < FIRST
        return References(*(getattr(self, k)[m] for k in ("V", "scan", "place", "lens", "flagged", "view", "size")), self.sha256)


def spots_of(refs: References, bank: Bank, mean: np.ndarray, keep: np.ndarray | None = None) -> dict:
    """{scan: {place: (p, q, lens, flagged)}}: every reference close-up without its own things. No lens or decoy left: the scan is missing."""
    likes, out = bank.likes(unit(refs.V, mean)), {}
    for s in dict.fromkeys(refs.scan.tolist()):
        use = bank.others(s) & (True if keep is None else keep)
        rows = np.flatnonzero((refs.scan == s) & (refs.place < FIRST))
        if not len(rows) or not (use & bank.lens).any() or not (use & ~bank.lens).any():
            continue
        out[s] = spots_from(refs, rows, *compare(likes[rows], bank, use))
    return out


def spots_from(refs: References, rows: np.ndarray, a: np.ndarray, b: np.ndarray) -> dict:
    out = {}
    for i in dict.fromkeys(refs.place[rows].tolist()):
        m = refs.place[rows] == i
        r = rows[m]
        out[i] = (second_best(a[m], refs.view[r]), second_best(b[m], refs.view[r]), bool(refs.lens[r[0]]), bool(refs.flagged[r[0]]))
    return out


def worst_of(spots: dict) -> list[float]:
    """The best p of the unflagged non-lenses of each close-up: what a limit has to stand above."""
    return [max((p for p, _, lens, flagged in s.values() if not lens and not flagged), default=NONE) for s in spots.values()]


def false_marks(spots: dict, M: float | None) -> int:
    """Close-ups that would get a false extra mark."""
    return sum(any(is_known(p, q, M) for p, q, lens, flagged in s.values() if not lens and not flagged) for s in spots.values())


def left_out(memory: Memory, bank: Bank, kind: str | None = None) -> dict:
    """{(thing, scan): (p, q)} of every stored lens, scored without itself, without its scans, and (if asked) without a whole kind."""
    lens = [e for e in memory.examples if e["is"] == "lens" and (kind is None or e["kind"] == kind)]
    same_kind = {e["thing"] for e in lens} if kind is not None else set()
    return _scored(lens, bank, lambda thing, scan: ~np.isin(bank.thing, list(same_kind | {thing})) & ~np.isin(bank.scan, bank.scan[bank.thing == thing]))


def coming_back(memory: Memory, bank: Bank) -> dict:
    """{(thing, scan): (p, q)} of every decoy stored from several scans, scored without that scan: does storing it really stop it?"""
    thing, places = np.unique(bank.thing[~bank.lens], return_counts=True)
    several = set(thing[places > 1].tolist())
    return _scored([e for e in memory.examples if e["thing"] in several], bank, lambda thing, scan: bank.scan != scan)


def _scored(examples: list[dict], bank: Bank, places) -> dict:
    if not examples:
        return {}
    out, U, at = {}, np.stack([unpack(e) for e in examples]), [(e["thing"], e["scan"]) for e in examples]
    likes, view = bank.likes(U), np.array([e["view"] for e in examples])
    for thing, scan in dict.fromkeys(at):
        use = places(thing, scan)
        if not (use & bank.lens).any() or not (use & ~bank.lens).any():
            out[thing, scan] = (NONE, NONE)
            continue
        rows = np.array([k == (thing, scan) for k in at])
        a, b = compare(likes[rows], bank, use)
        out[thing, scan] = (second_best(a, view[rows]), second_best(b, view[rows]))
    return out


def same_spot(memory: Memory, new: list[dict]) -> str | None:
    """The other thing that is stored already from the very spot of a new example, or None."""
    for n in new:
        for e in memory.examples:
            if (e["scan"], e["view"], e["size"]) == (n["scan"], n["view"], n["size"]) and e["thing"] != n["thing"] and float(unpack(e) @ unpack(n)) > SAME:
                return e["thing"]
    return None


def set_limit(memory: Memory, refs: References) -> dict:
    """Sets M again from the reference close-ups, and says how things stand. Called after every change. No limit while a lens or a decoy is missing."""
    if refs.sha256 != memory.encoder["sha256"]:
        raise ValueError("the reference close-ups were made with another encoder")
    if not memory.examples:
        memory.limits = {"M": None, "V": VETO, "scans": 0, "lens_things": 0}
        return {"M": None, "scans": 0, "false": 0, "stored": {}, "passing": set(), "back": {}, "bank": None}
    bank = memory.bank()
    spots = spots_of(refs, bank, memory.mean)
    M = limit_of(worst_of(spots))
    memory.limits = {"M": M, "V": VETO, "scans": len(spots), "lens_things": len(set(bank.thing[bank.lens].tolist()))}
    stored = left_out(memory, bank)
    return {"M": M, "scans": len(spots), "false": false_marks(spots, M), "stored": stored,
            "passing": {k for k, (p, q) in stored.items() if is_known(p, q, M)}, "back": coming_back(memory, bank), "bank": bank}
