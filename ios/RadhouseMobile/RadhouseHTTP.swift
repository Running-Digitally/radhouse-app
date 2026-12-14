import Foundation
import React
import Security
import WebKit
import UserNotifications

private struct Workspace {
  let origin: String
  let host: String
  let tab = UUID().uuidString.lowercased()

  init?(_ origin: String) {
    guard let url = URLComponents(string: origin), url.scheme == "https",
          let host = url.host, host != "login.cloudflareaccess.org",
          host.range(of: #"^[a-z0-9.-]+$"#, options: .regularExpression) != nil,
          (1...65535).contains(url.port ?? 443),
          origin == "https://" + host + (url.port.map { ":\($0)" } ?? "") else { return nil }
    self.origin = origin
    self.host = host
  }
}

@objc(RadhouseHTTP)
class RadhouseHTTP: RCTEventEmitter {
  override static func requiresMainQueueSetup() -> Bool { false }
  override func supportedEvents() -> [String]! { ["RadhouseReply"] }
  private var stream: (id: String, task: URLSessionDataTask)?
  private func disconnect() {
    stream?.task.cancel()
    stream = nil
  }

  @objc(stopReplyStream:)
  func stopReplyStream(_ id: String) {
    if stream?.id == id { disconnect() }
  }

  @objc(startReplyStream:requestId:listener:access:local:resolver:rejecter:)
  func startReplyStream(_ tab: String, requestId: String, listener: String,
                        access: String, local: String, resolve: @escaping RCTPromiseResolveBlock,
                        reject: @escaping RCTPromiseRejectBlock) {
    guard let app = workspace, app.tab == tab, UUID(uuidString: requestId) != nil,
          let url = URL(string: app.origin + "/chat/messages/" + requestId + "/events"),
          url.host == app.host, !local.isEmpty, local.utf8.count <= 200, access.utf8.count <= 16384,
          ![local, access].contains(where: { $0.contains("\r") || $0.contains("\n") || $0.contains(";") }) else {
      reject("denied", "Invalid reply session", nil); return
    }
    disconnect()
    var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 65)
    request.setValue("text/event-stream", forHTTPHeaderField: "Accept")
    request.setValue("no-cache", forHTTPHeaderField: "Cache-Control")
    request.setValue(app.origin, forHTTPHeaderField: "Origin")
    request.setValue(tab, forHTTPHeaderField: "X-Radhouse-Browser-Tab")
    request.setValue("radhouse_session=\(local)", forHTTPHeaderField: "Cookie")
    if !access.isEmpty { request.setValue(access, forHTTPHeaderField: "cf-access-token") }
    let job = NetworkJob(loginHost: nil, resolve: resolve, reject: reject)
    job.streamBytes = { [weak self] bytes in
      self?.sendEvent(withName: "RadhouseReply", body: ["listener": listener, "bytes": bytes.base64EncodedString()])
    }
    stream = (listener, job.start(request))
  }
  private var workspace: Workspace?

  @objc(activate:resolver:rejecter:)
  func activate(_ origin: String, resolve: RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) {
    guard let next = Workspace(origin) else {
      reject("denied", "Invalid HTTPS origin", nil); return
    }
    disconnect()
    workspace = next
    resolve(next.tab)
  }

