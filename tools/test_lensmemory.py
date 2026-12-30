"""The lens memory, with made-up vectors:  python3 -I tools/test_lensmemory.py      (no private data, no LiteRT, no torch)"""
import contextlib
import io
import json
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, __file__.rsplit("/", 1)[0])
import numpy as np  # noqa: E402

import add_examples  # noqa: E402
import lens_memory as lm  # noqa: E402

fails, DIM, SHA = 0, 128, "a" * 64


def check(what: str, ok, more="") -> None:
    global fails
    fails += not ok
    print(f"{'OK  ' if ok else 'FAIL'} {what} {more}")


rng = np.random.default_rng(4)
MEAN = rng.normal(0, 1, DIM).astype(np.float32)
LENS = rng.normal(0, 1, DIM)


def seen(middle: np.ndarray, views=3, spread=0.5) -> list[tuple[np.ndarray, int, int]]:
    """A thing seen in some views, two sizes each -> (encoder row, view, size)."""
    return [((MEAN + middle + rng.normal(0, spread, DIM)).astype(np.float32), v, s) for v in range(views) for s in lm.SIZES]


def lens_like() -> np.ndarray:
    return LENS + rng.normal(0, 0.8, DIM)


def other() -> np.ndarray:
    return rng.normal(0, 1, DIM)


def put(m: lm.Memory, middle, is_: str, thing: str, scan: str, kind="k", **k) -> None:
    for v, view, size in seen(middle, **k):
        m.add(v, view, size, is_=is_, kind=kind, thing=thing, scan=scan)


def references(scans=8) -> lm.References:
    """Close-ups with one lens at place 1 and 11 other things. None of them is marked by the rules."""
    rows = [(v, f"ref{s}", i, i == 0, False, view, size) for s in range(scans) for i in range(12) for v, view, size in seen(lens_like() if i == 0 else other())]
    return lm.References(*(np.array(c) for c in zip(*rows)), SHA)


def memory(lenses=6, decoys=12) -> lm.Memory:
    m = lm.Memory({"file": "made-up", "sha256": SHA, "side": 0, "dims": DIM}, MEAN)
    for i in range(lenses):
        put(m, lens_like(), "lens", f"lens{i}", f"scan{i}")
    for i in range(decoys):
        put(m, other(), "decoy", f"thing{i}", f"scan{i % 5}")
    return m


refs, m = references(), memory()
start = lm.set_limit(m, refs)
check("made-up lenses pass with their own examples left out", len(start["passing"]) == 6, f"M {start['M']:.3f}")
check("at most 1 in 4 reference close-ups gets a false extra mark", start["false"] <= 0.25 * start["scans"], f"{start['false']} of {start['scans']}")
check("the reference close-ups all count", start["scans"] == 8)

# ---- more decoys
low = 6
for n in range(12, 312, 25):
    for i in range(n, n + 25):
        put(m, other(), "decoy", f"thing{i}", f"more{i % 7}")
    low = min(low, len(lm.set_limit(m, refs)["passing"]))
check("300 random decoys, added in 12 steps, never lower the number of stored lenses that pass", low == 6, f"fewest {low}, {len(m.examples)} examples")

# ---- a thing counts once
bank = lm.Bank(np.eye(4)[[0, 1, 1, 1, 2, 3]], ["L", "d1", "d1", "d1", "d2", "d3"], ["s", "s", "t", "u", "s", "s"], [True] + [False] * 5)
q = np.array([[0.5, 0.8, 0.1, 0.0]])
a, b = lm.compare(bank.likes(q), bank, np.ones(len(bank.lens), bool))
check("a decoy thing stored from three scans counts once", np.allclose([a[0], b[0]], [0.5 - np.quantile([0.8, 0.1, 0.0], 0.9), -0.3]))
a, b = lm.compare(bank.likes(q), bank, bank.others("t"))
check("a thing of the judged scan is left out from its other scans too", np.allclose(b[0], 0.4), f"{b[0]:.2f}")

