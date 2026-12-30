"""The room as a surface, on real rooms:  python3 -I tools/room_bench.py DATA OUT [--only NAME] [--twin FILE] [--shaders FOLDER] [--tag WORD]

DATA holds free pictures from outside the repo (work/room3d/SOURCES.md says from where, under which licence):
  tum360, tumroom   frames with true depth and poses (TUM RGB-D): the band and its distances are put together from them
  poly              360 degree photographs without depth (Poly Haven): walls and large things are set by hand, below
Each room becomes what the phone delivers: a band and a map of distances, once true and once as bad as a depth model's.
roommesh.py (the sums of RoomMesh.kt) makes the surface, and the shaders in the Kotlin files draw it through EGL, without a
window, as large as on a phone. OUT must be outside the repo. The numbers say how one version compares with another on these
few rooms. They are not how good it is in a home.

  python3 -I tools/room_bench.py --real FOLDER DATA OUT      only pictures, of a room kept by the debug build of the app
  python3 -I tools/room_bench.py --small FOLDER,FOLDER DATA OUT      the small picture of such rooms, as RoomSmall.kt makes it, beside the one before it
"""
import ctypes as c
import glob
import importlib.util
import json
import math
import os
import re
import sys
import time

import cv2
import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)


def arg(name, other=None):
    return sys.argv[sys.argv.index(name) + 1] if name in sys.argv else other


spec = importlib.util.spec_from_file_location("twin", arg("--twin", os.path.join(HERE, "roommesh.py")))
T = importlib.util.module_from_spec(spec)
spec.loader.exec_module(T)
if "--ref" in sys.argv:  # what is true is measured with one version, whatever the other one does
    spec = importlib.util.spec_from_file_location("ref", arg("--ref"))
    REF = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(REF)
else:
    REF = T
KT = arg("--shaders", os.path.join(os.path.dirname(HERE), "modules/glint/android/src/main/java/expo/modules/glint"))
MAP_W = 1024
W, H, DP = 1080, 2400, 1080 / 393
PANEL, BAR = 314, 102  # dp: the panel below and the bar above, as on the room's page


# ------------------------------------------------------------------------------------------------------------ rooms

def grid(w, top, high, step=None):
    h = int(round(high / 360 * w / 2)) * 2
    a = np.radians((np.arange(w) + 0.5) * 360 / w)
    e = np.radians(top - (np.arange(h) + 0.5) * high / h)
    a, e = np.meshgrid(a, e)
    return np.stack([np.sin(a) * np.cos(e), np.cos(a) * np.cos(e), np.sin(e)], -1)


def tum(folder):
    """The eye is where the camera mostly was. The nearest surface in each direction, coloured from the views that saw it best."""
    rows = np.loadtxt(os.path.join(folder, "groundtruth.txt"))
    deep = {float(os.path.basename(f)[6:-4]): f for f in glob.glob(folder + "/depth_*.png")}
    frames = []
    for f in sorted(glob.glob(folder + "/rgb_*.png")):
        t = float(os.path.basename(f)[4:-4])
        s = min(deep, key=lambda x: abs(x - t))
        g = rows[np.abs(rows[:, 0] - t).argmin()]
        if abs(s - t) > 0.03 or abs(g[0] - t) > 0.05:
            continue
        x, y, z, w = g[4:]
        turn = np.array([[1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)], [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
                         [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)]])
        frames.append((g[1:4], turn, cv2.imread(f), cv2.imread(deep[s], -1).astype(np.float32) / 5000))
    eye = np.median([f[0] for f in frames], 0)
    fx, fy, cx, cy = 517.3, 516.5, 318.6, 255.3
    v, u = np.indices((480, 640))
    look = np.stack([(u - cx) / fx, (v - cy) / fy, np.ones(u.shape)], -1)
    top, high = 40.0, 90.0
    d = grid(MAP_W, top, high)
    h = len(d)
    near = np.full(h * MAP_W, 1e9)
    for at, turn, _, z in frames:
        ok = (z > 0.4) & (z < 6)
        p = (look[ok] * z[ok][:, None]) @ turn.T + at - eye
        r = np.linalg.norm(p, axis=1)
        i = (np.arctan2(p[:, 0], p[:, 1]) / (2 * np.pi) % 1 * MAP_W).astype(int) % MAP_W
        j = np.floor((top - np.degrees(np.arcsin(p[:, 2] / r))) / high * h).astype(int)
        k = (j >= 0) & (j < h) & (r > 0.3)
        np.minimum.at(near, j[k] * MAP_W + i[k], r[k])
    near = near.reshape(h, MAP_W)
    known = near < 1e8
    m = cv2.medianBlur(np.where(known, near, 0).astype(np.float32), 5)  # stray points, and the pinholes between points
    near = np.where(m > 0, m, 0)
    # colour
    big = grid(2 * MAP_W, top, high)
    far = cv2.resize(near, (2 * MAP_W, len(big)), interpolation=cv2.INTER_NEAREST)
    fill = np.where(far > 0, far, 3)
    total, weight = np.zeros((*far.shape, 3)), np.zeros(far.shape)
    for at, turn, img, z in frames:
        q = (big * fill[..., None] + eye - at) @ turn
        with np.errstate(all="ignore"):
            x, y = q[..., 0] / q[..., 2] * fx + cx, q[..., 1] / q[..., 2] * fy + cy
        ok = (q[..., 2] > 0.2) & (x > 8) & (x < 631) & (y > 8) & (y < 471)
        x, y = np.where(ok, x, 0).astype(np.float32), np.where(ok, y, 0).astype(np.float32)
        seen = cv2.remap(z, x, y, cv2.INTER_NEAREST)
        same = ok & ((far == 0) | (seen == 0) | (np.abs(seen - q[..., 2]) < 0.08 * fill))
        w = same * (np.maximum(0, 1 - np.maximum(np.abs(x - 320) / 320, np.abs(y - 240) / 240)) + 0.02) ** 6 / (0.1 + np.linalg.norm(at - eye)) ** 2
        total += cv2.remap(img, x, y, cv2.INTER_LINEAR) * w[..., None]
        weight += w
    seen = weight > 0
    rows = np.nonzero(cv2.resize(seen.astype(np.uint8), (MAP_W, h), interpolation=cv2.INTER_NEAREST).mean(1) > 0.5)[0]
    a, b = rows[0], rows[-1] + 1
    b = a + (b - a) // 8 * 8
    img = np.where(seen[..., None], total / np.maximum(weight, 1e-9)[..., None], 0)[2 * a:2 * b, :, ::-1] / 255
    return dict(img=img, seen=seen[2 * a:2 * b], far=near[a:b].astype(float), top=top - a * high / h, high=(b - a) * high / h, floor=-float(eye[2]))


