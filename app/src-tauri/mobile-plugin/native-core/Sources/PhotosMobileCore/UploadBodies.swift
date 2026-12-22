import Foundation

/// Bounded staging for SDK-encrypted request bodies. Callers receive an opaque
/// request id, never a filesystem path. Ownership lasts until HTTP completion.
public final class UploadBodies: @unchecked Sendable {
    private struct Entry { let url: URL; var handle: FileHandle?; var size: Int }
    private static let staging: URL = {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("pfp-http-upload", isDirectory: true)
        try? FileManager.default.removeItem(at: url)
        return url
    }()
    private let root: URL
    private let lock = NSLock()
    private var entries: [String: Entry] = [:]
    public init(root: URL? = nil) { self.root = root ?? Self.staging.appendingPathComponent(UUID().uuidString, isDirectory: true) }
    public func begin(id: String) throws {
        lock.lock(); defer { lock.unlock() }
        guard UUID(uuidString: id) != nil, entries[id] == nil, entries.count < 32 else { throw MobileCoreError.unsafeRequest }
        #if os(iOS)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true, attributes: [.protectionKey: FileProtectionType.complete])
        #else
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        #endif
        let url = root.appendingPathComponent(id)
        #if os(iOS)
        try Data().write(to: url, options: .completeFileProtection)
        #else
        try Data().write(to: url)
        #endif
        entries[id] = Entry(url: url, handle: try FileHandle(forWritingTo: url), size: 0)
    }
    public func append(id: String, data: Data) throws {
        lock.lock(); defer { lock.unlock() }
        guard var entry = entries[id], let handle = entry.handle else { throw MobileCoreError.missingRequest }
        guard !data.isEmpty, data.count <= 262144, entry.size + data.count <= 16 * 1024 * 1024,
              entries.values.reduce(0, { $0 + $1.size }) + data.count <= 64 * 1024 * 1024 else { throw MobileCoreError.bodyTooLarge }
        try handle.write(contentsOf: data); entry.size += data.count; entries[id] = entry
    }
    public func take(id: String) throws -> URL {
        lock.lock(); defer { lock.unlock() }
        guard var entry = entries[id], let handle = entry.handle else { throw MobileCoreError.missingRequest }
        try handle.close(); entry.handle = nil; entries[id] = entry; return entry.url
    }
    public func discard(id: String) {
        lock.lock(); let entry = entries.removeValue(forKey: id); lock.unlock()
        try? entry?.handle?.close(); if let entry { try? FileManager.default.removeItem(at: entry.url) }
    }
    public func discardAll(except retained: Set<String> = []) {
        lock.lock(); let pending = entries.filter { !retained.contains($0.key) }; entries = entries.filter { retained.contains($0.key) }; lock.unlock()
        for entry in pending.values { try? entry.handle?.close(); try? FileManager.default.removeItem(at: entry.url) }
    }
    deinit { discardAll(); try? FileManager.default.removeItem(at: root) }
}
