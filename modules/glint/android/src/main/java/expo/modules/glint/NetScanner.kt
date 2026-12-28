package expo.modules.glint

import android.content.Context
import android.net.wifi.WifiManager
import java.io.InputStream
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.HttpURLConnection
import java.net.Inet4Address
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.MulticastSocket
import java.net.NetworkInterface
import java.net.Proxy
import java.net.Socket
import java.net.URL
import java.util.UUID
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/**
 * Local-network camera check (Wi-Fi client or hotspot). Nothing leaves the LAN.
 *  A) ONVIF WS-Discovery + SSDP multicast: devices identify themselves.
 *  B) TCP sweep of the /24 on camera / web ports (refused = host exists).
 *  C) RTSP OPTIONS + HTTP GET / on open ports; SSDP description XML.
 *  Classify: review (camera evidence) · unknown (services, no identity) · ordinary.
 */
object NetScanner {
  private val PORTS = listOf(554, 8554, 80, 8080, 81, 8081, 8000, 8899, 34567, 37777, 5000, 9000, 1935)
  private val CAM_PORTS = mapOf(34567 to "XMEye / iCSee camera apps", 37777 to "Dahua cameras", 8000 to "Hikvision cameras", 8899 to "cheap IP cameras", 1935 to "RTMP video streaming")
  private val CAM_WORDS = Regex("(?i)(ip ?cam|camera|webcam|\\bdvr\\b|\\bnvr\\b|hikvision|dahua|onvif|reolink|tapo|imou|ezviz|xmeye|icsee|v380|yoosee|wansview|foscam|amcrest|wyze|vstarcam|hipcam|mjpe?g|netcam|uniview|eufy|\\bipc\\b)")

  /** Sent with every request: what is asking, without the name of an app or a product. Without it Android would name the phone. */
  private const val AGENT = "local-network-check"

  class Host(val ip: String) {
    val open = ConcurrentHashMap.newKeySet<Int>()
    @Volatile var alive = false
    val names = linkedSetOf<String>()
    val evidence = mutableListOf<Pair<Int, String>>() // weight, reason
    val details = linkedMapOf<String, String>()
    var ordinary: String? = null
  }

  /** Set by cancel(): the running scan asks nobody anything more, says nothing more, and returns early. */
  private class Stop { @Volatile var asked = false }
  @Volatile private var running: Stop? = null
  fun cancel() { running?.asked = true }

