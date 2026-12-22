import XCTest
import Foundation
import Security
@testable import PhotosMobileCore

final class PolicyTests: XCTestCase {
    func testCredentialsAreRestrictedToExactHTTPSOrigin() throws {
        XCTAssertNoThrow(try RequestPolicy.validate(url: URL(string: "https://drive-api.proton.me/core/v4/users")!, headers: ["Authorization": "Bearer fixture"]))
        for value in ["http://drive-api.proton.me/x", "https://drive-api.proton.me.attacker.test/x", "https://drive-api.proton.me:444/x", "https://a:b@drive-api.proton.me/x"] {
            XCTAssertThrowsError(try RequestPolicy.validate(url: URL(string: value)!, headers: ["authorization": "Bearer fixture"]))
        }
        XCTAssertNoThrow(try RequestPolicy.validate(url: URL(string: "https://storage.proton.me/file")!, headers: ["pm-storage-token": "fixture"]))
        XCTAssertThrowsError(try RequestPolicy.validate(url: URL(string: "https://storage.proton.me/file")!, headers: ["X-Pm-Uid": "user"]))
    }

    private func trust(host: String, anchored: Bool = true) throws -> SecTrust {
        let data = try Data(contentsOf: Bundle.module.url(forResource: "certificate", withExtension: "der", subdirectory: "Fixtures")!)
        let cert = try XCTUnwrap(SecCertificateCreateWithData(nil, data as CFData))
        var result: SecTrust?
        XCTAssertEqual(SecTrustCreateWithCertificates(cert, SecPolicyCreateSSL(true, host as CFString), &result), errSecSuccess)
        let trust = try XCTUnwrap(result)
        if anchored { SecTrustSetAnchorCertificates(trust, [cert] as CFArray); SecTrustSetAnchorCertificatesOnly(trust, true) }
        SecTrustSetVerifyDate(trust, Date(timeIntervalSince1970: 1798113600) as CFDate) // within fixture validity
        return trust
    }
    func testMatchingSPKIDoesNotBypassTrustOrHostnameValidation() throws {
        let good = try trust(host: "api.proton.me")
        let certificate = try XCTUnwrap(SecTrustGetCertificateAtIndex(good, 0))
        let pin = try PinPolicy.spkiPin(certificate: SecCertificateCopyData(certificate) as Data)
        XCTAssertTrue(PinPolicy.evaluate(good, host: "api.proton.me", pins: [pin]))
        XCTAssertFalse(PinPolicy.evaluate(try trust(host: "wrong.proton.me"), host: "wrong.proton.me", pins: [pin]))
        XCTAssertFalse(PinPolicy.evaluate(try trust(host: "api.proton.me", anchored: false), host: "api.proton.me", pins: [pin]))
        XCTAssertFalse(PinPolicy.evaluate(good, host: "api.proton.me", pins: ["wrong-pin"]))
    }
    func testMalformedDERCannotYieldAPin() {
        for value in [Data(), Data([0x30, 0x80]), Data([0x30, 0x84, 0xff, 0xff, 0xff, 0xff]), Data([0x30, 0x01, 0x00])] {
            XCTAssertThrowsError(try PinPolicy.spkiPin(certificate: value))
        }
    }
    func testPinScopeHasADomainBoundary() {
        XCTAssertTrue(PinPolicy.isPinnedHost("api.proton.me"))
        XCTAssertTrue(PinPolicy.isPinnedHost("PROTON.ME."))
        XCTAssertFalse(PinPolicy.isPinnedHost("notproton.me"))
        XCTAssertFalse(PinPolicy.isPinnedHost("proton.me.attacker.test"))
    }
}
