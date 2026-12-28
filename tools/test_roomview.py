"""Standing inside the sharp room picture, and the room as a surface:  python3 -I tools/test_roomview.py [--draw FOLDER]

The sums of PanoView, PANO_FRAG and RoomMotion (modules/glint) in numpy, against the rules of docs/ROOMVIEW.md, sections 3.2,
3.4, 5.1, 5.4 and 7. Constants are READ from the Kotlin text, and every line of Kotlin that is copied here must still stand
there, so the two can't drift apart.

Section 5 and up (docs/ROOM3D.md, 4.5): a made-up bedroom gets a distance map as bad as one of a depth model, the sums of RoomMesh.kt
make a surface of it, and that is measured against the true room. --draw also paints it, from above and from inside, with a small
renderer: FOLDER must be outside the repo.
"""
import math
import os
import re
import sys

import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
KT = os.path.join(ROOT, "modules/glint/android/src/main/java/expo/modules/glint")
fails = 0


def check(name, ok, info=""):
    global fails
    fails += not ok
    print(f"{name}: {'OK' if ok else 'FAIL'} {info}")


def text(file):
    with open(os.path.join(KT, file), encoding="utf-8") as fh:
        return fh.read()


def constants(source):
    found = re.findall(r"const val (\w+) = (-?[\d._]+)[LfF]?\s*$", source, re.M)
    return {name: float(value.replace("_", "")) for name, value in found}


BOX, VIEW, MOTION, MESH = text("PanoBox.kt"), text("RoomGlView.kt"), text("RoomMotion.kt"), text("RoomMesh.kt")
C = constants(BOX)
M = constants(MOTION)
V = constants(VIEW)
S = constants(MESH)


def same(source, *lines):
    """The Kotlin (or shader) that is copied below."""
    for line in lines:
        assert line in source, f"changed in the app, change it here too: {line}"


# ---------------------------------------------------------------------------------------------- PanoView, line by line

same(
    BOX,
    "val half = Math.toRadians(bandDeg.coerceIn(5.0, 160.0) / 2)",
    "Math.toDegrees(2 * atan(wide / max(tall, 60.0) * tan(half))).coerceIn(ACROSS_MIN, ACROSS_MAX)",
    "return wide / 2 / tan(Math.toRadians(across / 2))",
    "(DP_PER_PIXEL * ppd / Math.toRadians(focal1x)).coerceIn(ZOOM_LEAST, ZOOM_MOST)",
    "x > hi -> hi + give * (1 - exp((hi - x) / give))",
    "x < lo -> lo - give * (1 - exp((x - lo) / give))",
    "return doubleArrayOf(x * cos(r) + y * sin(r), -x * sin(r) + y * cos(r))",
    "val ahead = cos(t) - ray[1] * sin(t)",
    "val up = sin(t) + ray[1] * cos(t)",
    "yaw + Math.toDegrees(atan2(ray[0], ahead)), Math.toDegrees(atan2(up, hypot(ray[0], ahead)))",
    "val s = long * sin(Math.toRadians(elevation)) / sqrt(1 + ray[1] * ray[1])",
    "val t = (asin(s.coerceIn(-1.0, 1.0)) - atan(ray[1])).coerceIn(-LAST_TILT, LAST_TILT)",
    "rel - Math.toDegrees(atan2(ray[0], cos(t) - ray[1] * sin(t))), Math.toDegrees(t)",
)


def clamp(x, lo, hi):
    return max(lo, min(hi, x))


def focal1x(wide, tall, band):
    half = math.radians(clamp(band, 5, 160) / 2)
    across = clamp(math.degrees(2 * math.atan(wide / max(tall, 60) * math.tan(half))), C["ACROSS_MIN"], C["ACROSS_MAX"])
    return wide / 2 / math.tan(math.radians(across / 2))


def max_zoom(ppd, focal):
    return clamp(C["DP_PER_PIXEL"] * ppd / math.radians(focal), C["ZOOM_LEAST"], C["ZOOM_MOST"])


def soft(x, lo, hi, give):
    if x > hi:
        return hi + give * (1 - math.exp((hi - x) / give))
    if x < lo:
        return lo - give * (1 - math.exp((x - lo) / give))
    return x


def ray(dx, dy, focal, roll):
    x, y, r = dx / focal, -dy / focal, math.radians(roll)
    return x * math.cos(r) + y * math.sin(r), -x * math.sin(r) + y * math.cos(r)


def direction(yaw, tilt, q):
    t = math.radians(tilt)
    ahead = math.cos(t) - q[1] * math.sin(t)
    up = math.sin(t) + q[1] * math.cos(t)
    return yaw + math.degrees(math.atan2(q[0], ahead)), math.degrees(math.atan2(up, math.hypot(q[0], ahead)))


def aim(rel, elevation, q):
    long = math.sqrt(1 + q[0] ** 2 + q[1] ** 2)
    s = long * math.sin(math.radians(elevation)) / math.sqrt(1 + q[1] ** 2)
    t = clamp(math.asin(clamp(s, -1, 1)) - math.atan(q[1]), -C["LAST_TILT"], C["LAST_TILT"])
    return rel - math.degrees(math.atan2(q[0], math.cos(t) - q[1] * math.sin(t))), math.degrees(t)


# ---------------------------------------------------------------------------------------------- 1. the shader's u and v

same(
    BOX,
    "vec3 d=vW-Rc;d.y+=1e-6;float a=atan(d.x,d.y)/TAU,u1=fract(a),u2=fract(a+.5)-.5;",
    "float v=(Bd.x-atan(d.z,length(d.xy)))/Bd.y;",
    "vec2 g1=vec2(dFdx(u1),dFdy(u1)),g2=vec2(dFdx(u2),dFdy(u2)),g=dot(g1,g1)<dot(g2,g2)?g1:g2;",
    "GL_TEXTURE_WRAP_S, GLES30.GL_REPEAT",
)
TOP, HIGH, WIDTH = 32.0, 62.0, 8192  # a band as the phone makes it
rng = np.random.default_rng(7)
rel = rng.uniform(-180, 180, 20000)
el = rng.uniform(-80, 80, 20000)
r, e = np.radians(rel), np.radians(el)
far = rng.uniform(0.5, 5, 20000)  # how far the wall is must not matter
d = np.stack([np.sin(r) * np.cos(e), np.cos(r) * np.cos(e), np.sin(e)]) * far
a = np.arctan2(d[0], d[1] + 1e-6) / (2 * np.pi)
u1, u2 = a % 1, (a + 0.5) % 1 - 0.5
v = (np.radians(TOP) - np.arctan2(d[2], np.hypot(d[0], d[1]))) / np.radians(HIGH)
back = (u1 * 360 + 180) % 360 - 180
off = np.abs((back - rel + 180) % 360 - 180).max()
check("direction to u, v and back", off < 1e-3 and np.abs(TOP - v * HIGH - el).max() < 1e-9 and np.allclose(u1, (rel / 360) % 1, atol=1e-6),
      f"worst {off:.1e} degrees")
check("both u name the same column", np.allclose((u1 - u2) % 1 % 1, 0, atol=1e-9) or np.allclose(np.cos(2 * np.pi * (u1 - u2)), 1))

# Across one row of the screen, the finest of the two steps is what textureGrad gets: no place may jump
for yaw in (0.0, 180.0, 90.0, 0.003):
    f = focal1x(411, 600, HIGH) * 2.6  # px
    x = (np.arange(1080) + 0.5 - 540) / f
    ang = (np.radians(yaw) + np.arctan(x)) / (2 * np.pi)
    s1, s2 = np.diff(ang % 1), np.diff((ang + 0.5) % 1 - 0.5)
    g = np.where(np.abs(s1) < np.abs(s2), s1, s2)
    check(f"no seam, facing {yaw:g}", 0 < g.min() and g.max() / g.min() < 1.5, f"{g.min() * WIDTH:.2f} to {g.max() * WIDTH:.2f} texels a pixel")

# ---------------------------------------------------------------------------------------------- 2. zoom

for wide in (411, 360, 480):
    for tall in (180, 420, 700, 900):
        f = focal1x(wide, tall, HIGH)
        across = math.degrees(2 * math.atan(wide / 2 / f))
        fits = math.degrees(2 * math.atan(wide / tall * math.tan(math.radians(HIGH / 2))))
        ok = 38 - 1e-9 <= across <= 60 + 1e-9 and (not 38 < fits < 60 or abs(across - fits) < 1e-9)
        for ppd in (17, 21, 40):
            z = max_zoom(ppd, f)
            want = 1.2 * ppd / (f * math.pi / 180)
            ok = ok and 2 <= z <= 4 and (not 2 < want < 4 or abs(z - want) < 1e-9)
        check(f"zoom, {wide} x {tall} dp", ok, f"across {across:.1f}, limits " + ", ".join(f"{max_zoom(p, f):.2f}" for p in (17, 21, 40)))

