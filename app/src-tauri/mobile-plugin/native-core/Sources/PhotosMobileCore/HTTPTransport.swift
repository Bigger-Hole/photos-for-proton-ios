import Foundation
import Security

public struct HTTPHeaders {
    public let status: Int
    public let headers: [String: String]
}
private final class Transfer: @unchecked Sendable {
    let id: String
    let isRefresh: Bool
    let body = StreamBuffer()
    let condition = NSCondition()
    var response: HTTPHeaders?
    var failure: Error?
    var task: URLSessionDataTask!
    init(id: String, isRefresh: Bool) { self.id = id; self.isRefresh = isRefresh }
    func headers(timeout: TimeInterval) throws -> HTTPHeaders {
        condition.lock(); defer { condition.unlock() }
        let deadline = Date(timeIntervalSinceNow: timeout)
        while response == nil && failure == nil {
            if !condition.wait(until: deadline) { throw MobileCoreError.cancelled }
        }
        if let failure { throw failure }
        return response!
    }
    func receive(_ response: HTTPHeaders) {
        condition.lock(); self.response = response; condition.broadcast(); condition.unlock()
    }
    func finish(error: Error?) {
        condition.lock(); if let error { failure = error }; condition.broadcast(); condition.unlock()
        body.finish(error: error)
    }
    func cancel() { finish(error: MobileCoreError.cancelled); task?.cancel() }
}

public final class HTTPTransport: NSObject, URLSessionDataDelegate, @unchecked Sendable {
    private let lock = NSLock()
    private var requests: [String: Transfer] = [:]
    private var tasks: [Int: Transfer] = [:]
    private var cancelled: [String] = []
    private var active = true
    private let uploads = UploadBodies()
    private let configuration: URLSessionConfiguration
    private lazy var session: URLSession = {
        let queue = OperationQueue(); queue.maxConcurrentOperationCount = 1
        return URLSession(configuration: configuration, delegate: self, delegateQueue: queue)
    }()
    public init(configuration: URLSessionConfiguration = .ephemeral) {
        self.configuration = configuration
        self.configuration.urlCache = nil
        self.configuration.httpCookieStorage = nil
        self.configuration.httpShouldSetCookies = false
        self.configuration.urlCredentialStorage = nil
        super.init()
    }
    private func transfer(task: URLSessionTask) -> Transfer? {
        lock.lock(); defer { lock.unlock() }; return tasks[task.taskIdentifier]
    }

    public func start(id: String, url: String, method: String, headers: [String: String], body: Data?, timeout: TimeInterval, bodyId: String? = nil) throws -> HTTPHeaders {
        guard UUID(uuidString: id) != nil, let address = URL(string: url), ["GET", "POST", "PUT", "DELETE", "PATCH", "HEAD"].contains(method), timeout.isFinite, timeout > 0, timeout <= 900 else { throw MobileCoreError.unsafeRequest }
        try RequestPolicy.validate(url: address, headers: headers)
        guard (body == nil || body!.count <= 1048576) && (bodyId == nil || body == nil) && (bodyId == nil || bodyId == id) else { throw MobileCoreError.bodyTooLarge }
        guard !headers.contains(where: { $0.key.rangeOfCharacter(from: .newlines) != nil || $0.value.rangeOfCharacter(from: .newlines) != nil }) else { throw MobileCoreError.unsafeRequest }
        var request = URLRequest(url: address, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: timeout)
        request.httpMethod = method; request.httpBody = body; request.allHTTPHeaderFields = headers
        request.httpShouldHandleCookies = false
        let item = Transfer(id: id, isRefresh: address.host == "drive-api.proton.me" && address.path == "/auth/v4/refresh" && method == "POST")
        lock.lock()
        if !active && !item.isRefresh { lock.unlock(); uploads.discard(id: id); throw MobileCoreError.cancelled }
        if cancelled.contains(id) { cancelled.removeAll { $0 == id }; lock.unlock(); throw MobileCoreError.cancelled }
        if requests[id] != nil || requests.count >= 32 { lock.unlock(); throw MobileCoreError.tooManyRequests }
        do {
            if let bodyId { item.task = session.uploadTask(with: request, fromFile: try uploads.take(id: bodyId)) }
            else { item.task = session.dataTask(with: request) }
        } catch { lock.unlock(); uploads.discard(id: id); throw error }
        requests[id] = item; tasks[item.task.taskIdentifier] = item
        lock.unlock()
        item.task.resume()
        do { return try item.headers(timeout: timeout) } catch { cancel(id: id); throw error }
    }

