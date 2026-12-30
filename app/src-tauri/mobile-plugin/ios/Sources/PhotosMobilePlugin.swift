import Foundation
import Network
import SwiftRs
import Tauri
import UIKit
import MapKit
import WebKit
import LocalAuthentication
import SafariServices
import PhotosMobileCore
import CryptoKit

@_silgen_name("pfp_set_mobile_media_enabled")
private func setMediaEnabled(_ enabled: Int32)
@_silgen_name("pfp_set_offline_scope")
private func setOfflineScope(_ root: UnsafePointer<CChar>, _ key: UnsafePointer<UInt8>, _ count: Int) -> Int32

private struct BridgeArgs: Decodable {
    let action: String
    let id: String?
    let url: String?
    let method: String?
    let headers: [String: String]?
    let body: String?
    let bodyId: String?
    let data: String?
    let timeoutMs: Double?
    let value: String?
    let flag: Bool?
    let password: String?
    let mode: String?
    let name: String?
    let accountId: String?
    let sessionUid: String?
    let captureTime: Double?
    let latitude: Double?
    let longitude: Double?
    let maxEdge: Int?
    let start: Double?
    let end: Double?
    let videoEffects: NativeImages.VideoEffects?
}

final class PhotosMobilePlugin: Plugin, SFSafariViewControllerDelegate, UIAdaptivePresentationControllerDelegate {
    private let http = HTTPTransport()
    private let profiles = SessionProfiles()
    private var store: ProtectedSessionStore { profiles.current }
    private lazy var recordBinding = AccountRecordBinding(session: { [weak self] in self?.store.unlockedSessionUID })
    private lazy var records: ProtectedRecordsStore = {
        let root = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("protected-records", isDirectory: true)
        return ProtectedRecordsStore(root: root, account: { [weak self] in
            guard let self else { throw MobileCoreError.invalidSession }
            return try self.recordBinding.account()
        })
    }()
    private func hiddenStore() throws -> ProtectedSessionStore {
        guard let account = store.unlockedAccountId else { throw MobileCoreError.invalidSession }
        let digest = SHA256.hash(data: Data(account.utf8)).map { String(format: "%02x", $0) }.joined()
        return ProtectedSessionStore(items: KeychainItems(service: "eu.akoos.photos.ios.hidden.v1." + digest), validate: { data in
            guard String(data: data, encoding: .utf8) == "{\"version\":1,\"hidden\":true}" else { throw MobileCoreError.invalidSession }
            return data
        })
    }
    private let previewIndex = NativeVision.PreviewIndex()
    private let storeQueue = DispatchQueue(label: "eu.akoos.photos.ios.session")
    private weak var webview: WKWebView?
    private var cover: UIView?
    private var observers: [NSObjectProtocol] = []
    private var privateLibrary = false
    private var needsUnlock = false
    private var authenticating = false
    private var authenticationEpoch: UInt64 = 0
    private let activation = ActivationGate()
    private var signInBrowser: SFSafariViewController?
    private weak var locationPicker: LocationPicker?
    private var shareSheet: UIActivityViewController?

    func safariViewControllerDidFinish(_ controller: SFSafariViewController) {
        guard signInBrowser === controller else { return }
        signInBrowser = nil
        controller.dismiss(animated: true)
        trigger("sign_in_closed", data: [:])
    }
    func presentationControllerDidDismiss(_ presentationController: UIPresentationController) {
        guard let browser = signInBrowser, presentationController.presentedViewController === browser else { return }
        signInBrowser = nil
        trigger("sign_in_closed", data: [:])
    }

