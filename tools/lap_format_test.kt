package expo.modules.glint

import org.json.JSONObject

// The photos of a floor lap as they are kept on the disk (LapFormat in LapKeep.kt): packed and unpacked, damaged, cut off. For a laptop, not part of the app:
// compile it with the module's classes and org.json, then run expo.modules.glint.Lap_format_testKt.

private var wrong = 0
private fun ok(name: String, yes: Boolean) { if (!yes) wrong++; println("$name: ${if (yes) "OK" else "FAIL"}") }

internal fun madeUp(parts: Int = 18, turn: Int = 42): LapPhotos {
  val r = java.util.Random(7)
  fun photo(n: Int) = ByteArray(n).also { r.nextBytes(it) }
  fun numbers(n: Int) = DoubleArray(n) { r.nextGaussian() * if (it % 2 == 0) 1.0 else 1e-7 }
  return LapPhotos(
    960, 1280, 931.0 + 1 / 3.0, List(parts) { LapShot((it + 5) % 18, numbers(9), r.nextGaussian() / 100, photo(2000 + it)) },
    List(turn) { RoomPano.Side(it * 2, numbers(9), numbers(3), photo(1000 + it)) }, 0.4123, listOf(SphereMark(4, 100.25, -20.5), SphereMark(7, -50.0, 1 / 7.0)),
  )
}

internal fun formatTest(): Int {
  val k = madeUp()
  val photos = LapFormat.photos(k)
  val text = LapFormat.head(k).toString()
  fun open(head: String = text, photo: (Int) -> ByteArray? = { photos[it] }) = LapFormat.open(JSONObject(head), photo)
  fun refused(name: String, run: () -> Any) = ok(name, try { run(); false } catch (e: IllegalStateException) { true })

  val o = open()
  ok("all of it comes back", o.w == k.w && o.h == k.h && o.focal == k.focal && o.arm == k.arm && o.lap.size == 18 && o.sides.size == 42)
  ok("the lap, number for number", k.lap.zip(o.lap).all { (a, b) -> a.part == b.part && a.told.contentEquals(b.told) && a.spin == b.spin && a.jpeg.contentEquals(b.jpeg) })
  ok("the turn, number for number", k.sides.zip(o.sides).all { (a, b) -> a.view == b.view && a.rows.contentEquals(b.rows) && a.at.contentEquals(b.at) && a.jpeg.contentEquals(b.jpeg) })
  ok("the finds", k.marks.zip(o.marks).all { (a, b) -> a.id == b.id && a.rel == b.rel && a.elevation == b.elevation } && o.marks.size == 2)

  refused("one byte of a photo of the lap is another") { open { n -> photos[n].let { if (n == 3) it.clone().also { b -> b[100] = (b[100] + 1).toByte() } else it } } }
  refused("one byte of a photo of the turn is another") { open { n -> photos[n].let { if (n == 59) it.clone().also { b -> b[0] = (b[0] + 1).toByte() } else it } } }
  refused("a photo is cut off") { open { n -> photos[n].let { if (n == 20) it.copyOf(it.size - 1) else it } } }
  refused("a photo is missing") { open { n -> photos[n].takeIf { n != 59 } } }
  refused("two photos have changed places") { open { n -> photos[if (n == 0) 1 else if (n == 1) 0 else n] } }
  refused("another version") { open(JSONObject(text).put("v", 2).toString()) }
  for (name in listOf("v", "w", "h", "focal", "arm", "lap", "turn", "marks")) refused("the head has no \"$name\"") { open(JSONObject(text).also { it.remove(name) }.toString()) }
  refused("a pose with eight numbers") { open(JSONObject(text).also { it.getJSONArray("lap").getJSONObject(0).getJSONArray("told").remove(0) }.toString()) }
  refused("too few parts of the circle") { madeUp(parts = 15).let { x -> LapFormat.open(LapFormat.head(x)) { LapFormat.photos(x)[it] } } }
  refused("no photo of the turn") { madeUp(turn = 0).let { x -> LapFormat.open(LapFormat.head(x)) { LapFormat.photos(x)[it] } } }
  ok("a head that is cut off is not read", (1 until text.length step 97).all { n -> try { JSONObject(text.substring(0, n)); false } catch (e: org.json.JSONException) { true } })
  println(if (wrong == 0) "format: all good" else "format: $wrong FAILED")
  return wrong
}

fun main() { if (formatTest() > 0) System.exit(1) }
