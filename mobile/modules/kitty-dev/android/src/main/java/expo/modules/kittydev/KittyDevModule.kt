package expo.modules.kittydev

import android.content.Intent
import android.provider.Settings
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class KittyDevModule : Module() {
  private val context get() = requireNotNull(appContext.reactContext)
  private var preview: Preview? = null
  private val lock = Any()

  override fun definition() = ModuleDefinition {
    Name("KittyDev")

    AsyncFunction("openPreview") { base: String, token: String, id: String, metroPort: Int ->
      require(id.matches(Regex("[a-f0-9]{32}")))
      require(metroPort == 0 || metroPort in 1024..65535)
      val req = bridgeRequest(base, token, "preview?id=$id")
      synchronized(lock) {
        // Keep the foreground service running while replacing a Metro listener.
        if (metroPort != 0) DebugService.expo?.close() else preview?.close()
        val next = try { Preview(req, metroPort) } catch (e: Exception) {
          if (metroPort != 0) DebugService.closeExpo() else preview = null
          throw e
        }
        if (metroPort != 0) DebugService.keepExpo(context, next) else preview = next
        next.port
      }
    }
    Function("closePreview") { port: Int ->
      synchronized(lock) {
        if (preview?.port == port || port == 0) { preview?.close(); preview = null }
      }
    }
    Function("closeExpo") { DebugService.closeExpo() }
    Function("status") {
      val s = DebugService.state
      mapOf("state" to s.state, "address" to s.address, "port" to s.port,
        "expoPort" to (DebugService.expo?.port ?: 0))
    }
    Function("openSettings") {
      context.startActivity(Intent(Settings.ACTION_APPLICATION_DEVELOPMENT_SETTINGS)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }
    AsyncFunction("startAdb") { base: String, token: String, port: Int, pairing: Boolean, pairingPort: Int, code: String ->
      DebugService.start(context, AdbStart(bridgeRequest(base, token, "adb"), port, pairing, pairingPort, code))
    }
    Function("stopAdb") { DebugService.stop() }

    OnDestroy {
      synchronized(lock) { preview?.close(); preview = null }
      DebugService.closeExpo()
      DebugService.stop()
    }
  }
}
