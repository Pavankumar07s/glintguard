"""The real floor of a room (docs/ROOMVIEW.md, 5.12):  python3 -I tools/test_floor.py

1. The constants of tools/floorpano.py are READ from FloorPano.kt too, and must be the same.
2. A room made up here (no picture of a real one: boxes, tiles and noise) is looked at by a phone that turns once with the camera tilted
   down, held by an unsteady hand and with a sensor that is a little wrong. floorpano.py joins it: that floor has to be shown, and to lie
   where the true one lies. The same lap with things broken in it must be refused.
3. How the app keeps the floor, and how the shader lays it out: the same place of the picture for the same place of the room.
Before all that: the lines without which nobody would see a floor, or a refused one, are still in the app.
"""
import math
import os
import re
import sys

import cv2
import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, "tools"))
import floorpano as F  # noqa: E402

KT = os.path.join(ROOT, "modules/glint/android/src/main/java/expo/modules/glint")
PANO, FLOOR, MESH, BOX, FILES, LAP, CAM, MODULE, VIEW, SMALL, AGAIN, SPACE, SPHERE, KEEP, VAULT, REST = (open(os.path.join(KT, n + ".kt"), encoding="utf-8").read() for n in (
    "FloorPano", "RoomFloor", "RoomMesh", "PanoBox", "RoomPicture", "FloorLap", "GlintCamera", "GlintModule", "RoomGlView", "RoomSmall", "RoomRebuild", "SpaceRun", "SphereRun", "LapKeep", "Vault", "SphereRest"))
RAD = math.pi / 180
fails = 0
cv2.setNumThreads(2)


def check(name, ok, info=""):
    global fails
    fails += not ok
    print(f"{name}: {'OK' if ok else 'FAIL'} {info}", flush=True)


def same(source, *lines):
    """The Kotlin (or shader) that is copied below."""
    for line in lines:
        assert line in source, f"changed in the app, change it here too: {line}"


# ---------------------------------------------------------------------------------------------- the way from the lap to the screen

# the lap goes to the join as the camera gave it, as "Build again" reads it from the disk
same(LAP, "packed[h.part] = !roomy()", "pictures[h.part] = if (packed[h.part]) YuvUtil.jpeg(up, w, hi, 95) else up", "if (small[part]) FloorViews.jpeg(all[part]!!) else FloorViews.nv21(all[part]!!, it.getInt(\"w\"), it.getInt(\"h\"))",
     "if (track.complete) ready = try {", "return ready.also { ready = null }")
same(CAM, 'if (floor != null && id != null && whole["pictureSharp"] == true && (layout != null || late != null || level != null)) RoomFloor.hold(context, id, level, marksOf(whole)) { floor.whole() }',
     "s.keepLevel = floor != null && RoomFloor.sphere(context)")
# only while nobody needs the phone, and only a floor that passed the check
same(FLOOR, "override fun onCameraUnavailable(cameraId: String) { busy.add(cameraId) }", "val needs = m.threshold + if (disc == null) DISC_NEEDS_BYTES else if (space == null) SPACE_NEEDS_BYTES else NEEDS_BYTES",
     "val free = busy.isEmpty() && !m.lowMemory && m.availMem >= needs && calm()",
     "val others = others() || RoomLater.pictureId != null && now - h.born < DISTANCES_MS || h.lap == null && now - max(used, swept) < AFTER_SWEEP_MS", "if (!free || others) { since = 0; continue }", "if (others()) { atWork = false; since = 0; continue }", "private fun others() = GlintCamera.finishing || RoomLater.atWork || RoomRebuild.atWork",
     "if (h.gone || busy.isNotEmpty()) throw Stopped(counts = false)", "if (memory(h.ctx).lowMemory || heapLeft() < HEAP_LEFT) { letGo(); throw Stopped() }",
     "fun calm() = inFront() && DeviceState.thermal(power) < FloorLap.TOO_HOT && LlmEngine.state !in AI_AT_WORK", 'private val AI_AT_WORK = setOf("loading", "busy")',
     "return Made(if (out.why == null) pack(out, from.ground) else null, out, from.ground, ms, log)", "val ground = made.ground ?: return UNFIT",
     "if (!RoomFiles.addFloor(h.ctx, h.id, ground) { !h.gone }) return FAILED", "Imgproc.cvtColor(rgb, rgb, Imgproc.COLOR_RGB2BGR)")
