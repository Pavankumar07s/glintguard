package expo.modules.glint

import android.content.Context
import android.os.SystemClock
import android.util.Log
import expo.modules.kotlin.exception.CodedException
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject
import java.util.zip.CRC32
import kotlin.coroutines.ContinuationInterceptor
import kotlin.math.abs

/** One photo of a floor lap as it is kept: what [FloorViews] says of it, and the photo as a JPEG. */
internal class LapShot(val part: Int, val told: DoubleArray, val spin: Double, val jpeg: ByteArray)

/** Everything the inside view of a room is made of ([SphereRun]) that isn't in the room's own entry. */
internal class LapPhotos(
  /** px of every photo of the lap, and its focal length */
  val w: Int, val h: Int, val focal: Double,
  /** in the order of [FloorViews] */
  val lap: List<LapShot>,
  /** the photos of the turn, and the arm they were taken with ([RoomPano.Level]) */
  val sides: List<RoomPano.Side>, val arm: Double,
  val marks: List<SphereMark>,
)

/** How [LapPhotos] are written: a text that says what there is (the head), and every photo on its own, those of the lap first. No Android: a laptop can run it. */
internal object LapFormat {
  private const val VERSION = 1

  fun photos(k: LapPhotos): List<ByteArray> = k.lap.map { it.jpeg } + k.sides.map { it.jpeg }

  fun head(k: LapPhotos): JSONObject = JSONObject().put("v", VERSION).put("tries", 0).put("w", k.w).put("h", k.h).put("focal", k.focal).put("arm", k.arm)
    .put("lap", JSONArray().also { a -> k.lap.forEach { a.put(about(it.jpeg).put("part", it.part).put("told", numbers(it.told)).put("spin", it.spin)) } })
    .put("turn", JSONArray().also { a -> k.sides.forEach { a.put(about(it.jpeg).put("view", it.view).put("rows", numbers(it.rows)).put("at", numbers(it.at))) } })
    .put("marks", JSONArray().also { a -> k.marks.forEach { m -> a.put(JSONObject().put("id", m.id).put("rel", m.rel).put("elevation", m.elevation).put("sights", JSONArray().also { s -> m.sights.toSortedMap().forEach { (view, at) -> s.put(numbers(doubleArrayOf(view.toDouble(), at[0], at[1]))) } })) } })

  /** [photo]: the photos one after the other, null = missing. IllegalStateException for everything that isn't whole: half of it is worth nothing. */
  fun open(head: JSONObject, photo: (Int) -> ByteArray?): LapPhotos {
    var n = 0
    fun next(o: JSONObject): ByteArray {
      val b = photo(n++) ?: error("a photo is missing")
      if (b.size != o.getInt("len") || crc(b) != o.getLong("crc")) error("a photo is damaged")
      return b
    }
    try {
      if (head.getInt("v") != VERSION) error("another version")
      val lap = head.getJSONArray("lap").let { a -> List(a.length()) { k -> a.getJSONObject(k).let { LapShot(it.getInt("part"), numbers(it, "told", 9), number(it, "spin"), next(it)) } } }
      val turn = head.getJSONArray("turn").let { a -> List(a.length()) { k -> a.getJSONObject(k).let { RoomPano.Side(it.getInt("view"), numbers(it, "rows", 9), numbers(it, "at", 3), next(it)) } } }
      val marks = head.getJSONArray("marks").let { a -> List(a.length()) { k -> a.getJSONObject(k).let { SphereMark(it.getInt("id"), number(it, "rel"), number(it, "elevation"), sights(it)) } } }
      val k = LapPhotos(head.getInt("w"), head.getInt("h"), number(head, "focal"), lap, turn, number(head, "arm"), marks)
      if (lap.size < FloorTrack.LEAST_PARTS || turn.isEmpty() || k.w !in 16..8192 || k.h !in 16..8192 || !(k.focal > 0) || !(k.arm > 0)) error("not whole")
      return k
    } catch (e: JSONException) {
      throw IllegalStateException("damaged", e)
    }
  }