    public func beginBody(id: String) throws {
        lock.lock(); defer { lock.unlock() }
        guard active, !cancelled.contains(id), requests[id] == nil else { throw MobileCoreError.cancelled }
        try uploads.begin(id: id)
    }
    public func appendBody(id: String, data: Data) throws {
        lock.lock(); defer { lock.unlock() }
        guard active else { throw MobileCoreError.cancelled }
        try uploads.append(id: id, data: data)
    }
    public func setActive(_ value: Bool) { lock.lock(); active = value; lock.unlock() }

    public func read(id: String) throws -> Data? {
        lock.lock(); let item = requests[id]; lock.unlock()
        guard let item else { throw MobileCoreError.missingRequest }
        do {
            let data = try item.body.read()
            if data == nil { lock.lock(); requests.removeValue(forKey: id); tasks.removeValue(forKey: item.task.taskIdentifier); lock.unlock() }
            return data
        } catch { cancel(id: id); throw error }
    }
    public func cancel(id: String) {
        lock.lock()
        let item = requests.removeValue(forKey: id)
        if let item { tasks.removeValue(forKey: item.task.taskIdentifier) }
        else { cancelled.append(id); if cancelled.count > 128 { cancelled.removeFirst() } }
        lock.unlock(); item?.cancel(); uploads.discard(id: id)
    }
    public func cancelAll(preserveRefresh: Bool = false) {
        lock.lock()
        let pending = requests.values.filter { !preserveRefresh || !$0.isRefresh }
        for item in pending { requests.removeValue(forKey: item.id); tasks.removeValue(forKey: item.task.taskIdentifier) }
        // Unstarted upload bodies are private work too. Only a registered refresh
        // may keep its body until its rotated token has been saved.
        uploads.discardAll(except: Set(requests.keys))
        lock.unlock()
        pending.forEach { $0.cancel() }
    }

    public func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse, completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        guard let item = transfer(task: dataTask), let response = response as? HTTPURLResponse else { completionHandler(.cancel); return }
        var headers: [String: String] = [:]
        for (key, value) in response.allHeaderFields { headers[String(describing: key)] = String(describing: value) }
        item.receive(HTTPHeaders(status: response.statusCode, headers: headers)); completionHandler(.allow)
    }
    public func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        guard let item = transfer(task: dataTask) else { dataTask.cancel(); return }
        do {
            try item.body.offer(data, pause: { dataTask.suspend() }, resume: { dataTask.resume() })
        } catch {
            item.finish(error: error)
            dataTask.cancel()
        }
    }
    public func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) { transfer(task: task)?.finish(error: error); if let item = transfer(task: task) { uploads.discard(id: item.id) } }
    public func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        // SDK endpoints are direct. Never allow URLSession to forward account headers.
        completionHandler(nil)
    }
    public func urlSession(_ session: URLSession, task: URLSessionTask, didReceive challenge: URLAuthenticationChallenge, completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        guard challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust,
              let trust = challenge.protectionSpace.serverTrust,
              PinPolicy.evaluate(trust, host: challenge.protectionSpace.host) else { completionHandler(.cancelAuthenticationChallenge, nil); return }
        completionHandler(.useCredential, URLCredential(trust: trust))
    }
}