# said, and laid into the room that is open
same(FLOOR, "return READY\n", "val floor = if (h.stored) READY else if (h.lap == null) null else if (more) COMING else if (h.unfit) UNFIT else FAILED", "val inside = if (h.inside) READY else if (more) COMING else FAILED",
     "    tell(h.id, floor, inside)\n  }", "if (floor == READY) for (w in watchers) runCatching { w(id) }", 'listener?.invoke(mapOf("pictureId" to id,', '(floor?.let { mapOf("floor" to it) } ?: emptyMap()) + (inside?.let { mapOf("inside" to it) } ?: emptyMap())')
same(MODULE, "RoomFloor.listener = roomShapeListener")
same(VIEW, "RoomFloor.watchers.add(floorCame)", "RoomFloor.watchers.remove(floorCame)", "main.post { layFloor(id) }", "RoomFiles.stored(app, id).pano", "pano.floor?.let { PanoBox.floor(it) }", "if (pano.sphere != null && sharpOn(app) && sphereOn(app)) PanoBox.prepare(pano, true) else null", "surface.queue { room.lay(floor, next, mine) }",
     "if (opening != this.opening) return\n      if (next != null && (pano.open || pano.waits) && !pano.shows(next.source.sphere)) swap = next", "floor?.let { pano.lay(it) }", "next?.space?.let { pano.lay(it) }", "      pano.show(next)\n      settleMarks()")
same(BOX, "if (p.shape == null) null else s.floor?.let { floor(it) }", "ground = next?.floor", "else if (!floorTried()) uploadFloor(ground!!) else surface.send(s)", "if (shape != null && !floorTried()) {",
     "private fun floorTried() = ground == null || floor != 0 || floorOff", "val f = if (floor != 0) ground else null", 'bind(6, floor, q, "Gr")')
same(MESH, "if (floored == null) floored = floorFrag()?.let { GlProgram(MESH_VERT, it) }\n    return floored != null", "val p = (if (floor) floored else program) ?: return")
same(FILES, "val (head, whole) = floored(old, g) ?: return@onVault false\n      if (!keep()) return@onVault false\n      Vault.writeBytes(ctx, id, whole)", "old, listOf(FLOOR to g.picture, FLOOR_ON to g.on), FLOOR,",
     "?.with(floor = runCatching { floor(o.optJSONObject(FLOOR), ground, groundOn) }.getOrNull())")
same(SMALL, "PanoBox.prepare(pano.with(floor = null), pano.sphere != null)")
same(AGAIN, 'val lapped = File(dir, "floor.json").exists()', 'band?.source?.takeIf { lapped }?.let { s ->', 'out.put("floor", floor(ctx, dir, meta, s,', "if (first.ground != null && id != null)", "val done = again.ground != null && RoomFiles.addFloor(ctx, own, again.ground) { true }",
     "val first = RoomFloor.join(views, s, check = stop)")
# the inside view first, shown as soon as it is stored; then the room from above made of it; the floor for the old shape only when there is no inside view
same(FLOOR, 'disc = part("disc") { below(h, lap!!, level!!, marks, room, b.steps, if (hot) 2 else DISC_THREADS, ::check) { from = it } }', "if (disc == READY) floor = READY",
     'space = part("space") { above(h, lap!!, level!!, marks, room, from!!, if (hot) 2 else DISC_THREADS, ::check) }', 'floor = part("floor") { ground(h, lap!!, room, if (hot) 1 else THREADS, ::check) }',
     "while (!h.gone && (disc == null || space == null || floor == null)) {", "stored = RoomFiles.addSphere(ctx, id, sphere, keep)", "stored = RoomFiles.addSpace(ctx, id, packed, s, keep)", '.getString("room.sphere", null) != "off"')