  @objc(requestNotificationPermission:rejecter:)
  func requestNotificationPermission(_ resolve: @escaping RCTPromiseResolveBlock,
                                     reject: @escaping RCTPromiseRejectBlock) {
    UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .badge, .sound]) { allowed, error in
      if error != nil {
        reject("permission_failed", "Notification permission unavailable", nil)
      } else {
        resolve(allowed)
      }
    }
  }

  @objc(prepareApplePush:rejecter:)
  func prepareApplePush(_ resolve: @escaping RCTPromiseResolveBlock,
                        reject: @escaping RCTPromiseRejectBlock) {
    DispatchQueue.main.async {
      ApplePushRegistration.shared.start(resolve: resolve, reject: reject)
    }
  }

  @objc(randomBytes:rejecter:)
  func randomBytes(_ resolve: RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) {
    var bytes = [UInt8](repeating: 0, count: 32)
    guard SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes) == errSecSuccess else {
      reject("random_failed", "Secure random unavailable", nil); return
    }
    resolve(Data(bytes).base64EncodedString())
    bytes.withUnsafeMutableBytes { $0.initializeMemory(as: UInt8.self, repeating: 0) }
  }

  @objc(request:url:method:access:local:csrf:body:resolver:rejecter:)
  func request(_ tab: String, url raw: String, method: String, access: String, local: String,
               csrf: String, body: String, resolve: @escaping RCTPromiseResolveBlock,
               reject: @escaping RCTPromiseRejectBlock) {
    guard let app = workspace, tab == app.tab,
          let url = URL(string: raw), url.scheme == "https", url.user == nil,
          url.password == nil, url.fragment == nil, url.absoluteString == raw,
          ["GET", "POST", "PUT", "DELETE"].contains(method), body.utf8.count <= 262144,
          access.utf8.count <= 16384, local.utf8.count <= 200, csrf.utf8.count <= 200,
          ![access, local, csrf].contains(where: { $0.contains("\r") || $0.contains("\n") || $0.contains(";") }) else {
      reject("denied", "Request not allowed", nil); return
    }
    let sameOrigin = raw.hasPrefix(app.origin + "/") && url.host == app.host
    let transfer = raw.range(of: #"^https://login\.cloudflareaccess\.org/transfer/[a-zA-Z0-9_-]{43}=$"#,
                             options: .regularExpression) != nil
    guard sameOrigin || (transfer && method == "GET" && access.isEmpty && local.isEmpty &&
                          csrf.isEmpty && body.isEmpty) else {
      reject("denied", "Request not allowed", nil); return
    }
    var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 65)
    request.httpMethod = method
    request.setValue("application/json", forHTTPHeaderField: "Accept")
    if sameOrigin {
      if !access.isEmpty { request.setValue(access, forHTTPHeaderField: "cf-access-token") }
      request.setValue(app.origin, forHTTPHeaderField: "Origin")
      request.setValue(app.tab, forHTTPHeaderField: "X-Radhouse-Browser-Tab")
      if !local.isEmpty { request.setValue("radhouse_session=\(local)", forHTTPHeaderField: "Cookie") }
      if !csrf.isEmpty { request.setValue(csrf, forHTTPHeaderField: "x-radhouse-csrf") }
    }
    if method != "GET" {
      request.setValue("application/json", forHTTPHeaderField: "Content-Type")
      request.httpBody = body.data(using: .utf8)
    }
    NetworkJob(loginHost: sameOrigin && method == "POST" && url.path == "/auth/login" ? app.host : nil, resolve: resolve, reject: reject).start(request)
  }

  @objc(syncCookies:access:local:resolver:rejecter:)
  func syncCookies(_ tab: String, access: String, local: String, resolve: @escaping RCTPromiseResolveBlock,
                   reject: @escaping RCTPromiseRejectBlock) {
    guard let app = workspace, tab == app.tab, let url = URL(string: app.origin + "/"),
          access.count <= 16384, !local.isEmpty, local.count <= 200,
          ![access,local].contains(where: { $0.contains(";") || $0.contains("\n") || $0.contains("\r") }) else {
      reject("denied", "Invalid viewer session", nil); return
    }
    // Omit Domain so the cookies stay host-only. Never install an empty Access cookie.
    var cookies = [HTTPCookie]()
    for (name,value) in [("CF_Authorization",access),("radhouse_session",local)] where !value.isEmpty {
      let header = "\(name)=\(value); Path=/; Secure; HttpOnly; SameSite=Strict"
      guard let cookie = HTTPCookie.cookies(withResponseHeaderFields: ["Set-Cookie": header], for: url).first,
            cookie.domain == app.host, cookie.isSecure, cookie.isHTTPOnly else {
        reject("denied", "Invalid viewer session", nil); return
      }
      cookies.append(cookie)
    }
    DispatchQueue.main.async {
      let group = DispatchGroup()
      for cookie in cookies {
        group.enter()
        WKWebsiteDataStore.default().httpCookieStore.setCookie(cookie) { group.leave() }
      }
      group.notify(queue: .main) { resolve(nil) }
    }
  }

  @objc(clearCookies:resolver:rejecter:)
  func clearCookies(_ releaseBinding: Bool, resolve: @escaping RCTPromiseResolveBlock, reject: RCTPromiseRejectBlock) {
    disconnect()
    if releaseBinding { workspace = nil }
    DispatchQueue.main.async {
      // Older builds mirrored viewer cookies to the shared app cookie jar.
      let jar = HTTPCookieStorage.shared
      for cookie in jar.cookies ?? [] where ["radhouse_session", "CF_Authorization"].contains(cookie.name) {
        jar.deleteCookie(cookie)
      }
      // This app's WebKit store is dedicated to its private authenticated viewers.
      WKWebsiteDataStore.default().removeData(ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(),
        modifiedSince: .distantPast) { resolve(nil) }
    }
  }
}