  /** A lap that an older app kept has none. */
  private fun sights(o: JSONObject): Map<Int, DoubleArray> = o.optJSONArray("sights")?.let { a ->
    (0 until a.length()).associate { k -> a.getJSONArray(k).let { it.getInt(0) to doubleArrayOf(it.getDouble(1), it.getDouble(2)) } }
  } ?: emptyMap()
  private fun about(b: ByteArray) = JSONObject().put("len", b.size).put("crc", crc(b))
  private fun crc(b: ByteArray) = CRC32().apply { update(b) }.value
  private fun numbers(a: DoubleArray) = JSONArray().also { j -> a.forEach { j.put(it) } }
  private fun numbers(o: JSONObject, name: String, n: Int) = o.getJSONArray(name).let { a -> if (a.length() != n) error("damaged") else DoubleArray(n) { a.getDouble(it) } }
  private fun number(o: JSONObject, name: String) = o.getDouble(name).also { if (!it.isFinite()) error("damaged") }
}

/**
 * The photos of a floor lap on the disk, until the inside view of their room is made, and the room from above out of it ([RoomFloor]): the app may be closed or the phone switched off before that.
 *
 * They are entries of the [Vault], so they are encrypted like the picture of the room, go with "delete everything", and as [Vault.LOCAL_ONLY] are in no backup.
 * One entry for each photo: the vault has one thread for all, and a room has about 20 MB. The head comes last. Without it the photos are nothing, and [list] takes
 * them away: a room is kept whole or not at all. Names: "local.lap.", when it was kept (ms, 13 digits), ".", id of the room's picture, and for a photo "." and its number.
 */
internal object LapKeep {
  /** So often the making may fail, or end with the app. It is counted before it begins: a crash of the native part can't come back for ever. */
  const val TRIES = 3
  private const val PREFIX = Vault.LOCAL_ONLY + "lap."
  private val NAME = Regex("""local\.lap\.(\d{13})\.(roompic\.[A-Za-z0-9]+)(\.\d{1,3})?""")
  private const val OLD_MS = 7 * 24 * 3_600_000L
  /** So much stays free on the phone besides: the room itself is stored again, bigger, when its inside view is made. */
  private const val SPARE_BYTES = 200_000_000L
  private const val TAG = FloorLap.TAG

  /** [shown]: the inside view is stored, and the photos wait only for the room from above. */
  class Entry(val born: Long, val id: String, val tries: Int, val shown: Boolean)
  /** All that belongs to one room. [head]: null = it was cut off. */
  private class Group(val born: Long, val id: String, val names: List<String>) { val head = names.firstOrNull { NAME.matchEntire(it)!!.groupValues[3].isEmpty() } }

  /** Slow: some seconds. False = nothing was kept. [wanted]: is the room still there? Asked on the vault's thread, before every photo: what is deleted can't come back. */
  fun put(ctx: Context, id: String, k: LapPhotos, wanted: () -> Boolean): Boolean {
    val since = SystemClock.elapsedRealtime()
    return try {
      val name = PREFIX + System.currentTimeMillis().toString().padStart(13, '0') + "." + id
      val photos = LapFormat.photos(k)
      val bytes = photos.sumOf { it.size.toLong() }
      if (ctx.filesDir.usableSpace < bytes + SPARE_BYTES) error("no space")
      fun write(entry: String, b: ByteArray) = onVault { if (wanted()) Vault.writeBytes(ctx, entry, b) else error("the room has gone") }
      onVault { if (id !in Vault.list(ctx, id)) error("the room has gone") }
      photos.forEachIndexed { n, b -> write("$name.$n", b) }
      write(name, LapFormat.head(k).toString().toByteArray(Charsets.UTF_8))
      Log.i(TAG, "kept {\"photos\":${photos.size},\"kB\":${bytes / 1000},\"ms\":${SystemClock.elapsedRealtime() - since}}")
      true
    } catch (e: Throwable) { // incl. OutOfMemoryError: it is made from memory all the same
      Log.w(TAG, "not kept: ${why(e)}")
      remove(ctx, id)
      false
    }
  }

