import Foundation
import ImageIO
import UniformTypeIdentifiers
import UIKit
import AVFoundation
import CoreImage
import CryptoKit

@_silgen_name("pfp_export_media")
private func exportMedia(_ handle: UnsafePointer<CChar>, _ destination: UnsafePointer<CChar>) -> Int32
@_silgen_name("pfp_import_media")
private func importMedia(_ source: UnsafePointer<CChar>, _ mime: UnsafePointer<CChar>, _ epoch: UInt64, _ output: UnsafeMutablePointer<CChar>, _ capacity: Int) -> Int32

@_silgen_name("pfp_mobile_media_epoch")
func mediaEpoch() -> UInt64

/** ImageIO reads protected native files. Original bytes and filesystem paths never cross the webview bridge. */
enum NativeImages {
    static let root = FileManager.default.temporaryDirectory.appendingPathComponent("photos-native-images", isDirectory: true)
    static func clearStale() { try? FileManager.default.removeItem(at: root) }
    static let shares = FileManager.default.temporaryDirectory.appendingPathComponent("photos-native-shares", isDirectory: true)
    static func clearStartupFiles() { clearStale(); try? FileManager.default.removeItem(at: shares) }
    static func directory(share: Bool = false) throws -> URL {
        var result = (share ? shares : root).appendingPathComponent(UUID().uuidString, isDirectory: true)
        try FileManager.default.createDirectory(at: result, withIntermediateDirectories: true, attributes: [.protectionKey: FileProtectionType.complete])
        var values = URLResourceValues(); values.isExcludedFromBackup = true; try result.setResourceValues(values)
        return result
    }
    static func exported(_ handle: String, into directory: URL, name: String = "source") throws -> URL {
        guard !handle.isEmpty, handle.count <= 128 else { throw NSError(domain: "PhotosImage", code: 1) }
        let safe = String(name.unicodeScalars.filter { !CharacterSet.controlCharacters.contains($0) && $0 != "/" && $0 != "\\" && $0 != ":" }.prefix(180))
        let url = directory.appendingPathComponent(safe.isEmpty || safe == "." || safe == ".." ? "photo" : safe)
        let result = handle.withCString { id in url.path.withCString { exportMedia(id, $0) } }
        guard result == 1 else { try? FileManager.default.removeItem(at: url); throw NSError(domain: "PhotosImage", code: 2) }
        try FileManager.default.setAttributes([.protectionKey: FileProtectionType.complete], ofItemAtPath: url.path)
        return url
    }
    static func imported(_ url: URL, mime: String, epoch: UInt64) throws -> String {
        var output = [CChar](repeating: 0, count: 129)
        let result = url.path.withCString { path in mime.withCString { kind in importMedia(path, kind, epoch, &output, 129) } }
        guard result == 1 else { throw NSError(domain: "PhotosImage", code: 3) }
        return String(cString: output)
    }
    static func source(_ url: URL) throws -> CGImageSource {
        guard let source = CGImageSourceCreateWithURL(url as CFURL, [kCGImageSourceShouldCache: false] as CFDictionary) else { throw NSError(domain: "PhotosImage", code: 4) }
        return source
    }
    static func properties(_ source: CGImageSource) -> [CFString: Any] { CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any] ?? [:] }
    static func thumbnail(_ source: CGImageSource, edge: Int) throws -> CGImage {
        guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, [kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true, kCGImageSourceThumbnailMaxPixelSize: edge, kCGImageSourceShouldCacheImmediately: true] as CFDictionary) else { throw NSError(domain: "PhotosImage", code: 5) }
        return image
    }
    static func write(_ image: CGImage, to url: URL, properties: [CFString: Any], png: Bool = false) throws {
        guard let destination = CGImageDestinationCreateWithURL(url as CFURL, (png ? UTType.png.identifier : UTType.jpeg.identifier) as CFString, 1, nil) else { throw NSError(domain: "PhotosImage", code: 6) }
        CGImageDestinationAddImage(destination, image, properties as CFDictionary)
        guard CGImageDestinationFinalize(destination) else { throw NSError(domain: "PhotosImage", code: 7) }
        try FileManager.default.setAttributes([.protectionKey: FileProtectionType.complete], ofItemAtPath: url.path)
    }
    static func inspect(_ handle: String) throws -> [String: Any] {
        let folder = try directory(); defer { try? FileManager.default.removeItem(at: folder) }
        let file = try exported(handle, into: folder)
        guard let imageSource = try? source(file) else { return try inspectVideo(file) }
        let source = imageSource, props = properties(source)
        guard let type = CGImageSourceGetType(source), let mime = UTType(type as String)?.preferredMIMEType, mime.hasPrefix("image/") else { throw NSError(domain: "PhotosImage", code: 11) }
        let input = try FileHandle(forReadingFrom: file); defer { try? input.close() }
        var hash = Insecure.SHA1()
        while true { let block = try input.read(upToCount: 262144) ?? Data(); if block.isEmpty { break }; hash.update(data: block) }
        let exif = props[kCGImagePropertyExifDictionary] as? [CFString: Any] ?? [:], gps = props[kCGImagePropertyGPSDictionary] as? [CFString: Any] ?? [:], tiff = props[kCGImagePropertyTIFFDictionary] as? [CFString: Any] ?? [:]
        let orientation = (props[kCGImagePropertyOrientation] as? NSNumber)?.intValue ?? 1
        let width = (props[kCGImagePropertyPixelWidth] as? NSNumber)?.intValue ?? 0, height = (props[kCGImagePropertyPixelHeight] as? NSNumber)?.intValue ?? 0
        let latitude = (gps[kCGImagePropertyGPSLatitude] as? NSNumber).map { $0.doubleValue * ((gps[kCGImagePropertyGPSLatitudeRef] as? String) == "S" ? -1 : 1) }, longitude = (gps[kCGImagePropertyGPSLongitude] as? NSNumber).map { $0.doubleValue * ((gps[kCGImagePropertyGPSLongitudeRef] as? String) == "W" ? -1 : 1) }
        let formatter = DateFormatter(); formatter.locale = Locale(identifier: "en_US_POSIX"); formatter.dateFormat = "yyyy:MM:dd HH:mm:ss"
        let date = (exif[kCGImagePropertyExifDateTimeOriginal] as? String).flatMap { formatter.date(from: $0) }
        return ["mime": mime, "width": [5,6,7,8].contains(orientation) ? height : width, "height": [5,6,7,8].contains(orientation) ? width : height, "sha1": hash.finalize().map { String(format: "%02x", $0) }.joined(), "captureTime": date.map { $0.timeIntervalSince1970 * 1000 as Any } ?? NSNull(), "latitude": latitude.map { $0 as Any } ?? NSNull(), "longitude": longitude.map { $0 as Any } ?? NSNull(), "camera": tiff[kCGImagePropertyTIFFModel] as? String ?? "", "small": try jpegThumbnail(source, edge: 512, budget: 65536).base64EncodedString(), "preview": try jpegThumbnail(source, edge: 1920, budget: 1048576).base64EncodedString()]
    }
    static func inspectVideo(_ file: URL) throws -> [String: Any] {
        let asset = AVURLAsset(url: file)
        let generator = AVAssetImageGenerator(asset: asset); generator.appliesPreferredTrackTransform = true
        generator.maximumSize = CGSize(width: 1920, height: 1920)
        let frame = try generator.copyCGImage(at: .zero, actualTime: nil)
        let image = UIImage(cgImage: frame)
        func preview(_ edge: CGFloat) throws -> Data {
            let scale = min(1, edge / max(image.size.width, image.size.height))
            let size = CGSize(width: image.size.width * scale, height: image.size.height * scale)
            let renderer = UIGraphicsImageRenderer(size: size)
            let small = renderer.image { _ in image.draw(in: CGRect(origin: .zero, size: size)) }
            guard let data = small.jpegData(compressionQuality: 0.7), data.count <= 1048576 else { throw NSError(domain: "PhotosVideo", code: 1) }
            return data
        }
        let input = try FileHandle(forReadingFrom: file); defer { try? input.close() }
        var hash = Insecure.SHA1()
        while true { let bytes = try input.read(upToCount: 262144) ?? Data(); if bytes.isEmpty { break }; hash.update(data: bytes) }
        return ["width": frame.width, "height": frame.height, "sha1": hash.finalize().map { String(format: "%02x", $0) }.joined(), "small": try preview(512).base64EncodedString(), "preview": try preview(1920).base64EncodedString()]
    }
    static func digest(_ handle: String) throws -> [String: Any] {
        let folder = try directory()
        defer { try? FileManager.default.removeItem(at: folder) }
        let file = try exported(handle, into: folder)
        let input = try FileHandle(forReadingFrom: file)
        defer { try? input.close() }
        var hash = SHA256()
        while let bytes = try input.read(upToCount: 262144), !bytes.isEmpty { hash.update(data: bytes) }
        return ["digest": hash.finalize().map { String(format: "%02x", $0) }.joined()]
    }

    static func editMetadata(_ handle: String, captureTime: Double?, latitude: Double?, longitude: Double?, clearLocation: Bool) throws -> [String: Any] {
        let epoch = mediaEpoch()
        let folder = try directory()
        defer { try? FileManager.default.removeItem(at: folder) }
        let source = try self.source(exported(handle, into: folder))
        let props = properties(source)
        let width = (props[kCGImagePropertyPixelWidth] as? NSNumber)?.intValue ?? 0
        let height = (props[kCGImagePropertyPixelHeight] as? NSNumber)?.intValue ?? 0
        guard CGImageSourceGetCount(source) == 1, let type = CGImageSourceGetType(source), width > 0, height > 0,
              Double(width) * Double(height) <= 100_000_000 else { throw NSError(domain: "PhotosImage", code: 11) }
        let mime: String
        switch type as String {
        case "public.jpeg": mime = "image/jpeg"
        case "public.png": mime = "image/png"
        case "public.heic": mime = "image/heic"
        default: throw NSError(domain: "PhotosImage", code: 11)
        }
        let output = folder.appendingPathComponent("metadata")
        guard let destination = CGImageDestinationCreateWithURL(output as CFURL, type, 1, nil) else {
            throw NSError(domain: "PhotosImage", code: 11)
        }
        var edits: [CFString: Any] = props
        if let captureTime, captureTime.isFinite {
            let formatter = DateFormatter()
            formatter.locale = Locale(identifier: "en_US_POSIX")
            formatter.timeZone = TimeZone(secondsFromGMT: 0)
            formatter.dateFormat = "yyyy:MM:dd HH:mm:ss"
            let date = formatter.string(from: Date(timeIntervalSince1970: captureTime / 1000))
            var exif = props[kCGImagePropertyExifDictionary] as? [String: Any] ?? [:]
            exif[kCGImagePropertyExifDateTimeOriginal as String] = date
            exif[kCGImagePropertyExifDateTimeDigitized as String] = date
            exif["OffsetTimeOriginal"] = "+00:00"
            exif["OffsetTimeDigitized"] = "+00:00"
            edits[kCGImagePropertyExifDictionary] = exif
        }
        if clearLocation { edits[kCGImagePropertyGPSDictionary] = kCFNull }
        else if let latitude, let longitude, abs(latitude) <= 90, abs(longitude) <= 180 {
            edits[kCGImagePropertyGPSDictionary] = [
                kCGImagePropertyGPSLatitude: abs(latitude), kCGImagePropertyGPSLongitude: abs(longitude),
                kCGImagePropertyGPSLatitudeRef: latitude < 0 ? "S" : "N", kCGImagePropertyGPSLongitudeRef: longitude < 0 ? "W" : "E",
            ] as [CFString: Any]
        }
        CGImageDestinationAddImageFromSource(destination, source, 0, edits as CFDictionary)
        guard CGImageDestinationFinalize(destination) else { throw NSError(domain: "PhotosImage", code: 11) }
        var result = try inspectMetadataOutput(output, mime: mime, epoch: epoch, width: width, height: height)
        let gps = properties(try self.source(output))[kCGImagePropertyGPSDictionary] as? [CFString: Any] ?? [:]
        if clearLocation && !gps.isEmpty { throw NSError(domain: "PhotosImage", code: 11) }
        result["latitude"] = (gps[kCGImagePropertyGPSLatitude] as? NSNumber).map { $0.doubleValue * ((gps[kCGImagePropertyGPSLatitudeRef] as? String) == "S" ? -1 : 1) } as Any? ?? NSNull()
        result["longitude"] = (gps[kCGImagePropertyGPSLongitude] as? NSNumber).map { $0.doubleValue * ((gps[kCGImagePropertyGPSLongitudeRef] as? String) == "W" ? -1 : 1) } as Any? ?? NSNull()
        result["camera"] = (props[kCGImagePropertyTIFFDictionary] as? [CFString: Any])?[kCGImagePropertyTIFFModel] as? String ?? ""
        result["handle"] = try imported(output, mime: mime, epoch: epoch)
        return result
    }

    private static func inspectMetadataOutput(_ output: URL, mime: String, epoch: UInt64, width: Int, height: Int) throws -> [String: Any] {
        let source = try self.source(output)
        let orientation = (properties(source)[kCGImagePropertyOrientation] as? NSNumber)?.intValue ?? 1
        let rotate = [5, 6, 7, 8].contains(orientation)
        return [
            "mime": mime, "width": rotate ? height : width, "height": rotate ? width : height,
            "small": try jpegThumbnail(source, edge: 512, budget: 65536).base64EncodedString(),
            "preview": try jpegThumbnail(source, edge: 1920, budget: 1048576).base64EncodedString(),
        ]
    }

    static func privatePhoto(_ handle: String, into directory: URL) throws -> URL {
        let folder = try self.directory()
        defer { try? FileManager.default.removeItem(at: folder) }
        let input = try source(exported(handle, into: folder))
        let props = properties(input)
        guard let w = props[kCGImagePropertyPixelWidth] as? Int,
              let h = props[kCGImagePropertyPixelHeight] as? Int,
              w > 0, h > 0, Double(w) * Double(h) <= 50_000_000 else {
            throw NSError(domain: "PhotosImage", code: 11)
        }
        let output = directory.appendingPathComponent("photo.jpg")
        try write(thumbnail(input, edge: max(w, h)), to: output,
                  properties: [kCGImageDestinationLossyCompressionQuality: 0.98])
        return output
    }

    struct VideoEffects: Decodable {
        struct Clip: Decodable { let start, end: Double; let handle: String? }
        let clips: [Clip]?
        let speed: Double?
        let musicHandle: String?
        let gain: Float?
        let ratio: Double
        let filter: String
        let contrast: Double
        let saturation: Double

        func composition(for asset: AVAsset) throws -> AVVideoComposition? {
            guard ratio == 0 || (0.5...2).contains(ratio),
                  (0...2).contains(contrast), (0...2).contains(saturation),
                  ["Original", "B&W", "Sepia", "Vintage", "Vivid"].contains(filter)
            else { throw NSError(domain: "PhotosVideo", code: 4) }
            if ratio == 0 && contrast == 1 && saturation == 1 && filter == "Original" { return nil }
            let composition = AVMutableVideoComposition(asset: asset, applyingCIFiltersWithHandler: { request in
                var image = request.sourceImage
                switch filter {
                case "B&W": image = image.applyingFilter("CIColorControls", parameters: [kCIInputSaturationKey: 0])
                case "Sepia", "Vintage":
                    image = image.applyingFilter("CISepiaTone", parameters: [kCIInputIntensityKey: filter == "Sepia" ? 1.0 : 0.45])
                case "Vivid": image = image.applyingFilter("CIColorControls", parameters: [kCIInputSaturationKey: 1.5])
                default: break
                }
                image = image.applyingFilter("CIColorControls", parameters: [
                    kCIInputContrastKey: contrast, kCIInputSaturationKey: saturation
                ])
                let size = request.renderSize
                let centered = image.transformed(by: CGAffineTransform(
                    translationX: (size.width / 2 - image.extent.midX).rounded(),
                    y: (size.height / 2 - image.extent.midY).rounded()))
                request.finish(with: centered.cropped(to: CGRect(origin: .zero, size: size)), context: nil)
            })
            if ratio > 0 {
                let size = composition.renderSize
                composition.renderSize = CGSize(width: floor(min(size.width, size.height * ratio) / 2) * 2,
                                                height: floor(min(size.height, size.width / ratio) / 2) * 2)
            }
            return composition
        }
    }

    static func trim(_ handle: String, start: Double, end: Double, mute: Bool, effects: VideoEffects?) async throws -> [String: Any] {
        let epoch = mediaEpoch()
        let folder = try directory()
        defer { try? FileManager.default.removeItem(at: folder) }
        let input = try exported(handle, into: folder)
        let asset = AVURLAsset(url: input)
        let clips = effects?.clips ?? [VideoEffects.Clip(start: start, end: end, handle: nil)]
        let speed = effects?.speed ?? 1
        let exportAsset = AVMutableComposition()
        guard (1...32).contains(clips.count), [0.5, 1, 1.5, 2].contains(speed),
              let picture = exportAsset.addMutableTrack(withMediaType: .video, preferredTrackID: kCMPersistentTrackID_Invalid)
        else { throw NSError(domain: "PhotosVideo", code: 2) }
        let mixed = clips.contains { $0.handle != nil }
        var inputs = [handle: asset]
        var sound: AVMutableCompositionTrack?
        var cursor = CMTime.zero
        var canvas = CGSize.zero
        var instructions = [AVMutableVideoCompositionInstruction]()
        for clip in clips {
            let id = clip.handle ?? handle
            if inputs[id] == nil {
                let file = try exported(id, into: folder, name: "clip-\(inputs.count)")
                inputs[id] = AVURLAsset(url: file)
            }
            guard let inputAsset = inputs[id],
                  let video = try await inputAsset.loadTracks(withMediaType: .video).first
            else { throw NSError(domain: "PhotosVideo", code: 2) }
            let duration = try await inputAsset.load(.duration).seconds
            guard clip.start >= 0, clip.end > clip.start, duration.isFinite, clip.end <= duration + 0.05
            else { throw NSError(domain: "PhotosVideo", code: 2) }
            let range = CMTimeRange(start: CMTime(seconds: clip.start, preferredTimescale: 60000),
                                    end: CMTime(seconds: min(clip.end, duration), preferredTimescale: 60000))
            let part = CMTimeRangeGetIntersection(range, otherRange: try await video.load(.timeRange))
            guard part.duration > .zero else { throw NSError(domain: "PhotosVideo", code: 2) }
            try picture.insertTimeRange(part, of: video, at: cursor)
            if !mute, let audio = try await inputAsset.loadTracks(withMediaType: .audio).first {
                let overlap = CMTimeRangeGetIntersection(part, otherRange: try await audio.load(.timeRange))
                if overlap.duration > .zero {
                    if sound == nil {
                        sound = exportAsset.addMutableTrack(withMediaType: .audio, preferredTrackID: kCMPersistentTrackID_Invalid)
                    }
                    guard let sound else { throw NSError(domain: "PhotosVideo", code: 2) }
                    try sound.insertTimeRange(overlap, of: audio, at: cursor + (overlap.start - part.start))
                }
            }
            let transform = try await video.load(.preferredTransform)
            if mixed {
                let size = try await video.load(.naturalSize)
                let bounds = CGRect(origin: .zero, size: size).applying(transform).standardized
                guard bounds.width > 0, bounds.height > 0 else { throw NSError(domain: "PhotosVideo", code: 2) }
                if canvas == .zero {
                    canvas = CGSize(width: floor(bounds.width / 2) * 2, height: floor(bounds.height / 2) * 2)
                }
                let scale = min(canvas.width / bounds.width, canvas.height / bounds.height)
                let fit = transform.concatenating(CGAffineTransform(scaleX: scale, y: scale))
                    .concatenating(CGAffineTransform(translationX: canvas.width / 2 - bounds.midX * scale,
                                                     y: canvas.height / 2 - bounds.midY * scale))
                let layer = AVMutableVideoCompositionLayerInstruction(assetTrack: picture)
                layer.setTransform(fit, at: .zero)
                let step = AVMutableVideoCompositionInstruction()
                step.timeRange = CMTimeRange(start: CMTimeMultiplyByFloat64(cursor, multiplier: 1 / speed),
                                             end: CMTimeMultiplyByFloat64(cursor + part.duration, multiplier: 1 / speed))
                step.layerInstructions = [layer]
                instructions.append(step)
            } else {
                picture.preferredTransform = transform
            }
            cursor = cursor + part.duration
        }
        if speed != 1 {
            exportAsset.scaleTimeRange(CMTimeRange(start: .zero, duration: cursor),
                                       toDuration: CMTimeMultiplyByFloat64(cursor, multiplier: 1 / speed))
        }
        var audioMix: AVMutableAudioMix?
        if let music = effects?.musicHandle {
            let url = try exported(music, into: folder, name: "soundtrack")
            let soundtrack = AVURLAsset(url: url)
            guard let audio = try await soundtrack.loadTracks(withMediaType: .audio).first,
                  let track = exportAsset.addMutableTrack(withMediaType: .audio, preferredTrackID: kCMPersistentTrackID_Invalid)
            else { throw NSError(domain: "PhotosVideo", code: 4) }
            let range = try await audio.load(.timeRange)
            let length = min(range.duration, exportAsset.duration)
            try track.insertTimeRange(CMTimeRange(start: range.start, duration: length), of: audio, at: .zero)
            let parameters = AVMutableAudioMixInputParameters(track: track)
            parameters.setVolume(min(1, max(0, effects?.gain ?? 0.5)), at: .zero)
            let mix = AVMutableAudioMix()
            mix.inputParameters = [parameters]
            audioMix = mix
        }
        func render(_ source: AVAsset, to destination: URL, layout: AVVideoComposition?, mix: AVAudioMix?) async throws {
            guard let exporter = AVAssetExportSession(asset: source, presetName: AVAssetExportPresetHighestQuality),
                  exporter.supportedFileTypes.contains(.mp4) else { throw NSError(domain: "PhotosVideo", code: 2) }
            exporter.audioMix = mix
            exporter.videoComposition = layout
            exporter.outputURL = destination
            exporter.outputFileType = .mp4
            exporter.shouldOptimizeForNetworkUse = true
            exporter.audioTimePitchAlgorithm = .timeDomain
            await withCheckedContinuation { (continuation: CheckedContinuation<Void, Never>) in
                exporter.exportAsynchronously { continuation.resume() }
            }
            guard exporter.status == .completed else { throw exporter.error ?? NSError(domain: "PhotosVideo", code: 3) }
        }
        var output = folder.appendingPathComponent("trimmed.mp4")
        if mixed {
            let layout = AVMutableVideoComposition()
            layout.renderSize = canvas
            layout.frameDuration = CMTime(value: 1, timescale: 30)
            layout.instructions = instructions
            try await render(exportAsset, to: output, layout: layout, mix: audioMix)
            // Core Image needs a flat input after per-clip orientation and scaling.
            let flattened = AVURLAsset(url: output)
            if let filters = try effects?.composition(for: flattened) {
                output = folder.appendingPathComponent("filtered.mp4")
                try await render(flattened, to: output, layout: filters, mix: nil)
            }
        } else {
            try await render(exportAsset, to: output, layout: try effects?.composition(for: exportAsset), mix: audioMix)
        }
        var result = try inspectVideo(output)
        result["mime"] = "video/mp4"
        result["handle"] = try imported(output, mime: "video/mp4", epoch: epoch)
        return result
    }

    static func decode(_ handle: String, maxEdge: Int? = nil) throws -> [String: Any] {
        let epoch = mediaEpoch()
        let folder = try directory(); defer { try? FileManager.default.removeItem(at: folder) }
        let file = try exported(handle, into: folder), source = try source(file), props = properties(source)
        let width = (props[kCGImagePropertyPixelWidth] as? NSNumber)?.doubleValue ?? 1, height = (props[kCGImagePropertyPixelHeight] as? NSNumber)?.doubleValue ?? 1
        let edge = max(1, Int(max(width, height) * min(1, sqrt(24_000_000 / max(1, width * height)))))
        let image = try thumbnail(source, edge: min(edge, min(max(1, maxEdge ?? 16384), 16384)))
        let output = folder.appendingPathComponent("editor.png")
        // PNG preserves transparency; the shared editor chooses its output format at save time.
        try write(image, to: output, properties: [kCGImagePropertyOrientation: 1], png: true)
        let gps = props[kCGImagePropertyGPSDictionary] as? [CFString: Any] ?? [:], tiff = props[kCGImagePropertyTIFFDictionary] as? [CFString: Any] ?? [:]
        let latitude = (gps[kCGImagePropertyGPSLatitude] as? NSNumber).map { $0.doubleValue * ((gps[kCGImagePropertyGPSLatitudeRef] as? String) == "S" ? -1 : 1) }
        let longitude = (gps[kCGImagePropertyGPSLongitude] as? NSNumber).map { $0.doubleValue * ((gps[kCGImagePropertyGPSLongitudeRef] as? String) == "W" ? -1 : 1) }
        return ["handle": try imported(output, mime: "image/png", epoch: epoch), "width": image.width, "height": image.height, "latitude": latitude as Any? ?? NSNull(), "longitude": longitude as Any? ?? NSNull(), "camera": tiff[kCGImagePropertyTIFFModel] as? String ?? ""]
    }
    static func jpegThumbnail(_ source: CGImageSource, edge: Int, budget: Int) throws -> Data {
        var edge = edge
        while edge >= 32 {
            let image = try thumbnail(source, edge: edge)
            for quality in [0.85, 0.7, 0.5, 0.3] {
                let data = NSMutableData()
                guard let destination = CGImageDestinationCreateWithData(data, UTType.jpeg.identifier as CFString, 1, nil) else { throw NSError(domain: "PhotosImage", code: 8) }
                CGImageDestinationAddImage(destination, image, [kCGImageDestinationLossyCompressionQuality: quality, kCGImagePropertyOrientation: 1] as CFDictionary)
                if CGImageDestinationFinalize(destination), data.length <= budget { return data as Data }
            }
            edge = Int(Double(edge) * 0.75)
        }
        throw NSError(domain: "PhotosImage", code: 9)
    }
    static func encode(_ handle: String, original: String?, strip: Bool, captureTime: Double?, latitude: Double?, longitude: Double?, png: Bool) throws -> [String: Any] {
        let epoch = mediaEpoch()
        let folder = try directory(); defer { try? FileManager.default.removeItem(at: folder) }
        let canvas = try exported(handle, into: folder, name: "canvas"), source = try source(canvas)
        let input = properties(source), width = (input[kCGImagePropertyPixelWidth] as? NSNumber)?.intValue ?? 0, height = (input[kCGImagePropertyPixelHeight] as? NSNumber)?.intValue ?? 0
        guard width > 0, height > 0, Double(width)*Double(height) <= 32_000_000, let image = CGImageSourceCreateImageAtIndex(source, 0, nil) else { throw NSError(domain: "PhotosImage", code: 10) }
        var props: [CFString: Any] = [:]
        if !strip, let original { props = properties(try self.source(exported(original, into: folder, name: "original"))) }
        props[kCGImagePropertyOrientation] = 1; props[kCGImagePropertyPixelWidth] = width; props[kCGImagePropertyPixelHeight] = height; props[kCGImageDestinationLossyCompressionQuality] = 0.98
        if !strip, let captureTime, captureTime.isFinite {
            let format = DateFormatter(); format.locale = Locale(identifier: "en_US_POSIX"); format.timeZone = TimeZone(secondsFromGMT: 0); format.dateFormat = "yyyy:MM:dd HH:mm:ss"
            var exif = props[kCGImagePropertyExifDictionary] as? [CFString: Any] ?? [:]
            exif[kCGImagePropertyExifDateTimeOriginal] = format.string(from: Date(timeIntervalSince1970: captureTime / 1000)); exif[kCGImagePropertyExifDateTimeDigitized] = exif[kCGImagePropertyExifDateTimeOriginal]; exif[kCGImagePropertyExifPixelXDimension] = width; exif[kCGImagePropertyExifPixelYDimension] = height
            props[kCGImagePropertyExifDictionary] = exif
        }
        if !strip, let latitude, let longitude, latitude.isFinite, longitude.isFinite, abs(latitude) <= 90, abs(longitude) <= 180 { props[kCGImagePropertyGPSDictionary] = [kCGImagePropertyGPSLatitude: abs(latitude), kCGImagePropertyGPSLatitudeRef: latitude < 0 ? "S" : "N", kCGImagePropertyGPSLongitude: abs(longitude), kCGImagePropertyGPSLongitudeRef: longitude < 0 ? "W" : "E"] }
        let output = folder.appendingPathComponent(png ? "edited.png" : "edited.jpg")
        try write(image, to: output, properties: props, png: png)
        let ready = try self.source(output)
        return ["handle": try imported(output, mime: png ? "image/png" : "image/jpeg", epoch: epoch), "width": width, "height": height, "small": try jpegThumbnail(ready, edge: 512, budget: 65536).base64EncodedString(), "preview": try jpegThumbnail(ready, edge: 1920, budget: 1048576).base64EncodedString()]
    }
}
