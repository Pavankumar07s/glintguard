"""Standing inside the sharp room picture, and the room as a surface:  python3 -I tools/test_roomview.py 

The sums of PanoView, PANO_FRAG and RoomMotion (modules/glint) in numpy, against the rules of docs/ROOMVIEW.md, sections 3.2,
3.4, 5.1, 5.4 and 7. Constants are READ from the Kotlin text, and every line of Kotlin that is copied here must still stand
there, so the two can't drift apart.

Section 5 and up (docs/ROOM3D.md, 4.5): a made-up bedroom gets a distance map as bad as one of a depth model, the sums of RoomMesh.kt
make a surface of it, and that is measured against the true room. For pictures, and for real rooms, see tools/room_bench.py.
"""
import math
import os
import re
import sys

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from roommesh import HOME_YAW, dot_on_box, BOX, L, MESH, MOTION, P, PICTURE, SMALL, VIEW, C, M, S, V, Camera, Shape, SmallCamera, on_box, small, small_box, blur, cell, clamp, cover, cross, fade, places, raster, text, unit, ways

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
KT = os.path.join(ROOT, "modules/glint/android/src/main/java/expo/modules/glint")
fails = 0


def check(name, ok, info=""):
    global fails
    fails += not ok
    print(f"{name}: {'OK' if ok else 'FAIL'} {info}")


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
    "GL_TEXTURE_WRAP_S, if (round) GLES30.GL_REPEAT else GLES30.GL_CLAMP_TO_EDGE",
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
check("looking up and down never passes 80", C["TILT_END"] == 80)  # and where it really ends: section 13
same(BOX, "val end = TILT_END - TILT_GIVE")
same(VIEW, "return PanoView.tilts(pano.topDeg, pano.heightDeg, Math.toDegrees(atan2(max(reach, 0.0), focal)), floored)", "val (lo, hi) = edges(focal1x.target * exp(lens.target), open = opened.target)",
     "floored: Boolean = pano.floored", "else levelTilt(focalNow()))")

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


def way(m, roll):
    """RoomMotion.way: bearing and elevation, also looking down at one's feet and a little past them."""
    x, y, z = -m[:, 2]
    if z >= 0:
        return math.degrees(math.atan2(x, y)), math.degrees(math.atan2(z, math.hypot(x, y)))
    s, c_ = -math.sin(math.radians(roll)), math.cos(math.radians(roll))
    hx, hy = x + m[0, 0] * s + m[0, 1] * c_, y + m[1, 0] * s + m[1, 1] * c_
    return math.degrees(math.atan2(hx, hy)), math.degrees(math.atan2(z, (x * hx + y * hy) / max(math.hypot(hx, hy), 1e-9)))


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

# Looking down: the bearing goes on to one's feet and past them, however the phone is held, and between 0 and the freeze it is the same as before
same(
    MOTION,
    "val held = down || wasDown",
    "val (b, el) = way(r, if (held) roll else tilt)",
    "if (wasDown && !down) way(r, tilt).let { bearing = it[0]; elevation = it[1] }",
    "down = steep < if (down) -DOWN_END else -DOWN",
    "flat = steep > if (flat) FLAT_END else FLAT",
    "val hx = x + r[0] * s + r[1] * c",
    "val hy = y + r[3] * s + r[4] * c",
    "Math.toDegrees(atan2(z, (x * hx + y * hy) / long))",
)
same(VIEW, "was.flat && !n.flat || was.down && !n.down")
worst = 0.0
for roll in range(-30, 31, 10):
    for bearing in (0, 77, 200, -90):
        for elevation in range(60, -111, -2):
            got = way(phone(bearing, elevation, roll), roll)
            worst = max(worst, abs(angle(got[0], bearing)), abs(got[1] - elevation))
check("looking down the bearing is right from 60 to -110 degrees, at every roll to 30", worst < 1e-6, f"{worst:.1e}")


def down_and_back(roll_at, turn_at, steps=np.concatenate([np.arange(0, -95, -0.5), np.arange(-95, 0.5, 0.5)])):
    """The phone goes to the feet and back up; what RoomMotion adds up of it: turn, lift and the largest step."""
    down, roll, was, turn, lift, most = False, 0.0, None, 0.0, 0.0, 0.0
    for k, e in enumerate(steps):
        m = phone(turn_at(k / len(steps)), float(e), roll_at(k / len(steps)))
        steep, tilt = said(m)[1:]
        was_down, down = down, steep < (-M["DOWN_END"] if down else -M["DOWN"])
        b, el = way(m, roll if down or was_down else tilt)
        if was is not None:
            turn, lift = turn + angle(b, was[0]), lift + el - was[1]
            most = max(most, abs(angle(b, was[0])))
        was = way(m, tilt) if was_down and not down else (b, el)
        if not down:
            roll = tilt
    return turn, lift, most


turn, lift, most = down_and_back(lambda t: 0.0, lambda t: 0.0)
check("straight down and up again: no turn, and back where it was", abs(turn) < 1e-6 and abs(lift) < 1e-6 and most < 1e-6)
turn, lift, most = down_and_back(lambda t: 4 * math.sin(20 * t), lambda t: 120 * t)
check("a turn of 120 degrees over one's feet, with a hand that rolls 4 degrees", abs(turn - 120) < 5 and abs(lift) < 1 and most < 3, f"{turn:.1f}, no step over {most:.1f}")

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
    "val part = ((1 - best[k]) * SNAP_SOFT).coerceIn(0f, 1f)",
    "val by = exp(s[i] * w[i] / (w[i] + 1.5)).toFloat()",
    "if (behind >= WALL_BEHIND * on) { rest.add(n); continue }",
    "if (h0 > h1 || h0 > t0 + WALL_END || h1 < t1 - WALL_END || deep <= 0.3 * past) continue",
    "val most = OPEN_MOST * real[real.size / 2]",
    "which[i] == n && behind[i] >= 3 && on < 3",
    "if (abs(z) < 0.4f) on++ else if (z < 0) { foot++; if (top < 0) top = j }",
    "if (t1 - t0 <= ALCOVE_WIDE) continue",
    "if (past > ALCOVE + MAP_OFF / near[k] || past > 0.3f && (side < t0 - WALL_END || side > t1 + WALL_END)) out++",
    "if (out <= 0.1 * all) for (k in 0 until run) room[(s + k) % gw] = n",
    "if (outline[i] <= most || room[i] >= 0) continue",
    "b - a - ((a - l[row + Math.floorMod(i - 4, w)]) + (l[row + Math.floorMod(i + 5, w)] - b)) / 2",
    "if (much[i] == 0 || much[i] < SEAM_TALL * h) continue",
    "if (size[n / 2] < SEAM_LEAST || size[n * 9 / 10] - size[n / 10] > SEAM_EVEN) continue",
    "if (off[n / 2] < SEAM_PLAIN) found.add(i)",
    "val by = d[j] / 2 * (1 - k / wide.toFloat())",
    "val far = max(0.1, d + ahead * cos(b) - z * sin(b))",
    "2 * max(-b[0], b[1]) * 880 / 393 <= if (k == 0) FILL else FILL_TURNED",
    "while (size.sumOf { if (it >= least) it else 0 } > TEARS_MOST) least *= TEAR_MORE",
    "cost[n] = (if (change) other else cost[n]) + min(abs(reach - outline[i]) * scale, OFF_MOST) * 512 / gw",
    "if (n < 3 || n < 0.9 * all || on < 0.5 * n) continue",
    "val scale = 1 / (OFF_NEAR + OFF_FAR * outline[i])",
    "if (abs(r1 - r2) < OFF_FITS || x * wx + y * wy > cos(Math.toRadians(OFF_CORNER)) * hypot(x, y)) { add(x, y, false); continue }",
    "if (fits < OFF_PART * whole || line.any { it >= 1e2 }) return ring()",
    "val close = ON_WALL + ON_WALL_FAR * out",
    "val wall = gap < close || flat[k] >= 0 && closing[flat[k]] && gap < ON_PLANE",
    "val low = z < ground + ON_FLOOR + ON_FLOOR_FAR * r",
    "else if (last > 0 && last - j <= 4 && gap < HANG && z > HANG_LOW && !top) { hung[k] = true; last = j }",
    "if (thing[k] && size[piece[k]] < ISLAND) thing[k] = false",
    "runs.removeAt(back.minByOrNull { runs[it].long } ?: break)",
    "val e = (o - v) / CALM",
    "val w = 1 / (0.3f + y * y + x * x)",
    "most[0][k] = abs(shell - seen) - SHELL_FIRST",
    "out.putShort(((2 - q) / 5 * 65535).roundToInt().coerceIn(0, 65535).toShort())",
    "val on = BooleanArray(w * h) { inside[it] && (high[it] > 0f || full[it] && !low[it]) }",
    "if (light[k] <= DARK * wallLight) { ok[k] = false; continue }",
    "return part[k] > 0.92f && nx[k] * (from[0] - mark[0])",
    "column[gh - 3]",
    "near[k] = 1 / min(1 / near[k], min(wall[i] / level[j], end))",
    "if (step <= JUMP_PART * max(near[o], near[k])) return false",
    "if (abs(1 / near[o] - 1 / near[k]) <= JUMP + JUMP_FAR / max(near[o], near[k])) return false",
    "return step > JUMP_CALM * min(abs(near[k] - near[before]), abs(near[after] - near[o]))",
    "s += min(LEAN, LEAN_PART * round[Math.floorMod(b + k, LEANS)])",
    "t += max(0.03, -0.5 * gap)",
    "if (deep > HIDE_LEAST && was < 4 * HIDE_STEP && -gap < 4 * HIDE_STEP) return true",
)