def pixel(x, y):
    """Degrees of a point of a 1600 x 800 picture."""
    return x * 0.225, 90 - y * 0.225


def ground(x, y):
    """The point of the floor there, seen from 1.5 m."""
    a, e = pixel(x, y)
    d = 1.5 / math.tan(math.radians(-e))
    return np.array([math.sin(math.radians(a)) * d, math.cos(math.radians(a)) * d])


# Set by hand in the pictures, as 1600 x 800. walls: from and to which column, and two points where it meets the floor.
# things: an outline, and the planes of a convex body: ("z", metres above the floor) or ("on", point, point) on the floor.
POLY = {
    "hotel_room": dict(
        ceiling=1.35, band=(18.0, 67.5),
        walls=[(1500, 1772, (1505, 538), (1770, 594)), (172, 250, (190, 515), (240, 510)), (250, 742, (250, 505), (300, 545)), (742, 1160, (830, 580), (960, 580)),
               (1160, 1246, (1165, 540), (1246, 510)), (1246, 1395, (1165, 508), (1500, 506)), (1395, 1500, (1410, 515), (1500, 537))],
        things=[
            ([(1052, 560), (965, 580), (1100, 528), (1165, 505), (1213, 482), (1225, 428), (1312, 426), (1398, 428), (1402, 480), (1490, 535), (1600, 580), (1655, 608), (1650, 640), (1600, 720), (1200, 720)], [("z", 0.62)]),
            ([(312, 505), (380, 488), (660, 526), (664, 640), (520, 652), (312, 600)], [("z", 0.75), ("on", (330, 612), (655, 645))]),
            ([(335, 535), (490, 555), (495, 660), (440, 672), (370, 660), (330, 600)], [("on", (340, 668), (480, 672))]),
            ([(680, 490), (765, 484), (792, 500), (785, 540), (836, 575), (838, 622), (700, 655), (682, 600)], [("on", (695, 652), (775, 600)), ("z", 0.95)]),
        ]),
    "relax_inn_seaview_suite": dict(
        ceiling=1.2, band=(18.0, 67.5),
        walls=[(295, 826, (295, 528), (800, 552)), (826, 1160, (915, 523), (1090, 517)), (1160, 1452, (1165, 517), (1445, 517)), (1452, 1565, (1455, 517), (1560, 592)),
               (1565, 1735, (1600, 493), (1725, 526)), (135, 296, (140, 536), (296, 531))],
        things=[
            ([(260, 495), (350, 475), (500, 540), (610, 562), (630, 665), (580, 672), (330, 625), (285, 590)], [("z", 0.45), ("on", (290, 592), (600, 676))]),
            ([(608, 515), (770, 492), (790, 500), (788, 580), (640, 632), (612, 600)], [("z", 0.77), ("on", (640, 630), (780, 582))]),
            ([(705, 505), (765, 498), (762, 610), (715, 634), (660, 600), (680, 560)], [("on", (668, 606), (720, 634))]),
            ([(806, 440), (858, 440), (868, 545), (806, 552)], [("on", (806, 552), (866, 545))]),
            ([(1090, 520), (1160, 495), (1215, 420), (1370, 420), (1385, 500), (1392, 610), (1346, 640), (1080, 560)], [("z", 0.62), ("on", (1090, 610), (1390, 650))]),
            ([(1016, 552), (1080, 536), (1346, 590), (1350, 720), (1080, 660), (1020, 610)], [("z", 0.5), ("on", (1020, 610), (1080, 655))]),
            ([(1376, 470), (1440, 475), (1440, 535), (1380, 545)], [("z", 0.62), ("on", (1380, 545), (1440, 535))]),
        ]),
    "small_empty_room_1": dict(
        ceiling=1.1, band=(32.0, 62.0),
        walls=[(0, 58, (10, 540), (50, 512)), (58, 120, (60, 510), (118, 512)), (120, 312, (125, 542), (310, 525)), (312, 785, (315, 525), (540, 600)), (785, 1142, (800, 565), (1110, 560)),
               (1142, 1600, (1145, 545), (1370, 600))], things=[]),
}


