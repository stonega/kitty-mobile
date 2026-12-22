package expo.modules.kittydev

import android.app.*
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.*
import okhttp3.Request
import java.util.Locale

internal data class AdbStart(val request: Request, val port: Int, val pair: Boolean,
                             val pairingPort: Int, val code: String)
internal data class AdbState(val state: String = "off", val address: String = "", val port: Int = 0)

// Only a visible, user-initiated session may keep the relay alive. Never persist
// the request, pairing code or port. Android's own ADB authorization is separate.
class DebugService : Service() {
  companion object {
    private const val CHANNEL = "kitty-development"
    private const val REPLY = "pairing"
    private const val STOP = "stop"
    private const val START = "adb"
    private const val EXPO = "expo"
    private const val CLOSE_EXPO = "close-expo"
    private const val NOTIFICATION = 3081
    private val codeFormat = Regex("^[0-9]{6}$")
    private val main = Handler(Looper.getMainLooper())
    @Volatile private var service: DebugService? = null
    @Volatile private var pending: AdbStart? = null
    @Volatile internal var state = AdbState()
      private set
    @Volatile internal var expo: Preview? = null
      private set

    internal fun start(context: Context, config: AdbStart) {
      require(Build.VERSION.SDK_INT >= 30 && wifi(context))
      require(config.port == 0 || config.port in 1024..65535)
      if (config.code.isNotEmpty()) require(config.pair && config.pairingPort in 1024..65535 && codeFormat.matches(config.code))
      pending = config
      state = AdbState("starting")
      try {
        context.startForegroundService(Intent(context, DebugService::class.java).setAction(START))
      } catch (e: Exception) { pending = null; state = AdbState("unavailable"); throw e }
    }

    internal fun keepExpo(context: Context, preview: Preview) {
      expo?.close()
      expo = preview
      try {
        context.startForegroundService(Intent(context, DebugService::class.java).setAction(EXPO))
      } catch (e: Exception) { expo = null; preview.close(); throw e }
    }
    internal fun closeExpo() {
      expo?.close()
      expo = null
      main.post { service?.update() }
    }
    internal fun stop() {
      pending = null
      state = AdbState()
      main.post { service?.stopAdb("off") }
    }

    private fun wifi(context: Context): Boolean {
      val manager = context.getSystemService(ConnectivityManager::class.java)
      @Suppress("DEPRECATION")
      return manager.allNetworks.any {
        manager.getNetworkCapabilities(it)?.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) == true
      }
    }
  }

  private val handler = Handler(Looper.getMainLooper())
  private var request: Request? = null
  private var finder: LocalAdb? = null
  private var relay: Relay? = null
  private var port = 0
  private var automaticPort = false
  private var address = ""
  private var tries = 0
  private var paired = false
  private val zh get() = Locale.getDefault().language == "zh"
  private fun label(en: String, cn: String) = if (zh) cn else en
  private val expiry = Runnable { stopAdb("expired") }
  private val expoExpiry = Runnable { closeExpo() }
  private val timeout = Runnable { stopAdb(if (state.state == "waiting") "port" else "unavailable") }
  private val retry = Runnable { connect() }

  override fun onBind(intent: Intent?): IBinder? = null
  override fun onCreate() {
    super.onCreate()
    service = this
    getSystemService(NotificationManager::class.java).createNotificationChannel(
      NotificationChannel(CHANNEL, "Kitty Mobile · Dev", NotificationManager.IMPORTANCE_LOW)
    )
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    when (intent?.action) {
      STOP -> stopAdb("off")
      CLOSE_EXPO -> closeExpo()
      EXPO -> {
        handler.removeCallbacks(expoExpiry)
        handler.postDelayed(expoExpiry, 60 * 60_000L)
        update()
      }
      START -> {
        val config = pending
        pending = null
        clear()
        if (config == null) { update(); return START_NOT_STICKY }
        request = config.request
        port = config.port
        automaticPort = port == 0
        tries = 0
        paired = false
        handler.postDelayed(expiry, 60 * 60_000L)
        if (config.pair && config.code.isEmpty()) {
          setState("input")
          handler.postDelayed(timeout, 120000)
        } else if (config.pair) pair(config.pairingPort, config.code)
        else connect()
      }
      REPLY -> {
        if (request != null && state.state == "input") {
          val words = RemoteInput.getResultsFromIntent(intent)?.getCharSequence(REPLY)
            ?.toString()?.trim()?.split(Regex("\\s+")).orEmpty()
          val p = words.firstOrNull()?.toIntOrNull() ?: 0
          if (words.size == 2 && p in 1024..65535 && codeFormat.matches(words[1])) pair(p, words[1])
          else update()
        } else update()
      }
      else -> update()
    }
    return START_NOT_STICKY
  }

  private fun setState(value: String) {
    state = AdbState(value, address, port)
    update()
  }

  private fun pair(pairingPort: Int, code: String) {
    setState("pairing")
    begin(pairingPort, code)
  }

  private fun connect() {
    if (request == null) return
    if (!wifi(this)) return stopAdb("wifi")
    if (port != 0) {
      setState("connecting")
      begin(port, "")
      return
    }
    setState("waiting")
    handler.postDelayed(timeout, 15000)
    val watch = LocalAdb(this) { p ->
      handler.post {
        if (request != null && state.state == "waiting") {
          finder?.close()
          finder = null
          handler.removeCallbacks(timeout)
          port = p
          connect()
        }
      }
    }
    finder = watch
    watch.start()
  }

  private fun begin(target: Int, code: String) {
    val req = request ?: return
    handler.removeCallbacks(timeout)
    val pairing = code.isNotEmpty()
    handler.postDelayed(timeout, if (pairing) 55000 else 30000)
    lateinit var stream: Relay
    stream = Relay(req, adbPort = target, pairing = pairing, status = { value, endpoint ->
      handler.post {
        if (relay !== stream) return@post
        when (value) {
          "handshake" -> address = endpoint
          "connected" -> {
            handler.removeCallbacks(timeout)
            tries = 0
            setState(value)
          }
          "paired" -> {
            paired = true
            relay = null
            stream.close()
            address = ""
            handler.removeCallbacks(timeout)
            connect()
          }
          else -> stopAdb(value)
        }
      }
    }) { ended ->
      handler.post {
        if (ended !== relay) return@post
        relay = null
        handler.removeCallbacks(timeout)
        if (pairing) stopAdb("rejected")
        else if (!wifi(this)) stopAdb("wifi")
        else if (++tries > 3) stopAdb("unavailable")
        else {
          address = ""
          if (automaticPort) port = 0
          setState("retrying")
          handler.postDelayed(retry, 1000L shl tries)
        }
      }
    }
    relay = stream
    stream.start(code)
  }

  private fun clear() {
    request = null
    handler.removeCallbacks(retry)
    handler.removeCallbacks(timeout)
    handler.removeCallbacks(expiry)
    finder?.close()
    finder = null
    val old = relay
    relay = null
    old?.close()
    address = ""
  }

  private fun stopAdb(reason: String) {
    clear()
    state = AdbState(if (paired && reason == "port") "paired" else reason)
    update()
  }

  private fun action(name: String, title: String): Notification.Action {
    val mutable = name == REPLY
    val flags = if (mutable && Build.VERSION.SDK_INT >= 31) PendingIntent.FLAG_MUTABLE
                else if (mutable) 0 else PendingIntent.FLAG_IMMUTABLE
    val intent = PendingIntent.getService(this, 1, Intent(this, DebugService::class.java).setAction(name),
      PendingIntent.FLAG_UPDATE_CURRENT or flags)
    val builder = Notification.Action.Builder(null, title, intent)
    if (mutable) builder.addRemoteInput(RemoteInput.Builder(REPLY)
      .setLabel(label("Pairing port and code, separated by a space", "配对端口 空格 六位配对码")).build())
    return builder.build()
  }

  private fun update() {
    if (request == null && expo == null) {
      stopForeground(STOP_FOREGROUND_REMOVE)
      stopSelf()
      return
    }
    val input = state.state == "input"
    val title = listOfNotNull(if (request != null) "ADB" else null, if (expo != null) "Expo Go" else null)
    val body = when {
      input -> label("Open pairing on this phone, then reply with port and code", "在系统中打开配对码，然后回复配对端口和配对码")
      state.state == "connected" -> label("Debugging via ", "正在调试 · ") + state.address
      request != null -> label("Connecting to your computer…", "正在连接电脑…")
      else -> label("Forwarding Metro to Expo Go", "正在为 Expo Go 转发 Metro")
    }
    val smallIcon = resources.getIdentifier("notification_icon", "drawable", packageName)
      .takeIf { it != 0 } ?: android.R.drawable.stat_notify_sync
    val iconColor = resources.getIdentifier("notification_icon_color", "color", packageName)
      .takeIf { it != 0 }?.let { getColor(it) } ?: 0xFF38BDF8.toInt()
    val note = Notification.Builder(this, CHANNEL).setContentTitle("Kitty Mobile · " + title.joinToString(" + "))
      .setContentText(body).setStyle(Notification.BigTextStyle().bigText(body))
      .setVisibility(Notification.VISIBILITY_PRIVATE).setOngoing(true).setOnlyAlertOnce(true)
      .setSmallIcon(smallIcon)
      .setColor(iconColor)
    packageManager.getLaunchIntentForPackage(packageName)?.let {
      note.setContentIntent(PendingIntent.getActivity(this, 2, it, PendingIntent.FLAG_IMMUTABLE))
    }
    if (input) note.addAction(action(REPLY, label("Enter port & code", "输入端口和配对码")))
    if (request != null) note.addAction(action(STOP, label("Stop ADB", "断开 ADB")))
    if (expo != null) note.addAction(action(CLOSE_EXPO, label("Stop Expo", "关闭 Expo")))
    if (Build.VERSION.SDK_INT >= 29) startForeground(NOTIFICATION, note.build(), ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE)
    else startForeground(NOTIFICATION, note.build())
  }

  override fun onDestroy() {
    if (request != null) state = AdbState()
    clear()
    handler.removeCallbacksAndMessages(null)
    expo?.close()
    expo = null
    service = null
    super.onDestroy()
  }
}