_, true = cast(ways(1024, 176).reshape(-1, 3))
mm = as_measured(true.reshape(176, 1024))
shape = Shape(mm, TOP, HIGH)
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
check("the budget", len(shape.points) <= 72_000 and len(shape.tri) <= 120_000, f"{len(shape.points)} vertices, {len(shape.tri)} triangles")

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
    "float back=vK<.5?.006/(max(q.y,.05)+.06):0.;",
    "(1.-2.*Cy/Vw.y)*q.y+2.*Fo/Vw.y*s.y,q.y-.1+back,q.y);",
    "own=(log(length(d))+2.)/5.;bool thing=vK>.75,block=vK>.55&&vK<.65,pic=vK>.2;",
    "if(vD.z>Ce+.001||(vK<.2&&Cl<.5)||(vK>.2&&vK<.3&&Cl>.5)||(thing&&Cl>.5)||(block&&Cl<=.5)||(!thing&&!block&&to<mix(-1.01,.04,Cl)))discard;",
    "if(thing){if(s<.02||beyond(at,own-.007,1.)<.5||beyond(at,own+.007,1.)>.5)discard;",
    "normalize(vD)))<.1*Cl)discard;",
)
same(BOX, 'q.set("Ce", s.cut + (1 - c.above) * (s.ceiling + 0.6 - s.cut))')
same(BOX, "val x = ((out - LEAVE_FROM) / (LEAVE_TO - LEAVE_FROM)).coerceIn(0.0, 1.0)")
same(
    VIEW,
    "val go = ((t - PanoBox.STAYS) / (1 - PanoBox.STAYS)).coerceIn(0.0, 1.0).pow(1.5)",
    "private fun back() = 15.2 * frame.fit * distance.x",
    "p, az, up + (-el - up) * smooth(t * 2), exp(ln(f) + (ln(f1) - ln(f)) * go), mid + (cy - mid) * smooth(t), t,",
    "e + (out[it] - e) * go }",
    "frame = Frame(centre, s.fit(homeYaw, homeTilt()), hi[0] - lo[0], reach)",
    "s.frame(yaw.x, pitch.x, back()).let { (it[2] + it[3]) / 2 * 880 * unit }",
)


# From the eye itself: the picture without a gap
for yaw in (40, -35, 165):
    cam = Camera(shape, 0, yaw, -4, w=300, h=460)
    cam.p = np.zeros(3)
    front, mix = raster(shape, cam)
    p = places(shape, front, mix)
    far = np.linalg.norm(p, axis=-1)
    want = cast((p / far[..., None]).reshape(-1, 3))[1].reshape(far.shape)
    v = (TOP - np.degrees(np.arcsin(p[..., 2] / far))) / HIGH
    band = (v > 0.02) & (v < 0.98)
    bad = band & (np.abs(far / want - 1) > 0.15)
    check(f"no gap from the eye, facing {yaw}", (front >= 0).all() and bad.sum() <= 0.06 * band.sum(), f"{bad.sum() / band.sum():.1%} is drawn more than 15 % off")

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
    cam = Camera(shape, t, 40, -5, w=100, h=216)
    if last is not None:
        step = max(step, np.linalg.norm(cam.p - last))
    last = cam.p
    front, mix = raster(shape, cam)
    d = np.linalg.norm(places(shape, front, mix) - cam.p, axis=-1)
    blocked = max(blocked, np.nanmean(np.where(front >= 0, d < 0.35, False)))
check("the way out is free", blocked < 0.05 and step < 1.2, f"at most {blocked:.0%} of the view closer than 35 cm, {step:.2f} m in a step")

# ---------------------------------------------------------------------------------------------- 9. marks

wrong, count, hidden = [], 0, 0
for yaw in (-34, 60, 150, 250):
    cam = Camera(shape, 1, yaw, pitch=14, w=393, h=600)
    front, mix = raster(shape, cam)
    seen = places(shape, front, mix)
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
cam = Camera(shape, 0, -93, -9.5)
x, y = cam.onto(mark)
check("what is looked at stays in the middle, wherever the eye leans", abs(x[0] - cam.w / 2) < 0.5 and abs(y[0] - cam.cy) < 0.5)

# ---------------------------------------------------------------------------------------------- 10. what no picture shows

side = shape.points[(shape.kind > 0.55) & (shape.kind < 0.65)]
check("things stand on the floor as blocks, seen from above", len(side) > 0 and abs(side[:, 2].min() - shape.ground) < 1e-3 and side[:, 2].max() < shape.cut, f"{len(side)} corners")
check("walls are cut under the ceiling", S["CUT_LEAST"] <= shape.cut < shape.ceiling, f"{shape.cut - shape.ground:.2f} m above the floor")
check("the middle of the room", abs(shape.middle[0] - 0.6) < 0.15 and abs(shape.middle[1] - 0.55) < 0.15, f"{shape.middle[0]:.2f}, {shape.middle[1]:.2f}")

# A window: what is outside lies flat on the wall. A map that is 6 % too large on one side is evened out by the floor
# (the band as people really hold the phone: lower, with more floor)
d = ways(1024, 194, top=18.0, high=68.0).reshape(-1, 3)
free = cast(d)[1]
p = d * free[:, None]
glass = (p[:, 1] > 2.55) & (p[:, 0] > 0) & (p[:, 0] < 0.8) & (p[:, 2] > -0.5) & (p[:, 2] < 0.6)
side = 1 + 0.06 * np.maximum(0, np.cos(np.radians((np.arange(1024) + 0.5) * 360 / 1024 - 170)))
r = np.where(glass, 9.0, free).reshape(194, 1024) * side[None]
again = Shape(np.uint16(np.round(1000 * r)), 18.0, 68.0)
p = again.at()
seen = cast(again.d.reshape(-1, 3))[1].reshape(again.q.shape)
inside = (p[..., 0] > 0.1) & (p[..., 0] < 0.7) & (p[..., 2] > -0.4) & (p[..., 2] < 0.5) & (p[..., 1] > 1)
check("a window is flat", inside.any() and p[inside][:, 1].max() < 2.75, f"at most {p[inside][:, 1].max():.2f} m, the wall is at 2.60")
turn = np.degrees(np.arctan2(p[..., 0], p[..., 1]))
size = [np.median((1 / again.q / seen)[(p[..., 2] < -1.3) & (np.abs(angle(turn, k)) < 20)]) - 1 for k in (170, -10)]
check("the floor evens out the size", abs(size[0] - size[1]) < 0.02 and max(map(abs, size)) < 0.04,
      f"{size[0]:+.1%} where the map was 6 % too large, {size[1]:+.1%} on the other side")

# ---------------------------------------------------------------------------------------------- 11. what is seen outside does not move the room

D = ways(1024, 194, top=18.0, high=68.0).reshape(-1, 3)


def hole(west, east, south, north, a=0, b=0, c=0, e=0, behind=None):
    """An empty room, and in its wall ahead a hole from (a, c) to (b, e): "hall", "out" or "mirror"."""
    with np.errstate(all="ignore"):
        side = lambda v, lo, hi: np.where(v > 0, hi / v, np.where(v < 0, lo / v, 1e9))
        t = np.stack([side(D[:, 0], west, east), side(D[:, 1], south, north), side(D[:, 2], -1.5, 1.1)], 1)
        r = t.min(1)
        x, z = D[:, 0] * r, D[:, 2] * r
        m = (t.argmin(1) == 1) & (D[:, 1] > 0) & (x > a) & (x < b) & (z > c) & (z < e)
        if behind == "hall":
            r = np.where(m, np.maximum(r, np.minimum(np.minimum(side(D[:, 0], -1, 1), 10 / D[:, 1]), t[:, 2])), r)
        if behind == "out":
            r = np.where(m, np.minimum(np.where(D[:, 2] < 0, -1.5 / D[:, 2], 1e9), 12 / D[:, 1]), r)
        if behind == "mirror":
            r = np.where(m, np.minimum(np.minimum(t[:, 0], t[:, 2]), (2 * north - south) / D[:, 1]), r)
    return np.minimum(r, 14).reshape(194, 1024)


def framed(r, west, east, south, north):
    s = Shape(np.where(r > 0, np.round(1000 * r), 0).astype(np.uint16), 18.0, 68.0)
    return math.hypot(s.middle[0] - (west + east) / 2, s.middle[1] - (south + north) / 2), s.round / math.hypot(east - west, north - south) * 2, s


for name, home, what in (
    ("an open door and a hall", (-2, 2, -2, 2), (-0.4, 0.4, -1.5, 0.55, "hall")),
    ("a window", (-2, 2, -2, 2), (-0.75, 0.75, -0.6, 0.6, "out")),
    ("a wide glass door", (-2, 2, -2, 2), (-1.2, 1.2, -1.5, 0.7, "out")),
    ("a large mirror", (-1.3, 1.7, -3.2, 1.3), (-0.75, 0.75, -1.2, 0.8, "mirror")),
    ("a window in a long room", (-1.5, 1.5, -6, 4), (-0.75, 0.75, -0.6, 0.6, "out")),
):
    got = [framed(r, *home) for r in (hole(*home, *what), as_measured(hole(*home, *what)) / 1000)]
    outside = max(s.hi[1] - home[3] for _, _, s in got)
    check(f"{name} does not move the room", max(g[0] for g in got) < 0.2 and all(0.95 < g[1] < 1.06 for g in got) and outside < 0.35,
          f"middle off by {max(g[0] for g in got):.2f} m, size x{got[0][1]:.2f} and x{got[1][1]:.2f}")
