import Foundation

/// Registry mutations and protection-store operations run on the serial session queue.
public final class SessionProfiles {
    public struct Entry {
        public let id: String
        public let label: String?
    }

    private struct Profile: Codable {
        let id: String
        var label: String? = nil
    }
    private struct Registry: Codable {
        var active: String
        var profiles: [Profile]
    }

    private static let legacy = "legacy"
    private let items: SecureItems
    private let makeStore: (String) -> ProtectedSessionStore
    private let selectionLock = NSLock()
    private var selected: ProtectedSessionStore
    private var registry: Registry?

    public init(
        items: SecureItems = KeychainItems(service: "eu.akoos.photos.ios.sessions.v1"),
        makeStore: @escaping (String) -> ProtectedSessionStore = { id in
            if id == "legacy" { return ProtectedSessionStore() }
            return ProtectedSessionStore(items: KeychainItems(service: "eu.akoos.photos.ios.session.v1." + id))
        }
    ) {
        self.items = items
        self.makeStore = makeStore
        self.selected = makeStore(Self.legacy)
    }

    public var current: ProtectedSessionStore {
        selectionLock.lock()
        defer { selectionLock.unlock() }
        return selected
    }

    public func load() throws {
        guard registry == nil else { return }
        if let data = try items.read() {
            guard data.count <= 32768 else { throw MobileCoreError.invalidSession }
            let value = try JSONDecoder().decode(Registry.self, from: data)
            let ids = value.profiles.map(\.id)
            guard ids.count <= 32, Set(ids).count == ids.count, ids.contains(value.active),
                  ids.allSatisfy({ $0 == Self.legacy || UUID(uuidString: $0) != nil }) else {
                throw MobileCoreError.invalidSession
            }
            if value.active != Self.legacy { replaceCurrent(with: makeStore(value.active)) }
            registry = value
        } else {
            registry = Registry(active: Self.legacy, profiles: [Profile(id: Self.legacy)])
        }
    }

    private func replaceCurrent(with store: ProtectedSessionStore) {
        selectionLock.lock()
        selected = store
        selectionLock.unlock()
    }

    private func save(_ value: Registry) throws {
        try items.write(JSONEncoder().encode(value))
        registry = value
    }

    public func entries(includeLabels: Bool) throws -> (active: String, profiles: [Entry]) {
        try load()
        guard let registry else { throw MobileCoreError.invalidSession }
        let entries = registry.profiles.compactMap { profile -> Entry? in
            let vault = profile.id == registry.active ? current : makeStore(profile.id)
            guard (try? vault.status().hasSession) == true else { return nil }
            return Entry(id: profile.id, label: includeLabels ? profile.label : nil)
        }
        return (registry.active, entries)
    }

    public func select(_ id: String?) throws {
        try load()
        guard var next = registry else { throw MobileCoreError.invalidSession }
        guard id != next.active else { return }
        let previous = current
        let hasSession = try previous.status().hasSession
        let target: ProtectedSessionStore
        if let id {
            guard next.profiles.contains(where: { $0.id == id }) else { throw MobileCoreError.invalidSession }
            target = makeStore(id)
            guard try target.status().hasSession else { throw MobileCoreError.invalidSession }
            next.active = id
        } else {
            guard hasSession else { return }
            guard next.profiles.count < 32 else { throw MobileCoreError.invalidSession }
            let id = UUID().uuidString
            target = makeStore(id)
            next.profiles.append(Profile(id: id))
            next.active = id
        }
        if !hasSession { next.profiles.removeAll { $0.id == registry?.active } }
        try save(next)
        previous.lock()
        replaceCurrent(with: target)
    }

    public func setLabel(_ label: String?) throws {
        try load()
        guard var value = registry, let index = value.profiles.firstIndex(where: { $0.id == value.active }),
              (label?.utf8.count ?? 0) <= 512 else { throw MobileCoreError.invalidSession }
        guard value.profiles[index].label != label else { return }
        value.profiles[index].label = label
        try save(value)
    }
}