  fun scan(context: Context, tell: (Map<String, Any?>) -> Unit): Map<String, Any?> {
    val stop = Stop().also { running = it }
    fun progress(p: Map<String, Any?>) { if (!stop.asked) tell(p) }
    val t0 = System.currentTimeMillis()
    val net = localNetwork() ?: return mapOf("ok" to false, "reason" to "Not connected to Wi-Fi (or hotspot)")
    val (iface, myIp, prefix) = net
    val base = myIp.substringBeforeLast('.')
    val hosts = ConcurrentHashMap<String, Host>()
    fun h(ip: String) = hosts.getOrPut(ip) { Host(ip) }

    val wifi = context.applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager
    val lock = wifi.createMulticastLock("glintguard").apply { setReferenceCounted(false); acquire() }
    try {
      progress(mapOf("step" to "discover", "message" to "Asking devices to identify themselves…"))
      val disco = Executors.newFixedThreadPool(2)
      // multicast must leave through the Wi-Fi / hotspot interface, not the default (mobile data) route
      val ni = NetworkInterface.getByName(iface)
      disco.submit { runCatching { wsDiscovery(ni, stop, ::h) } }
      disco.submit { runCatching { ssdp(ni, stop, ::h) } }
      disco.shutdown(); disco.awaitTermination(6, TimeUnit.SECONDS)

      progress(mapOf("step" to "sweep", "message" to "Checking 254 addresses…", "done" to 0, "total" to 254))
      val pool = Executors.newFixedThreadPool(96)
      val doneCount = java.util.concurrent.atomic.AtomicInteger()
      for (i in 1..254) {
        val ip = "$base.$i"
        if (ip == myIp) continue
        pool.submit {
          for (p in PORTS) {
            if (stop.asked) break
            try {
              Socket().use { s -> s.connect(InetSocketAddress(ip, p), 300) }
              h(ip).apply { alive = true; open.add(p) }
            } catch (e: java.net.ConnectException) {
              // Only a refusal proves a device is there. Android also throws ConnectException for
              // EHOSTUNREACH / ENETUNREACH (no device at that address), which must not count.
              if (e.message?.contains("ECONNREFUSED") == true) h(ip).alive = true
            } catch (_: Exception) {}
          }
          val d = doneCount.incrementAndGet()
          if (d % 32 == 0) progress(mapOf("step" to "sweep", "message" to "Checking 254 addresses…", "done" to d, "total" to 254))
        }
      }
      pool.shutdown(); pool.awaitTermination(40, TimeUnit.SECONDS)

      progress(mapOf("step" to "probe", "message" to "Looking for video streams…"))
      val probe = Executors.newFixedThreadPool(16)
      for (host in hosts.values.filter { it.open.isNotEmpty() || it.details.containsKey("location") }) {
        probe.submit { runCatching { if (!stop.asked) probeHost(host) } }
      }
      probe.shutdown(); probe.awaitTermination(15, TimeUnit.SECONDS)
    } finally {
      lock.release()
    }

    if (stop.asked) return mapOf("ok" to false, "reason" to "Cancelled")

    // gateway: x.x.x.1 when we are a client; we are the gateway on a hotspot
    val hotspot = iface.startsWith("swlan") || iface.startsWith("ap") || iface.startsWith("softap")
    if (!hotspot) hosts["$base.1"]?.let { if (it.evidence.isEmpty()) it.ordinary = "Router" }

    val list = hosts.values.filter { it.alive || it.names.isNotEmpty() }.map { host ->
      val score = host.evidence.sumOf { it.first }
      val cat = when {
        score >= 2 -> "review"
        host.ordinary != null -> "ordinary"
        host.open.isNotEmpty() -> "unknown"
        else -> "ordinary"
      }
      mapOf(
        "ip" to host.ip,
        "name" to (host.names.firstOrNull() ?: host.ordinary ?: if (host.open.isEmpty()) "Quiet device" else "Unknown device"),
        "category" to cat,
        "score" to score,
        "reasons" to host.evidence.sortedByDescending { it.first }.map { it.second },
        "ports" to host.open.sorted(),
        "details" to host.details.filterKeys { it != "location" },
        "kind" to (host.ordinary ?: ""),
      )
    }.sortedWith(compareBy({ mapOf("review" to 0, "unknown" to 1, "ordinary" to 2)[it["category"]] }, { it["ip"] as String }))

    return mapOf(
      "ok" to true,
      "network" to mapOf("iface" to iface, "ip" to myIp, "prefix" to prefix, "role" to if (hotspot) "hotspot" else "client", "subnet" to "$base.0/24"),
      "devices" to list,
      "isolated" to (list.none { it["ip"] != "$base.1" }),
      "durationMs" to (System.currentTimeMillis() - t0),
    )
  }

  /** (iface, ipv4, prefix) of the Wi-Fi client or hotspot interface. */
  private fun localNetwork(): Triple<String, String, Int>? {
    val cands = NetworkInterface.getNetworkInterfaces().toList().filter {
      it.isUp && !it.isLoopback && (it.name.startsWith("wlan") || it.name.startsWith("swlan") || it.name.startsWith("ap") || it.name.startsWith("softap"))
    }.sortedBy { if (it.name.startsWith("wlan")) 0 else 1 }
    for (ni in cands) for (ia in ni.interfaceAddresses) {
      val a = ia.address
      if (a is Inet4Address && a.isSiteLocalAddress) return Triple(ni.name, a.hostAddress!!, ia.networkPrefixLength.toInt())
    }
    return null
  }

