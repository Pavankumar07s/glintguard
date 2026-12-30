"""How well the rule of lens_memory.py does on labelled close-ups, for any encoder it can load (.tflite or a PyTorch checkpoint).

  python3 -I tools/lens_eval.py --encoder FILE --truth truth.json --cache FOLDER [vectors] [tables] [growth] [fresh] [rooms] [memory]
      no word = all but memory. vectors: only make the encoder rows that are missing (kept per scan in FOLDER; private, laptop only)
      memory: writes FOLDER/<encoder>/lens_memory.json and refs.npz for add_examples.py; --days 17,18 = only examples of those days. For tests at
      home only: every lens has the kind "old", and the zero point comes from all close-ups. A memory to keep starts with add_examples.py --start

truth.json: {"closeups": [{"dir", "day", "focal", "taps": [[x, y]] in view 0  OR  "views": [[x, y] or null, one for each view]}],
             "fresh": [the same], "rooms": [{"dir", "view", "at": [x, y]}], "rooms_memory": [days]}
A lens is the best placed glint within 40 px of a tap (25 px in every view if all views are given). Glints nearer than 60 px to it are left out.
These are a few lenses of a few cameras in one home: the numbers compare rules and encoders. They are not a detection rate.
"""
import argparse
import json
import math
import sys
import time
from pathlib import Path

sys.path.insert(0, __file__.rsplit("/", 1)[0])
import numpy as np  # noqa: E402

import lens_memory as lm  # noqa: E402

HOWS = ("V", "NG", "OG")  # whole crop, glint painted out, only the glint
REPS = 8


# ---- encoder rows, kept per scan

def hidden(c: np.ndarray, how: str) -> np.ndarray:
    if how == "V":
        return c
    half = c.shape[0] // 2
    r = np.hypot(*np.mgrid[-half:half, -half:half])
    return np.where(r[..., None] < 12, c if how == "OG" else np.median(c[(r >= 12) & (r < 18)], 0), 0 if how == "OG" else c)


def rows_of(truth: dict, encoder: lm.Encoder) -> dict:
    from pipeline import analyze
    from scanio import load_scan
    scan = load_scan(Path(truth["dir"]))
    focal, res, shifted = lm.focal_of(scan.meta, truth.get("focal")), analyze(scan.views), lm.Shifted(scan.views)
    z = res.scale
    if "taps" in truth:
        lens = {lm.track_at(res, *p)[0] for p in truth["taps"]} - {None}

        def near(t):
            return any(math.dist((t.x0 / z, t.y0 / z), p) <= 60 for p in truth["taps"])
    else:
        def off(t):
            return min((math.dist((b.x / z, b.y / z), truth["views"][b.view]) for b in t.blobs if truth["views"][b.view]), default=1e9)

        lens = {next((i for i, t in enumerate(res.tracks) if off(t) < 25), None)} - {None}

        def near(t):
            return off(t) <= 60
    crops, meta = [], []
    for i, t in enumerate(res.tracks):
        if i in lens or not near(t):
            for view, size, c in lm.crops_of(t, z, shifted, focal):
                crops.append(c)
                meta.append((i, i in lens, t.band == "look_closer", view, size))
    place, is_lens, flagged, view, size = map(np.array, zip(*meta))
    out = {how: encoder([hidden(c, how) for c in crops]) for how in HOWS}
    return {**out, "place": place, "lens": is_lens, "flagged": flagged, "view": view, "size": size}


def load(truths: list[dict], encoder: lm.Encoder, cache: Path, budget: float) -> tuple[dict, dict] | None:
    """-> ({how: References}, {scan: day}). None = the time budget ended first; call again."""
    t0, parts, folder = time.time(), [], cache / encoder.sha256[:8]
    folder.mkdir(parents=True, exist_ok=True)
    for t in truths:
        sid = Path(t["dir"]).name
        f = folder / f"{sid}.npz"
        if not f.exists():
            if time.time() - t0 > budget:
                print("time budget used up: run it again to go on")
                return None
            r = rows_of(t, encoder)
            np.savez(f, **{k: v.astype(np.float16) if k in HOWS else v for k, v in r.items()})  # half the size
            print(f"{sid}: {r['place'].max() + 1} glints, lens at place {sorted({int(i) + 1 for i in r['place'][r['lens']]})}, "
                  f"marked by the rules {sorted({int(i) + 1 for i in r['place'][r['flagged']]})}, {len(r['V'])} rows, {time.time() - t0:.0f} s", flush=True)
        d = np.load(f)
        parts.append((sid, {k: d[k].astype(np.float32) if k in HOWS else d[k] for k in d.files}))
    one = {k: np.concatenate([p[k] for _, p in parts]) for k in ("place", "lens", "flagged", "view", "size", *HOWS)}
    scan = np.concatenate([[s] * len(p["place"]) for s, p in parts])
    refs = {h: lm.References(one[h], scan, one["place"], one["lens"], one["flagged"], one["view"], one["size"], encoder.sha256) for h in HOWS}
    return refs, {Path(t["dir"]).name: t["day"] for t in truths}