    private func bindOfflineStorage(accountId: String) throws {
        let digest = SHA256.hash(data: Data(accountId.utf8)).map { String(format: "%02x", $0) }.joined()
        let item = KeychainItems(service: "eu.akoos.photos.ios.offline.v1." + digest)
        var bytes: Data
        if let saved = try item.read() { guard saved.count == 32 else { throw MobileCoreError.invalidSession }; bytes = saved }
        else { bytes = SymmetricKey(size: .bits256).withUnsafeBytes { Data($0) }; try item.write(bytes) }
        defer { bytes.resetBytes(in: 0..<bytes.count) }
        var root = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("protected-offline", isDirectory: true).appendingPathComponent(digest, isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true, attributes: [.protectionKey: FileProtectionType.complete])
        var values = URLResourceValues(); values.isExcludedFromBackup = true; try root.setResourceValues(values)
        let result = root.path.withCString { path in bytes.withUnsafeBytes { key in setOfflineScope(path, key.bindMemory(to: UInt8.self).baseAddress!, bytes.count) } }
        guard result == 1 else { throw MobileCoreError.invalidSession }
    }
    @objc public override func load(webview: WKWebView) {
        self.webview = webview
        NativeImages.clearStartupFiles()
        http.setActive(UIApplication.shared.applicationState == .active)
        observers.append(NotificationCenter.default.addObserver(forName: UIApplication.willResignActiveNotification, object: nil, queue: .main) { [weak self] _ in
            guard let self else { return }
            self.http.setActive(false)
            self.showCover()
            self.trigger("lifecycle", data: ["active": false, "locked": false])
        })
        // System authentication may briefly resign activity; entering the background
        // is an unconditional privacy boundary even while that sheet is open.
        observers.append(NotificationCenter.default.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { [weak self] _ in
            guard let self else { return }
            let locked = self.privateLibrary || self.authenticating || self.needsUnlock
            self.authenticationEpoch &+= 1
            self.authenticating = false
            self.locationPicker?.cancel()
            self.privateLibrary = false
            self.needsUnlock = locked
            self.showCover()
            setMediaEnabled(0)
            NativeImages.clearStale()
            self.http.cancelAll(preserveRefresh: true)
            self.storeQueue.async { self.previewIndex.clear(); self.recordBinding.clear(); self.store.lock() }
            self.trigger("lifecycle", data: ["active": false, "locked": locked])
        })
        observers.append(NotificationCenter.default.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main) { [weak self] _ in
            guard let self else { return }
            self.http.setActive(true)
            self.activation.activate()
            if !self.needsUnlock { self.hideCover() }
            self.trigger("lifecycle", data: ["active": true, "locked": self.needsUnlock && !self.authenticating])
        })
    }
    private func showCover() {
        guard cover == nil, let webview else { return }
        let view = UIView(frame: webview.bounds); view.autoresizingMask = [.flexibleWidth, .flexibleHeight]; view.backgroundColor = .systemBackground
        let title = UILabel(frame: view.bounds); title.autoresizingMask = [.flexibleWidth, .flexibleHeight]; title.textAlignment = .center; title.text = "Photos for Proton"; title.textColor = .label
        view.addSubview(title); webview.addSubview(view); cover = view
    }
    private func hideCover() { cover?.removeFromSuperview(); cover = nil }
    private func background(_ invoke: Invoke, _ work: @escaping () throws -> [String: Any]) {
        DispatchQueue.global(qos: .userInitiated).async {
            do { invoke.resolve(try work()) } catch { invoke.reject("Native request failed") }
        }
    }
    private func readSession(_ invoke: Invoke, password: String?, authenticateDevice: Bool) {
        storeQueue.async {
            do {
                try self.profiles.load()
                let selected = self.store
                let status = try selected.status()
                guard status.hasSession else { invoke.resolve(["value": NSNull()]); return }
                DispatchQueue.main.async {
                    let epoch = self.authenticationEpoch
                    let finish: (Bool) -> Void = { success in
                        DispatchQueue.main.async {
                            guard success, epoch == self.authenticationEpoch, selected === self.store else { self.authenticating = false; invoke.reject("Unlock cancelled"); return }
                            self.activation.run(isActive: UIApplication.shared.applicationState == .active) {
                                guard epoch == self.authenticationEpoch else { invoke.reject("Unlock cancelled"); return }
                                self.authenticating = false
                                self.needsUnlock = false
                                self.storeQueue.async {
                                    do {
                                        guard selected === self.store else { throw MobileCoreError.invalidSession }
                                        invoke.resolve(["value": try selected.unlock(password: password, biometricAuthorized: status.mode == .biometric) as Any? ?? NSNull()])
                                    } catch { invoke.reject("Could not unlock protected session") }
                                }
                            }
                        }
                    }
                    if status.mode == .biometric || (status.mode == .device && authenticateDevice) {
                        self.authenticating = true
                        LAContext().evaluatePolicy(.deviceOwnerAuthentication, localizedReason: "Unlock Photos for Proton") { success, _ in finish(success) }
                    } else { finish(true) }
                }
            } catch { invoke.reject("Protected session unavailable") }
        }
    }
    @objc public func request(_ invoke: Invoke) throws {
        let args = try invoke.parseArgs(BridgeArgs.self)
        switch args.action {
        case "camera_backup":
            DispatchQueue.main.async {
                guard self.privateLibrary, UIApplication.shared.applicationState == .active,
                      let account = self.store.unlockedAccountId, let session = self.store.unlockedSessionUID,
                      let mode = args.mode else { invoke.reject("Unlock first"); return }
                let valid = { self.store.unlockedSessionUID == session && self.store.unlockedAccountId == account }
                CameraBackup.run(mode, account: account, id: args.id, valid: valid) { result in
                    DispatchQueue.main.async {
                        guard valid(), self.privateLibrary, UIApplication.shared.applicationState == .active,
                              case let .success(data) = result else { invoke.reject("Camera backup unavailable"); return }
                        invoke.resolve(data)
                    }
                }
            }
        case "wifi_connected":
            let monitor = NWPathMonitor()
            monitor.pathUpdateHandler = { path in
                monitor.pathUpdateHandler = nil
                monitor.cancel()
                invoke.resolve(["wifi": path.status == .satisfied && path.usesInterfaceType(.wifi)])
            }
            monitor.start(queue: self.storeQueue)
        case "pick_location": DispatchQueue.main.async {
            guard self.privateLibrary, UIApplication.shared.applicationState == .active,
                  let presenter = self.webview?.window?.rootViewController, presenter.presentedViewController == nil,
                  let session = self.store.unlockedSessionUID else { invoke.reject("Map unavailable"); return }
            let picker = LocationPicker()
            if let lat = args.latitude, let lon = args.longitude {
                let point = CLLocationCoordinate2D(latitude: lat, longitude: lon)
                if CLLocationCoordinate2DIsValid(point) { picker.initial = point }
            }
            picker.finish = { point in
                guard self.privateLibrary, self.store.unlockedSessionUID == session, let point else {
                    invoke.resolve(["cancelled": true]); return
                }
                invoke.resolve(["latitude": point.latitude, "longitude": point.longitude])
            }
            self.locationPicker = picker
            let nav = UINavigationController(rootViewController: picker)
            nav.presentationController?.delegate = picker
            presenter.present(nav, animated: true)
        }
        case "vision_load", "vision_save", "vision_text", "vision_preview": DispatchQueue.main.async {
            guard self.privateLibrary, UIApplication.shared.applicationState == .active else { invoke.reject("Unlock the app first"); return }
            let expectedSession = self.store.unlockedSessionUID
            self.storeQueue.async {
                do {
                    guard expectedSession != nil, self.store.unlockedSessionUID == expectedSession else { throw MobileCoreError.invalidSession }
                    let result: [String: Any]
                    if args.action == "vision_load", let group = args.id {
                        result = ["value": try self.previewIndex.load(self.records, group: group)]
                    } else if args.action == "vision_save", let group = args.id, let rows = args.value {
                        try self.previewIndex.save(self.records, group: group, rows: rows)
                        result = [:]
                    } else if args.action == "vision_preview", let data = args.data, let group = args.id { result = try self.previewIndex.analyse(data, group: group) }
                    else if args.action == "vision_text", let id = args.id { result = try NativeVision.text(id) }
                    else { throw MobileCoreError.unsafeRequest }
                    DispatchQueue.main.async { guard self.privateLibrary, UIApplication.shared.applicationState == .active, self.store.unlockedSessionUID == expectedSession else { invoke.reject("App locked"); return }; invoke.resolve(result) }
                } catch { invoke.reject("Could not analyse this photo") }
            }
        }
        case "copy_text": DispatchQueue.main.async {
            guard self.privateLibrary, UIApplication.shared.applicationState == .active, let value = args.value, value.utf8.count <= 4*1024*1024 else { invoke.reject("Unlock the app first"); return }
            UIPasteboard.general.setItems([["public.utf8-plain-text": value]], options: [.localOnly: true, .expirationDate: Date().addingTimeInterval(120)])
            invoke.resolve([:])
        }
        case "image_decode", "image_encode", "image_inspect", "image_metadata", "original_digest": DispatchQueue.main.async {
            guard self.privateLibrary, UIApplication.shared.applicationState == .active, let id = args.id else { invoke.reject("Unlock the app first"); return }
            let expectedSession = self.store.unlockedSessionUID
            self.storeQueue.async {
                do {
                    guard expectedSession != nil, self.store.unlockedSessionUID == expectedSession else { throw MobileCoreError.invalidSession }
                    let result: [String: Any]
                    if args.action == "image_decode" { result = try NativeImages.decode(id, maxEdge: args.maxEdge) }
                    else if args.action == "image_inspect" { result = try NativeImages.inspect(id) }
                    else if args.action == "original_digest" { result = try NativeImages.digest(id) }
                    else if args.action == "image_metadata" { result = try NativeImages.editMetadata(id, captureTime: args.captureTime, latitude: args.latitude, longitude: args.longitude, clearLocation: args.flag == true) }
                    else { result = try NativeImages.encode(id, original: args.value, strip: args.flag == true, captureTime: args.captureTime, latitude: args.latitude, longitude: args.longitude, png: args.mode == "png") }
                    DispatchQueue.main.async { guard self.privateLibrary, UIApplication.shared.applicationState == .active, self.store.unlockedSessionUID == expectedSession else { invoke.reject("App locked"); return }; invoke.resolve(result) }
                } catch { invoke.reject("Could not process this image") }
            }
        }
        case "video_trim": DispatchQueue.main.async {
            guard self.privateLibrary, UIApplication.shared.applicationState == .active,
                  let session = self.store.unlockedSessionUID, let id = args.id,
                  let start = args.start, let end = args.end else { invoke.reject("Invalid video"); return }
            Task.detached {
                do {
                    let result = try await NativeImages.trim(id, start: start, end: end, mute: args.flag == true, effects: args.videoEffects)
                    DispatchQueue.main.async {
                        guard self.privateLibrary, UIApplication.shared.applicationState == .active,
                              self.store.unlockedSessionUID == session else { invoke.reject("App locked"); return }
                        invoke.resolve(result)
                    }
                } catch { invoke.reject("Could not trim this video") }
            }
        }
        case "share_original": DispatchQueue.main.async {
            guard self.privateLibrary, UIApplication.shared.applicationState == .active, self.shareSheet == nil, let id = args.id else { invoke.reject("Unlock the app first"); return }
            let expectedSession = self.store.unlockedSessionUID
            self.storeQueue.async {
                var folder: URL?
                do {
                    let directory = try NativeImages.directory(share: true); folder = directory
                    let file = try args.flag == true
                        ? NativeImages.privatePhoto(id, into: directory)
                        : NativeImages.exported(id, into: directory, name: args.name ?? "photo")
                    DispatchQueue.main.async {
                        guard self.privateLibrary, UIApplication.shared.applicationState == .active, self.store.unlockedSessionUID == expectedSession, let window = self.webview?.window, let controller = window.rootViewController else { try? FileManager.default.removeItem(at: directory); invoke.reject("App locked"); return }
                        var presenter = controller
                        while let next = presenter.presentedViewController { presenter = next }
                        guard self.shareSheet == nil, !presenter.isBeingDismissed, presenter.viewIfLoaded?.window === window else {
                            try? FileManager.default.removeItem(at: directory)
                            invoke.reject("Could not open the share sheet")
                            return
                        }
                        let sheet = UIActivityViewController(activityItems: [file], applicationActivities: nil)
                        window.endEditing(true)
                        sheet.modalPresentationStyle = window.traitCollection.userInterfaceIdiom == .pad ? .popover : .pageSheet
                        sheet.sheetPresentationController?.detents = [.large()]
                        if let popover = sheet.popoverPresentationController {
                            let safeBounds = window.bounds.inset(by: window.safeAreaInsets)
                            popover.sourceView = window
                            popover.sourceRect = CGRect(x: safeBounds.midX, y: safeBounds.midY, width: 1, height: 1)
                            popover.permittedArrowDirections = []
                        }
                        sheet.completionWithItemsHandler = { _, completed, _, _ in try? FileManager.default.removeItem(at: directory); self.shareSheet = nil; invoke.resolve(["completed": completed]) }
                        self.shareSheet = sheet; presenter.present(sheet, animated: true)
                    }
                } catch { if let folder { try? FileManager.default.removeItem(at: folder) }; invoke.reject("Could not export the original") }
            }
        }
        case "opening_stage":
            #if DEBUG
            if let stage = args.value, ["crypto_start", "account_start", "account_ready", "session_save", "session_saved", "fork_poll", "fork_reply", "fork_http_422", "fork_http_400", "fork_http_401", "fork_http_403", "fork_http_429", "fork_error_Error", "fork_error_TypeError", "fork_error_TimeoutError", "fork_error_AbortError", "fork_error_native"].contains(stage) { NSLog("PhotosMobile opening: %@", stage) }
            #endif
            invoke.resolve([:])
        case "http_start":
            background(invoke) {
                guard let id = args.id, let url = args.url else { throw MobileCoreError.unsafeRequest }
                let response = try self.http.start(id: id, url: url, method: args.method ?? "GET", headers: args.headers ?? [:], body: args.body.map { Data($0.utf8) }, timeout: (args.timeoutMs ?? 30000) / 1000, bodyId: args.bodyId)
                return ["status": response.status, "headers": response.headers]
            }
        case "http_body_begin": background(invoke) {
            guard let id = args.id else { throw MobileCoreError.unsafeRequest }
            try self.http.beginBody(id: id); return [:]
        }
        case "http_body_write": background(invoke) {
            guard let id = args.id, let encoded = args.data, encoded.utf8.count <= 349528, let bytes = Data(base64Encoded: encoded) else { throw MobileCoreError.unsafeRequest }
            try self.http.appendBody(id: id, data: bytes); return [:]
        }
        case "http_read":
            background(invoke) {
                guard let id = args.id else { throw MobileCoreError.missingRequest }
                let data = try self.http.read(id: id)
                return ["data": data?.base64EncodedString() ?? "", "done": data == nil]
            }
        case "http_cancel": if let id = args.id { http.cancel(id: id) }; invoke.resolve([:])
        case "http_cancel_all": http.cancelAll(); invoke.resolve([:])
        case "bootstrap_read": DispatchQueue.main.async {
            guard UIApplication.shared.applicationState == .active else { invoke.reject("App is not active"); return }
            self.storeQueue.async {
                do {
                    guard let account = args.accountId, let session = args.sessionUid, self.store.unlockedAccountId == account, self.store.unlockedSessionUID == session else { throw MobileCoreError.invalidSession }
                    try self.recordBinding.bind(accountId: account, sessionUid: session)
                    let value = try self.records.read(name: "account-bootstrap")
                    DispatchQueue.main.async { guard UIApplication.shared.applicationState == .active else { invoke.reject("App is not active"); return }; invoke.resolve(["value": value as Any? ?? NSNull()]) }
                } catch { invoke.reject("Cached account unavailable") }
            }
        }
        case "record_bind", "record_read", "record_write": DispatchQueue.main.async {
            guard self.privateLibrary, UIApplication.shared.applicationState == .active else { invoke.reject("Unlock before reading account data"); return }
            self.storeQueue.async {
                do {
                    guard let accountId = args.accountId, !accountId.isEmpty, accountId.utf8.count <= 1024, let sessionUid = args.sessionUid, self.store.unlockedSessionUID == sessionUid else { throw MobileCoreError.invalidSession }
                    if args.action == "record_bind" { try self.store.bindAccountIdentity(accountId, session: sessionUid); try self.recordBinding.bind(accountId: accountId, sessionUid: sessionUid); try self.bindOfflineStorage(accountId: accountId); invoke.resolve([:]); return }
                    try self.recordBinding.require(accountId: accountId, sessionUid: sessionUid)
                    guard let name = args.name, !name.hasPrefix("vision-") else { throw MobileCoreError.invalidSession }
                    var value: String?
                    if args.action == "record_read" { value = try self.records.read(name: name) }
                    else { guard let data = args.value else { throw MobileCoreError.invalidSession }; try self.records.write(name: name, value: data) }
                    DispatchQueue.main.async {
                        guard self.privateLibrary, UIApplication.shared.applicationState == .active else { invoke.reject("Session closed"); return }
                        invoke.resolve(["value": value as Any? ?? NSNull()])
                    }
                } catch { invoke.reject("Protected account data unavailable") }
            }
        }
        case "hidden_status", "hidden_configure", "hidden_authenticate":
            DispatchQueue.main.async {
                guard self.privateLibrary, UIApplication.shared.applicationState == .active else { invoke.reject("Unlock the app first"); return }
                let epoch = self.authenticationEpoch
                self.storeQueue.async {
                    do {
                        let expected = self.store.unlockedSessionUID
                        let vault = try self.hiddenStore(), status = try vault.status()
                        if args.action == "hidden_status" {
                            let fallback = try self.store.status()
                            invoke.resolve(["mode": (status.mode ?? fallback.mode)?.rawValue as Any? ?? NSNull(), "configured": status.hasSession]); return
                        }
                        if args.action == "hidden_configure" {
                            guard !status.hasSession, let raw = args.mode, let mode = SessionLockMode(rawValue: raw), mode != .device else { throw MobileCoreError.invalidSession }
                            try vault.configure(mode: mode, password: args.password)
                            try vault.write("{\"version\":1,\"hidden\":true}")
                            vault.lock(); invoke.resolve([:]); return
                        }
                        let mode = status.hasSession ? status.mode : try self.store.status().mode
                        let finish: (Bool) -> Void = { success in
                            self.storeQueue.async {
                                do {
                                    guard success, expected != nil, self.store.unlockedSessionUID == expected else { throw MobileCoreError.invalidSession }
                                    if status.hasSession { guard try vault.unlock(password: args.password, biometricAuthorized: mode == .biometric) != nil else { throw MobileCoreError.invalidSession }; vault.lock() }
                                    else if mode == .password { _ = try self.store.unlock(password: args.password) }
                                    DispatchQueue.main.async {
                                        guard epoch == self.authenticationEpoch else { self.authenticating = false; invoke.reject("Session closed"); return }
                                        self.activation.run(isActive: UIApplication.shared.applicationState == .active) {
                                            self.authenticating = false
                                            guard epoch == self.authenticationEpoch, self.privateLibrary else { invoke.reject("Session closed"); return }
                                            invoke.resolve([:])
                                        }
                                    }
                                } catch { DispatchQueue.main.async { self.authenticating = false; invoke.reject("Hidden authentication failed") } }
                            }
                        }
                        if mode == .password { finish(true) }
                        else { DispatchQueue.main.async {
                            self.authenticating = true
                            LAContext().evaluatePolicy(.deviceOwnerAuthentication, localizedReason: "Unlock Hidden") { success, _ in finish(success) }
                        } }
                    } catch { invoke.reject("Hidden protection unavailable") }
                }
            }
        case "session_profiles": DispatchQueue.main.async {
            let epoch = self.authenticationEpoch
            let includeLabels = self.privateLibrary && UIApplication.shared.applicationState == .active
            self.storeQueue.async {
                do {
                    let result = try self.profiles.entries(includeLabels: includeLabels)
                    DispatchQueue.main.async {
                        guard epoch == self.authenticationEpoch else { invoke.reject("Session changed"); return }
                        let showLabels = includeLabels && self.privateLibrary && UIApplication.shared.applicationState == .active
                        let entries = result.profiles.map { entry -> [String: Any] in
                            var value = ["id": entry.id]
                            if showLabels, let label = entry.label { value["label"] = label }
                            return value
                        }
                        invoke.resolve(["active": result.active, "profiles": entries])
                    }
                } catch { invoke.reject("Saved accounts unavailable") }
            }
        }
        case "session_select": DispatchQueue.main.async {
            guard !self.privateLibrary, !self.authenticating, self.signInBrowser == nil,
                  self.shareSheet == nil, UIApplication.shared.applicationState == .active else {
                invoke.reject("Close the current account first"); return
            }
            self.authenticationEpoch &+= 1
            self.storeQueue.async {
                do {
                    self.recordBinding.clear()
                    try self.profiles.select(args.id)
                    invoke.resolve([:])
                } catch { invoke.reject("Could not change accounts") }
            }
        }
        case "session_label": DispatchQueue.main.async {
            guard self.privateLibrary, UIApplication.shared.applicationState == .active, let label = args.value,
                  let session = self.store.unlockedSessionUID else { invoke.reject("Unlock the app first"); return }
            let selected = self.store
            self.storeQueue.async {
                do {
                    guard selected === self.store, selected.unlockedSessionUID == session else { throw MobileCoreError.invalidSession }
                    try self.profiles.setLabel(label)
                    invoke.resolve([:])
                } catch { invoke.reject("Could not save account label") }
            }
        }
        case "session_read": readSession(invoke, password: args.password, authenticateDevice: args.flag == true)
        case "session_status": storeQueue.async {
            do {
                try self.profiles.load()
                let status = try self.store.status()
                DispatchQueue.main.async {
                    let available = LAContext().canEvaluatePolicy(.deviceOwnerAuthentication, error: nil)
                    invoke.resolve(["hasSession": status.hasSession, "needsSetup": status.needsSetup, "mode": status.mode?.rawValue as Any? ?? NSNull(), "unlocked": status.unlocked, "biometricAvailable": available])
                }
            } catch { invoke.reject("Protected session unavailable") }
        }
        case "session_configure": storeQueue.async {
            do {
                try self.profiles.load()
                let selected = self.store
                let status = try selected.status()
                guard let raw = args.mode, let mode = SessionLockMode(rawValue: raw), !status.hasSession || status.unlocked else { invoke.reject("Unlock before changing protection"); return }
                DispatchQueue.main.async {
                    guard UIApplication.shared.applicationState == .active, !status.hasSession || self.privateLibrary else { invoke.reject("Unlock before changing protection"); return }
                    self.storeQueue.async {
                        do {
                            guard selected === self.store else { throw MobileCoreError.invalidSession }
                            try selected.configure(mode: mode, password: args.password)
                            invoke.resolve([:])
                        } catch { invoke.reject("Could not save app protection") }
                    }
                }
            } catch { invoke.reject("Protected session unavailable") }
        }
        case "session_lock": storeQueue.async { self.previewIndex.clear(); self.recordBinding.clear(); self.store.lock(); invoke.resolve([:]) }
        case "session_write":
            storeQueue.async { do { try self.profiles.load(); guard let value = args.value else { throw MobileCoreError.invalidSession }; try self.store.write(value); invoke.resolve([:]) } catch { invoke.reject("Could not save protected session") } }
        case "session_clear": storeQueue.async { do { try self.profiles.load()
            if let account = self.store.unlockedAccountId { try CameraBackup.clear(account) }
            self.recordBinding.clear()
            self.previewIndex.clear()
            try self.store.clear(); try? self.profiles.setLabel(nil); invoke.resolve([:]) } catch { invoke.reject("Could not clear protected session") } }
        case "open_sign_in":
            guard let text = args.url, let url = URL(string: text), url.scheme == "https", url.host == "account.proton.me", url.user == nil, url.password == nil, url.port == nil || url.port == 443, url.path == "/desktop/login" else { invoke.reject("Invalid sign-in URL"); return }
            DispatchQueue.main.async {
                guard UIApplication.shared.applicationState == .active else { invoke.reject("App is not active"); return }
                if self.signInBrowser != nil { invoke.resolve(["presentation": "sheet"]); return }
                guard let presenter = self.webview?.window?.rootViewController, presenter.presentedViewController == nil else { invoke.reject("Could not present Proton sign-in"); return }
                let browser = SFSafariViewController(url: url)
                browser.delegate = self
                browser.modalPresentationStyle = .pageSheet
                self.signInBrowser = browser
                presenter.present(browser, animated: true) {
                    browser.presentationController?.delegate = self
                    invoke.resolve(["presentation": "sheet"])
                }
            }
        case "close_sign_in": DispatchQueue.main.async {
            guard let browser = self.signInBrowser else { invoke.resolve([:]); return }
            // Clear ownership before dismissing: success must not emit user cancellation.
            self.signInBrowser = nil
            browser.dismiss(animated: true) { invoke.resolve([:]) }
        }
        case "set_private": DispatchQueue.main.async {
            if args.flag == true && UIApplication.shared.applicationState != .active {
                #if DEBUG
                NSLog("PhotosMobile opening: private_inactive")
                #endif
                invoke.reject("App is not active"); return
            }
            self.privateLibrary = args.flag == true; setMediaEnabled(self.privateLibrary ? 1 : 0); if !self.privateLibrary { NativeImages.clearStale(); self.storeQueue.async { self.previewIndex.clear() } }; invoke.resolve([:])
        }
        case "clear_cover": DispatchQueue.main.async { self.needsUnlock = false; self.hideCover(); invoke.resolve([:]) }
        default: invoke.reject("Unsupported native action")
        }
    }
    deinit { observers.forEach(NotificationCenter.default.removeObserver); http.cancelAll() }
}
@_cdecl("init_plugin_photos_mobile")
public func initPlugin() -> Plugin { CameraBackup.register(); return PhotosMobilePlugin() }