same(FILES, "val (head, whole) = sphered(old, sphere) ?: return@onVault false\n      if (!keep()) return@onVault false\n      Vault.writeBytes(ctx, id, whole)", "LOW_TILE -> if (photos) lowTiles.add(part())", "if (photos) it else it.with(sphere = null)",
     "band.with(sphere = runCatching { sphere(o.optJSONObject(SPHERE), band, innerPreview, innerSeen, innerTiles, lowSmall, lowOn, lowTiles) }.getOrNull()?.let { s -> s.with(space?.takeIf {",
     "return if (made(now) != made(of)) null else replaced(old, listOf(SPACE to space), SPACE,")
same(SPHERE, "solved.takeIf { alone == null })", "if (k < v.level.size) v.levelView(k) else v.floorView(k - v.level.size)")
same(SPACE, "if (size !in SIZE) throw SpaceNo(", "if (!(moved < MOVED)) throw SpaceNo(", "why = if (e is SpaceNo) e.message else", "ask.passes(e)")
same(AGAIN, "val above = sphere(ctx, dir, meta, s, pano.level, at,", "if (!above) {", "pano.keepLevel = lapped && RoomFloor.sphere(ctx)")
# the photos of a lap wait on the disk until then: encrypted, in no backup, whole or not at all (the head last), gone with their room, and a try is counted before it begins
same(KEEP, "private const val PREFIX = Vault.LOCAL_ONLY + \"lap.\"", 'photos.forEachIndexed { n, b -> write("$name.$n", b) }\n      write(name, LapFormat.head(k)', "if (wanted()) Vault.writeBytes(ctx, entry, b) else error(", "if (tries >= TRIES) error(", "const val TRIES = 3", "private const val OLD_MS = 7 * 24 * 3_600_000L",
     'change(ctx, id) { it.put("shown", true) }')
same(VAULT, "if (name.startsWith(RoomFiles.PREFIX)) LapKeep.gone(ctx, name)", 'filter { !it.startsWith(LOCAL_ONLY) }')
same(FLOOR, "if (disc == null && !h.count(true) && h.lap == null) error(", "h.keeping = level != null && on(app) && sphere(app)", "if (d.alone in ALONE_FOR_GOOD) unkeep(h)", "if (h.inside && space != null) unkeep(h)", "val left = if (!on(ctx) || !sphere(ctx)) emptyList() else there")
# what is finished when it is stopped is only in memory, is let go with the room, when memory is short and after ten minutes, and belongs to the same photos and distances
same(FLOOR, "private const val BEGUN_MS = 10 * 60_000L", "begun.filter { id == null || it.id == id }.forEach { letGo(it) }", "from > BEGUN_MS || short(ctx))) letGo(b)", "if (space == null && !h.deleted) rest(h.ctx, b) else letGo(b)")
same(REST, "const val MOST = 40_000_000L", "if (of != now) clear()", "fun close() = synchronized(this) { over = true; clear() }")
same(SPHERE, "rest.begin(room)", "if (from == null || from == \"level\") break")
assert MODULE.count("runCatching { RoomFloor.wake(context) }") == 2 and '("pending" to RoomFloor.pending)' in MODULE, "kept rooms go on when the app starts and when it comes to the front"
check("the way from the lap to the screen is there", True)

# ---------------------------------------------------------------------------------------------- 1. the same numbers

def kotlin(name):
    """A constant of FloorPano.kt: a number or a list of them."""
    m = re.search(r"va[lr] " + name + r"(?:: \w+)? = (?:doubleArrayOf|floatArrayOf)?\(?([^\n)]*)\)?(?: //.*)?\n", PANO)
    assert m, f"no {name} in FloorPano.kt"
    v = [eval(re.sub(r"(\d)f\b", r"\1", q), {"RAD": RAD, "SIDE": F.SIDE}) for q in m.group(1).split(",")]
    return v if len(v) > 1 else v[0]


