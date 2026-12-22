import PhotosMobileCore
import Foundation
import BackgroundTasks
import Photos
import CryptoKit
import UniformTypeIdentifiers

enum CameraBackup {
    private static let identifier = "eu.akoos.photos.ios.camera"
    private static let queue = DispatchQueue(label: "photos.camera", qos: .utility)
    private struct State: Codable {
        var since = Date()
        var pending = [String]()
        var done = Set<String>()
    }
    private static func root() throws -> URL {
        var url = try FileManager.default.url(for: .applicationSupportDirectory, in: .userDomainMask, appropriateFor: nil, create: true).appendingPathComponent("CameraQueues", isDirectory: true)
        try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try url.setResourceValues(values)
        return url
    }
    private static func file(_ account: String) throws -> URL {
        try root().appendingPathComponent(SHA256.hash(data: Data(account.utf8)).map { String(format: "%02x", $0) }.joined()).appendingPathExtension("json")
    }
    private static func read(_ url: URL) throws -> State? {
        guard FileManager.default.fileExists(atPath: url.path) else { return nil }
        return try JSONDecoder().decode(State.self, from: Data(contentsOf: url))
    }
    private static func save(_ state: State, to url: URL) throws {
        try JSONEncoder().encode(state).write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }
    static func clear(_ account: String) throws {
        try queue.sync {
            let url = try file(account)
            if FileManager.default.fileExists(atPath: url.path) { try FileManager.default.removeItem(at: url) }
        }
    }
    private static func schedule() {
        let request = BGProcessingTaskRequest(identifier: identifier)
        request.earliestBeginDate = Date(timeIntervalSinceNow: 900)
        try? BGTaskScheduler.shared.submit(request)
    }
    static func register() {
        BGTaskScheduler.shared.register(forTaskWithIdentifier: identifier, using: nil) { task in
            let work = Task {
                do {
                    let urls = try FileManager.default.contentsOfDirectory(at: root(), includingPropertiesForKeys: nil).filter { $0.pathExtension == "json" }
                    if !urls.isEmpty { schedule() }
                    for url in urls {
                        try Task.checkCancellation()
                        try queue.sync {
                            if var state = try read(url) { try scan(&state, url) }
                        }
                    }
                    task.setTaskCompleted(success: !Task.isCancelled)
                } catch { task.setTaskCompleted(success: false) }
            }
            task.expirationHandler = { work.cancel() }
        }
    }
    private static func eligible(_ asset: PHAsset, since: Date) -> Bool {
        !asset.isHidden && !asset.mediaSubtypes.contains(.photoScreenshot) &&
            (asset.mediaType == .image || asset.mediaType == .video) && (asset.creationDate ?? .distantPast) >= since
    }
    private static func scan(_ state: inout State, _ url: URL) throws {
        let permission = PHPhotoLibrary.authorizationStatus(for: .readWrite)
        guard permission == .authorized || permission == .limited else { throw MobileCoreError.invalidSession }
        let options = PHFetchOptions()
        options.includeHiddenAssets = false
        options.includeAssetSourceTypes = .typeUserLibrary
        options.predicate = NSPredicate(format: "creationDate >= %@", state.since as NSDate)
        let assets = PHAsset.fetchAssets(with: options)
        var ids = [String]()
        for index in 0..<assets.count {
            try Task.checkCancellation()
            let asset = assets.object(at: index)
            if eligible(asset, since: state.since), !state.done.contains(asset.localIdentifier) { ids.append(asset.localIdentifier) }
        }
        let available = Set(ids), previous = Set(state.pending)
        state.pending = state.pending.filter { available.contains($0) } + ids.filter { !previous.contains($0) }
        try save(state, to: url)
    }
    static func run(_ mode: String, account: String, id: String?, valid: @escaping () -> Bool, completion: @escaping (Result<[String: Any], Error>) -> Void) {
        if mode == "enable", PHPhotoLibrary.authorizationStatus(for: .readWrite) == .notDetermined {
            PHPhotoLibrary.requestAuthorization(for: .readWrite) { _ in
                run("authorize", account: account, id: nil, valid: valid, completion: completion)
            }
            return
        }
        let epoch = mediaEpoch()
        queue.async {
            do {
                guard valid() else { throw MobileCoreError.invalidSession }
                let url = try file(account)
                var current = try read(url)
                if mode == "disable", current != nil {
                    try FileManager.default.removeItem(at: url)
                    current = nil
                }
                if mode == "enable" || mode == "authorize" {
                    let permission = PHPhotoLibrary.authorizationStatus(for: .readWrite)
                    guard permission == .authorized || permission == .limited else { throw MobileCoreError.invalidSession }
                    current = current ?? State()
                    try save(current!, to: url)
                    schedule()
                }
                guard var state = current else { completion(.success(["enabled": false])); return }
                if mode == "scan" { try scan(&state, url); schedule() }
                if mode == "done", let id, state.pending.contains(id) {
                    state.pending.removeAll { $0 == id }
                    state.done.insert(id)
                    try save(state, to: url)
                }
                if mode == "next", let key = state.pending.first {
                    state.pending.append(state.pending.removeFirst())
                    try save(state, to: url)
                    guard let asset = PHAsset.fetchAssets(withLocalIdentifiers: [key], options: nil).firstObject,
                          eligible(asset, since: state.since),
                          let resource = PHAssetResource.assetResources(for: asset).first(where: { $0.type == .photo || $0.type == .video }),
                          let mime = UTType(resource.uniformTypeIdentifier)?.preferredMIMEType else { throw MobileCoreError.invalidSession }
                    let folder = try NativeImages.directory()
                    let file = folder.appendingPathComponent("asset")
                    PHAssetResourceManager.default().writeData(for: resource, toFile: file, options: nil) { error in
                        defer { try? FileManager.default.removeItem(at: folder) }
                        completion(Result {
                            if let error { throw error }
                            guard valid(), try read(url)?.pending.contains(key) == true else { throw MobileCoreError.invalidSession }
                            let handle = try NativeImages.imported(file, mime: mime, epoch: epoch)
                            return ["handle": handle, "id": key, "mime": mime, "name": resource.originalFilename, "captureTime": (asset.creationDate ?? Date()).timeIntervalSince1970 * 1000]
                        })
                    }
                    return
                }
                completion(.success(["enabled": true, "pending": state.pending.count]))
            } catch { completion(.failure(error)) }
        }
    }
}