# ---- views, sizes, limits
check("the larger size, then the second best view", lm.second_best(np.array([.9, .1, .2, .5, .3, .1]), np.array([0, 0, 1, 1, 2, 2])) == .5)
check("one view only: that view", lm.second_best(np.array([.2, .4]), np.array([3, 3])) == .4)
check("the limit lets at most a quarter through", lm.limit_of([.5, .4, .3, .2, .1, 0, -.1, -.2]) == .3)
check("close-ups with nothing to mark count, but never give the limit", lm.limit_of([.5, lm.NONE, lm.NONE, lm.NONE]) == .5 and lm.limit_of([lm.NONE]) is None)
check("no limit, not known", not lm.is_known(5, 5, None))
check("the veto takes an answer back", lm.is_known(.5, -.19, .1) and not lm.is_known(.5, -.2, .1) and not lm.is_known(.1, 1, .1))

# ---- the answer
lens = seen(lens_like())
V, view = np.stack([x[0] for x in lens]), [x[1] for x in lens]
check("a new lens is like a known one", lm.answer(m, V, view, SHA)["known"])
said = [lm.answer(m, np.stack([x[0] for x in g]), [x[1] for x in g], SHA)["known"] for g in (seen(other()) for _ in range(40))]
check("most other things are not", sum(said) <= 4, f"{sum(said)} of 40")
check("another encoder: not known", lm.answer(m, V, view, "b" * 64) == {"known": False, "p": None, "q": None, "nearest": None, "why": "another encoder"})
for name, args in (("numbers that are none", (V * np.nan, view)), ("no numbers", (V[:0], [])), ("the wrong length", (V[:, :5], view)), ("views missing", (V, view[:2]))):
    r = lm.answer(m, *args, SHA)
    check(f"{name}: not known, with a reason", not r["known"] and r["why"], r["why"][:50])
check("an empty memory: not known", not lm.answer(lm.Memory(m.encoder, MEAN), V, view, SHA)["known"])
back = other()
put(m, back, "decoy", "again", "scanx")
lm.set_limit(m, refs)
g = seen(back)
check("a decoy that looks like no lens is not known when it comes back", not lm.answer(m, np.stack([x[0] for x in g]), [x[1] for x in g], SHA)["known"])

twin, plain = lens_like(), other()
two = memory()
for s in ("s1", "s2"):
    put(two, twin, "decoy", "looks-like-a-lens", s, spread=1.2)
    put(two, plain, "decoy", "plain", s, spread=1.2)
state = lm.set_limit(two, refs)
caught = {t for (t, _), (p, q) in state["back"].items() if lm.is_known(p, q, state["M"])}
check("stored from two scans, a decoy that still passes as a lens is reported, an ordinary one is not", caught == {"looks-like-a-lens"} and len(state["back"]) == 4,
      str({k: tuple(round(x, 2) for x in v) for k, v in state["back"].items()}))

# ---- from nothing
new = lm.Memory(m.encoder, MEAN)
state = lm.set_limit(new, refs)
check("an empty memory has no limit, and no error", state["M"] is None and new.limits["M"] is None and not state["stored"])
put(new, lens_like(), "lens", "first", "n1")
check("one lens, no decoy: no limit yet", lm.set_limit(new, refs)["M"] is None)
put(new, other(), "decoy", "second", "n1")
check("one lens and one decoy: a limit", lm.set_limit(new, refs)["M"] is not None)

# ---- the same spot twice
once = lm.Memory(m.encoder, MEAN)
v, view1, size1 = seen(other())[0]
once.add(v, view1, size1, is_="lens", kind="k", thing="one name", scan="s")
again = [lm.Memory(m.encoder, MEAN).add(x, view1, size1, is_="decoy", kind="k", thing="other name", scan=s) for x, s in ((v, "s"), (v, "another scan"), (seen(other())[0][0], "s"))]
check("the same spot under another name is found, another scan or another glint is not", [lm.same_spot(once, [e]) for e in again] == ["one name", None, None])

