import XCTest
@testable import PhotosMobileCore
final class AccountBindingTests: XCTestCase {
 func testStableAccountSurvivesNewLoginButOldRequestsCannotCrossBindings() throws {
  var session: String?="session-a"
  let binding=AccountRecordBinding(session:{session})
  XCTAssertThrowsError(try binding.account())
  try binding.bind(accountId:"account-a",sessionUid:"session-a")
  XCTAssertEqual(try binding.account(),"account-a")
  session="session-b"
  XCTAssertThrowsError(try binding.require(accountId:"account-a",sessionUid:"session-a"))
  XCTAssertThrowsError(try binding.account())
  try binding.bind(accountId:"account-a",sessionUid:"session-b")
  XCTAssertEqual(try binding.account(),"account-a")
  XCTAssertThrowsError(try binding.bind(accountId:"account-b",sessionUid:"session-b"))
  session="session-c";try binding.bind(accountId:"account-b",sessionUid:"session-c")
  XCTAssertThrowsError(try binding.require(accountId:"account-a",sessionUid:"session-b"))
  binding.clear();XCTAssertThrowsError(try binding.account())
  session=nil;XCTAssertThrowsError(try binding.bind(accountId:"account-b",sessionUid:"session-c"))
 }
}