PAIRS = dict(ARM="ARM", REACH="REACH", LEAST="LEAST", FAR="FAR", EDGE="EDGE", NEAR="NEAR", SIDE="SIDE", NOISY="NOISY", AGAIN="AGAIN", LIKE="LIKE", GREY="GREY", NEAR_SENSOR="SD", NEAR_NEXT="SMOOTH",
             COMMON="COMMON", MAP="MAP", PIECE="PIECE", ONE="ONE", N="N", TALL="TALL", GLARE="GLARE", SURE="SURE", FRINGE="FRINGE", SPOT="SPOT", PLAIN="PLAIN", STEP="STEP", LONG="LONG", STRONG="STRONG",
             GRAIN="GRAIN", WIDE="WIDE", EVEN="EVEN", LIFT="LIFT", KEEP="KEEP", ODD="ODD", SEEN="SEEN")
off = [k for k, p in PAIRS.items() if not np.allclose(kotlin(k), np.asarray(getattr(F, p), float), rtol=1e-6)]
check(f"the {len(PAIRS)} constants of FloorPano.kt and floorpano.py", not off, ", ".join(off))
limits = {k: float(v) for k, v in re.findall(r'"(\w+)" to ([\d.]+)', PANO[PANO.index("LIMITS = mapOf("):].split(")")[0])}
check("the limits of the check", limits == {k: float(v) for k, v in F.LIMITS.items()}, str(limits) if limits != F.LIMITS else "")
words = re.findall(r'-> "(\w+)"', PANO[PANO.index("fun whyNot"):].split("else -> null")[0])
base = dict(area=6.0, went=0.0, seen_n=100, seen90=1.0, seen_broken=0, apart=5.0, alike=0.7, fit=0.9, held=300, off_n=100, off_band=5.0, off_band90=9.0, beyond=0.0)
bad = [dict(area=2.0), dict(went=0.4), dict(seen90=13.0), dict(seen_broken=30), dict(apart=61.0), dict(held=10), dict(off_band=50.0), dict(beyond=0.5)]
check("why a floor is refused, in the same order", [F.why_not(None, {**base, **b}) for b in bad] == words and F.why_not(None, base) is None, " ".join(words))


# ---------------------------------------------------------------------------------------------- 2. a room that doesn't exist

W, H, FOCAL, SKEW = 960, 1280, 905.0, 0.026
TILE = 0.6
ROOM = (-2.1, 2.3, -1.9, 2.4)  # left, right, back, front wall, metres from the eye
THING = (0.9, 2.3, 1.3, 2.4, -0.95)  # a box in the corner, and its top


def noise(seed, n, s):
    """A pattern that goes on without a seam."""
    g = np.random.default_rng(seed).normal(0, 1, (n, n)).astype(np.float32)
    k = np.exp(-0.5 * (np.minimum(np.arange(n), n - np.arange(n)) / s) ** 2)
    f = np.real(np.fft.ifft2(np.fft.fft2(g) * np.outer(np.fft.fft(k), np.fft.fft(k)))).astype(np.float32)
    return f / f.std()


def floor_picture(n=1600, side=6.4, tiled=True):
    """The floor from above, 4 mm a pixel: stone tiles, each a little different, with darker joints 5 mm wide."""
    a = ((np.arange(n) + 0.5) / n - 0.5) * side
    x, y = np.meshgrid(a + 0.17, a + 0.23)
    i, j = np.floor(x / TILE).astype(int), np.floor(y / TILE).astype(int)
    shade = np.random.default_rng(4).normal(0, 0.035, (40, 40))[i % 40, j % 40]
    v = 0.52 + 0.03 * noise(1, n, 5) + 0.025 * noise(2, n, 18)
    if tiled:
        v = v + shade
        edge = np.minimum(np.minimum(x % TILE, TILE - x % TILE), np.minimum(y % TILE, TILE - y % TILE))
        v = np.where(edge < 0.0025, 0.28, v)
    return np.float32(np.clip(v[..., None] * np.array([1.0, 0.93, 0.82]), 0, 1)), side


def wall_picture(n=1024):
    """Blobs in soft colours: something to hold on to."""
    c = np.stack([0.62 + 0.10 * noise(10 + k, n, 30) + 0.05 * noise(20 + k, n, 7) for k in range(3)], -1)
    return np.float32(np.clip(c, 0.05, 0.95))


