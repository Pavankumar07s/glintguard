"""The turned frames of YuvUtil.kt are the same bytes as before:  python3 -I tools/test_rotate.py

Runs the loops that stand in the Kotlin file (put into Python line by line, so the two can't drift apart) against the old
functions: one that walked whole columns, used once for 90 degrees, twice for 180 and three times for 270.
"""
import re
import sys
from pathlib import Path

import numpy as np

KT = Path(__file__).resolve().parent.parent / "modules/glint/android/src/main/java/expo/modules/glint/YuvUtil.kt"
SRC = KT.read_text()


def kotlin(name):
    """The body of a Kotlin function that only has loops, vals and assignments, as a Python function."""
    m = re.search(rf"  fun {name}\(src: ByteArray, w: Int, h: Int\): ByteArray \{{\n(.*?)\n  \}}\n", SRC, re.S)
    assert m, f"{name} not found"
    out = [f"def {name}(src, w, h):"]
    depth = 1
    for line in m[1].split("\n"):
        t = line.split("//")[0].strip()
        if not t:
            continue
        if t == "}":
            depth -= 1
            continue
        pad = "  " * depth
        if loop := re.fullmatch(r"for \((\w+) in (.+?) until (.+?)(?: step (\w+))?\) \{", t):
            out.append(f"{pad}for {loop[1]} in range({loop[2]}, {loop[3].replace('minOf', 'min')}, {loop[4] or 1}):")
            depth += 1
        elif t == "val dst = ByteArray(src.size)":
            out.append(f"{pad}dst = [-1] * len(src)")
        elif re.fullmatch(r"(val \w+|dst\[.+\]) = [^{}]+", t) or t == "return dst":
            out.append(pad + t.removeprefix("val ").replace(" / ", " // "))
        else:
            raise AssertionError(f"{name}: this test can't read '{t}'")
    assert depth == 1, name
    scope = {"BLOCK": int(re.search(r"const val BLOCK = (\d+)", SRC)[1])}
    exec("\n".join(out), scope)  # noqa: S102 (our own source)
    return scope[name]


def old_cw(src, w, h):
    """YuvUtil.rotateNv21Cw as it was until December 2026."""
    dst = [src[y * w + x] for x in range(w) for y in range(h - 1, -1, -1)]
    base = w * h
    for x in range(w // 2):
        for y in range(h // 2 - 1, -1, -1):
            s = base + y * w + x * 2
            dst += [src[s], src[s + 1]]
    return dst


def old(src, w, h, degrees):
    for _ in range(degrees // 90):
        src, w, h = old_cw(src, w, h), h, w
    return list(src), w, h


cw, ccw = kotlin("rotateNv21Cw"), kotlin("rotateNv21Ccw")


def new(src, w, h, degrees):
    if degrees == 90:
        return cw(src, w, h), h, w
    if degrees == 180:
        return cw(cw(src, w, h), h, w), w, h
    if degrees == 270:
        return ccw(src, w, h), h, w
    return list(src), w, h


# the choice between them, as it stands in the file
pick = SRC[SRC.index("fun rotateNv21(src"):SRC.index("LUT22 =")]
for line in ("90 -> Triple(rotateNv21Cw(src, w, h), h, w)", "Triple(rotateNv21Cw(a, h, w), w, h)",
             "270 -> Triple(rotateNv21Ccw(src, w, h), h, w)", "else -> Triple(src.copyOf(), w, h)"):
    assert line in pick, line

fails = 0
# more, less and exactly whole blocks; the last is the frame of the camera
for w, h in [(2, 2), (32, 32), (64, 32), (66, 34), (62, 98), (160, 120), (1280, 960)]:
    index = range(w * h * 3 // 2)  # every byte is its own place: equal lists = equal index maps
    for degrees in (0, 90, 180, 270):
        if w == 1280 and degrees not in (90, 270):
            continue
        a, aw, ah = old(index, w, h, degrees)
        b, bw, bh = new(index, w, h, degrees)
        ok = a == b and (aw, ah) == (bw, bh) and sorted(b) == list(index)
        # and the picture itself is upright: numpy turns counter-clockwise
        luma = np.rot90(np.arange(w * h).reshape(h, w), -degrees // 90)
        ok = ok and np.array_equal(np.array(b[: w * h]).reshape(bh, bw), luma)
        fails += not ok
        print(f"{w}x{h} {degrees:3d} {'OK' if ok else 'FAIL'}")
print("ALL OK" if not fails else f"{fails} FAILED")
sys.exit(1 if fails else 0)
