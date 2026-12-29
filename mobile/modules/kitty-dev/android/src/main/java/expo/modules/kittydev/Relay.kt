package expo.modules.kittydev

import okhttp3.*
import okio.ByteString
import okio.ByteString.Companion.toByteString
import org.json.JSONObject
import java.io.Closeable
import java.net.*
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.concurrent.thread

private val loopback = InetAddress.getByAddress(byteArrayOf(127, 0, 0, 1))
private val client by lazy {
  OkHttpClient.Builder()
    .followRedirects(false)
    .followSslRedirects(false)
    .connectTimeout(10, TimeUnit.SECONDS)
    .pingInterval(20, TimeUnit.SECONDS)
    .build()
}

// Never include credentials in a WebView URL, page headers or a deep link.
internal fun bridgeRequest(base: String, token: String, path: String): Request {
  val uri = URI(base)
  require(uri.host != null && uri.userInfo == null && uri.query == null && uri.fragment == null)
  require(uri.scheme == "https" || uri.scheme == "http")
  require(token.isNotBlank())
  return Request.Builder().url(base.trimEnd('/') + "/ws/dev/" + path)
    .header("Authorization", "Bearer $token").build()
}

// ADB ends at the port chosen on this device, never at a peer-selected address.
// Web previews work in the opposite direction with an already accepted socket.
internal class Relay(
  private val request: Request,
  @Volatile private var local: Socket? = null,
  private val adbPort: Int = 0,
  private val pairing: Boolean = false,
  private val status: (String, String) -> Unit = { _, _ -> },
  private val finished: (Relay) -> Unit
) : WebSocketListener(), Closeable {
  private val closed = AtomicBoolean()
  @Volatile private var ws: WebSocket? = null
  private var hello: String? = null

  fun start(code: String = "") {
    if (adbPort != 0) {
      require(adbPort in 1024..65535)
      hello = JSONObject().put("mode", if (pairing) "pair" else "connect").put("code", code).toString()
    }
    val next = client.newWebSocket(request, this)
    ws = next
    if (closed.get()) next.cancel()
  }

  override fun onOpen(web: WebSocket, response: Response) {
    if (closed.get()) return web.cancel()
    val init = hello
    hello = null
    if (init != null) web.send(init) else readLocal(web)
  }

  override fun onMessage(web: WebSocket, text: String) {
    if (closed.get() || adbPort == 0) return
    try {
      val msg = JSONObject(text)
      when (val state = msg.getString("state")) {
        "start" -> {
          check(local == null)
          val socket = Socket()
          local = socket
          if (closed.get()) return socket.close()
          socket.connect(InetSocketAddress(loopback, adbPort), 3000)
          readLocal(web)
        }
        "connected", "paired", "rejected", "unavailable" -> status(state, msg.optString("address"))
        else -> close()
      }
      if (msg.getString("state") == "start") status("handshake", msg.optString("address"))
    } catch (_: Exception) {
      status("port", "")
      close()
    }
  }

  private fun readLocal(web: WebSocket) {
    val socket = local ?: return close()
    thread(name = "KittyDevReader", isDaemon = true) {
      try {
        socket.tcpNoDelay = true
        val buf = ByteArray(32768)
        val input = socket.getInputStream()
        while (!closed.get()) {
          val n = input.read(buf)
          if (n < 0) {
            // Pairing closes the local socket just before the CLI reports success.
            if (!pairing) web.close(1000, null)
            return@thread
          }
          while (web.queueSize() > 256 * 1024 && !closed.get()) Thread.sleep(4)
          if (!web.send(buf.toByteString(0, n))) break
        }
      } catch (_: Exception) {
        // The peer or owner closed this stream.
      }
      close()
    }
  }

  override fun onMessage(web: WebSocket, bytes: ByteString) {
    try {
      val socket = local ?: return close()
      bytes.write(socket.getOutputStream())
    } catch (_: Exception) { close() }
  }

  override fun onClosing(web: WebSocket, code: Int, reason: String) {
    web.close(1000, null)
    close()
  }
  override fun onClosed(web: WebSocket, code: Int, reason: String) = close()
  override fun onFailure(web: WebSocket, error: Throwable, response: Response?) {
    if (response?.code in listOf(401, 403, 404, 503)) status("unavailable", "")
    close()
  }
  override fun close() {
    if (!closed.compareAndSet(false, true)) return
    runCatching { local?.close() }
    ws?.cancel()
    finished(this)
  }
}

internal class Preview(request: Request, port: Int) : Closeable {
  private val active = ConcurrentHashMap.newKeySet<Relay>()
  private val listener = ServerSocket().apply {
    reuseAddress = true
    bind(InetSocketAddress(loopback, port), 16)
  }
  val port = listener.localPort

  init {
    thread(name = "KittyPreview", isDaemon = true) {
      try {
        while (!listener.isClosed) {
          val socket = listener.accept()
          if (active.size >= 24) { socket.close(); continue }
          val relay = Relay(request, socket) { active.remove(it) }
          active.add(relay)
          if (listener.isClosed) relay.close() else relay.start()
        }
      } catch (_: Exception) { close() }
    }
  }
  override fun close() {
    runCatching { listener.close() }
    active.toList().forEach { it.close() }
  }
}