  private fun wsDiscovery(ni: NetworkInterface?, stop: Stop, h: (String) -> Host) {
    val probe = """<?xml version="1.0" encoding="UTF-8"?><e:Envelope xmlns:e="http://www.w3.org/2003/05/soap-envelope" xmlns:w="http://schemas.xmlsoap.org/ws/2004/08/addressing" xmlns:d="http://schemas.xmlsoap.org/ws/2005/04/discovery" xmlns:dn="http://www.onvif.org/ver10/network/wsdl"><e:Header><w:MessageID>uuid:${UUID.randomUUID()}</w:MessageID><w:To e:mustUnderstand="true">urn:schemas-xmlsoap-org:ws:2005:04:discovery</w:To><w:Action e:mustUnderstand="true">http://schemas.xmlsoap.org/ws/2005/04/discovery/Probe</w:Action></e:Header><e:Body><d:Probe><d:Types>dn:NetworkVideoTransmitter</d:Types></d:Probe></e:Body></e:Envelope>""".toByteArray()
    MulticastSocket(null).use { s ->
      s.reuseAddress = true; s.bind(InetSocketAddress(0)); s.soTimeout = 600
      ni?.let { s.networkInterface = it }
      val grp = InetAddress.getByName("239.255.255.250")
      repeat(2) { s.send(DatagramPacket(probe, probe.size, grp, 3702)) }
      val end = System.currentTimeMillis() + 3000; val buf = ByteArray(16384)
      while (System.currentTimeMillis() < end && !stop.asked) {
        val p = DatagramPacket(buf, buf.size)
        try { s.receive(p) } catch (_: Exception) { continue }
        val txt = String(p.data, 0, p.length)
        val host = h(p.address.hostAddress!!); host.alive = true
        if (txt.contains("NetworkVideoTransmitter", true) || txt.contains("onvif", true)) {
          synchronized(host) {
            if (host.evidence.none { it.second.startsWith("Answers ONVIF") }) host.evidence.add(3 to "Answers ONVIF camera discovery")
            Regex("onvif://www.onvif.org/name/([^\\s<]+)").find(txt)?.let { host.names.add(java.net.URLDecoder.decode(it.groupValues[1], "UTF-8")) }
            Regex("onvif://www.onvif.org/hardware/([^\\s<]+)").find(txt)?.let { host.details["model"] = java.net.URLDecoder.decode(it.groupValues[1], "UTF-8") }
            host.details["service"] = "ONVIF camera control"
          }
        }
      }
    }
  }

  private fun ssdp(ni: NetworkInterface?, stop: Stop, h: (String) -> Host) {
    val msg = "M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: \"ssdp:discover\"\r\nMX: 2\r\nST: ssdp:all\r\n\r\n".toByteArray()
    MulticastSocket(null).use { s ->
      s.reuseAddress = true; s.bind(InetSocketAddress(0)); s.soTimeout = 600
      ni?.let { s.networkInterface = it }
      val grp = InetAddress.getByName("239.255.255.250")
      repeat(2) { s.send(DatagramPacket(msg, msg.size, grp, 1900)) }
      val end = System.currentTimeMillis() + 3000; val buf = ByteArray(4096)
      while (System.currentTimeMillis() < end && !stop.asked) {
        val p = DatagramPacket(buf, buf.size)
        try { s.receive(p) } catch (_: Exception) { continue }
        val txt = String(p.data, 0, p.length)
        val host = h(p.address.hostAddress!!); host.alive = true
        fun hdr(n: String) = Regex("(?im)^$n:\\s*(.+)$").find(txt)?.groupValues?.get(1)?.trim()
        synchronized(host) {
          hdr("LOCATION")?.let { host.details.putIfAbsent("location", it) }
          hdr("SERVER")?.let { host.details.putIfAbsent("server", it) }
          val st = hdr("ST") ?: ""
          if (st.contains("MediaRenderer", true)) host.ordinary = host.ordinary ?: "TV or speaker"
          if (st.contains("InternetGatewayDevice", true)) host.ordinary = "Router"
        }
      }
    }
  }

  private fun readSome(inp: InputStream, max: Int = 8192): String {
    val buf = ByteArray(max); var n = 0
    try { while (n < max) { val r = inp.read(buf, n, max - n); if (r <= 0) break; n += r } } catch (_: Exception) {}
    return String(buf, 0, n)
  }