# ---- a test bench: every glint of every close-up is a thing, and any part of them can be the memory

class Bench:
    def __init__(self, refs: lm.References, day: dict, mean=None):
        self.refs, self.mean = refs, refs.V.mean(0) if mean is None else mean
        self.U = lm.unit(refs.V, self.mean)
        self.bank = lm.Bank(self.U, [f"{s}/{i:04d}" for s, i in zip(refs.scan, refs.place)], refs.scan, refs.lens)
        self.first = refs.place < lm.FIRST
        self.likes = self.bank.likes(self.U)
        self.scans = list(dict.fromkeys(refs.scan.tolist()))
        self.day = np.array([day[s] for s in self.bank.scan])
        self.rows = {s: np.flatnonzero((refs.scan == s) & self.first) for s in self.scans}
        self.of = day

    def out(self, scan: str, how: str) -> np.ndarray:
        """The places that may be used when `scan` is judged."""
        return self.bank.scan != scan if how == "scan" else self.day != self.of[scan]

    def spots(self, scan: str, keep: np.ndarray, rule) -> dict:
        r = self.rows[scan]
        return lm.spots_from(self.refs, r, *rule(self.likes[r], self.bank, keep))

    def limit(self, full: np.ndarray, keep: np.ndarray, rule) -> float | None:
        """M from the close-ups that have a place in `full`, each without its own places; only `keep` is stored."""
        spots = {}
        for s in dict.fromkeys(self.bank.scan[full].tolist()):
            use = keep & (self.bank.scan != s)
            if (use & self.bank.lens).any() and (use & ~self.bank.lens).any():
                spots[s] = self.spots(s, use, rule)
        return lm.limit_of(lm.worst_of(spots))


def nearest_only(likes, bank, keep):
    """The rule of version 1: nearest lens minus nearest decoy, for comparison."""
    b = lm.compare(likes, bank, keep)[1]
    return b, np.zeros_like(b)


def auc(spots: dict) -> float:
    a, b = ([p for p, _, lens, _ in spots.values() if lens == w] for w in (True, False))
    return float(np.mean([[(x > y) + .5 * (x == y) for y in b] for x in a])) if a and b else float("nan")


def some(rng, keep, lens, lenses, decoys):
    """At most so many lens and decoy places of `keep`."""
    a, b = rng.permutation(np.flatnonzero(keep & lens))[:lenses], rng.permutation(np.flatnonzero(keep & ~lens))[:decoys]
    m = np.zeros(len(keep), bool)
    m[np.r_[a, b]] = True
    return m


ALL = 10 ** 6


def trial(b: Bench, how: str, rule=lm.compare, lenses=ALL, decoys=ALL, veto=lm.VETO, rep=0, kept_from=None) -> dict:
    hit = n = false = 0
    au, Ms = [], []
    for i, s in enumerate(b.scans):
        full = b.out(s, how)
        seed = (rep, i)
        keep = some(np.random.default_rng(seed), full, b.bank.lens, lenses, decoys)
        at = keep if kept_from is None else some(np.random.default_rng(seed), full, b.bank.lens, lenses, kept_from)
        M, spots = b.limit(full, at, rule), b.spots(s, keep, rule)
        ok = {j: lm.is_known(p, q, M, veto) for j, (p, q, _, _) in spots.items()}
        n += sum(x[2] for x in spots.values())
        hit += sum(ok[j] for j, x in spots.items() if x[2])
        false += any(ok[j] for j, x in spots.items() if not x[2] and not x[3])
        au.append(auc(spots))
        Ms.append(M)
    return {"hit": hit, "n": n, "false": false, "auc": np.nanmean(au), "M": np.mean([m for m in Ms if m is not None])}


def mean_of(rows: list[dict]) -> dict:
    return {**{k: float(np.mean([r[k] for r in rows])) for k in rows[0]}, "worst": min(r["hit"] for r in rows), "most": max(r["false"] for r in rows), "n": rows[0]["n"]}


NO_VETO = 1e9
STEPS = (12, 30, 100, 300, ALL)


