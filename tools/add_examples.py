"""Teach the lens memory a thing from a few pictures, forget one, or check it. No training: the encoder stays as it is.

  python3 -I tools/add_examples.py --encoder E --scan data/scans/scan_x --at 503,628 --is lens --kind webcam --thing webcam-1
      --at is the thing in the first picture, in full-size px. --scan and --at may be given several times: the same thing in several scans.
      --most 5 = at most 5 crops. --focal 904.84 for scans from before the app wrote focalPx. --metres 0.6 if you know the distance.
  python3 -I tools/add_examples.py --remove webcam-1 [--from scan_x]          (--from: only what came from that scan)
  python3 -I tools/add_examples.py --check [--without webcam]     (--without: how a kind does when nothing of that kind is stored)

  python3 -I tools/add_examples.py --start --encoder E --scan A --scan B      an empty memory. Its zero point is the mean of all glints of these close-ups

Every change sets the limit M again from the reference close-ups (--refs, made by tools/lens_eval.py), and is refused when fewer of the lenses
stored before still pass with their own examples left out. --anyway writes it all the same. --out writes to another file.

A wrong label: the reference close-ups do NOT show it. So a lens that the memory doesn't take for one, or a decoy that it does take for a lens, needs
--sure from someone who looked at the picture of the crops (data/lens/look.png, private). A new kind of lens needs it too. After adding a lens
the other glints of the same pictures are asked: if they turn into lenses, the label is probably wrong.
"""
import argparse
import sys
import time

T0 = time.perf_counter()
sys.path.insert(0, __file__.rsplit("/", 1)[0])
from pathlib import Path  # noqa: E402

import cv2  # noqa: E402
import numpy as np  # noqa: E402

import lens_memory as lm  # noqa: E402

DATA = Path(__file__).resolve().parent.parent / "data" / "lens"


def glints(scan_dir: Path, focal: float | None):
    """-> (scan, result of the detector, function: glint -> [(view, size, crop)])."""
    from pipeline import analyze
    from scanio import load_scan
    scan = load_scan(scan_dir)
    try:
        f = lm.focal_of(scan.meta, focal)
    except ValueError as e:
        raise SystemExit(f"{scan.id}: {e}") from None
    res, shifted = analyze(scan.views), lm.Shifted(scan.views)
    return scan, res, lambda t: lm.crops_of(t, res.scale, shifted, f)


def picked(scan_dir: Path, at: tuple[float, float], focal: float | None):
    """The glint at a tap -> (scan id, phone, what the rules said, its crops, [(place, crops)] of the others that can be marked, 60 px away or more)."""
    scan, res, crops = glints(scan_dir, focal)
    place, track = lm.track_at(res, *at)
    if track is None:
        raise SystemExit(f"{scan.id}: the detector has no glint within {lm.NEAR:.0f} px of {at}")
    said = f"place {place + 1}, {track.band}{', ' + track.dropped if track.dropped else ''}"
    others = [(i, crops(t)) for i, t in enumerate(res.tracks[:lm.FIRST]) if np.hypot(t.x0 - track.x0, t.y0 - track.y0) / res.scale > 60]
    return scan.id, scan.meta.get("device"), said, crops(track), others


def picture(crops: list[np.ndarray], file: Path) -> None:
    """What is about to be stored, for the person: one row for each picture, torch on and torch off."""
    file.parent.mkdir(parents=True, exist_ok=True)
    cv2.imwrite(str(file), np.vstack([np.hstack([cv2.resize(c[..., k], (256, 256), interpolation=cv2.INTER_NEAREST) for k in (0, 1)]) for c in crops]))


def doubtful(is_: str, known: dict) -> list:
    """The scans in which the memory, as it was, says the opposite of the label. known: {scan: does the memory take it for a lens?}"""
    return [s for s, k in known.items() if k != (is_ == "lens")]


def refusal(before: dict, after: dict) -> list:
    """Lenses that passed left out before the change, are still stored, and don't pass now; empty if no fewer pass."""
    both = before["stored"].keys() & after["stored"].keys()
    was, now = before["passing"] & both, after["passing"] & both
    return sorted(was - now) if len(now) < len(was) else []


