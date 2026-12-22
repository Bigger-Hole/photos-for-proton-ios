import Foundation
import CryptoKit
import CommonCrypto

public enum SessionLockMode: String, Codable { case biometric, password, device }
public struct SessionProtectionStatus {
    public let hasSession: Bool
    public let needsSetup: Bool
    public let mode: SessionLockMode?
    public let unlocked: Bool
}

/// Access only on the plugin's serial session queue. Passwords never leave a
/// verifier alongside plaintext tokens: they actually seal the entire record.
public final class ProtectedSessionStore {
    private struct Version: Decodable { let version: Int }
    private struct Envelope: Codable {
        let version: Int
        let mode: SessionLockMode
        let salt: String?
        let kdf: String?
        let body: String?
    }
    private enum Stored {
        case legacy(Data)
        case envelope(Envelope)
        var mode: SessionLockMode { if case .envelope(let value) = self { return value.mode }; return .biometric }
        var hasSession: Bool { if case .envelope(let value) = self { return value.body != nil }; return true }
        var needsSetup: Bool { if case .legacy = self { return true }; return false }
    }
    private static let kdf = "pbkdf2-sha256-600000"
    private let validate: (Data) throws -> Data
    private let items: SecureItems
    private var key: SymmetricKey?
    private var activeMode: SessionLockMode?
    private var unlocked = false
    private var sessionUid: String?
    private var accountIdentity: String?
    public var unlockedAccountId: String? { unlocked ? accountIdentity : nil }
    public var unlockedSessionUID: String? { unlocked ? sessionUid : nil }
    private func identityOf(_ data: Data?) -> String? {
        guard let data, let value = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return nil }; return value["accountId"] as? String
    }
    private func sessionUidOf(_ data: Data?) -> String? {
        guard let data, let value = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return nil }
        return value["uid"] as? String
    }
    public init(items: SecureItems = KeychainItems(), validate: @escaping (Data) throws -> Data = SessionStore.validated) { self.items = items; self.validate = validate }

    private func stored() throws -> Stored? {
        guard let data = try items.read() else { return nil }
        guard data.count <= 131072 else { throw MobileCoreError.invalidSession }
        let version = try JSONDecoder().decode(Version.self, from: data).version
        if version == 1 { return .legacy(try validate(data)) }
        guard version == 2 else { throw MobileCoreError.invalidSession }
        let value = try JSONDecoder().decode(Envelope.self, from: data)
        if value.mode == .password {
            guard value.kdf == Self.kdf, let salt = value.salt.flatMap({ Data(base64Encoded: $0) }), salt.count == 16 else { throw MobileCoreError.invalidSession }
        } else if value.salt != nil || value.kdf != nil { throw MobileCoreError.invalidSession }
        if let body = value.body {
            guard let bytes = Data(base64Encoded: body), !bytes.isEmpty, bytes.count <= 65564 else { throw MobileCoreError.invalidSession }
            if value.mode == .password && bytes.count < 28 { throw MobileCoreError.invalidSession }
        }
        return .envelope(value)
    }
    public func status() throws -> SessionProtectionStatus {
        let record = try stored()
        return SessionProtectionStatus(hasSession: record?.hasSession ?? false, needsSetup: record?.needsSetup ?? true, mode: record?.mode, unlocked: unlocked && activeMode == record?.mode)
    }
    private func derive(_ password: String, salt: Data) throws -> SymmetricKey {
        guard password.unicodeScalars.count >= 8, password.unicodeScalars.count <= 1024 else { throw MobileCoreError.invalidSession }
        var secret = Data(password.utf8), output = Data(count: 32)
        defer { secret.resetBytes(in: 0..<secret.count); output.resetBytes(in: 0..<output.count) }
        let result = output.withUnsafeMutableBytes { target in
            secret.withUnsafeBytes { pass in
                salt.withUnsafeBytes { saltBytes in
                    CCKeyDerivationPBKDF(CCPBKDFAlgorithm(kCCPBKDF2), pass.bindMemory(to: Int8.self).baseAddress, secret.count, saltBytes.bindMemory(to: UInt8.self).baseAddress, salt.count, CCPseudoRandomAlgorithm(kCCPRFHmacAlgSHA256), 600000, target.bindMemory(to: UInt8.self).baseAddress, 32)
                }
            }
        }
        guard result == kCCSuccess else { throw MobileCoreError.invalidSession }
        return SymmetricKey(data: output)
    }
    private func aad(_ envelope: Envelope) -> Data {
        Data("PhotosForProton:session:2:\(envelope.mode.rawValue):\(envelope.kdf ?? ""):\(envelope.salt ?? "")".utf8)
    }
    private func plaintext(_ record: Stored, using secret: SymmetricKey?) throws -> Data? {
        if case .legacy(let data) = record { return data }
        guard case .envelope(let value) = record, let body = value.body else { return nil }
        guard let bytes = Data(base64Encoded: body) else { throw MobileCoreError.invalidSession }
        if value.mode == .password {
            guard let secret else { throw MobileCoreError.invalidSession }
            let data = try AES.GCM.open(AES.GCM.SealedBox(combined: bytes), using: secret, authenticating: aad(value))
            return try validate(data)
        }
        return try validate(bytes)
    }
    private func sealed(_ data: Data?, mode: SessionLockMode, salt: String?, using secret: SymmetricKey?) throws -> Envelope {
        let header = Envelope(version: 2, mode: mode, salt: salt, kdf: mode == .password ? Self.kdf : nil, body: nil)
        var body: String?
        if let data {
            if mode == .password {
                guard let secret else { throw MobileCoreError.invalidSession }
                body = try AES.GCM.seal(data, using: secret, authenticating: aad(header)).combined!.base64EncodedString()
            } else { body = data.base64EncodedString() }
        }
        return Envelope(version: 2, mode: mode, salt: header.salt, kdf: header.kdf, body: body)
    }
    private func save(_ value: Envelope) throws {
        let encoder = JSONEncoder(); encoder.outputFormatting = [.sortedKeys]
        try items.write(encoder.encode(value))
    }
    public func configure(mode: SessionLockMode, password: String? = nil) throws {
        let previous = try stored()
        if previous?.hasSession == true && !unlocked { throw MobileCoreError.invalidSession }
        let data = try previous.flatMap { try plaintext($0, using: key) }
        var newKey: SymmetricKey?, salt: String?
        if mode == .password {
            guard let password, password.unicodeScalars.count >= 8 else { throw MobileCoreError.invalidSession }
            let bytes = Data((0..<16).map { _ in UInt8.random(in: .min ... .max) })
            salt = bytes.base64EncodedString(); newKey = try derive(password, salt: bytes)
        }
        // Commit before replacing the in-memory capability: interrupted rewrap
        // leaves both the old record and its existing unlock key usable.
        try save(sealed(data, mode: mode, salt: salt, using: newKey))
        key = newKey; activeMode = mode; unlocked = true; sessionUid = sessionUidOf(data); accountIdentity = identityOf(data)
    }
    public func unlock(password: String? = nil, biometricAuthorized: Bool = false) throws -> String? {
        guard let record = try stored() else { return nil }
        if record.mode == .biometric && !biometricAuthorized { throw MobileCoreError.invalidSession }
        var candidate: SymmetricKey?
        if case .envelope(let envelope) = record, record.mode == .password {
            guard let password, let salt = envelope.salt.flatMap({ Data(base64Encoded: $0) }) else { throw MobileCoreError.invalidSession }
            candidate = try derive(password, salt: salt)
        }
        let data = try plaintext(record, using: candidate)
        key = candidate; activeMode = record.mode; unlocked = true; sessionUid = sessionUidOf(data); accountIdentity = identityOf(data)
        return data.map { String(decoding: $0, as: UTF8.self) }
    }
    public func write(_ value: String) throws {
        guard unlocked, let mode = activeMode, let record = try stored(), record.mode == mode else { throw MobileCoreError.invalidSession }
        var data = try validate(Data(value.utf8))
        if let accountIdentity, sessionUidOf(data) == sessionUid { var record = try JSONSerialization.jsonObject(with: data) as! [String: Any]; record["accountId"] = accountIdentity; data = try SessionStore.validated(JSONSerialization.data(withJSONObject: record)) }
        // Legacy sessions may rotate during authenticated restoration before
        // the user chooses a migration policy. Preserve that rotated record.
        if case .legacy = record { try items.write(data); return }
        guard case .envelope(let envelope) = record else { throw MobileCoreError.invalidSession }
        try save(sealed(data, mode: mode, salt: envelope.salt, using: key)); sessionUid = sessionUidOf(data); accountIdentity = identityOf(data)
    }
    public func bindAccountIdentity(_ identity: String, session: String) throws {
        guard unlocked, sessionUid == session, !identity.isEmpty, identity.utf8.count <= 1024, accountIdentity == nil || accountIdentity == identity, let record = try stored(), let data = try plaintext(record, using: key) else { throw MobileCoreError.invalidSession }
        var value = try JSONSerialization.jsonObject(with: data) as! [String: Any]; value["accountId"] = identity
        // The identity travels inside the protected session, so cached account
        // keys can be restored without relying on a live network request.
        try write(String(decoding: JSONSerialization.data(withJSONObject: value), as: UTF8.self))
    }
    public func lock() { unlocked = false; key = nil; activeMode = nil; sessionUid = nil; accountIdentity = nil }
    public func clear() throws { try items.clear(); lock() }
}