private final class LocationPicker: UIViewController, UIAdaptivePresentationControllerDelegate {
    var initial: CLLocationCoordinate2D?
    var finish: ((CLLocationCoordinate2D?) -> Void)?
    private let map = MKMapView()
    private let pin = MKPointAnnotation()

    override func viewDidLoad() {
        super.viewDidLoad()
        view = map
        title = "Tap to place pin"
        navigationItem.leftBarButtonItem = UIBarButtonItem(barButtonSystemItem: .cancel, target: self, action: #selector(cancel))
        navigationItem.rightBarButtonItem = UIBarButtonItem(title: "Use pin", style: .done, target: self, action: #selector(accept))
        navigationItem.rightBarButtonItem?.isEnabled = false
        map.addGestureRecognizer(UITapGestureRecognizer(target: self, action: #selector(place(_:))))
        if let initial {
            map.setRegion(MKCoordinateRegion(center: initial, latitudinalMeters: 3000, longitudinalMeters: 3000), animated: false)
            select(initial)
        }
    }

    private func select(_ point: CLLocationCoordinate2D) {
        map.removeAnnotation(pin)
        pin.coordinate = point
        map.addAnnotation(pin)
        navigationItem.rightBarButtonItem?.isEnabled = true
    }

    @objc private func place(_ tap: UITapGestureRecognizer) {
        select(map.convert(tap.location(in: map), toCoordinateFrom: map))
    }

    private func close(_ point: CLLocationCoordinate2D?) {
        finish?(point)
        finish = nil
        navigationController?.dismiss(animated: false)
    }
    @objc func cancel() { close(nil) }
    @objc private func accept() { close(pin.coordinate) }
    func presentationControllerDidDismiss(_ presentationController: UIPresentationController) { finish?(nil); finish = nil }
}