class Room:
    def __init__(self, tiled=True):
        (self.ground, self.side), self.wall = floor_picture(tiled=tiled), wall_picture()

    def look(self, at, d):
        """What is seen from `at` in the directions d (h, w, 3): colours, and the way along d."""
        l, r, b, f = ROOM
        tl, tr, tb, tf, top = THING
        with np.errstate(all="ignore"):
            inv = 1 / np.where(np.abs(d) < 1e-9, 1e-9, d)
            tz = np.where(d[..., 2] < 0, (-1.5 - at[2]) * inv[..., 2], np.where(d[..., 2] > 0, (1.2 - at[2]) * inv[..., 2], 1e9))
            tx = np.where(d[..., 0] > 0, (r - at[0]) * inv[..., 0], (l - at[0]) * inv[..., 0])
            ty = np.where(d[..., 1] > 0, (f - at[1]) * inv[..., 1], (b - at[1]) * inv[..., 1])
            t = np.minimum(np.minimum(tz, tx), ty)
            kind = np.where(t == tz, 0, np.where(t == tx, 1, 2))
            # the box
            lo = np.array([tl, tb, -1.5]) - at
            hi = np.array([tr, tf, top]) - at
            a, c = lo * inv, hi * inv
            near, far = np.minimum(a, c), np.maximum(a, c)
            e, o = near.max(-1), far.min(-1)
        hit = (e > 0.05) & (e < o) & (e < t - 1e-6)
        t, kind = np.where(hit, e, t), np.where(hit, near.argmax(-1) + 3, kind)
        p = at + d * t[..., None]
        out = np.zeros((*t.shape, 3), np.float32)
        n = self.ground.shape[0]
        g = cv2.remap(self.ground, np.float32((p[..., 0] / self.side + 0.5) * n - 0.5), np.float32((p[..., 1] / self.side + 0.5) * n - 0.5), cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)
        k = self.wall.shape[0]
        u = np.where((kind == 1) | (kind == 3), p[..., 1], p[..., 0])
        v = np.where((kind == 0) | (kind == 5), p[..., 1], p[..., 2]) + 0.7 * kind
        w = cv2.remap(self.wall, np.float32((u / 3.0 % 1) * (k - 1)), np.float32((v / 3.0 % 1) * (k - 1)), cv2.INTER_LINEAR)
        ground = (kind == 0) & (d[..., 2] < 0)
        out = np.where(ground[..., None], g, w * np.where(kind >= 3, 0.75, 1.0)[..., None])
        return out, t * np.linalg.norm(d, axis=-1), ground


def camera(yaw, tilt, roll):
    a, e, r = yaw * RAD, tilt * RAD, roll * RAD
    f = np.array([math.sin(a) * math.cos(e), math.cos(a) * math.cos(e), math.sin(e)])
    right = np.array([math.cos(a), -math.sin(a), 0.0])
    up = np.cross(right, f)
    return np.stack([right * math.cos(r) + up * math.sin(r), up * math.cos(r) - right * math.sin(r), f])