# ---- the file
u = lm.unit(V, MEAN)
r = np.stack([lm.unpack(dict(zip(("scale", "v"), lm.pack(x)))) for x in u])
check("int8 changes a likeness by less than 0.005", np.abs(u @ u.T - r @ u.T).max() < 0.005, f"{np.abs(u @ u.T - r @ u.T).max():.4f}")
with tempfile.TemporaryDirectory() as d:
    d = Path(d)
    size = m.write(d / "m.json")
    n = lm.Memory.read(d / "m.json")
    check("read back, it gives the same answers", lm.answer(n, V, view, SHA) == lm.answer(m, V, view, SHA) and n.limits == m.limits and n.text() == m.text(), f"{size:,} bytes")
    check("one line for each example", sum('"id"' in x for x in (d / "m.json").read_text().splitlines()) == len(m.examples))
    refs.write(d / "refs.npz")
    check("the reference file read back gives the same limit", lm.set_limit(n, lm.References.read(d / "refs.npz").first())["M"] == m.limits["M"])
    (d / "old.json").write_text(json.dumps({"format": 1}))
    try:
        lm.Memory.read(d / "old.json")
        check("a file of another format is refused", False)
    except ValueError:
        check("a file of another format is refused", True)

    # ---- the tool
    run = lambda *a: add_examples.main(["--memory", str(d / "m.json"), "--refs", str(d / "refs.npz"), *a])  # noqa: E731
    before = (d / "m.json").read_text()
    check("--check changes nothing", run("--check", "--without", "k") == 0 and (d / "m.json").read_text() == before)
    empty = lm.Memory(m.encoder, MEAN).write(d / "empty.json")
    check("an empty memory can be read and checked", not lm.Memory.read(d / "empty.json").examples and add_examples.main(["--memory", str(d / "empty.json"), "--refs", str(d / "refs.npz"), "--check"]) == 0)
    check("--remove takes a thing out", run("--remove", "again") == 0 and all(e["thing"] != "again" for e in lm.Memory.read(d / "m.json").examples))

    # adding, with a made-up detector and encoder: a crop holds the number of its row
    rows = []

    def crops(middle):
        out = []
        for v, view, size in seen(middle):
            out.append((view, size, np.full((4, 4, 3), len(rows), np.uint8)))
            rows.append(v)
        return out

    class Fake:
        def __init__(self, file):
            self.sha256 = SHA

        def __call__(self, crops):
            return np.stack([rows[c[0, 0, 0]] for c in crops])
    edge = other()
    scans = {"right": (crops(lens_like()), [(1, crops(other()))]), "edge": (crops(edge), [(2, crops(edge)), (3, crops(other()))])}
    real, add_examples.picked, lm.Encoder = (add_examples.picked, lm.Encoder), lambda f, at, focal: (f.name, "phone", "place 1", *scans[f.name]), Fake
    small = memory()
    lm.set_limit(small, refs)
    small.write(d / "s.json")
    text = (d / "s.json").read_text()

    def add(scan, is_, thing, *more):
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            try:
                code = add_examples.main(["--memory", str(d / "s.json"), "--refs", str(d / "refs.npz"), "--look", str(d / "look.png"),
                                          "--scan", scan, "--at", "1,1", "--is", is_, "--kind", "k", "--thing", thing, *more])
            except SystemExit as e:
                code = str(e)
        return code, out.getvalue()
    code, said = add("right", "lens", "good")
    check("a lens like the stored ones is stored without a question", code == 0 and "turned into a lens: 0 of 1" in said and "WARNING" not in said)
    good = (d / "s.json").read_text()
    code, said = add("right", "decoy", "bad name")
    check("the same spot as a decoy too: stopped", "stored already as 'good'" in str(code) and (d / "s.json").read_text() == good)
    code, said = add("edge", "lens", "wrong")
    check("an edge as a lens: nothing is written, the picture is made", code == 1 and "--sure" in said and (d / "s.json").read_text() == good and (d / "look.png").exists())
    code, said = add("edge", "lens", "wrong", "--sure")
    check("with --sure it is written, and its neighbour gives it away", code == 0 and "FAILS" in said and "WARNING" in said and "place 3 in edge" in said)
    with contextlib.redirect_stdout(io.StringIO()):
        code = add_examples.main(["--memory", str(d / "s.json"), "--refs", str(d / "refs.npz"), "--remove", "wrong"])
    check("undone, the file is the old one", code == 0 and (d / "s.json").read_text() == good)
    n = lm.Memory.read(d / "s.json")
    put(n, lens_like(), "lens", "good", "later")
    lm.set_limit(n, refs)
    n.write(d / "s.json")
    with contextlib.redirect_stdout(io.StringIO()):
        code = add_examples.main(["--memory", str(d / "s.json"), "--refs", str(d / "refs.npz"), "--remove", "good", "--from", "later"])
    check("--remove --from takes out one scan of a thing, the others stay", code == 0 and (d / "s.json").read_text() == good)
    add_examples.picked, lm.Encoder = real