lo, hi, give = math.log(C["ZOOM_OUT"]), math.log(2.4), C["ZOOM_GIVE"]
xs = np.linspace(lo - 1, hi + 1, 4001)
ys = np.array([soft(x, lo, hi, give) for x in xs])
step = np.diff(ys) / np.diff(xs)
check("soft ends: no step, no turning back, an end", step.min() > 0 and step.max() < 1 + 1e-9 and np.abs(np.diff(step)).max() < 0.01
      and ys.min() > lo - give and ys.max() < hi + give)
check("looking up and down never passes 80", C["TILT_END"] == 80 and C["PAST_EDGE"] == 10)
same(VIEW, "val end = PanoView.TILT_END - PanoView.TILT_GIVE", "(pano.topDeg + PanoView.PAST_EDGE).coerceIn(0.0, end)")

# ---------------------------------------------------------------------------------------------- 3. the picture under the finger


def onto(yaw, tilt, roll, focal, rel, elevation):
    """Where the picture shows a direction: the sums of PANO_VERT, dp from the middle."""
    r, e = math.radians(rel), math.radians(elevation)
    p = (math.sin(r) * math.cos(e), math.cos(r) * math.cos(e), math.sin(e))
    ca, sa, cb, sb = math.cos(math.radians(yaw)), math.sin(math.radians(yaw)), math.cos(math.radians(tilt)), math.sin(math.radians(tilt))
    x, y, z = p[0] * ca - p[1] * sa, p[0] * sa + p[1] * ca, p[2]
    y, z = y * cb + z * sb, -y * sb + z * cb
    c, s = math.cos(math.radians(roll)), math.sin(math.radians(roll))
    return (x * c - z * s) / y * focal, -(x * s + z * c) / y * focal


same(
    BOX,
    "vec3 q=vec3(v.x*ca-v.y*sa,v.x*sa+v.y*ca,v.z);q=vec3(q.x,q.y*cb+q.z*sb,-q.y*sb+q.z*cb);",
    "vec2 s=vec2(q.x*Ro.x-q.z*Ro.y,q.x*Ro.y+q.z*Ro.x);",
    "gl_Position=vec4(2.*Fo/Vw.x*s.x,(1.-2.*Cy/Vw.y)*q.y+2.*Fo/Vw.y*s.y,q.y-.02,q.y);",
)
same(
    VIEW,
    "PanoView.ray(x - vw / 2, y - middleY(), focalNow(), rollNow())",
    "if (far <= 0) return PanoView.aim(rel, elevation, ray)",
    "val q = turnFor(what[0], what[1], what[2], rayAt(x, y))",
    "c.vw / 2 + (x * cos(c.roll) - up * sin(c.roll)) / near * c.focal",
    "c.cy - (x * sin(c.roll) + up * cos(c.roll)) / near * c.focal",
)
worst = 0.0
for _ in range(4000):
    f = rng.uniform(300, 1200)
    yaw, tilt, roll = rng.uniform(-400, 400), rng.uniform(-60, 60), rng.uniform(-180, 180)
    x, y = rng.uniform(-200, 200), rng.uniform(-300, 300)
    got = onto(yaw, tilt, roll, f, *direction(yaw, tilt, ray(x, y, f, roll)))
    worst = max(worst, abs(got[0] - x), abs(got[1] - y))
check("a point, its direction, and the point again", worst < 1e-6, f"{worst:.1e} dp")

# A pinch: the middle of the fingers moves, the zoom changes in small steps, and the thing stays under it
worst = jump = 0.0
for _ in range(300):
    f = focal1x(411, 600, HIGH)
    roll = float(rng.choice([0, 0, 90, -90, rng.uniform(-180, 180)]))
    yaw, tilt, x, y = rng.uniform(-180, 180), rng.uniform(-30, 30), rng.uniform(-150, 150), rng.uniform(-200, 200)
    target = direction(yaw, tilt, ray(x, y, f, roll))
    if abs(target[1]) > 45:
        continue
    fx, fy, grow = rng.uniform(-2, 2), rng.uniform(-2, 2), rng.uniform(0.98, 1.03)
    for _ in range(30):
        under = direction(yaw, tilt, ray(x, y, f, roll))
        x, y, f = clamp(x + fx, -200, 200), clamp(y + fy, -260, 260), clamp(f * grow, 300, 1500)
        was = yaw, tilt
        yaw, tilt = aim(*under, ray(x, y, f, roll))
        jump = max(jump, abs(yaw - was[0]), abs(tilt - was[1]))
    if abs(tilt) < 80:
        got = onto(yaw, tilt, roll, f, *target)
        worst = max(worst, abs(got[0] - x), abs(got[1] - y))
check("pinch: the point stays between the fingers", worst < 0.01, f"{worst:.1e} dp after 30 steps, no step over {jump:.1f} degrees")

yaw, tilt = aim(*direction(359.9, 5, ray(-150, 0, 500, 0)), ray(150, 0, 500, 0))
check("across the start of the scan nothing jumps", abs(yaw - 359.9) < 60 and yaw < 359.9, f"{yaw:.1f}")

# ---------------------------------------------------------------------------------------------- 4. looking around

same(
    MOTION,
    "val tilt = Math.toDegrees(atan2(-r[6].toDouble(), r[7].toDouble()))",
    "val s = 1 - exp(-dt / SPEED_S)",
    "val tau = SMOOTH_S * (1 - ((speed - SLOW) / (QUICK - SLOW)).coerceIn(0.0, 1.0))",
    "val a = if (tau < 1e-4) 1.0 else 1 - exp(-dt / tau)",
    "turnOut += (turn - turnOut) * a",
    "val dTurn = if (flat || wasFlat) 0.0 else OrientationTracker.angleDiff(b, bearing)",
)
same(
    VIEW,
    "val turned = (n.turn - (was?.turn ?: 0.0)) / zoom",
    "yaw.shift(turned)",
    "rollRest.start(OrientationTracker.angleDiff(rollNow(), to), 0.0)",
    "private fun rollNow() = rollTo + rollRest.x",
)


def angle(x, y):
    return (x - y + 180) % 360 - 180


def phone(bearing, elevation, roll):
    """Android's matrix, rows east, north, up; columns the phone's right, top and front. Tilted `roll` clockwise as one sees it."""
    b, e, k = math.radians(bearing), math.radians(elevation), math.radians(roll)
    ahead = np.array([math.sin(b) * math.cos(e), math.cos(b) * math.cos(e), math.sin(e)])
    right = np.array([math.cos(b), -math.sin(b), 0.0])
    top = np.cross(right, ahead)
    return np.stack([right * math.cos(k) - top * math.sin(k), top * math.cos(k) + right * math.sin(k), -ahead], axis=1)


def said(m):
    """bearing, elevation and roll, as OrientationTracker.forward and RoomMotion read them."""
    f = -m[:, 2]
    return math.degrees(math.atan2(f[0], f[1])), math.degrees(math.asin(clamp(f[2], -1, 1))), math.degrees(math.atan2(-m[2, 0], m[2, 1]))


worst = 0.0
for roll in (0, 90, -90, 37, 180):
    for bearing, elevation in ((0, 0), (200, 40), (-90, -55)):
        got = said(phone(bearing, elevation, roll))
        worst = max(worst, abs(angle(got[0], bearing)), abs(got[1] - elevation), abs(angle(got[2], roll)))
        # The horizon in the phone's own picture: two directions of the same height left and right are level in the room
        for side in (-15, 15):
            sx, sy = onto(10, 0, got[2], 500, 10 + side, 0)
            r = math.radians(roll)  # the screen itself lies tilted by roll: turn its points into the person's eyes
            level = sx * math.sin(r) + sy * math.cos(r)
            worst = max(worst, abs(level) / 100)
check("the horizon is level at 0, 90, -90 and between", worst < 1e-6, f"{worst:.1e}")