def poly(folder, name):
    p = POLY[name]
    top, high = p["band"]
    pano = cv2.imread(os.path.join(folder, name + ".jpg"))
    b = int(round(high / 360 * 1024)) * 2
    y = ((90 - top) + (np.arange(b) + 0.5) * high / b) / 180 * pano.shape[0] - 0.5
    x, y = np.meshgrid((np.arange(2048) + 0.5) / 2048 * pano.shape[1] - 0.5, y)
    img = cv2.remap(cv2.GaussianBlur(pano, (0, 0), 0.8), x.astype(np.float32), y.astype(np.float32), cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)[..., ::-1] / 255.0
    d = grid(MAP_W, top, high)
    h = len(d)
    px = (np.arange(MAP_W) + 0.5) * 1600 / MAP_W

    def plane(k):
        if k[0] == "z":
            return np.where(d[..., 2] < 0, (k[1] - 1.5) / np.minimum(d[..., 2], -1e-6), 1e3)
        a, b = ground(*k[-2]), ground(*k[-1])
        n = np.array([a[1] - b[1], b[0] - a[0]])
        n /= np.linalg.norm(n)
        with np.errstate(all="ignore"):
            t = (n @ a) / (d[..., :2] @ n)
        return np.where(t > 0, t, 1e3)

    far = np.minimum(np.where(d[..., 2] < 0, -1.5 / np.minimum(d[..., 2], -1e-6), 1e3), np.where(d[..., 2] > 0, p["ceiling"] / np.maximum(d[..., 2], 1e-6), 1e3))
    for x0, x1, a, b_ in p["walls"]:
        m = ((px - x0) % 1600 < x1 - x0)[None]
        far = np.where(m, np.minimum(far, plane(("on", a, b_))), far)
    for outline, planes in p["things"]:
        m = np.zeros((h, MAP_W), np.uint8)
        q = np.array([[x * MAP_W / 1600, (y * 0.225 - 90 + top) / high * h] for x, y in outline])
        for s in (0, -MAP_W):
            cv2.fillPoly(m, [np.round((q + (s, 0)) * 16).astype(np.int32)], 1, shift=4)
        t = [plane(k) for k in planes]
        t = np.max([np.where(x < 900, x, 0) for x in t], 0)
        far = np.where((m > 0) & (t > 0.2), np.minimum(t, far), far)
    return dict(img=img, seen=np.ones(img.shape[:2], bool), far=np.minimum(far, 14.0), top=top, high=high, floor=-1.5)


def spoil(room, seed=3):
    """As a depth model on the phone does it: each view with its own scale and tilt, waves, soft edges, holes, and glass that is taken for a way out."""
    g = np.random.default_rng(seed)
    far = room["far"].copy()
    known = far > 0
    q = np.where(known, 1 / np.maximum(far, 0.05), 0)
    k = cv2.GaussianBlur(known.astype(np.float64), (0, 0), 1.6)
    q = np.where(known, cv2.GaussianBlur(q, (0, 0), 1.6) / np.maximum(k, 1e-6), 0)
    h, w = q.shape

    def waves(s):
        z = T.blur(g.standard_normal((h, w)), s)
        return z / z.std()

    x = np.arange(w) / w * 12
    a, f = x.astype(int), x % 1
    f = f * f * (3 - 2 * f)
    lift, lean = (lambda v: v[a % 12] * (1 - f) + v[(a + 1) % 12] * f)(g.normal(0, 0.035, 12)), (lambda v: v[a % 12] * (1 - f) + v[(a + 1) % 12] * f)(g.normal(0, 0.03, 12))
    up = np.linspace(-1, 1, h)[:, None]
    q = q * (1 + lift + lean * up + 0.022 * waves(40) + 0.010 * waves(10) + 0.004 * waves(2)) + 0.006
    bright = cv2.resize((room["img"].min(-1) > 0.93).astype(np.float32), (w, h), interpolation=cv2.INTER_AREA) > 0.6  # windows, lamps
    q = np.where(bright, q * 0.8, q)
    bad = (waves(9) > 2.4) | ~known
    return np.where(bad, 0, 1 / np.maximum(q, 0.06))


def kept(folder):
    """A room of the app itself, as the debug build keeps it: band.jpg, distance_mm.png and rebuild.json. Private: only a path, never a copy."""
    with open(os.path.join(folder, "rebuild.json")) as fh:
        said = json.load(fh)
    img = cv2.imread(os.path.join(folder, "band.jpg"))[..., ::-1] / 255.0
    far = cv2.imread(os.path.join(folder, "distance_mm.png"), -1) / 1000.0
    dark = np.pad((img.max(-1) < 0.03).astype(np.uint8), ((1, 1), (0, 0)), constant_values=1)  # black that hangs together with the edge
    dark = cv2.connectedComponents(dark, connectivity=4)[1]
    seen = ~np.isin(dark, [dark[0, 0], dark[-1, 0]])[1:-1]
    band, size = said["band"], said.get("size") or {}
    return dict(img=img, seen=seen, far=far, top=band["top"], high=360 * band["h"] / band["w"], floor=size["floor"] if size.get("by") == "floor" else None, inside=((float(arg("--at", 168)), 0), (0, 14), (290, 0)), tall=H / DP)


