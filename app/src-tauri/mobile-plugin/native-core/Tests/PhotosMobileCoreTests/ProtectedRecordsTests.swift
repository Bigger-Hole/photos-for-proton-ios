import XCTest
@testable import PhotosMobileCore
private final class RecordKey: SecureItems {
 var data: Data?; var blocked = false
 func read() throws -> Data? { if blocked { throw MobileCoreError.keychain(-25308) }; return data }
 func write(_ data: Data) throws { if blocked { throw MobileCoreError.keychain(-25308) }; self.data = data }
 func clear() throws { data = nil }
}
final class ProtectedRecordsTests: XCTestCase {
 func testVisualIndexMigrationKeepsObjectLabels() throws {
  let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
  defer { try? FileManager.default.removeItem(at: root) }
  var keys: [String: RecordKey] = [:]
  let store = ProtectedRecordsStore(root: root, account: { "fixture" }, keyItems: { id in
   if let item = keys[id] { return item }
   let item = RecordKey()
   keys[id] = item
   return item
  })
  try store.write(name: "vision-faces", value: "old")
  try store.write(name: "vision-index", value: #"[["uid",{"captureTime":1,"terms":["dog"],"people":[1]}]]"#)
  let migrated = try store.loadVisualIndex()
  XCTAssertNil(try store.read(name: "vision-faces"))
  XCTAssertFalse(migrated.contains("people"))
  XCTAssertTrue(migrated.contains("dog"))
  XCTAssertEqual(try store.loadVisualIndex(), migrated)
 }

 func testAccountAndPurposeIsolationPersistenceAndLockRefusal() throws {
  let root=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
  defer { try? FileManager.default.removeItem(at: root) }
  var account: String?="account-a"; var keys: [String: RecordKey]=[:]
  let store=ProtectedRecordsStore(root:root,account:{guard let account else {throw MobileCoreError.invalidSession};return account},keyItems:{id in if let item=keys[id]{return item};let item=RecordKey();keys[id]=item;return item})
  try store.write(name:"labels",value:"private fixture")
  XCTAssertEqual(try store.read(name:"labels"),"private fixture")
  XCTAssertNil(try store.read(name:"hidden"))
  let files=try FileManager.default.subpathsOfDirectory(atPath:root.path).filter{$0.hasSuffix(".bin")}
  XCTAssertEqual(files.count,1)
  XCTAssertFalse(String(decoding:try Data(contentsOf:root.appendingPathComponent(files[0])),as:UTF8.self).contains("private fixture"))
  account="account-b";XCTAssertNil(try store.read(name:"labels"))
  account=nil;XCTAssertThrowsError(try store.read(name:"labels"));XCTAssertThrowsError(try store.write(name:"labels",value:"bad"))
  account="account-a";XCTAssertEqual(try store.read(name:"labels"),"private fixture")
  keys.values.forEach{$0.blocked=true};XCTAssertThrowsError(try store.read(name:"labels"))
 }
 func testTamperingAndUnknownPurposeNeverBecomeEmptyData() throws {
  let root=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
  defer { try? FileManager.default.removeItem(at:root) }
  let key=RecordKey(),store=ProtectedRecordsStore(root:root,account:{"fixture"},keyItems:{_ in key})
  XCTAssertThrowsError(try store.write(name:"../session",value:"bad"))
  try store.write(name:"hidden",value:"fixture")
  let file=try XCTUnwrap(FileManager.default.subpathsOfDirectory(atPath:root.path).first{$0.hasSuffix(".bin")})
  let url=root.appendingPathComponent(file);var bytes=try Data(contentsOf:url);bytes[bytes.count-1] ^= 1;try bytes.write(to:url)
  XCTAssertThrowsError(try store.read(name:"hidden"))
  bytes[0]=3;try bytes.write(to:url);XCTAssertThrowsError(try store.read(name:"hidden"))
  XCTAssertThrowsError(try store.write(name:"hidden",value:"must not overwrite newer data"))
  XCTAssertEqual(try Data(contentsOf:url),bytes)
 }
}

extension ProtectedRecordsTests {
 func testPreviewShardPurposesRemainBoundedEncryptedAndAccountIsolated() throws {
  let root=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
  defer {try? FileManager.default.removeItem(at:root)}
  var account="preview-account-a";var keys:[String:RecordKey]=[:]
  let store=ProtectedRecordsStore(root:root,account:{account},keyItems:{id in if let key=keys[id]{return key};let key=RecordKey();keys[id]=key;return key})
  try store.write(name:"preview-cache-0",value:"cached preview fixture")
  try store.write(name:"preview-cache-31",value:"last shard")
  XCTAssertEqual(try store.read(name:"preview-cache-0"),"cached preview fixture")
  XCTAssertThrowsError(try store.write(name:"preview-cache-32",value:"outside bound"))
  XCTAssertThrowsError(try store.read(name:"preview-cache-../session"))
  account="preview-account-b";XCTAssertNil(try store.read(name:"preview-cache-0"))
  account="preview-account-a";XCTAssertEqual(try store.read(name:"preview-cache-31"),"last shard")
  for file in try FileManager.default.subpathsOfDirectory(atPath:root.path).filter({$0.hasSuffix(".bin")}) {
   XCTAssertFalse(String(decoding:try Data(contentsOf:root.appendingPathComponent(file)),as:UTF8.self).contains("cached preview fixture"))
  }
 }
}
