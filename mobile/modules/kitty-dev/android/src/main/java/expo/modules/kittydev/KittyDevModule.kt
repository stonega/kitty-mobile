package expo.modules.kittydev

import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import android.provider.Settings
import android.webkit.MimeTypeMap
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class KittyDevModule : Module() {
  private val context get() = requireNotNull(appContext.reactContext)
  private var preview: Preview? = null
  private val lock = Any()

  override fun definition() = ModuleDefinition {
    Name("KittyDev")

    // Let the chooser grant read access to the selected viewer only. Never
    // grant the URI to every app that advertises support for this type.
    AsyncFunction("openPreviewFile") { raw: String, title: String ->
      val uri = Uri.parse(raw)
      val parts = uri.pathSegments
      require(uri.scheme == "content" && uri.authority == "${context.packageName}.FileSystemFileProvider")
      require(parts.size == 4 && parts[0] == "cached_expo_files" && parts[1] == "kitty-preview")
      require(parts.none { it == ".." || it == "." || '/' in it } && uri.query == null && uri.fragment == null)
      val ext = parts.last().substringAfterLast('.', "").lowercase()
      val type = MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext) ?: "application/octet-stream"
      val view = Intent(Intent.ACTION_VIEW).apply {
        setDataAndTypeAndNormalize(uri, type)
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
      }
      val activity = appContext.currentActivity ?: return@AsyncFunction false
      if (view.resolveActivity(activity.packageManager) == null) return@AsyncFunction false
      try {
        activity.startActivity(Intent.createChooser(view, title))
        true
      } catch (_: ActivityNotFoundException) {
        false
      }
    }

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