private final class NetworkJob: NSObject, URLSessionDataDelegate {
  private let loginHost: String?
  private let resolve: RCTPromiseResolveBlock
  private let reject: RCTPromiseRejectBlock
  private var data = Data()
  private var tooLarge = false
  init(loginHost: String?, resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    self.loginHost = loginHost
    self.resolve = resolve; self.reject = reject
  }
  var streamBytes: ((Data) -> Void)?
  private var received = 0
  @discardableResult
  func start(_ request: URLRequest) -> URLSessionDataTask {
    let config = URLSessionConfiguration.ephemeral
    config.urlCredentialStorage = nil; config.httpCookieStorage = nil; config.httpShouldSetCookies = false; config.urlCache = nil
    config.timeoutIntervalForRequest = 65; config.timeoutIntervalForResource = streamBytes == nil ? 70 : 600
    let queue = OperationQueue(); queue.maxConcurrentOperationCount = 1
    let session = URLSession(configuration: config, delegate: self, delegateQueue: queue)
    let task = session.dataTask(with: request)
    task.resume()
    return task
  }
  func urlSession(_ session: URLSession, task: URLSessionTask,
                  willPerformHTTPRedirection response: HTTPURLResponse,
                  newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
    completionHandler(nil)
  }
  func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive chunk: Data) {
    if let deliver = streamBytes {
      guard let response = dataTask.response as? HTTPURLResponse,
            response.statusCode == 200, response.mimeType?.lowercased() == "text/event-stream",
            received + chunk.count <= 8_388_608 else { dataTask.cancel(); return }
      received += chunk.count
      deliver(chunk)
      return
    }
    guard data.count + chunk.count <= 4194304 else { tooLarge = true; dataTask.cancel(); return }
    data.append(chunk)
  }
  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    defer { session.finishTasksAndInvalidate() }
    if streamBytes != nil {
      resolve((task.response as? HTTPURLResponse)?.statusCode ?? 0)
      return
    }
    guard error == nil, !tooLarge, let response = task.response as? HTTPURLResponse,
          let body = String(data: data, encoding: .utf8) else {
      reject("network_failed", "Could not complete secure request", nil); return
    }
    var token = ""
    if let host = loginHost, response.url?.host == host, response.statusCode == 200,
       let url = response.url, let headers = response.allHeaderFields as? [String:String] {
      token = HTTPCookie.cookies(withResponseHeaderFields: headers, for: url).first {
        $0.name == "radhouse_session" && $0.domain == host && $0.path == "/" && $0.isSecure && $0.isHTTPOnly
      }?.value ?? ""
    }
    resolve(["status":response.statusCode, "body":body, "sessionToken":token,
      "serviceKey":response.value(forHTTPHeaderField:"service-public-key") ?? "",
      "contentType":response.value(forHTTPHeaderField:"Content-Type") ?? ""])
  }
}