def mended(far, lines):
    """The steps at these columns taken out by hand: what the room looks like once the map has none."""
    l = np.log(np.maximum(far, 0.3))
    for c_ in lines:
        w = far.shape[1]
        at = lambda k: l[:, (c_ + np.arange(*k)) % w].mean(1)
        step = cv2.GaussianBlur((at((4, 7)) - at((-6, -3)))[:, None], (1, 0), 0, sigmaY=3)[:, 0]
        for k in range(-90, 90):
            l[:, (c_ + k) % w] += step * (0.5 - (k + 90) / 180 if k >= 0 else 0.5 + k / 180) * (1 if k < 0 else -1)
        for k in range(-5, 6):
            f = (k + 6) / 12
            l[:, (c_ + k) % w] = l[:, (c_ - 6) % w] * (1 - f) + l[:, (c_ + 6) % w] * f
    return np.where(far > 0, np.exp(l), 0)


# ------------------------------------------------------------------------------------------------------------ drawing

class Gl:
    """OpenGL ES without a window. The shaders are the text of the Kotlin files."""

    def __init__(self):
        os.environ["LIBGL_ALWAYS_SOFTWARE"] = "1"
        os.environ.setdefault("__EGL_VENDOR_LIBRARY_FILENAMES", "/usr/share/glvnd/egl_vendor.d/50_mesa.json")
        e, self.g = c.CDLL("libEGL.so.1"), c.CDLL("libGLESv2.so.2")
        e.eglGetPlatformDisplay.restype = e.eglCreateContext.restype = c.c_void_p
        e.eglGetPlatformDisplay.argtypes = [c.c_uint, c.c_void_p, c.c_void_p]
        d, cfg, n = c.c_void_p(e.eglGetPlatformDisplay(0x31DD, None, None)), c.c_void_p(), c.c_int()
        assert e.eglInitialize(d, None, None)
        e.eglBindAPI(0x30A0)
        e.eglChooseConfig(d, (c.c_int * 5)(0x3040, 0x40, 0x3033, 0, 0x3038), c.byref(cfg), 1, c.byref(n))
        x = c.c_void_p(e.eglCreateContext(d, cfg, None, (c.c_int * 3)(0x3098, 3, 0x3038)))
        assert x.value and e.eglMakeCurrent(d, None, None, x)
        text = open(os.path.join(KT, "RoomMesh.kt")).read() + open(os.path.join(KT, "PanoBox.kt")).read()
        self.source = lambda name: re.search(name + r' = """(.*?)"""', text, re.S).group(1)
        self.vert = self.source("MESH_VERT")
        self.look = self.program(self.vert, self.source("MESH_FRAG"))
        frag = self.source("MESH_FRAG")
        for a, b in (("PANO_VERT", "PANO_FRAG"), ("SPHERE_VERT", "SPHERE_FRAG"), ("LAST_VERT", "LAST_FRAG")):
            self.program(self.source(a), self.source(b))
        self.kind = self.program(self.vert, frag[:frag.rindex("}")] + "O=vec4(vK,s,0.,1.);}" if " s=" in frag else "O=vec4(vK,1.,0.,1.);}")
        self.g.glPixelStorei(0xCF5, 1)
        col = self.texture(3, None, W, H, 0x8058, 0x1908, False)
        self.g.glBindFramebuffer(0x8D40, self.new("glGenFramebuffers"))
        self.g.glFramebufferTexture2D(0x8D40, 0x8CE0, 0xDE1, col, 0)
        rb = self.new("glGenRenderbuffers")
        self.g.glBindRenderbuffer(0x8D41, rb)
        self.g.glRenderbufferStorage(0x8D41, 0x81A6, W, H)
        self.g.glFramebufferRenderbuffer(0x8D40, 0x8D00, 0x8D41, rb)
        assert self.g.glCheckFramebufferStatus(0x8D40) == 0x8CD5

    def new(self, name):
        x = c.c_uint()
        getattr(self.g, name)(1, c.byref(x))
        return x.value

    def program(self, vert, frag):
        g, p, ok, log = self.g, self.g.glCreateProgram(), c.c_int(), c.create_string_buffer(4000)
        for kind, s in ((0x8B31, vert), (0x8B30, frag)):
            x = g.glCreateShader(kind)
            g.glShaderSource(x, 1, c.byref(c.c_char_p(s.encode())), None)
            g.glCompileShader(x)
            g.glGetShaderiv(x, 0x8B81, c.byref(ok))
            g.glGetShaderInfoLog(x, 4000, None, log)
            assert ok.value, log.value.decode()
            g.glAttachShader(p, x)
        g.glLinkProgram(p)
        g.glGetProgramiv(p, 0x8B82, c.byref(ok))
        assert ok.value
        return p

    def texture(self, unit, img, w, h, inner, kind, mip):
        g, t = self.g, self.new("glGenTextures")
        g.glActiveTexture(0x84C0 + unit)
        g.glBindTexture(0xDE1, t)
        g.glTexImage2D(0xDE1, 0, inner, w, h, 0, kind, 0x1401, None if img is None else np.ascontiguousarray(img).tobytes())
        for name, v in ((0x2801, 0x2703 if mip else 0x2601), (0x2800, 0x2601), (0x2803, 0x812F)):
            g.glTexParameteri(0xDE1, name, v)
        if mip:
            g.glGenerateMipmap(0xDE1)
        return t

    def room(self, room, shape):
        g, self.shape, self.high, self.topd = self.g, shape, room["high"], room["top"]
        img = np.uint8(np.clip(T.cover(room["img"], cv2.resize(room["seen"].astype(np.uint8), (512, 96), interpolation=cv2.INTER_NEAREST) > 0)
                               if hasattr(T, "cover") else room["img"], 0, 1) * 255)
        h, w, _ = img.shape
        self.preview = h
        rgba = np.dstack([img, np.full((h, w), 255, np.uint8)])
        self.texture(0, rgba, w, h, 0x8058, 0x1908, True)
        self.texture(1, rgba, w, h, 0x8058, 0x1908, True)
        seen = cv2.resize(room["seen"].astype(np.uint8), (512, 96), interpolation=cv2.INTER_NEAREST)
        if hasattr(T, "fade"):
            soft = T.fade(seen > 0, room["high"])
        else:
            wide = np.pad(np.hstack([seen[:, -30:], seen, seen[:, :30]]), ((1, 1), (0, 0)))
            soft = np.clip(cv2.distanceTransform(wide, cv2.DIST_L2, 5)[1:-1, 30:-30] * room["high"] / 96 / T.C["SOFT_EDGE"], 0, 1)
        self.texture(2, np.uint8(soft * 255), 512, 96, 0x8229, 0x1903, False)
        if hasattr(shape, "map"):
            m = np.uint16(np.round(np.clip((shape.map + 2) / 5, 0, 1) * 65535))
            self.texture(4, None, 1, 1, 0x8058, 0x1908, False)
            g.glTexImage2D(0xDE1, 0, 0x81A5, m.shape[1], m.shape[0], 0, 0x1902, 0x1403, np.ascontiguousarray(m).tobytes())
            for name, v in ((0x2801, 0x2601), (0x2800, 0x2601), (0x2802, 0x2901), (0x2803, 0x812F), (0x884C, 0x884E), (0x884D, 0x203)):
                g.glTexParameteri(0xDE1, name, v)
            self.size = m.shape[1], m.shape[0]
            b = np.uint8(np.clip(shape.beside, 0, 1) * 255)
            self.texture(5, np.dstack([b, np.full(b.shape[:2], 255, np.uint8)]), b.shape[1], b.shape[0], 0x8058, 0x1908, False)
        g.glBindVertexArray(self.new("glGenVertexArrays"))
        extra = getattr(shape, "extra", None)
        rec = np.zeros(len(shape.points), dtype=[("p", "<f4", 3), ("n", "i1", 4)] + ([("x", "u1", 4)] if extra is not None else []))
        rec["p"], rec["n"] = shape.points, np.round(np.c_[shape.normal, shape.kind] * 127)
        if extra is not None:
            rec["x"] = np.round(np.clip(extra, 0, 1) * 255)
        size = rec.dtype.itemsize
        for target, data in ((0x8892, rec.tobytes()), (0x8893, shape.tri.astype("<u4").tobytes())):
            g.glBindBuffer(target, self.new("glGenBuffers"))
            g.glBufferData(target, c.c_ssize_t(len(data)), data, 0x88E4)
        g.glEnableVertexAttribArray(0)
        g.glVertexAttribPointer(0, 3, 0x1406, 0, size, None)
        g.glEnableVertexAttribArray(1)
        g.glVertexAttribPointer(1, 4, 0x1400, 1, size, c.c_void_p(12))
        if extra is not None:
            g.glEnableVertexAttribArray(2)
            g.glVertexAttribPointer(2, 4, 0x1401, 1, size, c.c_void_p(16))

    def shot(self, cam, kind=False):
        g, p = self.g, self.kind if kind else self.look
        at = lambda n: g.glGetUniformLocation(p, n.encode())
        f = lambda *a: [c.c_float(float(x)) for x in a]
        g.glUseProgram(p)
        g.glViewport(0, 0, W, H)
        g.glEnable(0xB71)
        g.glDepthFunc(0x203)
        g.glClearColor(*f(0, 0, 0, 0))
        g.glClear(0x4100)
        for n, u in (("Pv", 0), ("Sh", 1), ("Se", 2), ("Tr", 4), ("Fl", 5)):
            g.glUniform1i(at(n), u)
        g.glUniform2f(at("Tx"), *f(*getattr(self, "size", (1, 1))))
        g.glUniform3f(at("P0"), *f(*(cam.p + (0, 0, 1.5))))
        g.glUniform3f(at("Rc"), *f(0, 0, 1.5))
        g.glUniform2f(at("Yp"), *f(cam.yaw, cam.pitch))
        g.glUniform2f(at("Ro"), *f(1, 0))
        g.glUniform2f(at("Vw"), *f(W, H))
        g.glUniform2f(at("Bd"), *f(math.radians(self.topd), math.radians(self.high)))
        out = np.linalg.norm(cam.p)
        x = T.clamp((out - T.C["LEAVE_FROM"]) / (T.C["LEAVE_TO"] - T.C["LEAVE_FROM"]), 0, 1)
        for n, q in dict(Fo=cam.focal, Cy=cam.cy, Eg=T.C["SOFT_EDGE"] / self.high, Fd=1, Rv=40, Ex=getattr(cam, "lift", 0.92), Ly=0, Cu=0, Ab=cam.above, Op=1, Cl=x * x * (3 - 2 * x),
                         Ce=self.shape.cut + (1 - cam.above) * (self.shape.ceiling + 0.6 - self.shape.cut) if hasattr(self.shape, "cut") else self.shape.ceiling, Lo=max(0, math.log2(self.preview / T.C.get("BLUR_ROWS", 11.0)))).items():
            g.glUniform1f(at(n), *f(q))
        g.glUniform1fv(at("Cv"), 72, np.ones(72, np.float32).ctypes.data_as(c.c_void_p))
        g.glDrawElements(4, self.shape.tri.size, 0x1405, None)
        img = np.zeros((H, W, 4), np.uint8)
        g.glReadPixels(0, 0, W, H, 0x1908, 0x1401, img.ctypes.data_as(c.c_void_p))
        assert g.glGetError() == 0
        return img[::-1]