  /**
   * The description a device says it has, only if that is on the device itself: its answer may name any address, also one on the
   * internet. The sender of an answer can be made up, so it must be a local address as well.
   */
  internal fun ownPage(location: String, ip: String): URL? = runCatching {
    val url = URL(location)
    val from = InetAddress.getByName(ip) // digits, so nothing is looked up
    val own = (url.protocol == "http" || url.protocol == "https") && url.host == ip && (from.isSiteLocalAddress || from.isLinkLocalAddress)
    // Put together again: what opens it may read a strange address ("https://elsewhere\@192.168.1.5/") in another way than URL does
    if (own) URL(url.protocol, ip, url.port, url.file) else null
  }.getOrNull()

  private fun probeHost(host: Host) {
    // RTSP
    for (p in listOf(554, 8554).filter { it in host.open }) {
      runCatching {
        Socket().use { s ->
          s.connect(InetSocketAddress(host.ip, p), 800); s.soTimeout = 1500
          s.getOutputStream().write("OPTIONS rtsp://${host.ip}:$p/ RTSP/1.0\r\nCSeq: 1\r\nUser-Agent: $AGENT\r\n\r\n".toByteArray())
          val r = readSome(s.getInputStream(), 2048)
          if (r.startsWith("RTSP/1.0")) synchronized(host) {
            host.evidence.add(3 to "Offers a camera video stream (RTSP, port $p)")
            host.details["port"] = "$p · RTSP"
            Regex("(?im)^Server:\\s*(.+)$").find(r)?.let { host.details["server"] = it.groupValues[1].trim() }
          }
        }
      }
    }
    // camera-app ports
    CAM_PORTS.forEach { (p, what) -> if (p in host.open) synchronized(host) { host.evidence.add((if (p == 8000 || p == 1935) 1 else 2) to "Port $p is used by $what") } }
    // HTTP pages
    for (p in listOf(80, 8080, 81, 8081, 8000, 8899, 5000, 9000).filter { it in host.open }.take(2)) {
      runCatching {
        Socket().use { s ->
          s.connect(InetSocketAddress(host.ip, p), 800); s.soTimeout = 1500
          s.getOutputStream().write("GET / HTTP/1.0\r\nHost: ${host.ip}\r\nUser-Agent: $AGENT\r\n\r\n".toByteArray())
          val r = readSome(s.getInputStream())
          val server = Regex("(?im)^Server:\\s*(.+)$").find(r)?.groupValues?.get(1)?.trim()
          val realm = Regex("(?i)realm=\"([^\"]+)\"").find(r)?.groupValues?.get(1)
          val title = Regex("(?is)<title>(.*?)</title>").find(r)?.groupValues?.get(1)?.trim()?.take(60)
          synchronized(host) {
            server?.let { host.details.putIfAbsent("server", it) }
            (title ?: realm)?.takeIf { it.isNotBlank() }?.let { host.names.add(it) }
            host.details.putIfAbsent("web", "Web page on port $p")
            val text = listOfNotNull(server, realm, title).joinToString(" ")
            CAM_WORDS.find(text)?.let { host.evidence.add(2 to "Web page mentions “${it.value}”") }
          }
        }
      }
    }
    // SSDP description
    host.details["location"]?.let { ownPage(it, host.ip) }?.let { page ->
      runCatching {
        val c = page.openConnection(Proxy.NO_PROXY).apply { connectTimeout = 1200; readTimeout = 1500 }
        (c as HttpURLConnection).instanceFollowRedirects = false // it could lead away again
        c.setRequestProperty("User-Agent", AGENT)
        val x = readSome(c.getInputStream(), 16384)
        fun tag(n: String) = Regex("(?is)<$n>(.*?)</$n>").find(x)?.groupValues?.get(1)?.trim()
        synchronized(host) {
          tag("friendlyName")?.let { host.names.add(it) }
          listOfNotNull(tag("manufacturer"), tag("modelName")).joinToString(" ").takeIf { it.isNotBlank() }?.let { host.details["maker"] = it }
          val text = listOfNotNull(tag("friendlyName"), tag("manufacturer"), tag("modelName"), tag("deviceType")).joinToString(" ")
          CAM_WORDS.find(text)?.let { host.evidence.add(2 to "Describes itself as “${it.value}”") }
          if (text.contains("MediaRenderer", true) || text.contains("TV", false)) host.ordinary = host.ordinary ?: "TV or speaker"
        }
      }
    }
  }
}