def refit(b: Bench, how: str, strength: float) -> tuple:
    """The rival: only a last linear layer is fitted on the stored vectors (both classes weigh the same). Same folds, same way to the limit."""
    U, y, scan, cache = b.U, b.refs.lens, b.refs.scan, {}
    day = np.array([b.of[s] for s in scan])

    def fit(rows):
        key = rows.tobytes()
        if key not in cache:
            A, t = U[rows], y[rows]
            w = np.where(t, .5 / t.sum(), .5 / (~t).sum())[:, None]
            cache[key] = np.linalg.solve((A * w).T @ A + strength * np.eye(A.shape[1]), (A * w).T @ np.where(t, 1., -1.))
        return cache[key]

    def spots(w, s):
        r = b.rows[s]
        v = U[r] @ w
        return lm.spots_from(b.refs, r, v, np.zeros_like(v))
    hit = n = false = 0
    au = []
    for s in b.scans:
        ok = scan != s if how == "scan" else day != b.of[s]
        M = lm.limit_of(lm.worst_of({c: spots(fit(ok & (scan != c)), c) for c in dict.fromkeys(scan[ok].tolist())}))
        q = spots(fit(ok), s)
        n += sum(x[2] for x in q.values())
        hit += sum(lm.is_known(x[0], x[1], M) for x in q.values() if x[2])
        false += any(lm.is_known(x[0], x[1], M) for x in q.values() if not x[2] and not x[3])
        au.append(auc(q))
    return hit, n, false, np.nanmean(au)


def tables(refs: dict, day: dict) -> None:
    b = Bench(refs["V"], day)
    n = len(b.scans)
    print(f"\n{len(b.bank.lens)} things, {b.bank.lens.sum()} lens spots, {n} close-ups; "
          f"lens spots not in the first {lm.FIRST}: {int(b.bank.lens.sum()) - trial(b, 'scan')['n']}; "
          f"lens spots the rules mark already: {sum(1 for s in b.scans for x in b.spots(s, b.out(s, 'scan'), lm.compare).values() if x[2] and x[3])}")
    print("\nTABLE 1. Lens spots above the limit, and close-ups with a false extra mark, by decoy things in the memory (no veto, mean of 8 draws).\n"
          "         Compare the two rules only in rows that treat the limit the same way")
    for how in ("day", "scan"):
        print(f"  the other {how} held out{'':20s}" + "".join(f"{'all' if d == ALL else d:>8}" for d in STEPS))
        for name, rule, fixed in (("nearest - nearest, limit kept", nearest_only, 12), ("nearest - nearest, limit set again", nearest_only, None),
                                  ("nearest - 90%, limit kept", lm.compare, 12), ("nearest - 90%, limit set again", lm.compare, None)):
            row = []
            for d in STEPS:
                row.append(mean_of([trial(b, how, rule, decoys=d, veto=NO_VETO, rep=r, kept_from=fixed) for r in range(REPS if d != ALL or fixed else 1)]))
            print(f"    {name:38s}" + "".join(f"{r['hit']:8.1f}" for r in row) + f"  of {row[0]['n']}\n{'      false':42s}" + "".join(f"{r['false']:8.1f}" for r in row) + f"  of {n}", flush=True)
    print(f"\nTABLE 2. The rule, whole memory unless said (false = close-ups of {n} that get a false extra mark)")

    def line(name, x, **k):
        for how in ("scan", "day"):
            r = mean_of([trial(x, how, rep=i, **k) for i in range(12 if "decoys" in k else 1)])
            print(f"    {name:36s} other {how:4s}: lenses {r['hit']:.1f} of {r['n']} (worst {r['worst']}), false {r['false']:.1f} (worst {r['most']}), "
                  f"AUC {r['auc']:.3f}, M {r['M']:.3f}", flush=True)
    line("without the veto", b, veto=NO_VETO)
    line("with the veto (0.2)", b)
    line("with the veto, 30 decoy things", b, decoys=30)
    line("glint painted out, no veto", Bench(refs["NG"], day), veto=NO_VETO)
    line("only the glint, no veto", Bench(refs["OG"], day), veto=NO_VETO)
    line("4 lens spots + 30 decoys, no veto", b, veto=NO_VETO, lenses=4, decoys=30)
    for strength in (.001, .01, .1, 1.):
        for how in ("scan", "day"):
            h, m, f, a = refit(b, how, strength)
            print(f"    {f'refit a last layer, strength {strength}':36s} other {how:4s}: lenses {h} of {m}, false {f}, AUC {a:.3f}", flush=True)