def cameras(shape, room):
    """From above twice, inside twice, as on the page of a room."""
    bare = "tall" in room  # nothing over the picture
    free = H / DP - (0 if bare else BAR + PANEL) - 14
    middle = (H / DP - 10 + (0 if bare else BAR - PANEL)) / 2 * DP
    away = 1.1 * T.clamp((468 / free) ** 0.62, 0.94, 2)
    out = []
    for yaw in (-34, 146):
        k = T.Camera(shape, 1, yaw, w=W, h=H, distance=away)
        k.cy = middle + getattr(k, "off", 0)
        out.append(k)
    tall = H / DP - BAR - PANEL
    half = math.radians(room["high"] / 2)
    across = T.clamp(math.degrees(2 * math.atan(393 / room.get("tall", tall) * math.tan(half))), T.C["ACROSS_MIN"], T.C["ACROSS_MAX"])
    if bare and hasattr(T.Shape, "fit"):  # edges() in RoomGlView.kt: as level as the pictures allow
        across = max(across, T.C["ACROSS_MIN"])
        half = math.degrees(math.atan(H / DP / 2 / (393 / 2 / math.tan(math.radians(across / 2)))))
        lo, hi = room["top"] - room["high"] - T.C["PAST_EDGE"] + half, room["top"] + T.C["PAST_EDGE"] - half
        room["start"] = T.clamp(0, min(lo, (lo + hi) / 2), max(hi, (lo + hi) / 2))
    elif bare:  # before that it was simply level
        room["start"] = 0
    for yaw in room.get("inside", (30, 250)):
        yaw, tilt = yaw if isinstance(yaw, tuple) else (yaw, 0)
        k = T.Camera(shape, 0, yaw, tilt + room.get("start", max(-22.0, room["top"] - room["high"] / 2)), w=W, h=H, across=across)
        k.cy = H / 2 if bare else middle + 20
        out.append(k)
    return out


