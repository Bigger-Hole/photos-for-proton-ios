import Foundation
import Security

public protocol SecureItems {
    func read() throws -> Data?
    func write(_ data: Data) throws
    func clear() throws
}
public final class KeychainItems: SecureItems {
    private let service: String
    public init(service: String = "eu.akoos.photos.ios.session.v1") { self.service = service }
    private var query: [String: Any] {
        [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service,
         kSecAttrAccount as String: "session", kSecAttrSynchronizable as String: false]
    }
    public func read() throws -> Data? {
        var search = query; search[kSecReturnData as String] = true; search[kSecMatchLimit as String] = kSecMatchLimitOne
        var value: CFTypeRef?
        let status = SecItemCopyMatching(search as CFDictionary, &value)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess else { throw MobileCoreError.keychain(status) }
        guard let bytes = value as? Data else { throw MobileCoreError.invalidSession }
        return bytes
    }
    public func write(_ data: Data) throws {
        let attributes: [String: Any] = [kSecValueData as String: data, kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly]
        let status = SecItemUpdate(query as CFDictionary, attributes as CFDictionary)
        if status == errSecItemNotFound {
            let inserted = SecItemAdd(query.merging(attributes) { _, new in new } as CFDictionary, nil)
            guard inserted == errSecSuccess else { throw MobileCoreError.keychain(inserted) }
        } else if status != errSecSuccess { throw MobileCoreError.keychain(status) }
    }
    public func clear() throws {
        let status = SecItemDelete(query as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else { throw MobileCoreError.keychain(status) }
    }
}

public final class SessionStore {
    private let items: SecureItems
    public init(items: SecureItems = KeychainItems()) { self.items = items }
    public static func validated(_ data: Data) throws -> Data {
        guard data.count <= 65536,
              let record = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              let version = record["version"] as? NSNumber,
              CFGetTypeID(version) != CFBooleanGetTypeID(), version.doubleValue == 1 else { throw MobileCoreError.invalidSession }
        var saved: [String: Any] = ["version": 1]
        for key in ["uid", "accessToken", "refreshToken", "keyPassword"] {
            guard let value = record[key] as? String, !value.isEmpty else { throw MobileCoreError.invalidSession }
            saved[key] = value
        }
        if let account = record["accountId"] { guard let text = account as? String, !text.isEmpty, text.utf8.count <= 1024 else { throw MobileCoreError.invalidSession }; saved["accountId"] = text }
        return try JSONSerialization.data(withJSONObject: saved, options: [.sortedKeys])
    }
    public func read() throws -> String? {
        guard let data = try items.read() else { return nil }
        return String(decoding: try Self.validated(data), as: UTF8.self)
    }
    public func write(_ value: String) throws { try items.write(Self.validated(Data(value.utf8))) }
    public func clear() throws { try items.clear() }
}