def growth(refs: dict, day: dict) -> None:
    """One memory that grows. After every step M is set again and every stored lens is scored without its own scan (or day)."""
    b = Bench(refs["V"], day)
    lens, decoy = np.flatnonzero(b.bank.lens), np.flatnonzero(~b.bank.lens)

    def passing(keep, how, fixed=None):
        ok = set()
        for j in np.flatnonzero(keep & b.bank.lens):
            s = b.bank.scan[j]
            use = keep & b.out(s, how)
            if (use & b.bank.lens).any() and (use & ~b.bank.lens).any():
                M = fixed if fixed is not None else b.limit(b.out(s, how), use, lm.compare)
                rows = b.rows[s][b.refs.place[b.rows[s]] == int(b.bank.thing[j][-4:])]
                x = lm.spots_from(b.refs, rows, *lm.compare(b.likes[rows], b.bank, use))
                if x and lm.is_known(*next(iter(x.values()))[:2], M):
                    ok.add(int(j))
        return ok

    def grow(steps, make, how):
        """-> passing at each step, and how often a stored lens passed at a step and failed at the next."""
        counts, lost, back = np.zeros(len(steps)), 0, 0
        for r in range(REPS):
            old = set()
            for i, k in enumerate(steps):
                now = passing(make(np.random.default_rng(r), k), how)
                counts[i] += len(now) / REPS
                lost += len(old - now)
                back += len(now - old) if i else 0
                old = now
            ends.append(len(old))
        return counts, lost, back

    def of_decoys(rng, k):
        m = b.bank.lens.copy()
        m[rng.permutation(decoy)[:k]] = True
        return m

    def of_lenses(rng, k):
        m = ~b.bank.lens
        m[rng.permutation(lens)[:k]] = True
        return m
    print(f"\nTABLE 3. Growth: one memory that grows, {REPS} orders. A stored lens passes = known with its own scan or day held out, veto included")
    for name, steps, make in (("decoy things, all lenses stored", (12, 25, 50, 100, 200, 400, 800, len(decoy)), of_decoys),
                              ("lens spots, all decoys stored", tuple(range(1, len(lens) + 1)), of_lenses)):
        for how in ("scan", "day"):
            ends: list[int] = []
            counts, lost, back = grow(steps, make, how)
            print(f"  {name}, other {how} held out\n    stored  " + "".join(f"{k:>6}" for k in steps) + "\n    passing " + "".join(f"{c:6.1f}" for c in counts)
                  + f"\n    passed at one step and failed at the next: {lost} times in {REPS} orders; the other way round: {back}; at the end {min(ends)} to {max(ends)}", flush=True)


def memory_of(refs: lm.References, day: dict, encoder: lm.Encoder, days=None) -> lm.Memory:
    """Every glint of these close-ups as an example. The zero point is the mean of ALL close-ups in refs, also of days that are not stored."""
    use = np.array([days is None or day[s] in days for s in refs.scan])
    m = lm.Memory({**encoder.about(), "side": encoder.side, "dims": refs.V.shape[1]}, refs.V.mean(0))
    for i in np.flatnonzero(use):
        s = str(refs.scan[i])
        m.add(refs.V[i], int(refs.view[i]), int(refs.size[i]), is_="lens" if refs.lens[i] else "decoy", kind="old" if refs.lens[i] else "thing",
              thing=f"{s}/{refs.place[i]:04d}", scan=s, metres=None)
    return m


def fresh(refs: dict, day: dict, new: dict, encoder: lm.Encoder) -> None:
    """Close-ups the memory has never seen: what do the rules say, and what the memory?"""
    print("\nTABLE 4. Fresh close-ups (nothing of them stored, M from the old ones)")
    r, old = new["V"], refs["V"]
    for name, days in (("all old close-ups stored, the same camera among them", None), ("only the close-ups of other days", sorted(set(day.values()) - {"29"}))):
        m = memory_of(old, day, encoder, days)
        ok = np.array([days is None or day[s] in days for s in old.scan])
        part = lm.References(*(getattr(old, k)[ok] for k in ("V", "scan", "place", "lens", "flagged", "view", "size")), old.sha256)
        state = lm.set_limit(m, part.first())
        print(f"  memory: {name}: {len(set(e['thing'] for e in m.examples))} things, M {state['M']:.3f}")
        for s in dict.fromkeys(r.scan.tolist()):
            said = []
            for i in sorted(set(r.place[(r.scan == s)].tolist())):
                k = (r.scan == s) & (r.place == i)
                if i < lm.FIRST or r.lens[k][0]:
                    said.append((i, bool(r.lens[k][0]), bool(r.flagged[k][0]), lm.answer(m, r.V[k], r.view[k], encoder.sha256)))
            print(f"    {s}: rules mark place {[i + 1 for i, _, f, _ in said if f]}; lens at place {[i + 1 for i, y, _, _ in said if y]}")
            for i, y, f, a in said:
                if y or a["known"]:
                    print(f"      place {i + 1:2d} {'LENS    ' if y else 'not lens'} rules: {'look closer' if f else 'nothing    '}  memory: {'like a known lens' if a['known'] else 'not known'}  "
                          f"p {a['p']:.3f} q {a['q']:.3f}  nearest {a['nearest']} {a['why']}")
            best = max((a["p"] for _, y, f, a in said if not y and not f), default=float("nan"))
            print(f"      best p of the unmarked others in the first {lm.FIRST}: {best:.3f}; false extra mark: {any(a['known'] for _, y, f, a in said if not y and not f)}", flush=True)