check("only a label against the memory needs --sure", add_examples.doubtful("lens", {"a": True, "b": False}) == ["b"] and add_examples.doubtful("decoy", {"a": True, "b": False}) == ["a"])
A, B, C = ("a", "1"), ("b", "2"), ("c", "3")
check("refused when fewer pass", add_examples.refusal({"stored": {A: 0, B: 0}, "passing": {A, B}}, {"stored": {A: 0, B: 0, C: 0}, "passing": {A, C}}) == [B])
check("a new lens that fails, or one taken out, is no reason", not add_examples.refusal({"stored": {A: 0, B: 0}, "passing": {A, B}}, {"stored": {A: 0, C: 0}, "passing": {A}}))
other_refs = lm.References(**{**refs.__dict__, "sha256": "b" * 64})
try:
    lm.set_limit(m, other_refs)
    check("references of another encoder are refused", False)
except ValueError:
    check("references of another encoder are refused", True)

# ---- the crop
on = np.arange(100 * 80, dtype=np.uint32).reshape(100, 80).astype(np.uint8)
off = np.full_like(on, 40)
c = lm.cut(on, off, 30.5, 49.49, 16)
check("the crop is centred on floor(x + 0.5)", c.shape == (32, 32, 3) and c[16, 16, 0] == on[49, 31] and c[0, 0, 0] == on[33, 15])
check("channels: on, off, on minus off, never below 0", np.array_equal(c[..., 2], np.clip(c[..., 0].astype(int) - 40, 0, 255)) and (c[..., 1] == 40).all())
c = lm.cut(on, off, 0, 99, 32)
check("edges are repeated", c.shape == (64, 64, 3) and (c[:33, :33, 0] == on[67:100, 0][:33, None]).all() and (c[33:, 32, 0] == on[99, 0]).all())
check("the crop grows with the focal length", lm.halves(904.84) == (32, 16) and lm.halves(904.8443) == (32, 16) and lm.halves(1809.68) == (64, 32) and lm.halves(1300) == (46, 23))
check("focalPx has the zoom in it already", lm.focal_of({"focalPx": 1809.7, "zoomRatio": 2}) == 1809.7 and lm.focal_of({}, 904.84) == 904.84)
for bad in ({}, {"focalPx": 0}, {"focalPx": float("nan")}):
    try:
        lm.focal_of(bad)
        check(f"stops at {bad}", False)
    except ValueError:
        check(f"stops at {bad}", True)

check("nothing here loaded LiteRT or torch", not {"torch", "ai_edge_litert"} & set(sys.modules))
print("ALL OK" if not fails else f"{fails} FAILED")
sys.exit(1 if fails else 0)
