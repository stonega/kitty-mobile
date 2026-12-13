package expo.modules.kittydev

import android.content.Context
import android.net.nsd.NsdManager
import android.net.nsd.NsdServiceInfo
import java.io.Closeable
import java.net.NetworkInterface

// Resolve Android's advertised TLS service, ignoring other phones on this WLAN.
// Older NSD implementations permit only one resolution at a time.
@Suppress("DEPRECATION")
internal class LocalAdb(context: Context, private val found: (Int) -> Unit) :
  NsdManager.DiscoveryListener, Closeable {
  private val manager = context.getSystemService(NsdManager::class.java)
  private val pending = ArrayDeque<NsdServiceInfo>()
  private var resolving = false
  private var closed = false

  fun start() {
    runCatching { manager.discoverServices("_adb-tls-connect._tcp.", NsdManager.PROTOCOL_DNS_SD, this) }
  }

  @Synchronized override fun onServiceFound(info: NsdServiceInfo) {
    if (closed || pending.size >= 32) return
    pending.addLast(info)
    resolve()
  }

  @Synchronized private fun resolve() {
    if (closed || resolving || pending.isEmpty()) return
    resolving = true
    val next = pending.removeFirst()
    runCatching {
      manager.resolveService(next, object : NsdManager.ResolveListener {
        override fun onResolveFailed(info: NsdServiceInfo, code: Int) = done()
        override fun onServiceResolved(info: NsdServiceInfo) {
          val own = runCatching {
            info.host?.let { NetworkInterface.getByInetAddress(it) } != null
          }.getOrDefault(false)
          if (own && info.port in 1024..65535) found(info.port)
          done()
        }
      })
    }.onFailure { done() }
  }

  @Synchronized private fun done() { resolving = false; resolve() }
  override fun onStartDiscoveryFailed(type: String, code: Int) = close()
  override fun onStopDiscoveryFailed(type: String, code: Int) {}
  override fun onDiscoveryStarted(type: String) {}
  override fun onDiscoveryStopped(type: String) {}
  override fun onServiceLost(info: NsdServiceInfo) {}
  @Synchronized override fun close() {
    if (closed) return
    closed = true
    pending.clear()
    runCatching { manager.stopServiceDiscovery(this) }
  }
}