off, size, _ = framed(hole(-2, 2, -2, 2, -9, 9, -1.5, 0.9, "out"), -2, 2, -2, 2)  # no wall there at all: only a limit is possible
long = framed(hole(-1.5, 1.5, -6, 4, -9, 9, -1.5, 0.9, "out"), -1.5, 1.5, -6, 4)
check("a side all of glass stays near", off < 1 and size < 1.3 and long[0] < 1 and long[1] < 1.3, f"middle off by {off:.2f} and {long[0]:.2f} m, size x{size:.2f} and x{long[1]:.2f}")

# ---------------------------------------------------------------------------------------------- 12. but an alcove, or the short side of an L, is the room


def part(home, a, b, deep, low=0.0, top=1.1):
    """An empty room with a part behind the wall ahead, from a to b; `low` = the height of the bed or desk that fills it."""
    west, east, south, north = home
    with np.errstate(all="ignore"):
        side = lambda v, lo, hi: np.where(v > 0, hi / v, np.where(v < 0, lo / v, 1e9))
        t = np.stack([side(D[:, 0], west, east), side(D[:, 1], south, north), side(D[:, 2], -1.5, 1.1)], 1)
        r = t.min(1)
        x, z = D[:, 0] * r, D[:, 2] * r
        m = (t.argmin(1) == 1) & (D[:, 1] > 0) & (x > a) & (x < b) & (z > low - 1.5) & (z < top)
        t = np.stack([side(D[:, 0], a, b), side(D[:, 1], south, north + deep), side(D[:, 2], low - 1.5, 1.1)], 1)
        r = np.where(m, np.maximum(r, t.min(1)), r)
    return r.reshape(194, 1024), (m & (t.argmin(1) == 1)).reshape(194, 1024)