# ------------------------------------------------------------------------------------------------------------ numbers

def numbers(room, shape, best, cams, gl):
    """`best`: the surface made from the true distances with the first version: its flat parts are the walls."""
    h, w = room["far"].shape
    rows = np.minimum(np.arange(shape.gh) * h // (shape.gh - 1), h - 1)
    truth = room["far"][rows][:, ((np.arange(shape.gw) + 0.5) * w / shape.gw).astype(int)]
    # a view out of a window is flat on purpose: it doesn't count
    ok = (truth > 0) & (truth * np.sqrt(1 - shape.d[..., 2] ** 2) < np.quantile(best.wall, 0.6) * 1.15)
    size = np.median((1 / shape.q)[ok] / truth[ok])  # the size is the depth map's business, the shape is ours
    off = np.abs(1 / shape.q / size - truth)[ok] / truth[ok]
    p, bumps, turn = shape.at() / size, [], []
    for i, (n, _) in enumerate(best.planes):
        m = (best.flat == i) & ok
        if m.sum() < 400:
            continue
        x = p[m] - p[m].mean(0)
        axis = np.linalg.svd(x, full_matrices=False)[2][2]
        bumps.append(np.sqrt(np.mean((x @ axis) ** 2)))
        turn.append(math.degrees(math.acos(min(1, abs(axis @ n)))))

    def edges(s):
        a = np.zeros((s.gh, s.gw), np.uint8)
        a[s.jump[0] | s.jump[1]] = 1
        return a
    mine, real = edges(shape), edges(best)
    far = lambda a: cv2.distanceTransform(1 - a, cv2.DIST_L2, 5) * 360 / shape.gw
    tri = shape.tri[(shape.kind[shape.tri] > 0.75).all(1)]
    v = shape.points[tri]
    n = np.cross(v[:, 1] - v[:, 0], v[:, 2] - v[:, 0])
    area = np.linalg.norm(n, axis=1) / 2
    mid = v.mean(1)
    slant = np.abs((n * mid).sum(1)) / np.maximum(np.linalg.norm(n, axis=1) * np.linalg.norm(mid, axis=1), 1e-12)
    r = np.linalg.norm(v, axis=2)
    skin = area[(slant < 0.12) & (np.ptp(r, 1) > 0.08)].sum()
    holes = []
    for k in cams:
        o = gl.shot(k, True)
        there, kind = o[..., 3] > 0, o[..., 0] / 255
        holes.append((there & ((kind < 0.3) | (o[..., 1] < 100))).sum() / max(1, there.sum()))
    filled = [(gl.shot(k)[..., 3] > 0) for k in cams[:2]]
    box = [np.ptp(np.nonzero(f.any(0))[0]) / W for f in filled]
    return dict(err=100 * np.median(off), p90=100 * np.quantile(off, 0.9), bump=100 * np.mean(bumps) if bumps else 0, turn=np.mean(turn) if turn else 0,
                edge=far(real)[mine > 0].mean() if mine.any() else 0, ragged=mine.sum() / max(1, real.sum()), skin=skin,
                above=100 * np.mean(holes[:2]), inside=100 * np.mean(holes[2:]), wide=100 * np.mean(box), vert=len(shape.points), tris=len(shape.tri))


NAMES = dict(err="distance off, median %", p90="same, 9 of 10 %", bump="walls uneven, cm", turn="walls turned, deg", edge="edge off, deg", ragged="edge length / true", skin="stretched skin, m2",
             above="not seen, from above %", inside="not seen, inside %", wide="width used, %", vert="vertices", tris="triangles", ms="numpy, ms")


def real(gl, folder, out, tag):
    """No truth here, only pictures and what they cost: the map as it is, and with its steps taken out by hand (--lines 55,173,...)."""
    room = kept(folder)
    lines = [int(x) for x in (arg("--lines") or "").split(",") if x]
    for how, far in (("asis", room["far"]), ("mended", mended(room["far"], lines)))[:2 if lines else 1]:
        t = time.time()
        shape = T.Shape(np.uint16(np.clip(far * 1000, 0, 65535)), room["top"], room["high"], img=room["img"], seen=room["seen"], floor=room["floor"])
        t = time.time() - t
        gl.room(room, shape)
        cv2.imwrite(os.path.join(out, f"{tag}_{how}.jpg"), np.hstack([gl.shot(k)[..., :3] for k in cameras(shape, room)])[..., ::-1], [1, 90])
        print(f"{tag} {how}: {len(shape.points)} vertices, {len(shape.tri)} triangles, {len(shape.walls)} walls of {sum(n[2] == 0 for n, _ in shape.planes)}, "
              f"{int(shape.jump[0].sum() + shape.jump[1].sum())} edges, {1000 * t:.0f} ms")


def before(room):
    """The small picture as it was until 29 December 2026: the band on the assumed box, black where nobody saw anything."""
    n, back = 288, 9.0
    yaw, pitch = math.radians(-34), math.radians(-33)
    f = np.array([math.sin(yaw) * math.cos(pitch), math.cos(yaw) * math.cos(pitch), math.sin(pitch)])
    right, up = np.array([math.cos(yaw), -math.sin(yaw), 0]), np.array([-math.sin(pitch) * math.sin(yaw), -math.sin(pitch) * math.cos(yaw), math.cos(pitch)])
    p = np.array([0, 0, 0.86]) - f * back
    k = (np.arange(2 * n) + 0.5) / 2
    x, y = np.meshgrid(k, k)
    way = f + ((x - n / 2)[..., None] * right + (n / 2 - y)[..., None] * up) / (n * 1.45)
    a, b = (np.array([-2, -2, 0]) - p) / way, (np.array([2, 2, 2.6]) - p) / way
    enter, leave = np.minimum(a, b).max(-1), np.maximum(a, b).min(-1)
    q = p + way * leave[..., None] - (0, 0, 1.5)
    t = (room["top"] - np.degrees(np.arctan2(q[..., 2], np.hypot(q[..., 0], q[..., 1])))) / room["high"]
    u = np.arctan2(q[..., 0], q[..., 1]) / (2 * np.pi) % 1
    h, w = room["seen"].shape
    j, i = np.clip((t * h).astype(int), 0, h - 1), np.clip((u * w).astype(int), 0, w - 1)
    ok = (leave > enter) & (t >= 0) & (t < 1) & room["seen"][j, i]
    out = np.where(ok[..., None], room["img"][j, i] ** T.P["LIFT"], np.array([5, 8, 7]) / 255)
    return out.reshape(n, 2, n, 2, 3).mean((1, 3))


GROUNDS = {"page": (5, 8, 7), "row": (19, 22, 21), "report": (11, 18, 16), "paper": (251, 252, 250)}


def framed(img, side, ground, edge, corner):
    """As the app shows it where it doesn't stand on the page itself: `side` px in a rounded box of its own."""
    tile = cv2.resize(img[..., :3] * img[..., 3:] * 255 + (1 - img[..., 3:]) * np.array(ground, float), (side, side), interpolation=cv2.INTER_AREA if side < len(img) else cv2.INTER_LINEAR)
    y, x = np.abs(np.mgrid[:side, :side] + 0.5 - side / 2) - (side / 2 - corner)
    m = np.clip(corner + 0.5 - np.hypot(np.maximum(x, 0), np.maximum(y, 0)), 0, 1)[..., None]
    return np.uint8(np.round(tile * m + (1 - m) * np.array(edge)))


def small_sheet(rooms, out):
    """Old, new, and the box that is there without distances, on the page; new in a report; and all three in a row of a list, 64 and 42 dp."""
    global W, H
    W = H = int(T.L["SIZE"] * T.L["FINE"])
    gl, rows = Gl(), []
    on = lambda img, ground: np.uint8(np.round(img[..., :3] * img[..., 3:] * 255 + (1 - img[..., 3:]) * np.array(ground)))
    for name, room in rooms:
        h, w = room["seen"].shape
        seen = cv2.resize(room["seen"].astype(np.uint8), (512, 96), interpolation=cv2.INTER_NEAREST) > 0
        t = time.time()
        shape = T.Shape(np.uint16(np.clip(room["far"] * 1000, 0, 65535)), room["top"], room["high"], img=room["img"], seen=room["seen"], floor=room["floor"])
        cam = T.SmallCamera.of(shape, W)
        gl.room(room, shape)
        real = T.small(gl.shot(cam) / 255.0)
        t1 = time.time()
        box, _ = T.small_box(T.cover(room["img"], seen), T.fade(seen, room["high"]), room["top"], room["high"])
        box = T.small(box)
        cells = [cv2.resize(np.uint8(before(room) * 255), (384, 384), interpolation=cv2.INTER_LINEAR)]
        for img in (real, box):
            packed = cv2.imdecode(cv2.imencode(".webp", np.uint8(np.round(img * 255))[..., [2, 1, 0, 3]], [cv2.IMWRITE_WEBP_QUALITY, 88])[1], -1)
            img = packed[..., [2, 1, 0, 3]] / 255.0
            cells.append(on(img, GROUNDS["page"]))
        side = np.full((384, 200, 3), GROUNDS["row"], np.uint8)
        for k, img in enumerate((np.dstack([cells[0] / 255.0, np.ones((384, 384))]), real, box)):  # RoomPicture: radius 24 and 11 dp, here 1.7 px a dp
            side[8 + 126 * k:117 + 126 * k, 6:115] = framed(img, 109, GROUNDS["page"], GROUNDS["row"], 41)
            side[26 + 126 * k:97 + 126 * k, 122:193] = framed(img, 71, GROUNDS["page"], GROUNDS["row"], 19)
        paper = np.full((384, 384, 3), GROUNDS["paper"], np.uint8)
        paper[22:362, 22:362] = framed(real, 340, GROUNDS["report"], GROUNDS["paper"], 20)
        rows.append(np.hstack([*cells, paper, side]))
        a = np.nonzero(real[..., 3] > 0.02)
        print(f"{name}: shape and frame {1000 * (t1 - t):.0f} ms, drawn from {a[1].min()},{a[0].min()} to {a[1].max()},{a[0].max()} of {len(real)}")
    cv2.imwrite(os.path.join(out, "sheet.png"), np.vstack(rows)[..., ::-1])


def main():
    data, out = [os.path.abspath(a) for k, a in enumerate(sys.argv) if k and not a.startswith("--") and not sys.argv[k - 1].startswith("--")][:2]
    assert not out.startswith(os.path.dirname(HERE) + os.sep), "not into the repo"
    tag, only = arg("--tag", "now"), arg("--only")
    rooms = {}
    for name in ("tum360", "tumroom"):
        if (not only or only in name) and glob.glob(f"{data}/{name}/rgb_*.png"):
            keep = os.path.join(data, name, "band.npz")
            if not os.path.exists(keep):
                np.savez_compressed(keep, **tum(os.path.join(data, name)))
            rooms[name] = {k: (v if v.ndim else float(v)) for k, v in np.load(keep).items()}
    for name in POLY:
        if (not only or only in name) and os.path.exists(f"{data}/poly/{name}.jpg"):
            rooms[name] = poly(data + "/poly", name)
    if arg("--small"):
        folders = arg("--small").split(",")
        return small_sheet([(os.path.basename(f), kept(f)) for f in folders if f != "free"] + list(rooms.items()), out)
    gl, table = Gl(), {}
    if arg("--real"):
        return real(gl, arg("--real"), out, tag)
    for name, room in rooms.items():
        make = lambda far: T.Shape(np.uint16(np.clip(far * 1000, 0, 65535)), room["top"], room["high"], **({"img": room["img"], "seen": room["seen"], "floor": room["floor"]} if getattr(T.Shape, "PICTURE", False) else {}))
        best = REF.Shape(np.uint16(np.clip(room["far"] * 1000, 0, 65535)), room["top"], room["high"])
        for how, far in (("true", room["far"]), ("phone", spoil(room))):
            t = time.time()
            shape = make(far)
            ms = 1000 * (time.time() - t)
            gl.room(room, shape)
            cams = cameras(shape, room)
            n = numbers(room, shape, best, cams, gl)
            n["ms"] = ms
            table[f"{name} {how}"] = n
            sheet = np.hstack([gl.shot(k)[..., :3] for k in cams])
            cv2.imwrite(os.path.join(out, f"{tag}_{name}_{how}.jpg"), sheet[..., ::-1], [1, 88])
    print(f"{tag:26}" + "".join(f"{k.replace('_seaview_suite', '').replace('small_', '')[:17]:>18}" for k in table))
    for k, words in NAMES.items():
        print(f"{words:26}" + "".join(f"{n[k]:18.0f}" if k in ("vert", "tris", "ms") else f"{n[k]:18.2f}" for n in table.values()))
    np.save(os.path.join(out, f"{tag}.npy"), table, allow_pickle=True)


if __name__ == "__main__":
    main()