def lap_of(room, seed=1):
    """The lap as the app has it, and where the phone truly was: rows and place of each view."""
    g = np.random.default_rng(seed)
    n = 18
    x, y = np.meshgrid((np.arange(W) + 0.5 - W / 2) / FOCAL, -(np.arange(H) + 0.5 - H / 2) / FOCAL)
    views, told, spin, true = [], [], [], []
    slow = lambda sd: np.interp(np.arange(n), np.linspace(0, n - 1, 6), g.normal(0, sd, 6))
    arm, aside, up, tilt, roll = 0.42 + slow(0.03), slow(0.02), slow(0.02), -55 + slow(1.5), slow(0.7)
    for k in range(n):
        yaw = k * 20 + g.uniform(-3, 3)
        rows, turn = camera(yaw, tilt[k], roll[k]), 20 * RAD * g.uniform(0.8, 1.2)
        at = np.array([arm[k] * math.sin(yaw * RAD) + aside[k], arm[k] * math.cos(yaw * RAD), up[k]])
        d = x[..., None] * rows[0] + y[..., None] * rows[1] + rows[2]
        # one column after the other is read while the phone turns on
        a = -turn * SKEW * ((np.arange(W) + 0.5) / W - 0.5)
        c, s = np.cos(a), np.sin(a)
        d = np.stack([d[..., 0] * c + d[..., 1] * s, d[..., 1] * c - d[..., 0] * s, d[..., 2]], -1)
        img, _, _ = room.look(at, d)
        img = cv2.GaussianBlur(img, (0, 0), 0.7) * (1 + 0.03 * g.normal()) + g.normal(0, 0.012, img.shape).astype(np.float32)
        views.append(np.uint8(np.clip(img, 0, 1) * 255 + 0.5))
        told.append(camera(yaw + g.normal(0, 0.12) + 1.0 * k / n, tilt[k] + g.normal(0, 0.1), roll[k] + g.normal(0, 0.1)))
        spin.append(-turn * SKEW)
        true.append((rows, at))
    # the room picture and its distances, from the eye
    top, high, bw, bh = 20.0, 64.0, 2048, 364
    a, e = np.meshgrid((np.arange(bw) + 0.5) / bw * 2 * np.pi, (top - (np.arange(bh) + 0.5) / bh * high) * RAD)
    d = np.stack([np.sin(a) * np.cos(e), np.cos(a) * np.cos(e), np.sin(e)], -1)
    band, far, _ = room.look(np.zeros(3), d)
    seen = e / RAD > -40 + 1.5 * np.sin(3 * a)
    far = cv2.resize(np.float32(far), (1024, 182), interpolation=cv2.INTER_AREA) * (1 + 0.02 * cv2.resize(noise(7, 128, 6), (1024, 182)))
    out = (np.arange(512) + 0.5) / 512 * 2 * np.pi
    with np.errstate(all="ignore"):
        walls = np.minimum(np.where(np.sin(out) > 0, ROOM[1], ROOM[0]) / np.sin(out), np.where(np.cos(out) > 0, ROOM[3], ROOM[2]) / np.cos(out))
    band = np.uint8(np.clip(band * seen[..., None], 0, 1) * 255)
    return dict(views=views, told=told, spin=spin, focal=FOCAL, band=band, seen=seen, far=far, top=top, high=high, ground=-1.5, outline=np.float32(walls)), true


def missed(lap, true, k):
    """mm between where a view is laid on the floor and where it was, over the part of it that shows floor near by."""
    x, y = (v.ravel() for v in np.meshgrid(np.linspace(60, W - 60, 9), np.linspace(60, H - 60, 11)))
    rows, at = true[k]
    d = (((x + 0.5 - W / 2) / FOCAL)[:, None] * rows[0] - ((y + 0.5 - H / 2) / FOCAL)[:, None] * rows[1] + rows[2])
    a = lap.spin[k] * ((x + 0.5) / W - 0.5)
    c, s = np.cos(a), np.sin(a)
    d = np.stack([d[:, 0] * c + d[:, 1] * s, d[:, 1] * c - d[:, 0] * s, d[:, 2]], 1)
    p = at + d * ((-1.5 - at[2]) / np.minimum(d[:, 2], -1e-3))[:, None]
    l, r, b, f = ROOM
    ok = (d[:, 2] < -0.2) & (p[:, 0] > l) & (p[:, 0] < r) & (p[:, 1] > b) & (p[:, 1] < f) & ~((p[:, 0] > THING[0]) & (p[:, 1] > THING[2])) & (np.hypot(p[:, 0], p[:, 1]) < 2)
    q = lap.onto(k, x[ok], y[ok], lap.p, -1.5)
    return 1000 * np.hypot(*(q - p[ok, :2]).T)