HOME = (-2, 2, -2, 2)
for name, home, *what in (
    ("an alcove with a bed", HOME, -0.8, 0.8, 2.1, 0.55), ("an empty alcove", HOME, -0.8, 0.8, 2.1), ("an alcove with a lower top", HOME, -0.8, 0.8, 2.1, 0.55, 0.6),
    ("a niche with a desk", HOME, -0.8, 0.8, 1.0, 0.75), ("an L with a bed", HOME, 0, 2, 2.2, 0.55), ("an L with a desk", HOME, 0, 2, 2.2, 0.75),
    ("an L seen from its corner", (-1.3, 1.7, -3.2, 1.3), -1.3, 0.3, 2.2, 0.55),
):
    free, back = part(home, *what)
    real, got = home[3] + what[2], []
    for r in (free, as_measured(free) / 1000):
        off, size, s = framed(r, *home[:3], real)
        there = back[np.minimum(np.arange(s.gh) * 194 // (s.gh - 1), 193)][:, ((np.arange(s.gw) + 0.5) * 1024 / s.gw).astype(int)]
        got.append((np.median(s.at()[there][:, 1]), off, size))
    check(f"{name} keeps its depth", all(abs(g[0] / real - 1) < 0.08 and g[1] < 0.25 and 0.95 < g[2] < 1.06 for g in got),
          f"back wall at {got[0][0]:.2f} and {got[1][0]:.2f} m, really {real:.2f}; size x{got[0][2]:.2f} and x{got[1][2]:.2f}")
free = part(HOME, -0.45, 0.45, 2.0, 0.0, 0.55)[0]
got = [framed(r, *HOME) for r in (free, as_measured(free) / 1000)]
check("a door with a short hall is no alcove", all(g[0] < 0.2 and 0.95 < g[1] < 1.06 for g in got), f"size x{got[0][1]:.2f} and x{got[1][1]:.2f}")

# ---------------------------------------------------------------------------------------------- 13. a map with faults, as a phone makes them


def room_of(r, img):
    return Shape(np.uint16(np.round(1000 * r)), 18.0, 68.0, img=img, seen=np.ones(img.shape[:2], bool), floor=-1.5)


plain = np.full((194, 1024, 3), 0.7)
free = hole(-2, 2, -2, 2)
high = np.clip((np.degrees(np.arcsin(D[:, 2])).reshape(194, 1024) + 34) / 10, 0, 1)  # above the floor only, as it was on the phone
bad = free * np.where((np.arange(1024) >= 60) & (np.arange(1024) < 400), 1 + 0.22 * high, 1)
s, clean = room_of(bad, plain), room_of(free, plain)
check("a step at an upright line is no edge", len(s.seams) == 2 and all(min(abs(c - k) for k in (59, 399)) <= 1 for c in s.seams) and not (s.jump[0].any() or s.jump[1].any()),
      f"found at {s.seams}, really 59 and 399")
near_line = np.abs(1 / s.q - 1 / clean.q)[:, 20:44]
check("and one wall stays one wall", np.quantile(near_line, 0.9) < 0.5 and s.jump[0][:, 25:35].sum() == 0, f"9 of 10 within {100 * np.quantile(near_line, 0.9):.0f} cm of it")
check("without a step nothing is touched", clean.seams == [])


def standing(boxes, img=None):
    """The empty room with solid things in it: (from, to, colour), from the eye."""
    r, c = hole(-2, 2, -2, 2).ravel(), np.tile(np.array([0.7, 0.7, 0.7]), (len(D), 1))
    for a, b, colour in boxes:
        with np.errstate(all="ignore"):
            t0, t1 = np.array(a) / D, np.array(b) / D
        lo_, hi_ = np.minimum(t0, t1).max(1), np.maximum(t0, t1).min(1)
        m = (lo_ < hi_) & (lo_ > 0) & (lo_ < r)
        r, c = np.where(m, lo_, r), np.where(m[:, None], colour, c)
    return r.reshape(194, 1024), c.reshape(194, 1024, 3)


r, c = standing([((-0.6, 1.3, -1.5), (0.6, 2, 1.1), (0.45, 0.35, 0.25))])
for what, picture in (("the side of a wardrobe is an edge, not a seam", c), ("nor where it has the colour of the wall", plain)):
    s = room_of(r, picture)
    p = [math.hypot(*s.place(k, 0)[:2]) for k in (0, 40)]
    check(what, s.seams == [] and abs(p[0] - 1.3) < 0.06 and abs(p[1] - 2 / math.cos(math.radians(40))) < 0.1, f"its front at {p[0]:.2f} m, the wall beside it at {p[1]:.2f}; seams {s.seams}")
r, c = standing([((0.2, 1.7, -0.2), (0.8, 2, 0.5), (0.1, 0.1, 0.2))])
s = room_of(r, c)
p = s.at()
there = (np.abs(p[..., 0] / p[..., 1] - 0.27) < 0.05) & (np.abs(p[..., 2] / p[..., 1]) < 0.05) & (p[..., 1] > 0)
check("a jacket on a hook is part of the wall", np.abs(p[there][:, 1] - 2).max() < 0.06, f"at {np.median(p[there][:, 1]):.2f} m, really 1.70 with the wall at 2.00")
r, c = standing([((0.57, 0.9, -0.33), (0.67, 1.0, -0.23), (0.2, 0.2, 0.2))])
s = room_of(r, c)
i, j = int(math.degrees(math.atan2(0.62, 0.95)) / 360 * s.gw), round((18 + math.degrees(math.atan2(0.28, math.hypot(0.62, 0.95)))) / 68 * (s.gh - 1))
check("a small piece in the air is laid onto what is behind it", np.linalg.norm(s.at()[j, i][:2]) > 1.9, f"now {np.linalg.norm(s.at()[j, i][:2]):.2f} m, was 1.1")

# The camera from above: the room is as wide as the screen, and its middle is in the middle, from every side
for name, s in (("square", clean), ("long", room_of(hole(-1.5, 1.5, -6, 4), plain))):
    wide, off = [], []
    for k in range(12):
        cam = Camera(s, 1, HOME_YAW + 30 * k, w=393, h=852, distance=S["CLOSE"])
        x, y = cam.onto(np.concatenate([np.c_[np.sin(a) * s.outline, np.cos(a) * s.outline, np.full(s.gw, z)] for a in [(np.arange(s.gw) + 0.5) * 2 * np.pi / s.gw] for z in (s.ground, s.cut)]))
        wide.append(np.ptp(x) / 393)
        off.append(abs((y.min() + y.max()) / 2 - 0.42 * 852))
    check(f"a {name} room fills the width and is in the middle", 0.7 < wide[0] < 0.97 and max(wide) < 1.14 and max(off) < 3, f"{wide[0]:.0%} as it opens, at most {max(wide):.0%}; {max(off):.1f} dp off the middle")

# ---------------------------------------------------------------------------------------------- 14. a square room, closed and of one height


def walled(corners):
    """An empty room with these corners, clockwise from above."""
    a = np.array(corners, float)
    out = D[:, :2] / np.maximum(np.linalg.norm(D[:, :2], axis=1, keepdims=True), 1e-9)
    level = cross(a, out[:1024]) if len(out) == 1024 else np.tile(cross(a, out[:1024]), 194)
    return 1 / np.maximum(np.sqrt(1 - D[:, 2] ** 2) / level, np.where(D[:, 2] < 0, D[:, 2] / -1.5, D[:, 2] / 1.1)).reshape(194, 1024)


def corners_of(s):
    """Degrees at each true corner."""
    if s.corners is None:
        return None
    a = s.corners
    one, two = a - np.roll(a, 1, 0), np.roll(a, -1, 0) - a
    keep = np.linalg.norm(one, axis=1) > 0.02
    return [abs(angle(*[math.degrees(math.atan2(*v)) for v in (x, y)])) for x, y, k in zip(one, two, keep) if k and np.linalg.norm(y) > 0.02]


bent = [(-2.1, 1.9), (1.95, 2.15), (2.1, -1.95), (-1.9, -2.1)]  # up to 5 degrees off, as a map makes it
s = Shape(as_measured(walled(bent)), 18.0, 68.0)
c = corners_of(s)
check("walls that are nearly square are made square", c is not None and len(c) == 4 and max(abs(x - 90) for x in c) < 0.1, f"corners of {', '.join(f'{x:.1f}' for x in c or [])} degrees")
s = Shape(as_measured(walled([(-2, 2), (1, 2), (2.6, -0.4), (2.6, -2), (-2, -2)])), 18.0, 68.0)
c = corners_of(s)
check("a long slanted wall stays slanted", c is not None and sum(abs(x - 90) > 15 for x in c) == 2, f"corners of {', '.join(f'{x:.0f}' for x in c or [])} degrees")
round_ = [(2.2 * math.sin(k * math.pi / 8), 2.2 * math.cos(k * math.pi / 8)) for k in range(16)]
s = Shape(as_measured(walled(round_)), 18.0, 68.0)
check("a round room is not made square", np.median(np.abs(s.outline / 2.17 - 1)) < 0.05 and s.outline.max() < 2.6, f"{s.outline.min():.2f} to {s.outline.max():.2f} m, really 2.2")
s = Shape(as_measured(part(HOME, 0, 2, 2.2, 0.55)[0]), 18.0, 68.0)
c = corners_of(s)
check("an L has six right angles", c is not None and len(c) == 6 and max(abs(x - 90) for x in c) < 0.1, f"{len(c or [])} corners")
for name, s in (("the L", s), ("the bedroom", shape), ("a square room", clean)):
    m = (s.kind > 0.3) & (s.kind < 0.4)
    p = np.round(s.points[m], 3)
    top, foot = p[p[:, 2] >= p[:, 2].max() - 1e-3], p[p[:, 2] <= p[:, 2].min() + 1e-3]
    twice = lambda q: (np.unique(q[:, :2], axis=0, return_counts=True)[1] % 2 == 0).all()  # each end of a piece of wall is the start of the next
    turn = np.arctan2(*s.line[~s.hidden].T)
    step = (np.roll(turn, -1) - turn + np.pi) % (2 * np.pi) - np.pi
    check(f"the walls of {name} go round once and never back", step.min() > -0.011 and abs(step.sum() - 2 * np.pi) < 1e-6)
    check(f"{name} is closed all round, up to one height", twice(top) and twice(foot) and len(top) == len(foot) and abs(top[0, 2] - s.ceiling) < 2e-3, f"{len(top) // 2} pieces up to {top[0, 2] - s.ground:.2f} m")

# ---------------------------------------------------------------------------------------------- 15. no black, a level edge, and nothing that counts as seen without being it

same(
    BOX,
    "if (last >= 0 && (above < 0 || last - y < y - above)) from[y * seenW + i] = last",
    "if (f < 0) p.put(y * w + x, NOBODY) else if (f != y) p.put(y * w + x, p.get(f * w + x))",
    "decode(bytes, by, old).also { if (round && !r.source.final) cover(it.pixels, it.w, it.h, i * TILE / by, whole, r.seen, r.seenW, r.seenH) }",
    "cover(p.pixels, p.w, p.h, 0, p.w, p.seen, p.seenW, p.seenH)",
    "if (upper && y < first[x] || lower && y > -last[x]) ok[y * w + x] = false",
    "soften(seen, w, h, heightDeg, SOFT_EDGE, true, true)",
    "val part = (2 * sum / (2 * ry + 1) - 1).coerceIn(0f, 1f)",
)
x = np.arange(512)
top, foot = 6 + 4 * (x // 25 % 2), 88 - 5 * (x // 30 % 2)  # pictures that were not held level
seen = (np.arange(96)[:, None] >= top) & (np.arange(96)[:, None] < foot)
wide = np.repeat(np.repeat(seen, 4, 0), 4, 1)
img = np.where(wide[..., None], 0.6, 0.0)
soft, level = fade(seen, 68.0), cover(img, seen)
worst = 1.0
while min(level.shape[:2]) > 1:
    worst = min(worst, level.min())
    level = (level[::2, ::2] + level[1::2, ::2] + level[::2, 1::2] + level[1::2, 1::2]) / 4
check("the empty part gives no black, in no size of the picture", worst > 0.59, f"darkest {worst:.2f} of 0.60")
check("nothing of the empty part shows", soft[~seen].max() == 0 and soft.max() == 1)
half = (soft > 0.5).argmax(0)
check("the edge of the pictures is level", np.ptp(half) <= 3 and np.abs(np.diff(half)).max() <= 1, f"it goes up and down by {np.ptp(half) * 68 / 96:.1f} degrees, the pictures by {np.ptp(top) * 68 / 96:.1f}")
same(MESH, "s*=hid;", "c=mix(c,mix(mix(c,t,.35),t*(.16+L*1.25),Ab),Ly*s);")  # the layer of what was looked at: only where there is a picture
for name, s in (("the bedroom", shape),):
    m = s.kind < 0.5
    check("what nobody saw has a plain tone, not black", s.extra[m & (s.kind > 0.2), :3].min() > 0.2, f"darkest {s.extra[m & (s.kind > 0.2), :3].min():.2f}")

# How far up and down: the ends of the view stay near the pictures
same(BOX, "val lo = topDeg - heightDeg - PAST_EDGE + half", "val hi = topDeg + PAST_EDGE - half", "return (if (floor) -end else min(lo, middle).coerceIn(-end, end)) to max(hi, middle).coerceIn(-end, end)",
     "val floored get() = floor != 0 && shape != null")
same(VIEW, "val reach = (abs(cos(r)) * (vh - insetTop.x - insetBottom.x) + abs(sin(r)) * vw) / 2", "private fun levelTilt(focal: Double) = edges(focal, false).let { 0.0.coerceIn(it.first, it.second) }")


def tilts(top, tall, half, floor=False):
    lo, hi, end = top - tall - C["PAST_EDGE"] + half, top + C["PAST_EDGE"] - half, C["TILT_END"] - C["TILT_GIVE"]
    return -end if floor else clamp(min(lo, (lo + hi) / 2), -end, end), clamp(max(hi, (lo + hi) / 2), -end, end)


worst = 0
for top, tall in ((17.9, 67.5), (32, 62), (10, 40), (45, 100)):
    for w, h in ((360, 700), (411, 873), (411, 450)):
        f = focal1x(w, h, tall)
        for zoom in (1, 1.5, 3):
            half = math.degrees(math.atan(h / 2 / f / zoom))
            lo, hi = tilts(top, tall, half)
            if 2 * half <= tall + 2 * C["PAST_EDGE"]:
                worst = max(worst, top - tall - (lo - half), hi + half - top)
            worst = 99 if lo > hi + 1e-9 else worst
low = []  # a find near the lower edge, at 2x: how far from the middle of the screen it ends
for w, h in ((360, 700), (411, 873)):
    half = math.degrees(math.atan(h / 2 / focal1x(w, h, 67.5) / 2))
    low.append(tilts(17.9, 67.5, half)[0] + 40)
check("a find low in the picture comes well into view at 2x", max(low) < 0.5 * half, f"at -40 it is {max(low):.0f} degrees below the middle, the view ends at {half:.0f}")
half = math.degrees(math.atan(852 / 2 / focal1x(393, 852, 67.5)))
deep, was = tilts(17.9, 67.5, half, True), tilts(17.9, 67.5, half)
check("with a real floor one can look down to one's feet, and no further up than before", deep[0] - half < -90 and deep[1] == was[1], f"down to {deep[0]:.0f}, without {was[0]:.0f}")
check("nobody looks far past the pictures", worst <= C["PAST_EDGE"] + 1e-6, f"at most {worst:.0f} degrees at 1x and closer")

# ---------------------------------------------------------------------------------------------- 16. from inside: the photos alone

# The shader: direction, band, and the round picture of what lies below
same(
    BOX,
    "vS=vec2((p.x-.5)*Vw.x,Cy-(1.-p.y)*Vw.y)/Fo;}",
    "vec2 r=vec2(vS.x*Ro.x+vS.y*Ro.y,-vS.x*Ro.y+vS.y*Ro.x);",
    "vec3 d=vec3(r.x*cos(Yp.x)+y*sin(Yp.x),y*cos(Yp.x)-r.x*sin(Yp.x),sp+r.y*cp);",
    "vec2 q=.5+atan(l,-d.z)*Ld.x*vec2(d.x,-d.y)/l,qx=dFdx(q),qy=dFdy(q);",
    "vec3 c=mix(mix(pl,b,s),f,w);s=max(s,w);",
    'p.set("Ld", 1 / (2 * Math.toRadians(low?.source?.edgeDeg?.toDouble() ?: 90.0)), if (on) lowLaid else 0.0)',
    "val at = out / (2 * l.source.edgeDeg)",
    "val x = ((0.5 + at * sin(Math.toRadians(rel))) * l.onW).toInt()",
    "val y = ((0.5 - at * cos(Math.toRadians(rel))) * l.onW).toInt()",
    "val photos = if (spherical) (1 - c.above / STAYS).coerceIn(0.0, 1.0) else 0.0",
)
same(VIEW, "if (still || mode == null || pano.spherical) DoubleArray(3)", "val go = ((t - PanoBox.STAYS) / (1 - PanoBox.STAYS))", "pano.spherical && c.above < PanoBox.STAYS -> 1.0")
EDGE_DEG = 66.0


def on_disc(rel, elevation):
    """RoomLow: where a direction is on the round picture, 0..1."""
    at = (90 + elevation) / (2 * EDGE_DEG)
    return 0.5 + at * math.sin(math.radians(rel)), 0.5 - at * math.cos(math.radians(rel))


def shaded(yaw, tilt, roll, focal, x, y):
    """SPHERE_FRAG: the direction of a point x right of and y below the middle, and its place on the round picture."""
    vx, vy, c_, s_ = x / focal, -y / focal, math.cos(math.radians(roll)), math.sin(math.radians(roll))
    rx, ry = vx * c_ + vy * s_, -vx * s_ + vy * c_
    cp, sp, ya = math.cos(math.radians(tilt)), math.sin(math.radians(tilt)), math.radians(yaw)
    f_ = cp - ry * sp
    d = rx * math.cos(ya) + f_ * math.sin(ya), f_ * math.cos(ya) - rx * math.sin(ya), sp + ry * cp
    long = max(math.hypot(d[0], d[1]), 1e-6)
    k = math.atan2(long, -d[2]) / (2 * math.radians(EDGE_DEG))
    return math.degrees(math.atan2(d[0], d[1])), math.degrees(math.atan2(d[2], long)), 0.5 + k * d[0] / long, 0.5 - k * d[1] / long


worst = 0.0
for _ in range(4000):
    f, yaw, tilt, roll = rng.uniform(400, 1500), rng.uniform(-400, 400), rng.uniform(-85, 20), rng.uniform(-180, 180)
    r_, e_ = rng.uniform(-180, 180), rng.uniform(-89, 20)
    t_ = math.radians(tilt)
    ahead = math.cos(math.radians(e_)) * math.cos(math.radians(r_ - yaw)) * math.cos(t_) + math.sin(math.radians(e_)) * math.sin(t_)
    if ahead < 0.3:
        continue
    x, y = onto(yaw, tilt, roll, f, r_, e_)  # where onScreen puts a mark
    got = shaded(yaw, tilt, roll, f, x, y)
    there = on_disc(r_, e_)
    worst = max(worst, abs(angle(got[0], r_)) * math.cos(math.radians(e_)), abs(got[1] - e_), 132 * math.hypot(got[2] - there[0], got[3] - there[1]))
check("a mark stands on its own pixel, in the band and in the round picture below it", worst < 1e-6, f"off by {worst:.1e} degrees")
x, y = on_disc(90, -24)
check("the round picture: straight down in the middle, 90 degrees to the right, -24 on its side", on_disc(33, -90) == (0.5, 0.5) and abs(x - 1) < 1e-9 and abs(y - 0.5) < 1e-9)

# How far one may look
same(
    BOX,
    "max(min(wide, tall), 60.0) / 2 / tan(Math.toRadians(SPHERE_ACROSS / 2))",
    "val hi = top - Math.toDegrees(atan(up / focal))",
    "val lo = bottom + Math.toDegrees(atan(down / focal))",
    "val feet = if (plain <= 0) -SPHERE_END else -90 + plain + Math.toDegrees(atan((down - PLAIN_MOST * (up + down)) / focal))",
    "val lowest = min(lo, middle) + (min(feet, hi) - min(lo, middle)) * low",
    "val highest = max(hi, middle) + (hi - max(hi, middle)) * low",
    "return doubleArrayOf(side + abs(c) * (if (c >= 0) a else b), side + abs(c) * (if (c >= 0) b else a))",
)
same(
    VIEW,
    "val (up, down) = PanoView.reach(above, below, vw, rollNow())",
    "val top = pano.bandTop + (pano.lowTop - pano.bandTop) * open",
    "PanoView.sphereTilts(top, pano.bandBottom, pano.plainDeg, open, up, down, focal)",
    "return PanoView.soft(tilt.x, lo - pastDown.x, hi + pastUp.x, PanoView.TILT_GIVE)",
    "val f = if (pano.spherical) max(PanoView.sphere1x(vw, vh), closer)",
    "pastDown.jump(max(0.0, lo - max(n.elevation, -PanoView.SPHERE_END)))",
    "asked?.takeIf { pano.spherical && inside && !byHand && !rolling } ?: tilt.target",
)


def sphere_tilts(top, bottom, plain, low, up, down, focal):
    hi, lo = top - math.degrees(math.atan(up / focal)), bottom + math.degrees(math.atan(down / focal))
    middle = (lo + hi) / 2
    feet = -C["SPHERE_END"] if plain <= 0 else -90 + plain + math.degrees(math.atan((down - C["PLAIN_MOST"] * (up + down)) / focal))
    lowest = min(lo, middle) + (min(feet, hi) - min(lo, middle)) * low
    highest = max(hi, middle) + (hi - max(hi, middle)) * low
    return clamp(lowest, -C["SPHERE_END"], C["SPHERE_END"]), clamp(highest, -C["SPHERE_END"], C["SPHERE_END"])


def reach(above, below, wide, roll):
    c_, side = math.cos(math.radians(roll)), abs(math.sin(math.radians(roll))) * wide / 2
    a, b = (above, below) if c_ >= 0 else (below, above)
    return side + abs(c_) * a, side + abs(c_) * b


past = feet = 0.0
rest, order = {}, True
for w, h in ((360, 780), (411, 914), (480, 1040)):
    f1 = min(w, h) / 2 / math.tan(math.radians(C["SPHERE_ACROSS"] / 2))
    for name, (a, b) in (("full", (0, 0)), ("panel", (92, 380)), ("tall panel", (92, 0.62 * h))):
        middle = (a + h - b) / 2
        for roll in (0, 20, 90, 180, -135):
            for zoom in (0.8, 1, 1.7, 3, 4):
                f = f1 * zoom
                up, down = reach(middle, h - b - middle, w, roll)
                lo, hi = sphere_tilts(17.2, -34.6, 14.0, 1.0, up, down, f)
                order = order and lo <= hi
                # every point of the screen, bars and all: what elevation does it show at the highest look?
                for x in np.linspace(-w / 2, w / 2, 9):
                    for y in (-middle, h - b - middle):
                        past = max(past, direction(0, hi, ray(x, y, f, roll))[1] - 17.2)
                if roll == 0:  # the plain patch on the middle line, of the free height
                    edge = f * math.tan(math.radians(lo + 76))
                    feet = max(feet, (min(h - b - middle, f * math.tan(math.radians(min(89, lo + 104)))) - edge) / (h - b))
        rest[w, name] = sphere_tilts(17.2, -34.6, 14.0, 1.0, *reach(middle, h - b - middle, w, 0), f1)
check("with the lower part nothing above the last photographed row is ever on the screen", past < 1e-6 and order, f"{past:.1e} degrees past it")
check("the plain patch below the feet fills a quarter at most", feet <= C["PLAIN_MOST"] + 0.01, f"{100 * feet:.0f}%")
check("at rest one looks at the room, not at the floor", all(-23 < rest[w, "full"][1] < -17 and -12 < rest[w, "panel"][1] < -6 for w in (360, 411, 480)),
      ", ".join(f"{w} dp: {rest[w, 'full'][1]:.0f}, with the panel {rest[w, 'panel'][1]:.0f}" for w in (360, 411, 480)))
lo, hi = sphere_tilts(17.2, -34.6, 14.0, 0.0, 457, 457, 597)
check("the band alone, higher than it is: it stands in the middle", abs(lo - hi) < 1e-9 and abs(lo + 8.7) < 0.1, f"at {lo:.1f}")
lo, hi = sphere_tilts(17.2, -34.6, 14.0, 0.0, 457, 457, 3 * 597)
half = math.degrees(math.atan(457 / 3 / 597))
check("the band alone, closer up: both ends stop at its rows", abs(lo - half + 34.6) < 1e-9 and abs(hi + half - 17.2) < 1e-9)
steps_ = np.array([sphere_tilts(17.4 - 0.2 * k, -34.6, 14.0, k, 457, 457, 597) for k in np.linspace(0, 1, 101)])
check("when the lower part comes the look opens without a jump", np.abs(np.diff(steps_, axis=0)).max() < 0.6 and steps_[-1][0] < -50)

# Where the photos end: no dark line at the joint, the wall's own tone above, and the dark plate only where nobody looked
same(
    BOX,
    "val tall = seen.copyOf(w * (h + more))",
    "for (y in last[x]..last[x] + more) tall[y * w + x] = true",
    "val near = soften(tall, w, h + more, heightDeg * (h + more) / h, SHORT_EDGE, false, false)",
    "first[it] >= 0 && 2 * y < first[it] + last[it]",
    "val top = topDeg - tops[((1 - ROW_LEAST) * (tops.size - 1)).toInt()] * heightDeg / h",
    "float s=mix(m.g,m.r,Ld.y)*step(0.,v)*step(v,1.)",
)


def ends(seen, top, high):
    """PanoBox.sphere: R, G and B of the mask, and the last rows."""
    h, w = seen.shape

    def well(a):
        p = np.pad(np.hstack([a[:, -1:], a, a[:, :1]]), ((1, 1), (0, 0)))
        return np.all([p[1 + y:len(a) + 1 + y, 1 + x:w + 1 + x] for y in (-1, 0, 1) for x in (-1, 0, 1)], 0)

    def soften(a, tall, lower):
        ok, n = well(a), len(a)
        if lower:
            last = np.where(ok.any(0), n - 1 - ok[::-1].argmax(0), n - 1)
            k = max(1, round(C["LEVEL_EDGE"] / 360 * w))
            e = np.max([np.roll(-last, x) for x in range(-k, k + 1)], 0)
            ok = ok & (np.arange(n)[:, None] <= -np.mean([np.roll(e, x) for x in range(-k, k + 1)], 0))
        rx, ry = max(1, round(C["SHORT_EDGE"] / 360 * w)), max(1, round(C["SHORT_EDGE"] / tall * n))
        m = np.pad(np.mean([np.roll(ok.astype(float), x, 1) for x in range(-rx, rx + 1)], 0), ((ry, ry), (0, 0)))
        return np.where(ok, np.clip(2 * np.sum([m[ry + y:ry + y + n] for y in range(-ry, ry + 1)], 0) / (2 * ry + 1) - 1, 0, 1), 0)

    ok = well(seen)
    some = ok.any(0)
    first, last = np.where(some, ok.argmax(0), -1), np.where(some, h - 1 - ok[::-1].argmax(0), -1)
    more = 2 * max(1, round(C["SHORT_EDGE"] / (high / h)))
    long = np.vstack([seen, np.zeros((more, w), bool)])
    for x in np.nonzero(some)[0]:
        long[last[x]:last[x] + more + 1, x] = True
    k = max(1, round(C["TONE_EDGE"] / 360 * w))
    tone = np.mean([np.roll(some & (2 * np.arange(h)[:, None] < first + last), x, 1) for x in range(-k, k + 1)], 0)
    a, b = np.sort(first[some]), np.sort(last[some])
    return (soften(long, high * (h + more) / h, False)[:h], soften(seen, high, True), tone,
            top - a[int((1 - C["ROW_LEAST"]) * (len(a) - 1))] * high / h, top - (b[int(C["ROW_LEAST"] * (len(b) - 1))] + 1) * high / h)


x = np.arange(512)
head, foot = 8 + 5 * (x // 25 % 2), 88 - 5 * (x // 30 % 2)
seen = (np.arange(96)[:, None] >= head) & (np.arange(96)[:, None] < foot)
near, even, tone, top, bottom = ends(seen, 24.0, 64.0)
under = (np.arange(96)[:, None] < foot) & (np.arange(96)[:, None] > 40)
flat_ = under & (np.abs(x % 30 - 14.5) < 9)
check("where its lower end is level the band is whole down to the very last row, for what lies below to take over", near[flat_].min() > 0.999, f"least {near[flat_].min():.2f}")
inner = (np.arange(96)[:, None] < foot - 3) & (np.arange(96)[:, None] > 40)
check("beside a step of 3 degrees in it, it fades over the last 3 coarse rows (2 degrees), never more", near[inner].min() > 0.999, f"at the step itself {near[under].min():.2f}")
check("alone it has a level lower end, and nothing of the empty part shows", even[~seen].max() == 0 and np.ptp((even[50:] > 0.5).sum(0)) <= 3)
check("above it is the wall's own tone, below it the plate", tone[0].min() == 1 and tone[-1].max() == 0)
row = 64 / 96
real = 24 - 13 * row, 24 - 83 * row  # the rows that nearly all directions have
check("the last rows are those that nearly all directions have, inside them by one coarse row at most",
      0 <= real[0] - top <= row + 1e-9 and 0 <= bottom - real[1] <= row + 1e-9, f"{top:.1f} of {real[0]:.1f}, {bottom:.1f} of {real[1]:.1f}")
near, even, tone, top, bottom = ends(seen & (x < 170), 24.0, 64.0)
check("where nobody turned there is the dark plate, no tone and no streaks", tone[:, 200:480].max() == 0 and near[:, 200:480].max() == 0 and 0 <= real[0] - top <= row + 1e-9)

# ---------------------------------------------------------------------------------- the small picture of a room, RoomSmall.kt

same(
    SMALL,
    "for (k in 0..2) at[k] += (c.right[k] * (left + most) + c.up[k] * (down + top)) / 2 * far",
    "far *= max(most - left, top - down) * LONG / (1 - 2 * MARGIN)",
    "return doubleArrayOf(0.5 + v[0] / v[1] * LONG, 0.5 - v[2] / v[1] * LONG)",
    "Math.toRadians(c.yaw), -Math.toRadians(SmallCamera.PITCH), 0.0, SmallCamera.LONG, 0.5, 1.0, 1.0, 1.0)",
)
# These lines are copied in small_box and small, or say what a dot and a stand-in are. Nothing else in the repo looks at them
same(
    SMALL,
    "val cam = SmallCamera.choose(floatArrayOf(-o, o, o, -o), floatArrayOf(-o, -o, o, o), low - RoomShape.PLATE_THICK, high, marks.take(open), ::at)",
    "fun leftOut(c: SmallCamera, k: Int, plus: Boolean) = if (plus) c.p[k] >= half else c.p[k] <= -half",
    "if ((last - y) * band.high / band.softH >= NEXT_TO) continue",
    "val wall = plain(onWalls, walls) ?: below ?: FloatArray(3) { 0.4f }",
    "val ground = below ?: FloatArray(3) { wall[it] * DARK }",
    "val grey = ground[0] * 0.3f + ground[1] * 0.6f + ground[2] * 0.1f",
    "for (k in 0..2) ground[k] = grey + (ground[k] - grey) * CALM",
    "val cap = lifted(RoomShape.CAP) * 0.93f",
    "for (k in 0..2) dir[k] = cam.forward[k] + (cam.right[k] * sx + cam.up[k] * sy) / SmallCamera.LONG",
    "in half..outer && !(if (abs(ex) > abs(ey)) leftOut(cam, 0, ex > 0) else leftOut(cam, 1, ey > 0))) return add(cap)",
    "if (abs(from[k]) <= outer) continue",
    "val c = if (side == 2) ground else wall",
    "min(1.0, (z - low) / RoomPicture.HEIGHT * 3).toFloat()) * (if (side == 0) 0.926f else 0.878f)",
    "sum[k] += lifted(if (s > 0f) c[k] * (1 - s) + band.colour(u, t, k) * s else c[k]) * light",
    "return byte(a / (FINE * FINE)) shl 24 or (byte(sum[0] / a) shl 16) or (byte(sum[1] / a) shl 8) or byte(sum[2] / a)",
    # the dots: the shape, then the box
    "val on = shape.underCut(place)",
    "val away = if (place[2] > shape.cut) shape.cutAway(on, c.p) else shape.turnedAway(on, c.p)",
    "val gone = away || shape.hides(on, c.p, shape.cut) || shape.covered(on, c.p)",
    "return if (gone) null else c.onto(on[0], on[1], on[2])",
    # the room from above has no shape on the chip: it is drawn itself, and only without it the shape. Before that every such room got the box
    "val real = pano.depth != null || pano.sphere?.space != null",
    "return above(r, v, lift, marks, open)",
    "fun whole() = box.up && if (r.space != null) box.space != null else box.shape != null",
    "if (v.hides(spot, c.p, gone.getOrPut(c) { v.room.hidden(c.p[0], c.p[1], c.p[2]) })) return null",
    ") { v.nearest(it) == it }",
    "val away = (0..1).any { k -> abs(q[k]) > half - 1e-6 && leftOut(c, k, q[k] > 0) }",
    "val air = q[2] > BOX_CUT && RoomShape.inTheAir(q, c.p, half - max(abs(q[0]), abs(q[1])))",
    "return if (away || air) null else c.onto(q[0], q[1], min(q[2], BOX_CUT) - RoomPicture.EYE)",
    # from which side
    "val well = left.filter { k -> on[k]?.all { it in EDGE..1 - EDGE } == true && shows(k - 1) && shows(k + 1) }",
    "val seen = well.filter { shows(it - ROUND) && shows(it + ROUND) }.ifEmpty { well }.ifEmpty { left.filter { shows(it) } }",
    "val some = x.indices.filter { it % THIN == 0 || x.size < 40 }",
    "val k = left.minBy { min(it, 360 / TURN - it) }",
    "listOf(m[0], m[1], at?.let { round(it[0]) } ?: -1.0, at?.let { round(it[1]) } ?: -1.0)",
    # the box always gets its time, and says so when it stands for a shape
    "return within(ms - BOX_MS) { shape(pano, lift, marks, open, free) }",
    "s.topDeg.toDouble(), s.heightDeg.toDouble()), lift, marks, open, real)",
)
# How many finds decide has to come through to there: with 0 every picture would be taken from the usual side again
same(text("GlintModule.kt"), "RoomSmall.stored(context, id, marks.filter { it.size == 2 }.map { it.toDoubleArray() }, open.coerceIn(0, marks.size))")
same(text("GlintCamera.kt"), "marks, marks.size) { told(before + it) }")
same(PICTURE, "min(SMALL_MS, deadlineMs - SystemClock.elapsedRealtime() - KEEP_MS)")
check("storing has its time whatever the small picture does", P["KEEP_MS"] >= 2000 and P["SMALL_MS"] + P["KEEP_MS"] > P["STORE_MS"] >= P["KEEP_MS"] + L["BOX_MS"] + L["SHAPE_LEAST_MS"])
same(VIEW, "val unit = width / density / 393.0", "camera(DoubleArray(3), az, -el, 880 * unit, cy, 1.0)")
check("it looks as the opened room does", L["YAW"] == HOME_YAW and L["PITCH"] == S["PITCH"] and abs(L["LONG"] - 880 / 393) < 1e-4 and abs(P["HEIGHT"] - L["BOX_CUT"] - 0.07) < 1e-9)
edges = []
rng = np.random.default_rng(4)
for k in range(200):  # rooms of 1.5 to 12 m, square or not, the eye anywhere in them, 1 to 4 m high
    a = np.sort(rng.uniform(0, 2 * math.pi, 9)) if k % 2 else np.arange(4) * math.pi / 2 + 0.7
    x, y = np.cos(a) * rng.uniform(0.75, 6) + rng.uniform(-3, 3), np.sin(a) * rng.uniform(0.75, 6) + rng.uniform(-3, 3)
    low, high = -1.6, rng.uniform(-0.6, 2.4)
    at = SmallCamera(x, y, low, high).onto([(u, v, z) for u, v in zip(x, y) for z in (low, high)])
    edges.append((at.min(), at.max(), np.ptp(at, 0).max(), abs(at.min(0) + at.max(0) - 1).max()))
edges = np.array(edges)
check("every room is whole in it, in the middle, with a small margin", edges[:, 0].min() > L["MARGIN"] - 0.002 and edges[:, 1].max() < 1 - L["MARGIN"] + 0.002
      and abs(edges[:, 2] - 1 + 2 * L["MARGIN"]).max() < 0.004 and edges[:, 3].max() < 0.004, f"{edges[:, 0].min():.3f} to {edges[:, 1].max():.3f}")

h, w = 384, 2048  # a room without distances: a band from +20 to -45 degrees with a ragged part that nobody saw, and a red thing at (20, 0)
rel, el = np.meshgrid((np.arange(w) + 0.5) * 360 / w, 20 - (np.arange(h) + 0.5) * 65 / h)
img = np.where((on_box(rel, el)[..., 2] < -P["EYE"] + 0.01)[..., None], (0.4, 0.35, 0.3), (0.7, 0.72, 0.66))
img = np.where(((abs(rel - 20) < 4) & (abs(el) < 4))[..., None], (0.9, 0.05, 0.05), img)
seen = np.ones((96, 512), bool)
seen[:30, 330:420] = seen[60:, 440:470] = seen[:, 100:140] = False
img = np.where(seen[np.arange(h) * 96 // h][:, np.arange(w) * 512 // w][..., None], img, 0)
big, cam = small_box(cover(img, seen), fade(seen, 65), 20, 65)
pic = small(big)
drawn = pic[..., 3] > 0.5
out = np.zeros_like(drawn)  # what hangs together with the edge of the picture: everything that isn't drawn must
out[0] = True
while True:
    p = np.pad(out, 1)
    more = (p[1:-1, 1:-1] | p[:-2, 1:-1] | p[2:, 1:-1] | p[1:-1, :-2] | p[1:-1, 2:]) & ~drawn
    if (more == out).all():
        break
    out = more
one = (out | drawn).all()
check("without distances: a whole box, no hole in it and nothing black", one and drawn.mean() > 0.4 and pic[drawn][:, :3].max(-1).min() > 0.1 and not pic[[0, -1], :, 3].any() and not pic[:, [0, -1], 3].any(),
      f"{100 * drawn.mean():.0f}% of the picture, darkest {pic[drawn][:, :3].max(-1).min():.2f}")
red = np.argwhere(drawn & (pic[..., 0] > 2 * pic[..., 1])).mean(0)[::-1] + 0.5
to = cam.onto(on_box(20.0, 0.0)) * L["SIZE"]
check("the dot is on the thing", np.hypot(*(red - to)) < 3, f"{np.hypot(*(red - to)):.1f} px beside its middle")
nothing = small(small_box(cover(img * 0, seen & False), fade(seen & False, 65), 20, 65)[0])
check("nothing seen at all: still a plain box", nothing[nothing[..., 3] > 0.5][:, :3].max(-1).min() > 0.1)

# The picture turns so that the finds are on it, the most important first
size, empty = int(L["SIZE"]), clean


def seen_at(turn_to, room=None):
    """The box or a real shape turned to `turn_to`: the camera, and where the first of them is."""
    if room is not None:
        c = SmallCamera.of(room, size, turn_to)
        return c, c.dot(room, turn_to[0])
    pic, c = small_box(cover(img, seen), fade(seen, 65), 20, 65, turn_to)
    return c, dot_on_box(c, turn_to[0]), small(pic)


check("no find that counts: from the usual side", SmallCamera.of(empty).turn == L["YAW"] and small_box(cover(img, seen), fade(seen, 65), 20, 65)[1].turn == L["YAW"])
usual = SmallCamera.of(empty, size)
ways_ = [(rel, el) for rel in range(3, 360, 24) for el in (-30, 0, 12)]
was = [usual.dot(empty, m) is not None for m in ways_]
turned = [SmallCamera.of(empty, size, [m]) for m in ways_]
check("a find on any wall gets its dot; from the usual side many did not", not all(was) and all(c.dot(empty, m) is not None for c, m in zip(turned, ways_)), f"{sum(was)} of {len(was)} before")
check("and it stays inside the picture", all(L["EDGE"] <= min(c.dot(empty, m)) and max(c.dot(empty, m)) <= 1 - L["EDGE"] for c, m in zip(turned, ways_)))
for m in ((120.0, 0.0), (180.0, 5.0)):  # walls that the usual side leaves out
    lone = np.where(((abs((rel - m[0] + 180) % 360 - 180) < 4) & (abs(el - m[1]) < 4))[..., None], (0.9, 0.05, 0.05), np.where((abs(rel - 20) < 6)[..., None], (0.7, 0.72, 0.66), img))
    pic, c = small_box(cover(lone, seen), fade(seen, 65), 20, 65, [m])
    pic, at = small(pic), dot_on_box(c, m)
    red = np.argwhere((pic[..., 3] > 0.5) & (pic[..., 0] > 2 * pic[..., 1])).mean(0)[::-1] + 0.5
    check(f"without distances too, a find at {m[0]:.0f} degrees: the dot is on the thing", dot_on_box(SmallCamera((-2.1, 2.1, 2.1, -2.1), (-2.1, -2.1, 2.1, 2.1), -1.6, 1.03), m) is None
          and np.hypot(*(red - np.array(at) * size)) < 3, f"yaw {c.turn:.0f}, {np.hypot(*(red - np.array(at) * size)):.1f} px beside its middle")
a, b = (150.0, 0.0), (-20.0, 0.0)  # on opposite walls: no side shows both
ab, ba = SmallCamera.of(empty, size, [a, b]), SmallCamera.of(empty, size, [b, a])
check("two that can't both be seen: the first one decides", ab.dot(empty, a) is not None and ba.dot(empty, b) is not None and ab.turn != ba.turn)
a, b = (100.0, 0.0), (190.0, 0.0)
both = SmallCamera.of(empty, size, [a, b])
check("two that can: both are on it", both.dot(empty, a) is not None and both.dot(empty, b) is not None and SmallCamera.of(empty, size, [a]).dot(empty, b) is None, f"yaw {both.turn:.0f}")
# Nothing is drawn above the cut. A find on the ceiling, a smoke detector, has its dot at that height, straight below it
same(
    MESH,
    "fun underCut(mark: DoubleArray) = if (mark[2] <= cut) mark else doubleArrayOf(mark[0], mark[1], cut)",
    "if (inTheAir(place, from, gap)) return true",
    "gap < BEFORE_WALL && place[0] * (from[0] - place[0]) + place[1] * (from[1] - place[1]) > 0",
    "val wall = part[k] > 0.92f && hypot(nx[k], ny[k]) > UPRIGHT && gap < NEAR_WALL",
    "return wall && nx[k] * (from[0] - place[0]) + ny[k] * (from[1] - place[1]) < 0",
)
for m in ((100.0, 60.0), (100.0, 26.0), (200.0, 40.0), (180.0, 28.0)):  # the ceiling over the room; high on its walls, or beyond the picture
    c, at = seen_at([m], empty)
    p = empty.place(*m)
    check(f"a find at {m[0]:.0f}, {m[1]:.0f} degrees, {p[2] - empty.cut:.2f} m above the cut, has its dot below it",
          p[2] > empty.cut and at is not None and np.allclose(at, c.onto((p[0], p[1], empty.cut))) and L["EDGE"] <= min(at) and max(at) <= 1 - L["EDGE"], f"yaw {c.turn:.0f}")
top_wall = (180.0, 28.0)
check("high on a wall that is left out it has none: the picture turns", usual.dot(empty, top_wall) is None and seen_at([top_wall], empty)[0].turn != L["YAW"])
check("right over the middle any side will do", seen_at([(100.0, 80.0)], empty)[0].turn == L["YAW"])
for m in ((100.0, 45.0), (200.0, 40.0), (150.0, 50.0)):
    c, at = seen_at([m], empty)
    p = empty.under_cut(empty.place(*m))
    way = (p - c.p) / np.linalg.norm(p - c.p)
    end = p + way * (empty.ground - p[2]) / way[2]
    check(f"under the ceiling at {m[0]:.0f}, {m[1]:.0f} degrees: a wall is behind the dot, not the floor", np.abs(end[:2]).max() > 2, f"yaw {c.turn:.0f}, the look comes down {np.abs(end[:2]).max():.2f} m from the middle")
for m in ((180.0, 60.0), (180.0, 28.0)):
    c, at, _ = seen_at([m])
    q = on_box(*m)
    check(f"without distances too, at {m[1]:.0f} degrees", at is not None and np.allclose(at, c.onto((q[0], q[1], min(q[2], L["BOX_CUT"] - P["EYE"])))) and 0 < min(at) and max(at) < 1, f"yaw {c.turn:.0f}")
high = room_of(*standing([((-0.4, 1.1, -1.5), (0.6, 1.5, 0.1), (0.5, 0.3, 0.2))]))  # a chest of drawers in front of the wall ahead
one = next((m for m in [(float(k), -20.0) for k in range(-60, 60, 4)] if any(high.covered(high.place(*m), SmallCamera(*high.outer(S["WALL_THICK"]).T, high.ground, high.cut, 1, t).p) for t in range(0, 360, 15))), None)
check("behind a thing it is not to be seen, and the picture turns until it is", one is not None and SmallCamera.of(high, size, [one]).dot(high, one) is not None, str(one))

# The floor nobody saw. In the recording of 29 December 2026 the front of a bed at the height of the floor made all of it wine red
same(
    MESH,
    "val other = FloatArray(3) { (g + (every[it] - g) * FLOOR_CALM) * DARK }",
    "return (x * x + y * y) / (FLOOR_SAME * FLOOR_SAME)",
    "votes *= 1 - FLOOR_MILD * (top - min(c[0][a], min(c[1][a], c[2][a]))) / max(top, 0.02f)",
    "val sure = min(1f, area / FLOOR_AREA) * ((mine.size / at.size.toFloat() - FLOOR_LEAST) / (FLOOR_MOST - FLOOR_LEAST)).coerceIn(0f, 1f) *",
    "(2 - cloth / FLOOR_CLOTH).coerceIn(0f, 1f)",
    "val cloth = if (raised) ((one[0] + one[2]) / 2 - one[1]) / max(one.max(), 0.02f) else 0f",
    "val use = mine.filter { light[it] > DARK * usual && light[it] < usual / DARK }",
    "low[m][k] = (low[m][k] + one[m]) / 2 * sure + other[m] * (1 - sure)",
    "(-FLOOR_AWAY..FLOOR_AWAY).all { y -> (-FLOOR_AWAY..FLOOR_AWAY).all { x -> !thing[at(k / gw + y, k % gw + x)] } }",
    "if (++inside * COVER_STEP > COVER_MOST + 1e-9) return true",
    "val raised = count.count { it > 0 } * boxW * boxH / count.size < FLOOR_AREA",
    "if (!known[k] || nz[k] <= FLOOR_FLAT || height[k] < 0.02f || height[k] >= FLOOR_RAISED) continue",
)


def floor_of(tone, spot=None, wide=0, lowest=-45.0):
    """The tones of the floor of a room whose floor has the colour `tone`, with `spot` on `wide` degrees of it, seen down to `lowest`."""
    r, c = standing([])
    a, e = np.degrees(np.arctan2(D[:, 0], D[:, 1])).reshape(194, 1024), np.degrees(np.arcsin(D[:, 2])).reshape(194, 1024)
    low = (D * r.reshape(-1, 1))[:, 2].reshape(194, 1024) < -1.49
    c = np.where(low[..., None], tone, c)
    if spot is not None:
        c = np.where((low & (np.abs(a) < wide / 2))[..., None], spot, c)
    seen = e > lowest
    s = Shape(np.where(seen, np.round(1000 * r), 0).astype(np.uint16), 18.0, 68.0, img=np.where(seen[..., None], c, 0), seen=seen, floor=-1.5)
    return s, np.asarray(s.low[..., :3]).reshape(-1, 3)


grey, wine, wood = np.array([0.34, 0.34, 0.34]), np.array([0.42, 0.14, 0.3]), np.array([0.6, 0.42, 0.26])
colour = lambda q: float(np.ptp(q, axis=-1).max())
s, low = floor_of(grey, wine, 120)
check("a red blanket at the height of the floor stays where it is: the floor keeps its own tone", colour(low) < 0.06 and np.abs(np.median(low, 0) - grey).max() < 0.03, f"most colour {colour(low):.2f}")
s, low = floor_of(wood)
check("a floor of wood that was seen well keeps its colour", np.abs(low - wood).max() < 0.03 and s.sure == 1, f"off by {np.abs(low - wood).max():.3f}")
s, low = floor_of(wine)
check("also a loud one", np.abs(low - wine).max() < 0.03 and s.sure == 1)
s, low = floor_of(grey, wine, 360, lowest=-38.0)
check("hardly any floor seen: a calm, darker tone, never black", s.sure < 1 and colour(low) < 0.6 * np.ptp(wine) and 0.2 < low.min() and low.max() < 0.6, f"sure {s.sure:.2f}, most colour {colour(low):.2f}")

# A third of a turn, and a map that puts the floor 25 cm too high: it was clearly seen, so its colour counts, not a dark grey beside it
r, c = standing([])
raised = -1.25 / np.minimum(D[:, 2], -1e-3).reshape(194, 1024)
c = np.where((D[:, 2].reshape(194, 1024) < 0)[..., None] & (raised < r)[..., None], wood, c)
r = np.where(D[:, 2].reshape(194, 1024) < 0, np.minimum(raised, r), r)
seen = np.abs(np.degrees(np.arctan2(D[:, 0], D[:, 1])).reshape(194, 1024)) <= 60
s = Shape(np.where(seen, np.round(1000 * r), 0).astype(np.uint16), 18.0, 68.0, img=np.where(seen[..., None], c, 0), seen=seen, floor=-1.5)
low = np.asarray(s.low[..., :3]).reshape(-1, 3)
at_floor = (s.shown & ~s.thing & (s.at()[..., 2] - s.ground < 0.02)).sum()
check("a floor that the map puts 25 cm too high keeps its colour", at_floor == 0 and np.abs(low - wood).max() < 0.05 and s.sure == 1, f"sure {s.sure:.2f}, off by {np.abs(low - wood).max():.3f}")

# With distances, but only a part of the circle was turned past: 0 in the map, black in the picture. It is filled in from the sides, and
# what stands at both ends must not go on through the part that nobody saw
same(
    MESH,
    "shown[k] = picture.sees(((i + 0.5) * picture.w / gw).toInt(), min(j * picture.h / (gh - 1), picture.h - 1))",
    "thing[j * gw + i] = n >= 5 && shown[j * gw + i]",
    "if (!shown[m]) continue",
)
things = [((-1.9, 0.9, -1.5), (-0.9, 1.9, -0.7), (0.5, 0.3, 0.2)), ((-1.9, -1.9, -1.5), (-1.1, -0.9, -0.6), (0.3, 0.3, 0.5)), ((1.2, -1, -1.5), (1.9, 1, -0.8), (0.6, 0.55, 0.4))]
r, c = standing(things)
for wide, middle in ((120, 90), (200, 180), (280, 180)):
    ok = np.abs((np.arange(1024) + 0.5) * 360 / 1024 - middle) < wide / 2
    seen = np.tile(ok, (194, 1))
    s = Shape(np.where(seen, np.round(1000 * r), 0).astype(np.uint16), 18.0, 68.0, img=np.where(seen[..., None], c, 0), seen=seen, floor=-1.5)
    a, b = math.cos(s.axis), math.sin(s.axis)
    j, i = np.nonzero(s.on)
    u, v = (i + 0.5) * S["BLOCK"] + s.grid[0], (j + 0.5) * S["BLOCK"] + s.grid[1]
    way = np.degrees(np.arctan2(u * a + v * b, -u * b + v * a)) % 360
    past = np.array([np.abs((way - e + 180) % 360 - 180) for e in ((np.nonzero(ok)[0][[0, -1]] + 0.5) * 360 / 1024)]).min(0)
    blind = ~ok[(way * 1024 / 360).astype(int) % 1024]
    tones = np.concatenate([t for _, _, t in s.block_faces()])[:, :3]
    check(f"{wide} degrees seen: nothing stands where nobody looked, and nothing is black", len(j) > 40 and (past[blind].max() if blind.any() else 0) < 12 and tones.max(-1).min() > 0.1,
          f"{len(j)} cells, at most {past[blind].max() if blind.any() else 0:.0f} degrees past the edge, darkest {tones.max(-1).min():.2f}")

print("ALL OK" if not fails else f"{fails} FAILED")
sys.exit(1 if fails else 0)
