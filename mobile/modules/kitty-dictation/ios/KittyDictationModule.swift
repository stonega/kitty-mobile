import AVFoundation
import CryptoKit
import ExpoModulesCore

private final class Capture {
  let id: String
  let mic = AVAudioEngine()
  let slots = DispatchSemaphore(value: 100)
  var handle: OpaquePointer? // Accessed only on the recognition queue.
  var tapped = false
  var activated = false
  var observers: [NSObjectProtocol] = []

  init(_ id: String) { self.id = id }
}

public class KittyDictationModule: Module {
  private let audio = DispatchQueue(label: "kitty.microphone", qos: .userInitiated)
  private let recognition = DispatchQueue(label: "kitty.tinyasr", qos: .userInitiated)
  private var current: Capture? // Owned by the audio queue.

  public func definition() -> ModuleDefinition {
    Name("KittyDictation")
    Events("onStream")

    AsyncFunction("sha256") { (uri: String) throws -> String in
      guard let url = URL(string: uri), url.isFileURL else { throw URLError(.badURL) }
      let data = try Data(contentsOf: url, options: .mappedIfSafe)
      return SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }

    Function("start") { (id: String, model: String, vad: String, language: String) in
      self.audio.async { self.begin(id, model, vad, language) }
    }
    Function("stop") { (id: String) in
      self.audio.async { self.end(id, finish: true) }
    }
    Function("cancel") { (id: String) in
      self.audio.async { self.end(id) }
    }
    OnAppEntersBackground { self.audio.async { self.end() } }
    OnDestroy { self.audio.async { self.end() } }
  }

  private func begin(_ id: String, _ model: String, _ vad: String, _ language: String) {
    end()
    let capture = Capture(id)
    current = capture
    recognition.async {
      if let a = URL(string: model), let v = URL(string: vad), a.isFileURL, v.isFileURL {
        capture.handle = kitty_open(a.path, v.path, language)
      }
      let loaded = capture.handle != nil
      self.audio.async {
        guard self.current === capture else { return }
        guard loaded else { self.end(id, error: "model"); return }
        do { try self.listen(capture) } catch { self.end(id, error: "mic") }
      }
    }
  }

  private func listen(_ capture: Capture) throws {
    let session = AVAudioSession.sharedInstance()
    try session.setCategory(.record, mode: .measurement)
    try session.setActive(true)
    capture.activated = true
    let input = capture.mic.inputNode
    let src = input.outputFormat(forBus: 0)
    guard src.sampleRate > 0, src.channelCount > 0,
          let dst = AVAudioFormat(standardFormatWithSampleRate: 16000, channels: 1),
          let converter = AVAudioConverter(from: src, to: dst) else { throw URLError(.cannotDecodeRawData) }
    let id = capture.id
    for (name, object) in [(AVAudioSession.interruptionNotification, session as AnyObject),
                           (Notification.Name.AVAudioEngineConfigurationChange, capture.mic as AnyObject)] {
      capture.observers.append(NotificationCenter.default.addObserver(forName: name, object: object, queue: nil) {
        [weak self] _ in self?.fail(id)
      })
    }
    input.installTap(onBus: 0, bufferSize: AVAudioFrameCount(src.sampleRate / 10), format: src) {
      [weak self, weak capture] buffer, _ in
      guard let self, let capture else { return }
      let capacity = AVAudioFrameCount(ceil(Double(buffer.frameLength) * 16000 / src.sampleRate)) + 32
      guard let output = AVAudioPCMBuffer(pcmFormat: dst, frameCapacity: capacity) else { self.fail(id); return }
      var provided = false
      var issue: NSError?
      let status = converter.convert(to: output, error: &issue) { _, state in
        if provided { state.pointee = .noDataNow; return nil }
        provided = true
        state.pointee = .haveData
        return buffer
      }
      guard status != .error else { self.fail(id); return }
      let count = Int(output.frameLength)
      if count == 0 { return }
      guard capture.slots.wait(timeout: .now()) == .success else { self.fail(id); return }
      self.recognition.async {
        defer { capture.slots.signal() }
        guard let handle = capture.handle, let samples = output.floatChannelData?[0] else { return }
        let levels = (0..<3).map { part -> Float in
          let start = count * part / 3
          let end = count * (part + 1) / 3
          var energy: Float = 0
          for i in start..<end { energy += samples[i] * samples[i] }
          return sqrt(energy / Float(max(1, end - start)))
        }
        self.sendEvent("onStream", ["id": id, "type": "level", "levels": levels])
        if let result = kitty_feed(handle, samples, count) {
          let json = String(cString: result)
          if json != "[]" { self.sendEvent("onStream", ["id": id, "type": "text", "json": json]) }
        }
      }
    }
    capture.tapped = true
    try capture.mic.start()
    sendEvent("onStream", ["id": id, "type": "ready"])
  }

  private func fail(_ id: String) {
    audio.async { self.end(id, error: "mic") }
  }

  private func end(_ id: String? = nil, finish: Bool = false, error: String? = nil) {
    guard let capture = current, id == nil || id == capture.id else { return }
    current = nil
    for token in capture.observers { NotificationCenter.default.removeObserver(token) }
    if capture.tapped { capture.mic.inputNode.removeTap(onBus: 0) }
    capture.mic.stop()
    if capture.activated { try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation) }
    if let error { sendEvent("onStream", ["id": capture.id, "type": error]) }
    recognition.async {
      guard let handle = capture.handle else { return }
      if finish, let result = kitty_finish(handle) {
        self.sendEvent("onStream", ["id": capture.id, "type": "end", "json": String(cString: result)])
      }
      kitty_close(handle)
      capture.handle = nil
    }
  }
}