  /** What still waits, the newest first. Takes away what was cut off, is too old, was tried too often, or whose room has gone. Never while [put] is at work. */
  fun list(ctx: Context): List<Entry> = onVault {
    val rooms = Vault.list(ctx, RoomFiles.PREFIX).toSet()
    groups(ctx).mapNotNull { g ->
      try {
        val head = g.head
        if (head == null || g.id !in rooms || abs(System.currentTimeMillis() - g.born) > OLD_MS) error("cut off, old, or without a room")
        val o = head(ctx, head) ?: return@mapNotNull null
        val tries = o.getInt("tries")
        if (tries >= TRIES) error("tried $tries times")
        Entry(g.born, g.id, tries, o.optBoolean("shown"))
      } catch (e: Exception) { // IllegalStateException, JSONException
        Log.i(TAG, "kept photos deleted: ${why(e)}")
        g.names.forEach { runCatching { Vault.delete(ctx, it) } }
        null
      }
    }.sortedByDescending { it.born }
  }

  /** Slow. Null = they can't be read just now, or have gone. IllegalStateException = they never can. */
  fun open(ctx: Context, id: String): LapPhotos? = try {
    onVault { groups(ctx).firstOrNull { it.id == id }?.head?.let { name -> head(ctx, name)?.let { name to it } } }
      ?.let { (name, head) -> LapFormat.open(head) { n -> onVault { Vault.plainDoc(ctx, "$name.$n") } } }
  } catch (e: CodedException) {
    if (e.code == DAMAGED) error("damaged") else null
  }

  /** [by] tries more. [arm]: the room may have got its distances since. False = it could not be written down. */
  fun count(ctx: Context, id: String, by: Int, arm: Double?): Boolean = change(ctx, id) { o ->
    o.put("tries", (o.getInt("tries") + by).coerceAtLeast(0))
    if (arm != null) o.put("arm", arm)
  }

  /** The inside view is stored: from now on the photos wait only for the room from above. */
  fun shown(ctx: Context, id: String): Boolean = change(ctx, id) { it.put("shown", true) }

  private fun change(ctx: Context, id: String, what: (JSONObject) -> Unit): Boolean = runCatching {
    onVault {
      val name = groups(ctx).firstOrNull { it.id == id }?.head ?: return@onVault false
      val o = head(ctx, name) ?: return@onVault false
      what(o)
      Vault.writeBytes(ctx, name, o.toString().toByteArray(Charsets.UTF_8))
      true
    }
  }.getOrDefault(false)

  fun remove(ctx: Context, id: String) { runCatching { onVault { gone(ctx, id) } } }

  /** On the vault's thread: the room [id] is being deleted. The head goes first: if the rest is cut off, [list] ends it. */
  fun gone(ctx: Context, id: String) {
    for (g in groups(ctx)) if (g.id == id) (listOfNotNull(g.head) + g.names).distinct().forEach { runCatching { Vault.delete(ctx, it) } }
  }

  /** On the vault's thread, as [head]. */
  private fun groups(ctx: Context): List<Group> = Vault.list(ctx, PREFIX).mapNotNull { n -> NAME.matchEntire(n)?.let { it to n } }
    .groupBy({ (m, _) -> m.groupValues[1].toLong() to m.groupValues[2] }) { it.second }.map { (k, names) -> Group(k.first, k.second, names) }

  /** Null = not now: Android's key store can fail for a moment. IllegalStateException = damaged. */
  private fun head(ctx: Context, name: String): JSONObject? = try {
    JSONObject(String(Vault.plainDoc(ctx, name) ?: error("gone"), Charsets.UTF_8))
  } catch (e: CodedException) {
    if (e.code == DAMAGED) error("damaged") else null
  } catch (e: JSONException) {
    throw IllegalStateException("damaged", e)
  }

  private const val DAMAGED = "E_VAULT_CORRUPT"
  private fun why(e: Throwable) = (e as? CodedException)?.code ?: e.message?.take(60) ?: e.javaClass.simpleName
  /** As [RoomFiles]: the vault's queue on this thread, which waits. */
  private fun <T> onVault(block: () -> T): T = runBlocking(Vault.scope.coroutineContext[ContinuationInterceptor]!!) { block() }
}
