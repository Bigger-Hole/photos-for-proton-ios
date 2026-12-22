import XCTest
import Foundation
@testable import PhotosMobileCore

private final class MemoryItems: SecureItems {
    var value: Data?; var blocked = false; var failWrite = false
    func read() throws -> Data? { if blocked { throw MobileCoreError.keychain(-25308) }; return value }
    func write(_ data: Data) throws { if failWrite { throw MobileCoreError.keychain(-25308) }; value = data }
    func clear() throws { value = nil }
}
final class StorageAndStreamTests: XCTestCase {
    let record = "{\"version\":1,\"uid\":\"user\",\"accessToken\":\"access\",\"refreshToken\":\"refresh\",\"keyPassword\":\"key\"}"
    func testProtectedStorageDistinguishesAbsentInvalidAndUnavailableRecords() throws {
        let items = MemoryItems(), store = SessionStore(items: MemoryItems())
        XCTAssertNil(try store.read())
        let saved = SessionStore(items: items); try saved.write(record)
        XCTAssertNotNil(try saved.read())
        items.blocked = true; XCTAssertThrowsError(try saved.read()); XCTAssertNotNil(items.value)
        items.blocked = false; items.value = Data("{}".utf8); XCTAssertThrowsError(try saved.read())
        items.value = Data(record.replacingOccurrences(of: "\"version\":1", with: "\"version\":2").utf8); XCTAssertThrowsError(try saved.read())
        items.value = Data(record.replacingOccurrences(of: "\"version\":1", with: "\"version\":true").utf8); XCTAssertThrowsError(try saved.read())
    }
    func testFailedReplacementAndInvalidInputPreserveThePriorRecord() throws {
        let items = MemoryItems(), saved = SessionStore(items: MemoryItems())
        XCTAssertThrowsError(try saved.write("{}"))
        let store = SessionStore(items: items); try store.write(record); let previous = items.value
        items.failWrite = true
        XCTAssertThrowsError(try store.write(record.replacingOccurrences(of: "access", with: "new-access")))
        XCTAssertEqual(items.value, previous); items.failWrite = false
        try store.clear(); XCTAssertNil(try store.read())
    }
    func testStreamBackpressureAndChunkBound() throws {
        let stream = StreamBuffer(), started = DispatchSemaphore(value: 0), finished = DispatchSemaphore(value: 0)
        DispatchQueue.global().async { started.signal(); try! stream.append(Data(repeating: 7, count: 524288)); stream.finish(); finished.signal() }
        started.wait()
        XCTAssertEqual(finished.wait(timeout: .now() + 0.05), .timedOut)
        let a = try XCTUnwrap(stream.read()), b = try XCTUnwrap(stream.read())
        XCTAssertEqual(a.count, 262144); XCTAssertEqual(b.count, 262144)
        XCTAssertTrue(a.allSatisfy { $0 == 7 } && b.allSatisfy { $0 == 7 })
        XCTAssertNil(try stream.read()); XCTAssertEqual(finished.wait(timeout: .now() + 1), .success)
    }
    func testCancellationReleasesAWaitingReader() {
        let stream = StreamBuffer(), finished = expectation(description: "cancelled read")
        DispatchQueue.global().async { do { _ = try stream.read(); XCTFail("read was not cancelled") } catch {} ; finished.fulfill() }
        stream.cancel(); wait(for: [finished], timeout: 1)
    }
    func testCancellationReleasesABlockedProducer() {
        let stream = StreamBuffer(), finished = expectation(description: "cancelled write")
        DispatchQueue.global().async { do { try stream.append(Data(repeating: 1, count: 524288)); XCTFail("write was not cancelled") } catch {} ; finished.fulfill() }
        stream.cancel(); wait(for: [finished], timeout: 1)
    }
}