# A session: the phone starts anywhere, trembles, turns fast, stops
hz = 200
t = np.arange(0, 6, 1 / hz)
truth = np.where(t < 1, 0, np.where(t < 2, 90 * (t - 1), 90.0)) + 0.15 * np.sin(2 * np.pi * 8 * t)
for zoom in (1.0, 2.0):
    shown = start = 73.0  # what a drag left on the screen
    out = turn = speed = last_out = 0.0
    before = 311 + truth[0]
    seen = []
    for k in range(1, len(t)):
        b = 311 + truth[k]
        dturn = angle(b, before)
        before = b
        turn += dturn
        speed += (dturn * hz - speed) * (1 - math.exp(-1 / hz / M["SPEED_S"]))
        tau = M["SMOOTH_S"] * (1 - clamp((abs(speed) - M["SLOW"]) / (M["QUICK"] - M["SLOW"]), 0, 1))
        out += (turn - out) * (1.0 if tau < 1e-4 else 1 - math.exp(-1 / hz / tau))
        shown += (out - last_out) / zoom
        last_out = out
        seen.append(shown)
    seen = np.array(seen)
    lag = np.abs((seen - start) * zoom - (truth[1:] - truth[0]))[int(1.3 * hz):int(1.95 * hz)].max()
    check(f"look around at {zoom:g}x: no jump, no lag, right angle", abs(seen[0] - start) < 0.3 and np.abs(np.diff(seen)).max() < 1.0 / zoom
          and lag < 0.05 and abs((seen[-1] - start) * zoom - 90) < 0.5, f"first step {abs(seen[0] - start):.3f}, behind by {lag:.3f} degrees")

check("the sensor runs at 200 a second and pauses after a minute", M["PERIOD_US"] == 5000 and M["PAUSE_NS"] == 60e9 and M["FLAT"] == 65)
check("8 ms between two frames, one step lower over 12", V["MIN_FRAME_SHARP_NS"] == 8e6 and V["SLOW_SHARP_MS"] == 12)
check("fades: 200 ms, and a cut under 100", V["FADE_MS"] == 200 and V["CUT_MS"] < 100)


# ---------------------------------------------------------------------------------------------- 5. a room, and its distance map

TOP, HIGH = 32.0, 61.875
EYE = np.array([0.0, 0.0, 1.5])
LOW, FAR = np.array([-1.7, -1.5, 0.0]), np.array([2.9, 2.6, 2.6])
THINGS = {  # from, to, colour
    "bed": ((0.9, 0.9, 0), (2.9, 2.6, 0.55), (150, 165, 190)), "pillow": ((2.35, 1.05, 0.55), (2.8, 2.45, 0.72), (235, 235, 230)),
    "head": ((2.8, 0.8, 0), (2.9, 2.6, 1.15), (110, 75, 50)), "wardrobe": ((-1.7, 1.5, 0), (-0.6, 2.6, 2.05), (176, 140, 100)),
    "desk": ((-1.7, -1.1, 0.7), (-1.05, 0.4, 0.76), (205, 180, 140)), "side": ((-1.7, -1.1, 0), (-1.1, -1.0, 0.7), (190, 165, 125)),
    "screen": ((-1.55, -0.65, 0.86), (-1.5, -0.05, 1.22), (60, 110, 170)), "foot": ((-1.6, -0.42, 0.76), (-1.45, -0.28, 0.86), (60, 60, 65)),
    "night": ((2.4, 0.3, 0), (2.9, 0.75, 0.5), (140, 95, 65)), "lamp": ((2.58, 0.45, 0.5), (2.72, 0.6, 0.75), (90, 90, 90)),
    "shade": ((2.5, 0.38, 0.75), (2.8, 0.68, 1.0), (250, 225, 170)),
}


def paint(p, n, what):
    """Colours that show how flat and how square things are: planks, a rug, a window, a door, stripes, cupboard doors."""
    c = np.tile(np.array([222, 214, 198.0]), (len(p), 1))
    x, y, z = p.T
    room = what == 0
    ground, top = room & (n[:, 2] > 0.5), room & (n[:, 2] < -0.5)
    c[ground] = (165, 115, 75) * (0.8 + 0.2 * np.sin(np.floor(x[ground] / 0.14) * 12.9))[:, None]
    c[ground & (np.abs((x / 0.14) % 1) < 0.06)] = (80, 55, 35)
    c[ground & (np.abs(x - 0.1) < 0.9) & (np.abs(y - 1.0) < 0.75)] = (70, 110, 115)
    c[top] = 238
    side = room & ~ground & ~top
    c[side & (z < 0.1)] = 245
    ahead, back, right = side & (n[:, 1] < -0.5), side & (n[:, 1] > 0.5), side & (n[:, 0] < -0.5)
    c[ahead & (x > -0.06) & (x < 0.86) & (z > 0.94) & (z < 2.16)] = 250
    c[ahead & (((x > 0) & (x < 0.38)) | ((x > 0.42) & (x < 0.8))) & (((z > 1) & (z < 1.53)) | ((z > 1.57) & (z < 2.1)))] = (40, 60, 95)
    c[back & (x > 0.52) & (x < 1.53) & (z < 2.1)] = (120, 85, 60)
    c[back & (x > 0.6) & (x < 1.45) & (z < 2.03)] = (190, 150, 110)
    c[right & (np.abs(y + 0.6) < 0.45) & (np.abs(z - 1.55) < 0.33)] = (40, 35, 30)
    c[right & (np.abs(y + 0.6) < 0.4) & (np.abs(z - 1.55) < 0.28)] = (210, 120, 70)
    for k, (name, (_, _, colour)) in enumerate(THINGS.items(), 1):
        m = what == k
        c[m] = colour
        if name == "bed":
            c[m & (np.floor(x * 6) % 2 == 0) & (n[:, 2] > 0.5)] *= 0.72
        if name == "wardrobe":
            c[m & (np.abs(x + 1.15) < 0.012) & (np.abs(n[:, 1]) > 0.5)] *= 0.35
    return c / 255


def cast(d, eye=EYE):
    """Colour and distance of what a look from the eye meets."""
    n = len(d)
    with np.errstate(all="ignore"):
        t = np.where(d > 0, (FAR - eye) / d, np.where(d < 0, (LOW - eye) / d, 1e9))
        k = t.argmin(1)
        best, what = t.min(1), np.zeros(n, int)
        nor = np.zeros((n, 3))
        nor[np.arange(n), k] = -np.sign(d[np.arange(n), k])
        for i, (a, b, _) in enumerate(THINGS.values(), 1):
            ta, tb = (np.array(a) - eye) / d, (np.array(b) - eye) / d
            lo_, hi_ = np.minimum(ta, tb), np.maximum(ta, tb)
            k, t0 = lo_.argmax(1), lo_.max(1)
            m = np.nonzero((t0 < hi_.min(1)) & (t0 > 0.01) & (t0 < best))[0]
            best[m], what[m], nor[m] = t0[m], i, 0
            nor[m, k[m]] = -np.sign(d[m, k[m]])
    lit = (0.4 + 0.6 * np.abs((nor * d).sum(1))) * 1.1 / (1 + 0.05 * best**2)
    return np.clip(paint(eye + d * best[:, None], nor, what) * lit[:, None], 0, 1), best


def ways(w, h, edges=False):
    """The way to each pixel; with `edges` the rows reach both ends of the band, as those of the grid."""
    a = np.radians((np.arange(w) + 0.5) * 360 / w)
    e = np.radians(TOP - (np.arange(h) / (h - 1) if edges else (np.arange(h) + 0.5) / h) * HIGH)
    a, e = np.meshgrid(a, e)
    return np.stack([np.sin(a) * np.cos(e), np.cos(a) * np.cos(e), np.sin(e)], -1)


def blur(x, s):
    n = int(3 * s) + 1
    k = np.exp(-0.5 * (np.arange(-n, n + 1) / s) ** 2)
    k /= k.sum()
    y = sum(w * np.roll(x, i, 1) for w, i in zip(k, range(-n, n + 1)))
    p = np.pad(y, ((n, n), (0, 0)), "edge")
    return sum(w * p[n + i:n + i + len(x)] for w, i in zip(k, range(-n, n + 1)))


def as_measured(r):
    """What a depth model makes of it: soft edges, waves of some percent, a little noise, and places it says nothing about."""
    g = np.random.default_rng(1)

    def waves(s):
        z = blur(g.standard_normal(r.shape), s)
        return z / z.std()

    q = blur(1 / r, 1.1) * (1 + 0.022 * waves(45) + 0.010 * waves(12) + 0.004 * waves(2))
    return np.where(waves(9) > 2.3, 0, np.clip(np.round(1000 / q), 0, 65535)).astype(np.uint16)


# ---------------------------------------------------------------------------------------------- 6. RoomShape

