import XCTest
@testable import PhotosMobileCore

final class ActivationGateTests: XCTestCase {
    func testAuthenticationReplyWaitsForAppActivationBeforeExposingSession() {
        let gate = ActivationGate()
        var appActive = false
        var sessionReads = 0
        gate.run(isActive: appActive) {
            XCTAssertTrue(appActive)
            sessionReads += 1
        }
        XCTAssertEqual(sessionReads, 0)
        appActive = true
        gate.activate()
        XCTAssertEqual(sessionReads, 1)
        gate.activate()
        XCTAssertEqual(sessionReads, 1)
    }
    func testAlreadyActiveAuthenticationCompletesImmediately() {
        let gate = ActivationGate()
        var called = false
        gate.run(isActive: true) { called = true }
        XCTAssertTrue(called)
    }
}
