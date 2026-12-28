"""Standing inside the sharp room picture:  python3 -I tools/test_roomview.py

The sums of PanoView, PANO_FRAG and RoomMotion (modules/glint) in numpy, against the rules of docs/ROOMVIEW.md, sections 3.2,
3.4, 5.1, 5.4 and 7. Constants are READ from the Kotlin text, and every line of Kotlin that is copied here must still stand
there, so the two can't drift apart. No pictures.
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


BOX, VIEW, MOTION = text("PanoBox.kt"), text("RoomGlView.kt"), text("RoomMotion.kt")
C = constants(BOX)
M = constants(MOTION)
V = constants(VIEW)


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
    "val q = PanoView.aim(rel, elevation, rayAt(x, y))",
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

print("ALL OK" if not fails else f"{fails} FAILED")
sys.exit(1 if fails else 0)