same(
    MESH,
    "if (step > EDGE * hi[k] && step > EDGE_SHARE * (high[k] - low[k])) out[k] = if (q[k] - lo[k] < hi[k] - q[k]) lo[k] else hi[k]",
    "val e = (o - v) / (SMOOTH * v)",
    "s += o * c * c",
    "if (nz[k] * up > 0.85f && z * up < -0.35f) {",
    "abs((dx[k] * ux + dy[k] * uy) / near[k] - far) < 0.05 + 0.04 / near[k] && -(nx[k] * ux + ny[k] * uy) > 0.85",
    "return abs(reach(p, k) - r) / (SNAP + SNAP_FAR * r)",
    "val part = (2 - 2 * best[k]).coerceIn(0f, 1f)",
    "column[gh - 3]",
    "near[k] = 1 / min(1 / near[k], min(wall[i] / level[j], end))",
    "if (step <= JUMP_PART * max(near[o], near[k])) return false",
    "if (abs(1 / near[o] - 1 / near[k]) <= JUMP + JUMP_FAR / max(near[o], near[k])) return false",
    "return step > JUMP_CALM * min(abs(near[k] - near[before]), abs(near[after] - near[o]))",
    "val q = near[a] + if (abs(grows) < 0.06f * near[a]) (part * grows).toFloat() else 0f",
    "s += min(LEAN, LEAN_PART * round[Math.floorMod(b + k, LEANS)])",
    "t += max(0.03, -0.5 * gap)",
    "if (deep > HIDE_LEAST && was < 4 * HIDE_STEP && -gap < 4 * HIDE_STEP) return true",
)


def cell(x, down, right):
    """The cell so many rows down and columns on: round from left to right, the last row goes on."""
    return np.roll(x, -right, 1)[np.clip(np.arange(len(x)) + down, 0, len(x) - 1)]