def rooms(refs: dict, day: dict, truth: dict, encoder: lm.Encoder) -> None:
    from pipeline import ROOM, see
    from room_replay import Kept
    days = truth["rooms_memory"]
    old = refs["V"]
    b = Bench(old, day)
    keep = np.isin(b.day, days)
    M = b.limit(keep, keep, lm.compare)
    print(f"\nTABLE 5. The lens from across the room, one view each; memory: close-ups of {', '.join(days)} Dec, M {M:.3f}, no veto. The 40 strongest other glints beside it")
    z = ROOM["work_scale"]
    for t in truth["rooms"]:
        folder = Path(t["dir"])
        meta = json.loads((folder / "meta.json").read_text())
        w = next(v for v in meta["views"] if v["k"] == t["view"])
        v = Kept(folder, t["view"], w["w"], w["h"])
        views, half = [v], lm.halves(lm.focal_of(meta))
        off = lm.Shifted(views).off(0)
        others = sorted((q for q in see(0, v, ROOM).blobs if math.dist((q.x / z, q.y / z), t["at"]) > 60), key=lambda q: -q.peak)[:40]
        lit = v.lit
        crops = [lm.cut(lit, off, x, y, h) for x, y in [t["at"]] + [(q.x / z, q.y / z) for q in others] for h in half]
        a, _ = lm.compare(b.bank.likes(lm.unit(encoder(crops), b.mean)), b.bank, keep)
        a = a.reshape(-1, 2)
        p = a.max(1)
        print(f"  {folder.name[-6:]} view {t['view']:2d}: 64 px {a[0, 0]:.2f}, 32 px {a[0, 1]:.2f}; place {1 + int((p[1:] > p[0]).sum())} of {len(p)}; "
              f"above M: {'yes' if p[0] > M else 'NO'}; others above M: {int((p[1:] > M).sum())}", flush=True)


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("what", nargs="*")
    ap.add_argument("--encoder", type=Path, required=True)
    ap.add_argument("--truth", type=Path, required=True)
    ap.add_argument("--cache", type=Path, required=True)
    ap.add_argument("--days")
    ap.add_argument("--budget", type=float, default=1e9, help="stop making rows after so many seconds; run again to go on")
    o = ap.parse_args()
    what = o.what or ["tables", "growth", "fresh", "rooms"]
    if set(what) - {"vectors", "tables", "growth", "fresh", "rooms", "memory"}:
        ap.error("vectors, tables, growth, fresh, rooms or memory")
    truth, encoder = json.loads(o.truth.read_text()), lm.Encoder(o.encoder)
    print(f"encoder {o.encoder.name} sha256 {encoder.sha256[:16]}")
    t0 = time.time()
    got = load(truth["closeups"], encoder, o.cache, o.budget)
    new = got and load(truth["fresh"], encoder, o.cache, o.budget - (time.time() - t0))
    if not new:
        return 3
    (refs, day), (new_refs, _) = got, new
    if "tables" in what:
        tables(refs, day)
    if "growth" in what:
        growth(refs, day)
    if "fresh" in what:
        fresh(refs, day, new_refs, encoder)
    if "rooms" in what:
        rooms(refs, day, truth, encoder)
    if "memory" in what:
        if encoder.side is None:
            encoder([np.zeros((64, 64, 3), np.uint8)])
        folder = o.cache / encoder.sha256[:8]
        m = memory_of(refs["V"], day, encoder, o.days.split(",") if o.days else None)
        refs["V"].first().write(folder / "refs.npz")
        s = lm.set_limit(m, refs["V"].first())
        print(f"{folder / 'lens_memory.json'}: {m.write(folder / 'lens_memory.json'):,} bytes, {len(m.examples)} examples, M {s['M']:.3f}, "
              f"stored lens spots passing {len(s['passing'])} of {len(s['stored'])}, false {s['false']} of {s['scans']}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
