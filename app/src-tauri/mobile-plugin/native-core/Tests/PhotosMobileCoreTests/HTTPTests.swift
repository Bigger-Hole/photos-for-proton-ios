import XCTest
import Foundation
@testable import PhotosMobileCore

private final class FixtureProtocol: URLProtocol, @unchecked Sendable {
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        let response = HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: ["X-Fixture": "present"] )!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(repeating: 9, count: 700000))
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}
final class HTTPTests: XCTestCase {
    private func transport() -> HTTPTransport {
        let config = URLSessionConfiguration.ephemeral; config.protocolClasses = [FixtureProtocol.self]
        return HTTPTransport(configuration: config)
    }
    func testNativeResponseChunksReconstructContentWithBackpressure() throws {
        let transport = transport(), id = UUID().uuidString
        let response = try transport.start(id: id, url: "https://storage.proton.me/fixture", method: "GET", headers: [:], body: nil, timeout: 5)
        XCTAssertEqual(response.status, 200); XCTAssertEqual(response.headers["X-Fixture"], "present")
        var count = 0
        while let data = try transport.read(id: id) { XCTAssertLessThanOrEqual(data.count, 262144); XCTAssertTrue(data.allSatisfy { $0 == 9 }); count += data.count }
        XCTAssertEqual(count, 700000)
    }
    func testUnreadResponsesDoNotBlockNewRequests() throws {
        let transport = transport()
        var unread: [String] = []
        defer { unread.forEach { transport.cancel(id: $0) } }
        for _ in 0..<9 {
            let id = UUID().uuidString
            unread.append(id)
            let response = try transport.start(id: id, url: "https://storage.proton.me/fixture", method: "GET", headers: [:], body: nil, timeout: 2)
            XCTAssertEqual(response.status, 200)
        }
    }
    func testCancellationUnblocksARequestWithAnUnconsumedBody() throws {
        let transport = transport(), id = UUID().uuidString
        _ = try transport.start(id: id, url: "https://storage.proton.me/fixture", method: "GET", headers: [:], body: nil, timeout: 5)
        transport.cancel(id: id)
        XCTAssertThrowsError(try transport.read(id: id))
    }
    func testCancellationBeforeRegistrationDoesNotStartARequest() {
        let transport = transport(), id = UUID().uuidString
        transport.cancel(id: id)
        XCTAssertThrowsError(try transport.start(id: id, url: "https://storage.proton.me/fixture", method: "GET", headers: [:], body: nil, timeout: 5))
    }
    func testRedirectDelegateRefusesToFollowEvenWithAnAccountHeader() {
        let transport = transport(), url = URL(string: "https://drive-api.proton.me/x")!
        var destination = URLRequest(url: URL(string: "https://attacker.test/x")!); destination.setValue("Bearer fixture", forHTTPHeaderField: "Authorization")
        let task = URLSession.shared.dataTask(with: url)
        transport.urlSession(URLSession.shared, task: task, willPerformHTTPRedirection: HTTPURLResponse(url: url, statusCode: 302, httpVersion: nil, headerFields: nil)!, newRequest: destination) { request in XCTAssertNil(request) }
        task.cancel()
    }
    func testPrivacyLockPreservesAnAlreadyStartedRefreshUntilItsRotationCanBeSaved() throws {
        let transport = transport(), id = UUID().uuidString
        _ = try transport.start(id: id, url: "https://drive-api.proton.me/auth/v4/refresh", method: "POST", headers: [:], body: Data("{}".utf8), timeout: 5)
        transport.cancelAll(preserveRefresh: true)
        var count = 0
        while let data = try transport.read(id: id) { count += data.count }
        XCTAssertEqual(count, 700000)
    }
    func testPrivacyLockDiscardsStagedUploadsBeforeTheyCanStart() throws {
        let transport = transport(), id = UUID().uuidString
        try transport.beginBody(id: id); try transport.appendBody(id: id, data: Data([1, 2, 3]))
        transport.cancelAll(preserveRefresh: true)
        XCTAssertThrowsError(try transport.start(id: id, url: "https://storage.proton.me/fixture", method: "POST", headers: [:], body: nil, timeout: 5, bodyId: id))
    }
    func testInactiveAppCannotBeginNewPrivateTransfers() throws {
        let transport = transport(), id = UUID().uuidString
        transport.setActive(false)
        XCTAssertThrowsError(try transport.beginBody(id: id))
        XCTAssertThrowsError(try transport.start(id: id, url: "https://drive-api.proton.me/drive/photos", method: "GET", headers: [:], body: nil, timeout: 5))
        transport.setActive(true)
        try transport.beginBody(id: id); transport.cancel(id: id)
    }
}
