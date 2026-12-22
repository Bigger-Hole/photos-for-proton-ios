import XCTest
@testable import PhotosMobileCore
final class UploadBodyTests: XCTestCase {
 func testBoundedChunksOneTimeTransferAndCancellation() throws {
  let root=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
  defer{try? FileManager.default.removeItem(at:root)}
  let bodies=UploadBodies(root:root),id=UUID().uuidString
  try bodies.begin(id:id)
  XCTAssertThrowsError(try bodies.append(id:id,data:Data(repeating:1,count:262145)))
  try bodies.append(id:id,data:Data(repeating:9,count:262144))
  let file=try bodies.take(id:id);XCTAssertEqual(try Data(contentsOf:file).count,262144)
  XCTAssertThrowsError(try bodies.take(id:id));try FileManager.default.removeItem(at:file)
  let other=UUID().uuidString;try bodies.begin(id:other);bodies.discard(id:other)
  XCTAssertThrowsError(try bodies.append(id:other,data:Data([1])))
  XCTAssertTrue(try FileManager.default.contentsOfDirectory(atPath:root.path).isEmpty)
 }
 func testPathsQuotasAndCleanup() throws {
  let root=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
  defer{try? FileManager.default.removeItem(at:root)}
  let bodies=UploadBodies(root:root)
  XCTAssertThrowsError(try bodies.begin(id:"../bad"))
  for _ in 0..<32{try bodies.begin(id:UUID().uuidString)}
  XCTAssertThrowsError(try bodies.begin(id:UUID().uuidString))
  bodies.discardAll();XCTAssertTrue(try FileManager.default.contentsOfDirectory(atPath:root.path).isEmpty)
 }
}