def fill(q):
    h, w = q.shape
    if h == w == 1:
        return q
    h2, w2 = (h + 1) // 2, (w + 1) // 2
    j, i = np.indices(q.shape)
    total, n = np.zeros((h2, w2)), np.zeros((h2, w2))
    np.add.at(total, (j // 2, i // 2), q)
    np.add.at(n, (j // 2, i // 2), q > 0)
    small = total / np.maximum(n, 1)
    if (n == 0).any():
        small = fill(small)
    y, x = np.clip((j + 0.5) / 2 - 0.5, 0, h2 - 1), (i + 0.5) / 2 - 0.5
    b, a = np.minimum(y.astype(int), max(0, h2 - 2)), np.floor(x).astype(int)
    g, f, c = y - b, x - a, np.minimum(b + 1, h2 - 1)
    up = (small[b, a % w2] * (1 - f) + small[b, (a + 1) % w2] * f) * (1 - g) + (small[c, a % w2] * (1 - f) + small[c, (a + 1) % w2] * f) * g
    return np.where(q > 0, q, up)


def reach_of(q, steps, pick):
    for down, right in ((0, 1), (1, 0)):
        q = pick([cell(q, down * k, right * k) for k in steps], 0)
    return q


def sharpen(q):
    for _ in range(2):
        lo_, hi_ = reach_of(q, range(-3, 4), np.min), reach_of(q, range(-3, 4), np.max)
        low, high = reach_of(lo_, (-4, 0, 4), np.min), reach_of(hi_, (-4, 0, 4), np.max)
        step = hi_ - lo_
        q = np.where((step > S["EDGE"] * hi_) & (step > S["EDGE_SHARE"] * (high - low)), np.where(q - lo_ < hi_ - q, lo_, hi_), q)
    return q


def smooth(q):
    for step in (1, 2, 4):
        s, n = q.copy(), np.ones_like(q)
        for y in (-1, 0, 1):
            for x in (-1, 0, 1):
                if x or y:
                    o = cell(q, y * step, x * step)
                    c = np.maximum(0, 1 - ((o - q) / (S["SMOOTH"] * q)) ** 2) ** 2
                    s, n = s + o * c, n + c
        q = s / n
    return q


class Shape:
    def __init__(self, mm):
        raw = np.where((mm >= S["MM_LEAST"]) & (mm <= S["MM_MOST"]), 1000.0 / np.maximum(mm, 1), 0)
        self.soft = fill(raw)
        full = smooth(sharpen(self.soft))
        h, w = full.shape
        self.gw = int(S["COLUMNS"]) if w >= S["COLUMNS"] else int(S["SIDES"])
        self.gh = int(np.clip(round(HIGH * self.gw / 360) + 1, 16, 257))
        self.d = ways(self.gw, self.gh, True)
        rows = np.minimum(np.arange(self.gh) * h // (self.gh - 1), h - 1)
        self.q = full[rows][:, ((np.arange(self.gw) + 0.5) * w / self.gw).astype(int)]
        self.normals()
        self.find_planes()
        self.snap()
        self.close()
        self.normals()
        self.find_jumps()
        self.clearance()
        self.weave()

    def at(self):
        return self.d / self.q[..., None]

    def normals(self):
        p, q, n = self.at(), self.q, int(S["SPAN"])

        def along(down, right):
            out = []
            for k in (1, -1):
                o = cell(q, k * down, k * right)
                out.append(np.where((np.abs(o - q) < S["STEEP"] * q)[..., None], cell(p, k * down, k * right), p))
            return out[0] - out[1]

        c = np.cross(along(0, n), along(n, 0))
        l = np.linalg.norm(c, axis=-1, keepdims=True)
        c = np.where(l > 1e-9, c / np.maximum(l, 1e-9), -self.d)
        self.n = np.where((c * self.d).sum(-1, keepdims=True) > 0, -c, c)

    def find_planes(self):
        d, q, n = self.d, self.q, self.n
        area = 2 * np.pi / self.gw * np.radians(HIGH) / (self.gh - 1) * np.sqrt(1 - d[..., 2] ** 2) / q**2 / np.maximum(0.2, -(n * d).sum(-1))
        self.planes = []
        z = d[..., 2] / q
        for up in (1, -1):
            m = (n[..., 2] * up > 0.85) & (z * up < -0.35)
            hist = np.histogram(-z[m] * up, bins=100, range=(0, 4), weights=area[m])[0]
            total = np.convolve(hist, [1, 1, 1], "same")
            while total.max() >= S["LEVEL_AREA"]:
                k = int(total.argmax())
                b = np.arange(max(0, k - 1), min(99, k + 1) + 1)
                self.planes.append((np.array([0, 0, float(up)]), (hist[b] * (b + 0.5) * 0.04).sum() / total[k]))
                total[max(0, k - 4):k + 5] = 0
        turns, distances = int(S["TURNS"]), int(S["DISTANCES"])
        m = np.zeros(q.shape, bool)
        m[::2, ::2] = True
        m &= np.abs(n[..., 2]) < 0.4
        p, n, a, r = self.at()[m][:, :2], n[m][:, :2], area[m], 1 / q[m]
        axis = None
        for _ in range(int(S["MOST_WALLS"])):
            if len(a) < 15:
                break
            votes = np.zeros((turns, distances))
            b = np.round(np.arctan2(-n[:, 0], -n[:, 1]) * turns / (2 * np.pi)).astype(int)
            for s in range(-4, 5):
                t = (b + s) % turns
                f = p[:, 0] * np.sin(2 * np.pi * t / turns) + p[:, 1] * np.cos(2 * np.pi * t / turns)
                ok = (f > 0.2) & (f < 9.9)
                np.add.at(votes, (t[ok], (f[ok] / 0.05).astype(int)), 4 * a[ok])
            three = votes[:, :-2] + votes[:, 1:-1] + votes[:, 2:]
            if three.max() < S["WALL_AREA"]:
                break
            t, k = np.unravel_index(three.argmax(), three.shape)
            turn, f, on = 2 * np.pi * t / turns, (k + 1.5) * 0.05, None
            for _ in range(4):
                u = np.array([np.sin(turn), np.cos(turn)])
                found = (np.abs(p @ u - f) < 0.05 + 0.04 * r) & (-(n @ u) > 0.85)
                if found.sum() < 8:
                    break
                on = found
                w, xy = a[on], p[on]
                g = np.linalg.solve((xy * w[:, None]).T @ xy + 1e-9 * np.eye(2), (xy * w[:, None]).sum(0))
                f, turn = 1 / max(np.hypot(*g), 1e-3), np.arctan2(*g)
            axis = turn if axis is None else axis
            off = (turn - axis + np.pi / 4) % (np.pi / 2) - np.pi / 4
            turn -= off if abs(off) < S["SQUARE"] else 0
            u = np.array([np.sin(turn), np.cos(turn)])
            if on is not None:
                f = np.average(p[on] @ u, weights=a[on])
            if f > 0.2:
                self.planes.append((np.array([-u[0], -u[1], 0]), f))
            left = ~((np.abs(p @ u - f) < 0.08 + 0.06 * r) & (-(n @ u) > 0.8))
            if left.all():
                break
            p, n, a, r = p[left], n[left], a[left], r[left]

    def snap(self):
        q, r = self.q, 1 / self.q
        c = [-(self.d @ n) for n, _ in self.planes]
        to = [np.where(k > 0.05, f / np.maximum(k, 0.05), 1000) for k, (_, f) in zip(c, self.planes)]
        miss = [np.abs(t - r) / (S["SNAP"] + S["SNAP_FAR"] * r) for t in to]
        best, flat = np.full(q.shape, 9.0), np.full(q.shape, -1)
        for i, (n, _) in enumerate(self.planes):
            m = (self.n @ n > 0.8) & (miss[i] < np.minimum(best, 1))
            best[m], flat[m] = miss[i][m], i
        for _ in range(4):
            was = flat.copy()
            for down, right in ((0, 1), (0, -1), (1, 0), (-1, 0)):
                o = cell(was, down, right)
                for i in range(len(self.planes)):
                    m = (was < 0) & (o == i) & (miss[i] < np.minimum(best, 0.8))
                    best[m], flat[m] = miss[i][m], i
        for i in range(len(self.planes)):
            m = flat == i
            q[m] += (1 / to[i][m] - q[m]) * np.clip(2 - 2 * best[m], 0, 1)
        self.flat = flat

    def close(self):
        z = np.sort((self.d[..., 2] / self.q).ravel())
        low = min([z[int(len(z) * 0.01)]] + [-f for n, f in self.planes if n[2] > 0.5])
        high = max([f for n, f in self.planes if n[2] < -0.5] or [z[int(len(z) * 0.995)]])
        self.ground, self.ceiling = clamp(low, -2.2, -0.9), clamp(high, 0.5, 3.5)
        level = np.sqrt(1 - self.d[..., 2] ** 2)
        out = np.sort(level / self.q, 0)[self.gh - 3]
        self.wall = np.median([np.roll(out, k) for k in range(-3, 4)], 0)
        s = self.d[..., 2]
        end = np.where(s < 0, self.ground / np.minimum(s, -1e-6), self.ceiling / np.maximum(s, 1e-6))
        self.q = 1 / np.minimum(1 / self.q, np.minimum(self.wall / level, end))
        a = (np.arange(self.gw) + 0.5) * 2 * np.pi / self.gw
        k = int(self.gw * 0.03)
        xy = np.sort(np.stack([np.sin(a), np.cos(a)]) * self.wall, 1)
        self.lo, self.hi = np.array([*xy[:, k], self.ground]), np.array([*xy[:, self.gw - 1 - k], self.ceiling])

    def find_jumps(self):
        q, self.jump = self.q, []
        for down, right in ((0, 1), (1, 0)):
            o, before, after = cell(q, down, right), cell(q, -down, -right), cell(q, 2 * down, 2 * right)
            step, large = np.abs(o - q), np.maximum(o, q)
            one = (self.flat >= 0) & (self.flat == cell(self.flat, down, right))
            self.jump.append(~one & (step > S["JUMP_PART"] * large) & (np.abs(1 / o - 1 / q) > S["JUMP"] + S["JUMP_FAR"] / large)
                             & (step > S["JUMP_CALM"] * np.minimum(np.abs(q - before), np.abs(after - o))))
        self.jump[1][-1] = False

    def clearance(self):
        n = int(S["LEANS"])
        b = np.arange(self.gw) * n // self.gw
        closest = np.array([(1 / self.q[:, b == k]).min() for k in range(n)])
        near = np.min([np.roll(closest, k) for k in range(-7, 8)], 0)
        self.leans = np.mean([np.roll(np.minimum(S["LEAN"], S["LEAN_PART"] * near), k) for k in range(-4, 5)], 0)

    def lean(self, yaw, tilt):
        n = len(self.leans)
        x = (yaw / 360) % 1 * n - 0.5
        i = math.floor(x)
        s = (x - i) ** 2 * (3 - 2 * (x - i))
        return unit(yaw, tilt) * (self.leans[i % n] * (1 - s) + self.leans[(i + 1) % n] * s)

    def far(self, rel, el):
        row, col = (TOP - el) / HIGH * (self.gh - 1), (rel / 360) % 1 * self.gw - 0.5
        i = math.floor(col)
        f = col - i
        if row < 0 or row > self.gh - 1:
            s = math.sin(math.radians(el))
            side = self.wall[(i if f < 0.5 else i + 1) % self.gw] / max(math.cos(math.radians(el)), 1e-3)
            return min(side, self.ground / min(s, -1e-6) if s < 0 else self.ceiling / max(s, 1e-6))
        j = min(int(row), self.gh - 2)
        g, a, b = row - j, i % self.gw, (i + 1) % self.gw
        if self.jump[0][j, a] or self.jump[0][j + 1, a] or self.jump[1][j, a] or self.jump[1][j, b]:
            return 1 / self.q[j if g < 0.5 else j + 1, a if f < 0.5 else b]
        q = self.q
        return 1 / ((q[j, a] * (1 - f) + q[j, b] * f) * (1 - g) + (q[j + 1, a] * (1 - f) + q[j + 1, b] * f) * g)

    def place(self, rel, el):
        j, i = round((TOP - el) / HIGH * (self.gh - 1)), int((rel / 360) % 1 * self.gw)
        return unit(rel, el) / np.sort([self.q[clamp(j + y, 0, self.gh - 1), (i + x) % self.gw] for y in range(-2, 3) for x in range(-2, 3)])[12]

    def behind(self, p):
        level = math.hypot(p[0], p[1])
        return math.hypot(level, p[2]) - self.far(math.degrees(math.atan2(p[0], p[1])), math.degrees(math.atan2(p[2], level)))

    def hit(self, start, way):
        t = 0.0
        gap = self.behind(start)
        for _ in range(int(S["HIT_STEPS"])):
            was = t
            t += max(0.03, -0.5 * gap)
            gap = self.behind(start + way * t)
            if gap >= 0:
                a, b = was, t
                for _ in range(12):
                    m = (a + b) / 2
                    a, b = (a, m) if self.behind(start + way * m) >= 0 else (m, b)
                return start + way * b
        return None

    def hides(self, mark, start):
        way = start - mark
        long = np.linalg.norm(way)
        if long < 0.2:
            return False
        step, was, deep, t = S["HIDE_STEP"] / long, -1.0, 0.0, 0.12 / long
        while t < 1:
            p = mark + way * t
            if abs(p[0]) > self.hi[0] - self.lo[0] + 2 or abs(p[1]) > self.hi[1] - self.lo[1] + 2:
                return False
            gap = self.behind(p)
            if gap > 0:
                deep = max(deep, gap)
            else:
                if deep > S["HIDE_LEAST"] and was < 4 * S["HIDE_STEP"] and -gap < 4 * S["HIDE_STEP"]:
                    return True
                deep = 0.0
            was = gap
            t += step
        return False

    # ---- triangles

    def way(self, row, column):
        return unit((column + 0.5) * 360 / self.gw, TOP - row * HIGH / (self.gh - 1))

    def crossing(self, j, i, down, right):
        h, w = self.soft.shape

        def look(row, column):
            y, x = clamp(row * h / (self.gh - 1) - 0.5, 0, h - 1.001), (column + 0.5) * w / self.gw - 0.5
            b, a = int(y), math.floor(x)
            g, f, l, r, q = y - b, x - a, a % w, (a + 1) % w, self.soft
            return (q[b, l] * (1 - f) + q[b, r] * f) * (1 - g) + (q[b + 1, l] * (1 - f) + q[b + 1, r] * f) * g

        a, b = self.q[j, i % self.gw], self.q[j + down, (i + right) % self.gw]
        half, up = (a + b) / 2, 1 if b > a else -1
        was = (look(j, i) - half) * up
        if was > 0:
            return 0.1
        for k in range(1, 5):
            v = (look(j + down * k / 4, i + right * k / 4) - half) * up
            if v > 0:
                return clamp((k - 1 + was / min(was - v, -1e-9)) / 4, 0.1, 0.9)
            was = v
        return 0.9

    def weave(self):
        gh, gw = self.gh, self.gw
        p = self.at()
        points, normal, kind, tri = [p.reshape(-1, 3)], [self.n.reshape(-1, 3)], [np.ones(gh * gw)], []
        k = np.arange(gh * gw).reshape(gh, gw)
        a, b, c, d = k[:-1], cell(k, 0, 1)[:-1], cell(k, 1, 1)[:-1], k[1:]
        x, y = self.jump
        cuts = x[:-1].astype(int) + cell(y, 0, 1)[:-1] + x[1:] + y[:-1]
        whole, q = cuts < 2, self.q.ravel()
        a, b, c, d = a[whole], b[whole], c[whole], d[whole]
        first = (np.abs(q[a] - q[c]) < np.abs(q[b] - q[d]))[:, None]
        tri += [np.where(first, np.stack([a, d, c], 1), np.stack([a, d, b], 1)), np.where(first, np.stack([a, c, b], 1), np.stack([b, d, c], 1))]
        self.cuts = np.argwhere(~whole)
        new, new_n, new_t, n = [], [], [], gh * gw
        for j, i in self.cuts:
            corner = [(j, i), (j, i + 1), (j + 1, i + 1), (j + 1, i)]
            cut = [x[j, i], y[j, (i + 1) % gw], x[j + 1, i], y[j, i]]
            group = [0, 1, 2, 3]
            for s in range(4):
                if not cut[s]:
                    u, v = group[s], group[(s + 1) % 4]
                    group = [min(u, v) if g in (u, v) else g for g in group]
            sides = [(j, i, 0, 1), (j, i + 1, 1, 0), (j + 1, i, 0, 1), (j, i, 1, 0)]
            part = [self.crossing(*o) if cut[s] else 0.5 for s, o in enumerate(sides)]
            on = [(o[0] + o[2] * t, o[1] + o[3] * t) for o, t in zip(sides, part)]
            middle = self.way(*np.mean(on, 0))

            def side(s, me):
                r, m = corner[me], corner[(s + 1) % 4 if me == s else s]
                if not cut[s]:
                    return (p[r[0], r[1] % gw] + p[m[0], m[1] % gw]) / 2
                mine = self.q[r[0], r[1] % gw]
                grows = mine - self.q[clamp(2 * r[0] - m[0], 0, gh - 1), (2 * r[1] - m[1]) % gw]
                t = abs(on[s][0] - r[0]) + abs(on[s][1] - r[1])
                return self.way(*on[s]) / (mine + (t * grows if abs(grows) < 0.06 * mine else 0))

            for me in range(4):
                mean = np.mean([self.q[corner[o][0], corner[o][1] % gw] for o in range(4) if group[o] == group[me]])
                own = k[corner[me][0], corner[me][1] % gw]
                new += [side((me + 3) % 4, me), middle / mean, side(me, me)]
                new_n += [self.n.reshape(-1, 3)[own]] * 3
                new_t += [(own, n, n + 1), (own, n + 1, n + 2)]
                n += 3
        if new:
            points.append(np.array(new)); normal.append(np.array(new_n)); kind.append(np.ones(len(new))); tri.append(np.array(new_t))
        # the shell
        m = int(S["SIDES"])
        t = np.radians((np.arange(m) + 0.5) * 360 / m)
        out = np.stack([np.sin(t), np.cos(t)], 1) * self.wall.reshape(m, -1).max(1)[:, None]
        v = np.roll(out, -1, 0) - np.roll(out, 1, 0)
        v = np.stack([-v[:, 1], v[:, 0]], 1)
        v *= -np.sign((v * out).sum(1, keepdims=True)) / np.maximum(np.linalg.norm(v, axis=1, keepdims=True), 1e-6)
        lo_, hi_ = self.ground, self.ceiling
        ring = lambda f, z: np.concatenate([out * f, np.full((m, 1), z)], 1)
        rings = (0, 0.4, 0.7, 0.9, 1)
        for rows, light, way in (
            ([ring(f, lo_) for f in rings], (1, 1, 1, 0.85, 0.55), np.tile([0, 0, 1.0], (m, 1))),
            ([ring(1, lo_ + (hi_ - lo_) * f) for f in (0, 0.1, 0.5, 0.9, 1)], (0.55, 0.85, 0.95, 0.9, 0.75), np.concatenate([v, np.zeros((m, 1))], 1)),
            ([ring(f, hi_) for f in rings], (0.9, 0.9, 0.9, 0.8, 0.6), np.tile([0, 0, -1.0], (m, 1))),
        ):
            s, o = np.arange(m), (np.arange(m) + 1) % m
            for r in range(4):
                e, f = n + r * m, n + (r + 1) * m
                tri += [np.stack([e + s, f + s, f + o], 1), np.stack([e + s, f + o, e + o], 1)]
            points += rows; normal.append(np.tile(way, (5, 1))); kind.append(np.repeat(light, m) / 2)
            n += 5 * m
        # below the picture
        last = p[-1]
        down = np.concatenate([last[:, :2], np.full((gw, 1), lo_)], 1)
        way = np.concatenate([-last[:, :2] / np.linalg.norm(last[:, :2], axis=1, keepdims=True), np.zeros((gw, 1))], 1)
        s, o = np.arange(gw), (np.arange(gw) + 1) % gw
        ok = ~x[-1] & (last[:, 2] > lo_ + 0.06) & (last[o, 2] > lo_ + 0.06)
        points += [last, down]; normal += [way, way]; kind += [np.full(gw, 0.47), np.full(gw, 0.3)]
        tri += [np.stack([n + s, n + gw + s, n + gw + o], 1)[ok], np.stack([n + s, n + gw + o, n + o], 1)[ok]]
        self.points, self.normal, self.kind, self.tri = map(np.concatenate, (points, normal, kind, tri))


def unit(rel, el):
    a, e = math.radians(rel), math.radians(el)
    return np.array([math.sin(a) * math.cos(e), math.cos(a) * math.cos(e), math.sin(e)])


_, true = cast(ways(1024, 176).reshape(-1, 3))
mm = as_measured(true.reshape(176, 1024))
shape = Shape(mm)
truth = cast(shape.d.reshape(-1, 3))[1].reshape(shape.q.shape)
off = np.abs(1 / shape.q - truth) / truth
check("the surface is where the room is", np.median(off) < 0.015 and np.quantile(off, 0.9) < 0.05,
      f"off by {np.median(off):.1%} in the middle, under {np.quantile(off, 0.9):.1%} for 9 of 10; {(mm == 0).mean():.0%} was not known")
upright = [(round(math.degrees(math.atan2(-n[0], -n[1]))) % 360, f) for n, f in shape.planes if n[2] == 0]
square = [min((a - upright[0][0]) % 90, (upright[0][0] - a) % 90) for a, _ in upright]
walls = {0: 2.6, 90: 2.9, 180: 1.5, 270: 1.7}
found = [min([abs(f - far) for a, f in upright if abs(angle(a, turn)) < 5] or [9]) for turn, far in walls.items()]
check("four flat walls at right angles", max(found) < 0.12 and max(square) <= 1, "off by " + ", ".join(f"{100 * f:.0f}" for f in found) + " cm")
bumps = np.concatenate([(shape.at() @ -n - f)[(shape.flat == i)] for i, (n, f) in enumerate(shape.planes)])
check("and they don't wobble", np.quantile(np.abs(bumps), 0.9) < 0.03, f"9 of 10 cells within {100 * np.quantile(np.abs(bumps), 0.9):.1f} cm of their plane")
check("floor and ceiling", abs(shape.ground + 1.5) < 0.12 and abs(shape.ceiling - 1.1) < 0.12, f"{shape.ground:.2f} and {shape.ceiling:.2f} m from the eye")
check("the budget", len(shape.points) <= 65_000 and len(shape.tri) <= 120_000, f"{len(shape.points)} vertices, {len(shape.tri)} triangles, {len(shape.cuts)} cells cut")

# No skin over a jump: the long sides of triangles, against what the grid itself needs at that distance
pic = shape.tri[(shape.kind[shape.tri] > 0.75).all(1)]
corners = shape.points[pic]
r = np.linalg.norm(corners, axis=2)
gap = r.max(1) - r.min(1)
real = np.argwhere(np.abs(truth - cell(truth, 0, 1)) > 0.5)
kept = sum(1 for j, i in real if not shape.jump[0][j, max(0, i - 2):i + 3].any())
check("no skin over a jump", kept <= 0.05 * len(real) and (gap > 0.5).mean() < 0.002, f"{kept} of {len(real)} true jumps joined, {(gap > 0.5).sum()} long triangles")

# ---------------------------------------------------------------------------------------------- 7. a small renderer: PANO_VERT and MESH_FRAG

same(
    MESH,
    "float back=N.w<.75?.006/(max(q.y,.05)+.06):0.;",
    "(1.-2.*Cy/Vw.y)*q.y+2.*Fo/Vw.y*s.y,q.y-.1+back,q.y);",
    "if(dot(n,normalize(P0-Rc-vD))<mix(-1.01,.04,Cl)||vD.z>Ce-.07+(1.-Ab)*.6)discard;",
    "vec3 pl=(vec3(.043,.063,.055)+pow(b,vec3(Ex)))*.5*(vK>.75?.9:vK*2.);",
    "c*=mix(1.,.80+.22*max(n.z,0.)+.10*abs(dot(n.xy,vec2(.88,.48))),Ab);",
)
same(BOX, "val x = ((out - LEAVE_FROM) / (LEAVE_TO - LEAVE_FROM)).coerceIn(0.0, 1.0)")
same(
    VIEW,
    "val go = ((t - 0.12) / 0.88).coerceIn(0.0, 1.0).pow(1.5)",
    "private fun back() = 15.2 * frame.fit * distance.x",
    "p, az, up + (-el - up) * smooth(t * 2), exp(ln(f) + (ln(f1) - ln(f)) * go), mid + (cy - mid) * smooth(t), t,",
    "e + (out[it] - e) * go }",
    "val fit = 0.15 * sqrt((0..2).sumOf { (hi[it] - lo[it]).pow(2) })",
    "lo[2] + 0.33 * (hi[2] - lo[2])",
)


class Camera:
    """pose(): t = 0 inside, 1 from above. Lengths in px of a view `w` wide, for one of 393 dp."""

    def __init__(self, t, yaw, tilt=0.0, pitch=33.0, w=393, h=852, distance=1.1, across=52.0):
        s6 = lambda v: (lambda x: x**3 * (x * (x * 6 - 15) + 10))(clamp(v, 0, 1))
        lo_, hi_ = shape.lo, shape.hi
        c = np.array([*(lo_[:2] + hi_[:2]) / 2, lo_[2] + 0.33 * (hi_[2] - lo_[2])])
        d = 15.2 * 0.15 * np.linalg.norm(hi_ - lo_) * distance
        go = clamp((t - 0.12) / 0.88, 0, 1) ** 1.5
        e = shape.lean(yaw, tilt)
        self.p = e + (c - unit(yaw, -pitch) * d - e) * go
        self.yaw, self.above, self.w, self.h = math.radians(yaw), t, w, h
        self.pitch = math.radians(tilt + (-pitch - tilt) * s6(2 * t))
        f, f1 = w / 2 / math.tan(math.radians(across / 2)), 880 * w / 393
        self.focal = math.exp(math.log(f) + (math.log(f1) - math.log(f)) * go)
        self.cy = h / 2 + (h * 0.42 - h / 2) * s6(t)

    def see(self, p):
        """To the right, ahead, up."""
        v = np.atleast_2d(p) - self.p
        ca, sa, cb, sb = math.cos(self.yaw), math.sin(self.yaw), math.cos(self.pitch), math.sin(self.pitch)
        y = v[:, 0] * sa + v[:, 1] * ca
        return np.stack([v[:, 0] * ca - v[:, 1] * sa, y * cb + v[:, 2] * sb, -y * sb + v[:, 2] * cb], 1)

    def onto(self, p):
        q = self.see(p)
        return self.w / 2 + q[:, 0] / q[:, 1] * self.focal, self.cy - q[:, 2] / q[:, 1] * self.focal


def raster(cam):
    """Which triangle is in front at each pixel (-1 = none), and the weights of its corners. Near plane 5 cm."""
    out = np.linalg.norm(cam.p)
    x = clamp((out - C["LEAVE_FROM"]) / (C["LEAVE_TO"] - C["LEAVE_FROM"]), 0, 1)
    leave = -1.01 + 1.05 * x * x * (3 - 2 * x)
    middle, n = shape.points[shape.tri].mean(1), shape.normal[shape.tri].mean(1)
    way = cam.p - middle
    n = n / np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-9) * (way / np.linalg.norm(way, axis=1, keepdims=True))
    ids = np.nonzero(n.sum(1) >= leave)[0]
    v = cam.see(shape.points)[shape.tri[ids]]
    ahead = v[..., 1] > 0.05
    whole = ahead.all(1)
    parts, weights, who = [v[whole]], [np.tile(np.eye(3), (whole.sum(), 1, 1))], [ids[whole]]
    for k in np.nonzero(ahead.any(1) & ~whole)[0]:  # cut off what is behind us
        poly = []
        for a in range(3):
            b = (a + 1) % 3
            if ahead[k, a]:
                poly.append(np.eye(3)[a])
            if ahead[k, a] != ahead[k, b]:
                s = (0.0501 - v[k, a, 1]) / (v[k, b, 1] - v[k, a, 1])
                poly.append(np.eye(3)[a] * (1 - s) + np.eye(3)[b] * s)
        for a in range(1, len(poly) - 1):
            w = np.array([poly[0], poly[a], poly[a + 1]])
            parts.append((w @ v[k])[None]); weights.append(w[None]); who.append(ids[k:k + 1])
    v, weights, ids = map(np.concatenate, (parts, weights, who))
    sx, sy, inv = cam.w / 2 + v[..., 0] / v[..., 1] * cam.focal, cam.cy - v[..., 2] / v[..., 1] * cam.focal, 1 / v[..., 1]
    back = np.where(shape.kind[shape.tri[ids, 0]] < 0.75, 0.06, 0.0)
    x0, x1 = (np.clip(f, 0, cam.w - 1).astype(int) for f in (np.floor(sx.min(1)), np.ceil(sx.max(1))))
    y0, y1 = (np.clip(f, 0, cam.h - 1).astype(int) for f in (np.floor(sy.min(1)), np.ceil(sy.max(1))))
    area = (sx[:, 1] - sx[:, 0]) * (sy[:, 2] - sy[:, 0]) - (sx[:, 2] - sx[:, 0]) * (sy[:, 1] - sy[:, 0])
    use = (np.abs(area) > 1e-9) & (sx.max(1) >= 0) & (sx.min(1) < cam.w) & (sy.max(1) >= 0) & (sy.min(1) < cam.h)
    z, front, mix = np.zeros(cam.w * cam.h), np.full(cam.w * cam.h, -1), np.zeros((cam.w * cam.h, 3))
    size, done = np.maximum(x1 - x0, y1 - y0) + 1, 0
    for most in (2, 3, 5, 9, 17, 33, 65, 129, 9999):  # those of one size together
        group = np.nonzero(use & (size <= most) & (size > done))[0]
        done = most
        count = max(1, 3_000_000 // min(most, max(cam.w, cam.h)) ** 2)
        for k in (group[s:s + count] for s in range(0, len(group), count)):
            X, Y = np.broadcast_arrays(x0[k][:, None, None] + np.arange((x1[k] - x0[k]).max() + 1), y0[k][:, None, None] + np.arange((y1[k] - y0[k]).max() + 1)[:, None])
            side = lambda a, b: (sx[k, b] - sx[k, a])[:, None, None] * (Y + 0.5 - sy[k, a][:, None, None]) - (sy[k, b] - sy[k, a])[:, None, None] * (X + 0.5 - sx[k, a][:, None, None])
            w = np.stack([side(1, 2), side(2, 0), side(0, 1)], -1) / area[k][:, None, None, None]
            m = (w >= -1e-7).all(-1) & (X < cam.w) & (Y < cam.h)
            t = k[np.nonzero(m)[0]]
            w, at = w[m] * inv[t], (Y * cam.w + X)[m]
            q = w.sum(1)
            near = 1 / (1 / q + back[t])
            if len(at) == 0:
                continue
            order = np.lexsort((near, at))
            order = order[np.r_[at[order][1:] != at[order][:-1], True]]
            order = order[near[order] > z[at[order]]]
            at, t = at[order], t[order]
            z[at], front[at] = near[order], ids[t]
            mix[at] = np.einsum("na,nab->nb", w[order] / q[order][:, None], weights[t])
    return front.reshape(cam.h, cam.w), mix.reshape(cam.h, cam.w, 3)


def places(front, mix):
    """The place on the surface at each pixel; nan where there is nothing."""
    out = np.full((*front.shape, 3), np.nan)
    m = front >= 0
    out[m] = np.einsum("na,nab->nb", mix[m], shape.points[shape.tri[front[m]]])
    return out


# From the eye itself: the picture without a gap
for yaw in (40, -35, 165):
    cam = Camera(0, yaw, -4, w=300, h=460)
    cam.p = np.zeros(3)
    front, mix = raster(cam)
    v = (TOP - np.degrees(np.arcsin(np.nan_to_num(places(front, mix)[..., 2] / np.linalg.norm(places(front, mix), axis=-1))))) / HIGH
    band = (v > 0.02) & (v < 0.98)
    shell = shape.kind[shape.tri[np.maximum(front, 0), 0]] < 0.75
    check(f"no gap from the eye, facing {yaw}", (front >= 0).all() and (band & shell).sum() <= 0.0005 * band.sum(), f"{(band & shell).sum()} of {band.sum()} pixels")

# ---------------------------------------------------------------------------------------------- 8. the eye that leans, the finger, the flight

worst = step = 0.0
for yaw in range(-180, 180, 3):
    for tilt in (-30, 0, 25):
        c = shape.lean(yaw, tilt)
        worst = max(worst, np.linalg.norm(c))
        step = max(step, np.linalg.norm(shape.lean(yaw + 1, tilt) - c))
        if shape.behind(c) > -0.3:
            worst = 9
check("the eye leans 0.4 m at most, stays away from things, and never jumps", worst <= 0.4 and step < 0.015, f"{worst:.2f} m, {100 * step:.1f} cm for each degree")

# What the finger holds stays under it, though the eye moves
same(VIEW, "val p = s.hit(lean(yaw.x, tilt.x), RoomShape.unit(d[0], d[1]))", "q = PanoView.aim(to, Math.toDegrees(atan2(p[2] - c[2], hypot(x, y))), ray)")
f, worst, moved = focal1x(411, 600, HIGH), 0.0, []
for _ in range(60):
    yaw, tilt, x, y = rng.uniform(-180, 180), rng.uniform(-20, 12), rng.uniform(-150, 150), rng.uniform(-200, 200)
    start = yaw
    p = shape.hit(shape.lean(yaw, tilt), unit(*direction(yaw, tilt, ray(x, y, f, 0))))
    if p is None:
        worst = 99
        continue
    was = np.degrees(np.arctan2(*(p - shape.lean(yaw, tilt))[:2])) - np.degrees(np.arctan2(p[0], p[1]))
    for _ in range(12):
        x, y = clamp(x + 12, -200, 200), clamp(y - 3, -260, 260)
        for _ in range(int(V["TURN_ROUNDS"])):
            c = shape.lean(yaw, tilt)
            q = p - c
            to = yaw + angle(math.degrees(math.atan2(q[0], q[1])), yaw)
            yaw, tilt = aim(to, math.degrees(math.atan2(q[2], math.hypot(q[0], q[1]))), ray(x, y, f, 0))
    q = p - shape.lean(yaw, tilt)
    got = onto(yaw, tilt, 0, f, math.degrees(math.atan2(q[0], q[1])), math.degrees(math.atan2(q[2], math.hypot(q[0], q[1]))))
    worst = max(worst, math.hypot(got[0] - x, got[1] - y))
check("a place on the surface stays under the finger", worst < 0.5, f"{worst:.2f} dp")

# Depth to be felt: a near and a far thing move past each other while the look turns by 30 degrees
a, b = shape.place(42, -29), shape.place(50, 0)  # the edge of the bed, and the corner behind it
shift = [angle(*[math.degrees(math.atan2(*(p - shape.lean(yaw, 0))[:2])) for p in (a, b)]) for yaw in (30, 60)]
check("near things move past far ones", abs(shift[1] - shift[0]) > 1.5, f"{abs(shift[1] - shift[0]):.1f} degrees in a turn of 30")

# The flight: nothing jumps, and nothing stands in front of our eyes
last, step, blocked = None, 0.0, 0.0
for t in np.linspace(0, 1, 26):
    cam = Camera(t, 40, -5, w=100, h=216)
    if last is not None:
        step = max(step, np.linalg.norm(cam.p - last))
    last = cam.p
    front, mix = raster(cam)
    d = np.linalg.norm(places(front, mix) - cam.p, axis=-1)
    blocked = max(blocked, np.nanmean(np.where(front >= 0, d < 0.35, False)))
check("the way out is free", blocked < 0.05 and step < 1.2, f"at most {blocked:.0%} of the view closer than 35 cm, {step:.2f} m in a step")

# ---------------------------------------------------------------------------------------------- 9. marks

wrong, count, hidden = [], 0, 0
for yaw in (-34, 60, 150, 250):
    cam = Camera(1, yaw, pitch=14, w=393, h=600)
    front, mix = raster(cam)
    seen = places(front, mix)
    for _ in range(150):
        mark = shape.place(rng.uniform(-180, 180), rng.uniform(-24, 20))
        e = math.degrees(math.atan2(mark[2], math.hypot(mark[0], mark[1])))
        j, i = round((TOP - e) / HIGH * (shape.gh - 1)), int((math.degrees(math.atan2(mark[0], mark[1])) / 360) % 1 * shape.gw)
        if shape.n[j, i] @ (cam.p - mark) < 0 or any(o[max(0, j - 3):j + 4, max(0, i - 3):i + 4].any() for o in shape.jump):
            continue  # on a wall that is left out, or on an edge, where either answer is right
        x, y = cam.onto(mark)
        p = seen[int(y[0]), int(x[0])]
        behind = np.linalg.norm(mark - cam.p) - np.linalg.norm(p - cam.p)
        count += 1
        hidden += behind > 0.15
        if 0.06 < behind < 0.15:
            continue
        if shape.hides(mark, cam.p) != (behind > 0.15):
            wrong.append((yaw, round(float(behind), 2)))
check("marks step back behind things", len(wrong) <= 0.05 * count and hidden >= 5, f"{len(wrong)} of {count} not as drawn, {hidden} were behind something")
mark = shape.place(-93, -9.5)
check("a mark lies on the thing itself", abs(np.linalg.norm(mark) - cast(unit(-93, -9.5)[None])[1][0]) < 0.12, f"{np.linalg.norm(mark):.2f} m, on the screen of the desk")
cam = Camera(0, -93, -9.5)
x, y = cam.onto(mark)
check("what is looked at stays in the middle, wherever the eye leans", abs(x[0] - cam.w / 2) < 0.5 and abs(y[0] - cam.cy) < 0.5)

# ---------------------------------------------------------------------------------------------- 10. pictures

if "--draw" in sys.argv:
    from PIL import Image

    folder = os.path.abspath(sys.argv[sys.argv.index("--draw") + 1])
    assert not folder.startswith(ROOT + os.sep), "not into the repo"
    os.makedirs(folder, exist_ok=True)
    big = cast(ways(2048, 352).reshape(-1, 3))[0].reshape(352, 2048, 3)
    levels = [big]
    while min(levels[-1].shape[:2]) > 1:
        x = levels[-1]
        x = x[:len(x) // 2 * 2]
        levels.append((x[::2, ::2] + x[1::2, ::2] + x[::2, 1::2] + x[1::2, 1::2]) / 4)

    def look(img, u, v):
        h, w, _ = img.shape
        x, y = u * w - 0.5, np.clip(v * h - 0.5, 0, h - 1)
        a, b = np.floor(x).astype(int), np.floor(y).astype(int)
        f, g, c = (x - a)[:, None], (y - b)[:, None], np.minimum(b + 1, h - 1)
        return (img[b, a % w] * (1 - f) + img[b, (a + 1) % w] * f) * (1 - g) + (img[c, a % w] * (1 - f) + img[c, (a + 1) % w] * f) * g

    def draw(cam):
        front, mix = raster(cam)
        m = front >= 0
        t = shape.tri[front[m]]
        p, n = (np.einsum("na,nab->nb", mix[m], x[t]) for x in (shape.points, shape.normal))
        kind = (mix[m] * shape.kind[t]).sum(1)
        n /= np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-9)
        u, v = np.arctan2(p[:, 0], p[:, 1]) / (2 * np.pi) % 1, (np.radians(TOP) - np.arctan2(p[:, 2], np.hypot(p[:, 0], p[:, 1]))) / np.radians(HIGH)
        s = np.clip(np.minimum(v, 1 - v) * HIGH / C["SOFT_EDGE"], 0, 1) * (kind > 0.75)
        s = (s * s * (3 - 2 * s))[:, None]
        o = np.clip(np.maximum(v - 1, -v) * np.radians(HIGH) / 0.61, 0, 1)[:, None]
        b = look(levels[5], u, np.clip(v, 0.04, 0.96)) * (1 - o) + look(levels[7], u * 0 + 0.5, u * 0 + 0.9) * 0.9 * o
        tone = (np.array([0.043, 0.063, 0.055]) + b) * 0.5 * np.where(kind > 0.75, 0.9, kind * 2)[:, None]
        c = tone * (1 - s) + look(levels[0 if cam.above < 1 else 1], u, np.clip(v, 0, 1)) * s
        c *= 1 + cam.above * (0.80 + 0.22 * np.maximum(n[:, 2:], 0) + 0.10 * np.abs(n[:, :1] * 0.88 + n[:, 1:2] * 0.48) - 1)
        c[p[:, 2] > shape.ceiling - 0.07 + (1 - cam.above) * 0.6] = 0.02
        img = np.full((cam.h, cam.w, 3), 0.02)
        img[m] = c
        return np.uint8(np.clip(img, 0, 1) * 255)

    def save(name, cams):
        Image.fromarray(np.concatenate([draw(c) for c in cams], 1)).save(os.path.join(folder, name))

    save("above.png", [Camera(1, y, pitch=p, w=460, h=640) for y, p in ((-34, 33), (60, 45), (150, 50), (-120, 38))])
    save("inside.png", [Camera(0, y, -6, w=460, h=760) for y in (40, -20, -90, 165)])
    save("flight.png", [Camera(t, -34, -4, w=300, h=560) for t in (0, 0.2, 0.35, 0.5, 0.7, 1)])
    print("pictures in", folder)

print("ALL OK" if not fails else f"{fails} FAILED")
sys.exit(1 if fails else 0)
