import Foundation
import CryptoKit

/// Serial-queue storage for account metadata, with a distinct device-only key
/// for every account and purpose. The account capability comes from the unlocked
/// native session, never a caller-supplied account or filesystem path.
public final class ProtectedRecordsStore {
    private let root: URL
    private let account: () throws -> String
    private let keyItems: (String) -> SecureItems
    private static let purposes: Set<String> = Set(["vision-index", "vision-faces", "account-bootstrap", "labels", "hidden", "album-order", "settings-sync", "sync-state", "offline-index", "preview-cache", "timeline-cache"]).union(Set((0..<32).map { "preview-cache-\($0)" }))
    private static let limit = 8 * 1024 * 1024
    public init(root: URL, account: @escaping () throws -> String, keyItems: @escaping (String) -> SecureItems = { KeychainItems(service: "eu.akoos.photos.ios.records.v1." + $0) }) {
        self.root = root; self.account = account; self.keyItems = keyItems
    }
    private func hash(_ text: String) -> String { SHA256.hash(data: Data(text.utf8)).map { String(format: "%02x", $0) }.joined() }
    private func location(_ name: String) throws -> (URL, String, Data) {
        guard Self.purposes.contains(name) else { throw MobileCoreError.invalidSession }
        let identity = try account()
        guard !identity.isEmpty, identity.utf8.count <= 1024 else { throw MobileCoreError.invalidSession }
        let scope = hash(identity), purpose = hash(name)
        return (root.appendingPathComponent(scope, isDirectory: true).appendingPathComponent(purpose + ".bin"), scope + "." + purpose, Data("PhotosForProton:records:1:\(scope):\(name)".utf8))
    }
    private func secret(_ id: String, create: Bool) throws -> SymmetricKey {
        let item = keyItems(id)
        if let data = try item.read() {
            guard data.count == 32 else { throw MobileCoreError.invalidSession }
            return SymmetricKey(data: data)
        }
        guard create else { throw MobileCoreError.invalidSession }
        let key = SymmetricKey(size: .bits256)
        try key.withUnsafeBytes { try item.write(Data($0)) }
        return key
    }
    public func read(name: String) throws -> String? {
        let (url, id, aad) = try location(name)
        guard FileManager.default.fileExists(atPath: url.path) else { return nil }
        let attributes = try FileManager.default.attributesOfItem(atPath: url.path)
        guard let size = attributes[.size] as? NSNumber, size.intValue >= 29, size.intValue <= Self.limit + 29 else { throw MobileCoreError.invalidSession }
        let bytes = try Data(contentsOf: url)
        guard bytes.first == 1 else { throw MobileCoreError.invalidSession }
        let key = try secret(id, create: false)
        let plain = try AES.GCM.open(AES.GCM.SealedBox(combined: bytes.dropFirst()), using: key, authenticating: aad)
        guard let value = String(data: plain, encoding: .utf8) else { throw MobileCoreError.invalidSession }
        return value
    }
    // Discard retired biometric records on each account's first unlock after upgrade.
    public func loadVisualIndex() throws -> String {
        let (url, id, _) = try location("vision-faces")
        if FileManager.default.fileExists(atPath: url.path) {
            try FileManager.default.removeItem(at: url)
            try keyItems(id).clear()
        }
        var rows = try read(name: "vision-index") ?? "[]"
        if rows.contains("\"people\""),
           var entries = try JSONSerialization.jsonObject(with: Data(rows.utf8)) as? [[Any]] {
            for i in entries.indices where entries[i].count == 2 {
                if var fields = entries[i][1] as? [String: Any] {
                    fields.removeValue(forKey: "people")
                    entries[i][1] = fields
                }
            }
            rows = String(decoding: try JSONSerialization.data(withJSONObject: entries), as: UTF8.self)
            try write(name: "vision-index", value: rows)
        }
        return rows
    }

    public func write(name: String, value: String) throws {
        let (url, id, aad) = try location(name)
        let bytes = Data(value.utf8)
        guard bytes.count <= Self.limit else { throw MobileCoreError.invalidSession }
        // An existing record with a lost key must never be silently overwritten.
        let exists = FileManager.default.fileExists(atPath: url.path)
        if exists { _ = try read(name: name) }
        let key = try secret(id, create: !exists)
        let sealed = try AES.GCM.seal(bytes, using: key, authenticating: aad)
        let record = Data([1]) + sealed.combined!
        #if os(iOS)
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true, attributes: [.protectionKey: FileProtectionType.complete])
        try record.write(to: url, options: [.atomic, .completeFileProtection])
        #else
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try record.write(to: url, options: .atomic)
        #endif
    }
}
