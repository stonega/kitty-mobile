package expo.modules.kittydictation

import android.annotation.SuppressLint
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.MediaRecorder
import android.net.Uri
import android.os.Build
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.security.MessageDigest
import java.util.concurrent.ArrayBlockingQueue
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread
import kotlin.math.sqrt

private object Engine {
  init { System.loadLibrary("kittyasr") }
  external fun open(model: String, vad: String, language: String): Long
  external fun feed(handle: Long, pcm: ShortArray, count: Int): ByteArray
  external fun finish(handle: Long): ByteArray
  external fun close(handle: Long)
}

private class Capture(val id: String) {
  @Volatile var stop = false
  @Volatile var cancel = false
  @Volatile var failed = false
  @Volatile var drained = false
  val queue = ArrayBlockingQueue<ShortArray>(100)
}

class KittyDictationModule : Module() {
  private val worker = Executors.newSingleThreadExecutor()
  @Volatile private var current: Capture? = null

  override fun definition() = ModuleDefinition {
    Name("KittyDictation")
    Events("onStream")

    AsyncFunction("sha256") { uri: String ->
      val digest = MessageDigest.getInstance("SHA-256")
      File(path(uri)).inputStream().use { input ->
        val buffer = ByteArray(65536)
        while (true) {
          val n = input.read(buffer)
          if (n < 0) break
          digest.update(buffer, 0, n)
        }
      }
      digest.digest().joinToString("") { "%02x".format(it) }
    }

    Function("start") { id: String, model: String, vad: String, language: String ->
      current?.cancel = true
      val capture = Capture(id)
      current = capture
      worker.execute { recognize(capture, model, vad, language) }
    }
    Function("stop") { id: String ->
      current?.takeIf { it.id == id }?.stop = true
    }
    Function("cancel") { id: String ->
      current?.takeIf { it.id == id }?.cancel = true
    }
    OnActivityEntersBackground { current?.cancel = true }
    OnDestroy {
      current?.cancel = true
      worker.shutdown()
    }
  }

  private fun path(uri: String) = requireNotNull(Uri.parse(uri).path)

  // Let the existing player decide whether to resume when we release focus.
  // Never send a global play/pause toggle, which can start an idle player.
  @Suppress("DEPRECATION")
  private fun acquireAudioFocus(c: Capture): () -> Unit {
    val manager = checkNotNull(appContext.reactContext?.getSystemService(AudioManager::class.java))
    val listener = AudioManager.OnAudioFocusChangeListener { change ->
      if (change < 0 && !c.stop && !c.cancel) c.failed = true
    }
    val gain = AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_EXCLUSIVE
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      val attributes = AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_ASSISTANT)
        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH)
        .build()
      val request = AudioFocusRequest.Builder(gain)
        .setAudioAttributes(attributes)
        .setOnAudioFocusChangeListener(listener)
        .build()
      check(manager.requestAudioFocus(request) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED)
      return { manager.abandonAudioFocusRequest(request) }
    }
    check(manager.requestAudioFocus(listener, AudioManager.STREAM_MUSIC, gain) == AudioManager.AUDIOFOCUS_REQUEST_GRANTED)
    return { manager.abandonAudioFocus(listener) }
  }

  // AudioRecord and TinyASR run independently, so a second pass at a pause can't drop audio.
  @SuppressLint("MissingPermission")
  private fun record(c: Capture) {
    var mic: AudioRecord? = null
    var releaseFocus: (() -> Unit)? = null
    try {
      val channel = AudioFormat.CHANNEL_IN_MONO
      val format = AudioFormat.ENCODING_PCM_16BIT
      val size = AudioRecord.getMinBufferSize(16000, channel, format)
      check(size > 0)
      if (c.cancel || c.stop) return
      releaseFocus = acquireAudioFocus(c)
      mic = AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, 16000, channel, format, maxOf(size, 12800))
      if (c.cancel || c.stop || c.failed) return
      mic.startRecording()
      check(mic.recordingState == AudioRecord.RECORDSTATE_RECORDING)
      sendEvent("onStream", mapOf("id" to c.id, "type" to "ready"))
      while (!c.stop && !c.cancel && !c.failed) {
        val samples = ShortArray(1600)
        val n = mic.read(samples, 0, samples.size)
        check(n > 0)
        check(c.queue.offer(if (n == samples.size) samples else samples.copyOf(n)))
        // Keep the recognizer's 100 ms packets, but preserve the peaks within each syllable.
        val levels = List(3) { part ->
          val start = n * part / 3
          val end = n * (part + 1) / 3
          var energy = 0.0
          for (i in start until end) energy += samples[i] * samples[i]
          sqrt(energy / maxOf(1, end - start)) / 32768
        }
        sendEvent("onStream", mapOf("id" to c.id, "type" to "level", "levels" to levels))
      }
    } catch (_: Exception) {
      c.failed = true
    } finally {
      runCatching { mic?.release() }
      runCatching { releaseFocus?.invoke() }
      c.drained = true
    }
  }

  private fun recognize(c: Capture, model: String, vad: String, language: String) {
    if (c.cancel) return
    var handle = 0L
    try {
      handle = Engine.open(path(model), path(vad), language)
      check(handle != 0L)
      if (c.cancel) return
      thread(name = "KittyMic") { record(c) }
      while (!c.cancel && !c.failed && (!c.drained || c.queue.isNotEmpty())) {
        val samples = c.queue.poll(120, TimeUnit.MILLISECONDS) ?: continue
        val json = Engine.feed(handle, samples, samples.size).decodeToString()
        if (json != "[]") sendEvent("onStream", mapOf("id" to c.id, "type" to "text", "json" to json))
      }
      if (c.cancel) return
      check(!c.failed)
      val json = Engine.finish(handle).decodeToString()
      sendEvent("onStream", mapOf("id" to c.id, "type" to "end", "json" to json))
    } catch (_: Exception) {
      c.failed = true
      if (!c.cancel) sendEvent("onStream", mapOf("id" to c.id, "type" to if (handle == 0L) "model" else "mic"))
    } finally {
      if (handle != 0L) Engine.close(handle)
    }
  }
}