room = Room()
data, true = lap_of(room)
quiet = lambda *a: None
lap = F.Lap(**data)
res = F.picture(lap, say=quiet)
s = {k: round(float(v), 2) for k, v in res["signs"].items() if v is not None}
check("a made-up lap is shown", res["why"] is None, f"{res['why']} {s}")
miss = np.concatenate([missed(lap, true, k) for k in range(lap.m)])
check("its floor lies where the true one lies", np.median(miss) < 20 and np.quantile(miss, 0.9) < 35, f"{np.median(miss):.0f} mm, 90 % {np.quantile(miss, .9):.0f} mm")
a = F.axis(1024)
X, Y = np.meshgrid(a, a)
r = np.hypot(X, Y)
box = (X > THING[0]) & (Y > THING[2])
out = (X < ROOM[0] - 0.05) | (X > ROOM[1] + 0.05) | (Y < ROOM[2] - 0.05) | (Y > ROOM[3] + 0.05)
fl = res["floor"]
check("little that is no floor is taken for floor", (fl & (box | out)).sum() < 0.03 * fl.sum(), f"{100 * (fl & (box | out)).sum() / fl.sum():.1f} % of {fl.sum() * (5.6 / 1024) ** 2:.1f} m2")
check("nothing is shown behind the walls", float(res["on"][out & (r > 0.5)].max()) < 0.02)
lively = cv2.absdiff(np.float32(res["rgb"]).mean(-1), cv2.GaussianBlur(np.float32(res["rgb"]).mean(-1), (0, 0), 3))
none = cv2.distanceTransform(np.uint8(~fl), cv2.DIST_L2, 5) * 5.6 / 1024 > 0.15
check("where nobody saw floor there is a plain tone", float(np.quantile(lively[none & (res["on"] > 0.1)], 0.99)) < 0.004 < float(lively[fl & (r < 1.5)].mean()), f"{np.quantile(lively[none & (res['on'] > 0.1)], .99):.4f} beside {lively[fl & (r < 1.5)].mean():.4f}")
again = F.Lap(**data)
flat = F.picture(again, say=quiet, solved=res["solved"])
check("the same again gives the same", flat["why"] is None and float(np.abs(flat["rgb"] - res["rgb"]).max()) < 1e-6)

# half of the views show another place than the sensor says: they were mixed up
mixed = dict(data, views=[data["views"][k if k % 2 else (k + 8) % 18] for k in range(18)])
why = F.picture(F.Lap(**mixed), say=quiet)["why"]
check("views that were mixed up are refused", why is not None, str(why))


# ---------------------------------------------------------------------------------------------- 3. kept and drawn

same(MESH, '"uniform float Eg" to "uniform sampler2D Gr;uniform vec4 Gs;uniform float Eg"')
frag = re.search(r'MESH_FRAG = """(.*?)"""', MESH, re.S).group(1)
def lines(name):
    t = MESH[MESH.index(f"private val {name} = listOf("):]
    return re.findall(r'"((?:[^"\\])*)" to "((?:[^"\\])*)"', t[:t.index("\n)")])


swaps = lines("FLOOR_TEXT")
made = frag
assert swaps[2][1].endswith("if(Gs.y>0.&&pic&&!thing&&!block&&vD.z<-.3){vec2 gi=step(vec2(0.),ga)*step(ga,vec2(1.));vec4 gr=textureGrad(Gr,ga,gu,gw);pl=mix(pl,pow(gr.rgb,vec3(Gs.z)),Gs.y*gi.x*gi.y*gr.a);}"), "never on walls and things"
for a, b in swaps:
    assert made.count(a) == 1, f"MESH_FRAG has this {made.count(a)} times: {a}"
    made = made.replace(a, b)
check("the shader of a room without a floor knows nothing of one", len(swaps) == 3 and not re.search(r"\bG[rs]\b", frag) and all(b in made for _, b in swaps))
check("the plain tone, and only it, gets the floor", "pl=mix(pl,pow(gr.rgb,vec3(Gs.z)),Gs.y*" in made and made.index("vec3 pl=vX.rgb;if(") < made.index("c=mix(vK>.4?pl:") and all(re.search(rf"\b{w}\b", made[:made.index("vec3 pl=")]) for w in ("pic", "thing", "block")))
same(BOX, 'q.set("Gs", 1 / f.side, laid, if (r.source.final) m.lift else 1.0, f.ground)', "\n    laid = 1.0\n    ground = next?.floor", "GLES30.GL_TEXTURE_WRAP_S, GLES30.GL_CLAMP_TO_EDGE", "surface.draw(w, h, f != null, round) { q ->")
assert "ga=vD.xy*(Gs.x*Gs.w/min(vD.z,-.05))+.5" in made
# the same for a room with the inside view: from above it shows the round picture of it
turned = frag
for a, b in lines("ROUND_TEXT"):
    assert turned.count(a) == 1, f"MESH_FRAG has this {turned.count(a)} times: {a}"
    turned = turned.replace(a, b)
