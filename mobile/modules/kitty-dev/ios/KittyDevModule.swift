import ExpoModulesCore
import Foundation
import Network

public final class KittyDevModule: Module {
  private let queue = DispatchQueue(label: "kitty.preview")
  private var listener: NWListener?
  private var pending: Promise?
  private var clients: [UUID: PreviewConnection] = [:]

  public func definition() -> ModuleDefinition {
    Name("KittyDev")
    AsyncFunction("openPreview") { (base: String, token: String, id: String, metroPort: Int, promise: Promise) in
      guard metroPort == 0, id.range(of: "^[a-f0-9]{32}$", options: .regularExpression) != nil,
            var parts = URLComponents(string: base), parts.host != nil,
            parts.scheme == "https" || parts.scheme == "http",
            parts.query == nil, parts.fragment == nil, parts.user == nil, parts.password == nil else {
        promise.reject("ERR_PREVIEW", "Invalid service")
        return
      }
      parts.scheme = parts.scheme == "https" ? "wss" : "ws"
      parts.path += (parts.path.hasSuffix("/") ? "" : "/") + "ws/dev/preview"
      parts.queryItems = [URLQueryItem(name: "id", value: id)]
      guard let url = parts.url else {
        promise.reject("ERR_PREVIEW", "Invalid endpoint")
        return
      }
      self.queue.async {
        self.stop()
        self.pending = promise
        do {
          let params = NWParameters.tcp
          params.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: .any)
          let server = try NWListener(using: params)
          self.listener = server
          server.stateUpdateHandler = { [weak self, weak server] state in
            guard let self, let server, self.listener === server else { return }
            switch state {
            case .ready:
              guard let port = server.port else { self.stop(); return }
              self.pending?.resolve(Int(port.rawValue))
              self.pending = nil
            case .failed: self.stop()
            default: break
            }
          }
          server.newConnectionHandler = { [weak self, weak server] client in
            guard let self, let server, self.listener === server, self.clients.count < 24 else {
              client.cancel()
              return
            }
            let key = UUID()
            let connection = PreviewConnection(client, queue: self.queue) { [weak self] in
              self?.clients.removeValue(forKey: key)
            }
            self.clients[key] = connection
            connection.start(url, token: token)
          }
          server.start(queue: self.queue)
        } catch { self.stop() }
      }
    }
    Function("closePreview") { (port: Int) in
      self.queue.async {
        if port == 0 || self.listener?.port?.rawValue == UInt16(exactly: port) { self.stop() }
      }
    }
    OnDestroy { self.queue.async { self.stop() } }
  }

  private func stop() {
    pending?.reject("ERR_PREVIEW", "Listener closed")
    pending = nil
    listener?.cancel()
    listener = nil
    let previous = clients
    clients.removeAll()
    for stream in previous.values { stream.close() }
  }
}

// Limit buffering to one outstanding read in each direction. Avoid cookies,
// shared connection state and redirects to other services.
private final class PreviewConnection: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
  let client: NWConnection
  let queue: DispatchQueue
  let done: () -> Void
  var task: URLSessionWebSocketTask?
  var session: URLSession?

  init(_ client: NWConnection, queue: DispatchQueue, done: @escaping () -> Void) {
    self.client = client
    self.queue = queue
    self.done = done
  }

  func start(_ url: URL, token: String) {
    var request = URLRequest(url: url)
    request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization")
    let config = URLSessionConfiguration.ephemeral
    config.httpCookieStorage = nil
    let session = URLSession(configuration: config, delegate: self, delegateQueue: nil)
    self.session = session
    let socket = session.webSocketTask(with: request)
    task = socket
    socket.resume()
    client.start(queue: queue)
    readClient()
    readServer()
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                  newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
    completionHandler(nil)
  }

  func readClient() {
    client.receive(minimumIncompleteLength: 1, maximumLength: 32768) { [weak self] data, _, _, error in
      guard let self else { return }
      guard let data, !data.isEmpty, error == nil else { self.close(); return }
      self.task?.send(.data(data)) { error in
        self.queue.async { if error == nil { self.readClient() } else { self.close() } }
      }
    }
  }

  func readServer() {
    task?.receive { [weak self] result in
      guard let self else { return }
      self.queue.async {
        guard case .success(.data(let data)) = result else { self.close(); return }
        self.client.send(content: data, completion: .contentProcessed { error in
          if error == nil { self.readServer() } else { self.close() }
        })
      }
    }
  }

  func close() {
    guard let socket = task else { return }
    task = nil
    socket.cancel(with: .normalClosure, reason: nil)
    session?.invalidateAndCancel()
    session = nil
    client.cancel()
    done()
  }
}