def show(state: dict, title: str) -> None:
    M = state["M"]
    print(f"{title}: limit M {'not set' if M is None else f'{M:.3f}'} from {state['scans']} reference close-ups; false extra marks in {state['false']} of them; "
          f"stored lens spots (a thing in one scan) that pass with their own examples left out: {len(state['passing'])} of {len(state['stored'])}")
    for (thing, scan), (p, q) in state["back"].items():
        if lm.is_known(p, q, M):
            print(f"  the decoy {thing} in {scan} is still taken for a lens, although its other scans are stored: p {p:.3f}, q {q:.3f}")


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--memory", type=Path, default=DATA / "lens_memory.json")
    ap.add_argument("--out", type=Path)
    ap.add_argument("--refs", type=Path, default=DATA / "refs.npz")
    ap.add_argument("--encoder", type=Path, default=DATA / "lens_encoder.tflite")
    ap.add_argument("--scan", type=Path, action="append", default=[])
    ap.add_argument("--at", action="append", default=[])
    ap.add_argument("--is", dest="is_", choices=["lens", "decoy"])
    ap.add_argument("--kind")
    ap.add_argument("--thing")
    ap.add_argument("--focal", type=float)
    ap.add_argument("--metres", type=float)
    ap.add_argument("--most", type=int, default=10 ** 6)
    ap.add_argument("--remove", metavar="THING")
    ap.add_argument("--from", dest="from_", metavar="SCAN")
    ap.add_argument("--start", action="store_true")
    ap.add_argument("--sure", action="store_true")
    ap.add_argument("--look", type=Path, default=DATA / "look.png")
    ap.add_argument("--check", action="store_true")
    ap.add_argument("--without", metavar="KIND")
    ap.add_argument("--anyway", action="store_true")
    o = ap.parse_args(argv)
    if sum([bool(o.scan), bool(o.remove), o.check]) != 1:
        ap.error("give one of --scan, --remove, --check")
    if o.start and not o.scan:
        ap.error("--start needs --scan: the close-ups that give the zero point")
    if o.from_ and not o.remove:
        ap.error("--from goes with --remove")
    if o.scan and not o.start and not (o.is_ and o.kind and o.thing and len(o.at) == len(o.scan)):
        ap.error("--scan needs --is, --kind, --thing and one --at for each scan")

    if o.start:
        file = o.out or o.memory
        if file.exists():
            raise SystemExit(f"{file} is there already")
        encoder, crops = lm.Encoder(o.encoder), []
        for folder in o.scan:
            _, res, cut = glints(folder, o.focal)
            crops += [c for t in res.tracks for *_, c in cut(t)]
        mean = encoder(crops).mean(0)
        print(f"{file}: {lm.Memory(encoder.about(), mean).write(file):,} bytes, nothing stored yet; zero point from {len(crops)} crops of {len(o.scan)} close-ups")
        return 0

    memory, refs = lm.Memory.read(o.memory), lm.References.read(o.refs).first()
    size0, compute, t = o.memory.stat().st_size, 0.0, time.perf_counter()
    before = lm.set_limit(memory, refs)
    t_check = time.perf_counter() - t
    show(before, "now" if o.check else "before")

    if o.check:
        for (thing, scan), (p, q) in before["stored"].items():
            print(f"  {'passes' if (thing, scan) in before['passing'] else 'FAILS '}  {thing} in {scan}: p {p:.3f}, q {q:.3f}")
        if o.without:
            things = {e["thing"] for e in memory.examples if e["kind"] == o.without}
            if not things:
                raise SystemExit(f"nothing of the kind '{o.without}' is stored")
            bank = memory.bank()
            alone = lm.left_out(memory, bank, o.without)
            M = lm.limit_of(lm.worst_of(lm.spots_of(refs, bank, memory.mean, ~np.isin(bank.thing, list(things)))))
            ok = sum(lm.is_known(p, q, M) for p, q in alone.values())
            print(f"without the kind '{o.without}': {ok} of {len(alone)} of its lens spots pass; limit M {'not set' if M is None else f'{M:.3f}'}")
        print(f"{size0:,} bytes, {len(memory.examples)} examples; check {t_check:.2f} s, whole {time.perf_counter() - T0:.2f} s")
        return 0

    if o.remove:
        left = [e for e in memory.examples if e["thing"] != o.remove or (o.from_ and e["scan"] != o.from_)]
        where = f" from {o.from_}" if o.from_ else ""
        if len(left) == len(memory.examples):
            raise SystemExit(f"nothing called '{o.remove}'{where} is stored")
        print(f"removing {len(memory.examples) - len(left)} examples of {o.remove}{where}")
        memory.examples = left
    else:
        encoder = lm.Encoder(o.encoder)
        if encoder.sha256 != memory.encoder["sha256"]:
            raise SystemExit("this is not the encoder the memory was made with")
        if any(e["thing"] == o.thing and (e["is"], e["kind"]) != (o.is_, o.kind) for e in memory.examples):
            raise SystemExit(f"'{o.thing}' is stored already as something else")
        t, new, others = time.perf_counter(), [], []
        for folder, at in zip(o.scan, o.at):
            sid, phone, said, crops, around = picked(folder, tuple(float(v) for v in at.split(",")), o.focal)
            if sid in {n[0] for n in new}:
                raise SystemExit(f"{sid} is given twice")
            if any(e["thing"] == o.thing and e["scan"] == sid for e in memory.examples):
                raise SystemExit(f"'{o.thing}' is stored already from {sid}: --remove it first (--from {sid})")
            print(f"  {sid}: {said}")
            new += [(sid, phone, *c) for c in crops]
            others += [(f"place {i + 1} in {sid}", c) for i, c in around]
        # --most counts pictures, not crop sizes: each picture gives both sizes
        pictures = list(dict.fromkeys((n[0], n[2]) for n in new))[:o.most]
        new = [n for n in new if (n[0], n[2]) in pictures]
        t_find = time.perf_counter() - t
        t = time.perf_counter()
        encoder([new[0][4]])  # loads the encoder; the passes are timed without that
        t_load = time.perf_counter() - t
        t = time.perf_counter()
        V = encoder([n[4] for n in new])
        t_pass = time.perf_counter() - t
        compute += t_pass
        print(f"{len(pictures)} crops, {len(new)} passes of the encoder")

        fresh = lm.Memory(memory.encoder, memory.mean)
        for v, (sid, phone, view, size, _) in zip(V, new):
            fresh.add(v, view, size, is_=o.is_, kind=o.kind, thing=o.thing, scan=sid, phone=phone, metres=o.metres)
        twice = lm.same_spot(memory, fresh.examples)
        if twice:
            raise SystemExit(f"this very spot is stored already as '{twice}': --remove that first")

        asked = {}
        for sid in dict.fromkeys(n[0] for n in new):
            m = np.array([n[0] == sid for n in new])
            asked[sid] = lm.answer(memory, V[m], [n[2] for n in new if n[0] == sid], encoder.sha256, before["bank"])
        doubt = doubtful(o.is_, {s: a["known"] for s, a in asked.items()})
        for s in doubt:
            a = asked[s]
            print(f"  {s}: the memory, as it is, {'takes this for a lens' if a['known'] else 'does not take this for a lens'} "
                  f"({a['why'] or 'p {p:.3f}, q {q:.3f}'.format(**a)})")
        if doubt:
            picture([n[4] for n in new if n[3] == lm.SIZES[0]], o.look)
            if not o.sure:
                print(f"This is normal for a {'new kind of lens' if o.is_ == 'lens' else 'false mark'}, and it is also what a wrong label looks like. Look at {o.look} "
                      f"(torch on, torch off).\nIf it really is {'a lens' if o.is_ == 'lens' else 'no lens'}, run this again with --sure. NOTHING WAS WRITTEN")
                return 1

        t = time.perf_counter()
        beside = encoder([c for _, g in others for *_, c in g]) if o.is_ == "lens" and others else []
        cuts = np.cumsum([0] + [len(g) for _, g in others])

        def lenses(bank) -> set:
            return {name for (name, g), i in zip(others, cuts) if lm.answer(memory, beside[i:i + len(g)], [c[0] for c in g], encoder.sha256, bank)["known"]}
        were = lenses(before["bank"]) if len(beside) else set()
        t_beside = time.perf_counter() - t

        memory.examples = memory.examples + fresh.examples

    t = time.perf_counter()
    after = lm.set_limit(memory, refs)
    t_check = time.perf_counter() - t
    compute += t_check
    show(after, "after")
    if o.scan and o.is_ == "lens":
        for (thing, scan), (p, q) in after["stored"].items():
            if thing == o.thing:
                print(f"  {thing} in {scan}, with its own examples left out: {'passes' if (thing, scan) in after['passing'] else 'FAILS'}"
                      + ("" if p == lm.NONE else f" (p {p:.3f}, q {q:.3f})"))
        t = time.perf_counter()
        now = lenses(after["bank"]) - were if len(beside) else set()
        t_beside += time.perf_counter() - t
        compute += t_beside
        print(f"other glints of the same pictures that turned into a lens: {len(now)} of {len(others)}" + (": " + "; ".join(sorted(now)) if now else ""))
        if now:
            print(f"  WARNING: if these are no lenses, the label is probably wrong. To undo it: --remove {o.thing} (or one scan of it: --from SCAN)")
    lost = refusal(before, after)
    if lost:
        print("fewer stored lens spots pass after this change:", "; ".join(f"{a} in {b}" for a, b in lost))
        if not o.anyway:
            print("REFUSED, nothing was written (--anyway writes it all the same)")
            return 1
    size1 = memory.write(o.out or o.memory)
    print(f"{size0:,} -> {size1:,} bytes ({size1 - size0:+,})")
    if o.scan:
        print(f"seconds: compute {compute:.3f} (passes {t_pass:.3f} + limit and check {t_check:.3f} + the other glints {t_beside:.3f}); reading the scans and finding the glint {t_find:.2f}; "
              f"loading the encoder {t_load:.2f}; whole {time.perf_counter() - T0:.2f}")
    else:
        print(f"seconds: limit and check {t_check:.3f}, whole {time.perf_counter() - T0:.2f}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