sphere = re.search(r'SPHERE_FRAG = """(.*?)"""', BOX, re.S).group(1)
check("from above a direction finds the same pixel of the round picture as from inside",
      "q=.5+atan(l,-d.z)*Ld.x*vec2(d.x,-d.y)/l" in sphere and "rq=.5+atan(rl,-d.z)*Ld.x*vec2(d.x,-d.y)/rl" in turned and "rl=max(length(d.xy),1e-6)" in turned)
same(BOX, "val round = r.source.final && lowSmall != 0 && surface.canRound()", 'bind(2, ends, q, "Se")', "lowLaid, m.lift, disc.shown)")
g = np.random.default_rng(5)
for ground in (-1.5, -1.31):
    k = g.integers(0, 1024, (200, 2))
    on = np.c_[F.axis(1024)[k], np.full(200, ground)]
    p = on * g.uniform(0.6, 1.4, 200)[:, None]  # anywhere on the look from the eye to it
    ga = p[:, :2] * (1 / F.SIDE * ground / np.minimum(p[:, 2], -0.05))[:, None] + 0.5
    check(f"the shader finds the pixel of a place, floor at {ground}", np.abs(ga * 1024 - 0.5 - k).max() < 1e-6)
same(FLOOR, "FloorPano.SIDE, ground, FloorPano.PX", "val edge = when (sensorOrientation) { 90 -> -1; 270 -> 1; else -> 0 }", "rate * v.optLong(\"skewNs\") / 1e9 * edge", '.getString("room.floor", null) == "on"')
same(FILES, 'private const val FLOOR = "floor"', 'private const val FLOOR_ON = "floorOn"', "FLOOR -> if (floors) ground = part()", "FLOOR_ON -> if (floors) groundOn = part()", "(if (floors) f.pano else f.pano.with(floor = null))", "!starts(old, MAGIC_DEPTH)")
check("PX and ON of the app are those of the picture", kotlin("PX") == 1024 and kotlin("ON") == 512)


def lay(on, n):
    """PanoBox.lay: how much to show, smooth in between."""
    same(BOX, "val v = ((y + 0.5f) * m / n - 0.5f).coerceIn(0f, m - 1f)", "val j = min(v.toInt(), m - 2)", "val a = (at(k) * (1 - f) + at(k + 1) * f) * (1 - g) + (at(k + m) * (1 - f) + at(k + m + 1) * f) * g")
    m = on.shape[0]
    v = np.clip((np.arange(n) + 0.5) * m / n - 0.5, 0, m - 1)
    j = np.minimum(v.astype(int), m - 2)
    f = v - j
    o = on.astype(float)
    o = o[j] * (1 - f[:, None]) + o[j + 1] * f[:, None]
    return (o[:, j] * (1 - f) + o[:, j + 1] * f + 0.5).astype(np.uint8)


small = np.uint8(cv2.resize(np.float32(res["on"]), (512, 512), interpolation=cv2.INTER_AREA) * 255 + 0.5)
check("the mask is unpacked as OpenCV would", np.abs(lay(small, 1024).astype(int) - cv2.resize(small, (1024, 1024), interpolation=cv2.INTER_LINEAR)).max() <= 1)
size = sum(len(cv2.imencode(k, i, q)[1]) for k, i, q in ((".jpg", np.uint8(res["rgb"] * 255 + 0.5)[..., ::-1], [1, 88]), (".png", small, [])))
check("it is small beside a room of 8 MB at most", size < 900_000, f"{size // 1000} kB")

print("all good" if fails == 0 else f"{fails} FAILED")
sys.exit(fails > 0)
