import XCTest
@testable import PhotosMobileCore

private final class VaultItems: SecureItems {
    var data: Data?
    var blocked = false
    var failWrite = false
    func read() throws -> Data? { if blocked { throw MobileCoreError.keychain(-25308) }; return data }
    func write(_ data: Data) throws { if failWrite { throw MobileCoreError.keychain(-25308) }; self.data = data }
    func clear() throws { data = nil }
}
final class ProtectedSessionTests: XCTestCase {
    private let record = "{\"version\":1,\"uid\":\"fixture-user\",\"accessToken\":\"fixture-access\",\"refreshToken\":\"fixture-refresh\",\"keyPassword\":\"fixture-key\"}"
    func testProfilesKeepIndependentSessionsAndRestoreLastSelection() throws {
        let registryItems = VaultItems(), legacyItems = VaultItems(), secondItems = VaultItems()
        let makeStore: (String) -> ProtectedSessionStore = { id in
            ProtectedSessionStore(items: id == "legacy" ? legacyItems : secondItems)
        }
        let profiles = SessionProfiles(items: registryItems, makeStore: makeStore)
        let legacy = profiles.current
        try legacy.configure(mode: .password, password: "first-password")
        try legacy.write(record)
        try profiles.setLabel("First")
        registryItems.failWrite = true
        XCTAssertThrowsError(try profiles.select(nil))
        XCTAssertTrue(profiles.current === legacy)
        registryItems.failWrite = false

        try profiles.select(nil)
        let second = try profiles.entries(includeLabels: false).active
        XCTAssertNotEqual(second, "legacy")
        XCTAssertNil(legacy.unlockedSessionUID)
        try profiles.current.configure(mode: .password, password: "second-password")
        try profiles.current.write(record.replacingOccurrences(of: "fixture-user", with: "second-user"))
        try profiles.setLabel("Second")

        let reopened = SessionProfiles(items: registryItems, makeStore: makeStore)
        let masked = try reopened.entries(includeLabels: false)
        XCTAssertEqual(masked.active, second)
        XCTAssertEqual(masked.profiles.count, 2)
        XCTAssertTrue(masked.profiles.allSatisfy { $0.label == nil })
        XCTAssertEqual(try reopened.entries(includeLabels: true).profiles.compactMap(\.label), ["First", "Second"])
        XCTAssertFalse(String(decoding: try XCTUnwrap(registryItems.data), as: UTF8.self).contains("fixture-access"))
        XCTAssertThrowsError(try reopened.current.unlock(password: "first-password"))
        XCTAssertTrue(try XCTUnwrap(reopened.current.unlock(password: "second-password")).contains("second-user"))
        try reopened.current.clear()
        try reopened.select("legacy")
        XCTAssertTrue(try XCTUnwrap(reopened.current.unlock(password: "first-password")).contains("fixture-user"))
        XCTAssertEqual(try reopened.entries(includeLabels: false).profiles.map(\.id), ["legacy"])
    }
    func testPasswordEncryptsSessionAndRefusesWrongPasswordOrDowngrade() throws {
        let items = VaultItems(), vault = ProtectedSessionStore(items: VaultItems())
        XCTAssertTrue(try vault.status().needsSetup)
        let saved = ProtectedSessionStore(items: items)
        XCTAssertThrowsError(try saved.configure(mode: .password, password: "short"))
        try saved.configure(mode: .password, password: "fixture-password")
        try saved.write(record)
        let sealed = try XCTUnwrap(items.data)
        XCTAssertFalse(String(decoding: sealed, as: UTF8.self).contains("fixture-access"))
        saved.lock()
        XCTAssertThrowsError(try saved.unlock(password: "wrong-password"))
        XCTAssertThrowsError(try saved.configure(mode: .device))
        XCTAssertEqual(items.data, sealed)
        let opened = try XCTUnwrap(saved.unlock(password: "fixture-password"))
        XCTAssertTrue(opened.contains("fixture-access"))
        saved.lock()
        var changed = try XCTUnwrap(JSONSerialization.jsonObject(with: sealed) as? [String: Any])
        changed["mode"] = "device"
        items.data = try JSONSerialization.data(withJSONObject: changed)
        XCTAssertThrowsError(try saved.unlock())
    }
    func testDeviceModeAndBiometricModeHaveDifferentAuthenticationRequirements() throws {
        let items = VaultItems(), saved = ProtectedSessionStore(items: VaultItems())
        XCTAssertFalse(try saved.status().hasSession)
        let vault = ProtectedSessionStore(items: items)
        try vault.configure(mode: .device); try vault.write(record); vault.lock()
        XCTAssertNotNil(try vault.unlock())
        try vault.configure(mode: .biometric); vault.lock()
        XCTAssertThrowsError(try vault.unlock())
        XCTAssertNotNil(try vault.unlock(biometricAuthorized: true))
        try vault.clear(); XCTAssertFalse(try vault.status().hasSession)
    }
    func testMigrationAndFailedRewrapPreserveOldSession() throws {
        let items = VaultItems(); items.data = Data(record.utf8)
        let vault = ProtectedSessionStore(items: items)
        XCTAssertTrue(try vault.status().needsSetup)
        XCTAssertThrowsError(try vault.unlock())
        XCTAssertNotNil(try vault.unlock(biometricAuthorized: true))
        let before = items.data; items.failWrite = true
        XCTAssertThrowsError(try vault.configure(mode: .password, password: "fixture-password"))
        XCTAssertEqual(items.data, before)
        items.failWrite = false
        try vault.configure(mode: .password, password: "fixture-password")
        XCTAssertFalse(try vault.status().needsSetup)
        vault.lock(); XCTAssertNotNil(try vault.unlock(password: "fixture-password"))
        items.blocked = true; XCTAssertThrowsError(try vault.status())
    }
    func testReturningRefreshCanSaveBeforeFinalLockButCannotWriteAfterIt() throws {
        let items = VaultItems(), vault = ProtectedSessionStore(items: VaultItems())
        XCTAssertThrowsError(try vault.write(record))
        let store = ProtectedSessionStore(items: items)
        try store.configure(mode: .password, password: "fixture-password"); try store.write(record)
        let rotated = record.replacingOccurrences(of: "fixture-refresh", with: "rotated-refresh")
        try store.write(rotated); store.lock()
        XCTAssertThrowsError(try store.write(record))
        XCTAssertTrue(try XCTUnwrap(store.unlock(password: "fixture-password")).contains("rotated-refresh"))
    }
    func testCiphertextSaltAndNewerSchemaAreRefused() throws {
        let items = VaultItems(), vault = ProtectedSessionStore(items: VaultItems())
        XCTAssertThrowsError(try vault.configure(mode: .password, password: String(repeating: "x", count: 1025)))
        let store = ProtectedSessionStore(items: items)
        try store.configure(mode: .password, password: "fixture-password"); try store.write(record); store.lock()
        let original = try XCTUnwrap(items.data)
        var envelope = try XCTUnwrap(JSONSerialization.jsonObject(with: original) as? [String: Any])
        var bytes = try XCTUnwrap(Data(base64Encoded: envelope["body"] as! String)); bytes[20] ^= 1
        envelope["body"] = bytes.base64EncodedString(); items.data = try JSONSerialization.data(withJSONObject: envelope)
        XCTAssertThrowsError(try store.unlock(password: "fixture-password"))
        envelope = try XCTUnwrap(JSONSerialization.jsonObject(with: original) as? [String: Any])
        envelope["salt"] = Data(repeating: 0, count: 16).base64EncodedString(); items.data = try JSONSerialization.data(withJSONObject: envelope)
        XCTAssertThrowsError(try store.unlock(password: "fixture-password"))
        envelope["version"] = 3; items.data = try JSONSerialization.data(withJSONObject: envelope)
        XCTAssertThrowsError(try store.status())
        XCTAssertThrowsError(try store.configure(mode: .device))
    }
    func testLegacySessionCanPersistTokenRotationBeforeChoosingMigrationPolicy() throws {
        let items = VaultItems(); items.data = Data(record.utf8)
        let store = ProtectedSessionStore(items: items)
        _ = try store.unlock(biometricAuthorized: true)
        try store.write(record.replacingOccurrences(of: "fixture-refresh", with: "rotated-refresh"))
        XCTAssertTrue(try store.status().needsSetup)
        try store.configure(mode: .password, password: "fixture-password"); store.lock()
        XCTAssertTrue(try XCTUnwrap(store.unlock(password: "fixture-password")).contains("rotated-refresh"))
    }
    func testPasswordLengthUsesTheSameUnicodeCodepointsAsTheSetupForm() throws {
        let vault = ProtectedSessionStore(items: VaultItems())
        let password = "👩‍👩‍👧‍👦!"
        XCTAssertEqual(password.unicodeScalars.count, 8)
        try vault.configure(mode: .password, password: password)
        try vault.write(record); vault.lock()
        XCTAssertNotNil(try vault.unlock(password: password))
    }
}

extension ProtectedSessionTests {
    func testSeparateHiddenCredentialUsesProtectedStoreAndDoesNotChangeMainSession() throws {
        let mainItems = VaultItems(), hiddenItems = VaultItems()
        let main = ProtectedSessionStore(items: mainItems)
        try main.configure(mode: .password, password: "main-password")
        try main.write(record)
        let before = mainItems.data
        let marker = "{\"version\":1,\"hidden\":true}"
        let hidden = ProtectedSessionStore(items: hiddenItems, validate: { data in
            guard String(data: data, encoding: .utf8) == marker else { throw MobileCoreError.invalidSession }
            return data
        })
        try hidden.configure(mode: .password, password: "hidden-password")
        try hidden.write(marker); hidden.lock()
        XCTAssertFalse(String(decoding: hiddenItems.data!, as: UTF8.self).contains("hidden-password"))
        XCTAssertThrowsError(try hidden.unlock(password: "main-password"))
        XCTAssertEqual(try hidden.unlock(password: "hidden-password"), marker)
        XCTAssertEqual(mainItems.data, before)
        XCTAssertTrue(try main.status().unlocked)
        hidden.lock()
        XCTAssertFalse(try hidden.status().unlocked)
    }
}
