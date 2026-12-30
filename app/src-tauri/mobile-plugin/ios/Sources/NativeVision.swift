import Foundation
import PhotosMobileCore
import Vision
import ImageIO
import CoreGraphics

enum NativeVision {
    // Only the encrypted account store survives locking.
    final class PreviewIndex {
        private var scan: String?

        func load(_ records: ProtectedRecordsStore, group: String) throws -> String {
            clear()
            guard UUID(uuidString: group) != nil else { throw MobileCoreError.invalidSession }
            let rows = try records.loadVisualIndex()
            scan = group
            return rows
        }

        func save(_ records: ProtectedRecordsStore, group: String, rows: String) throws {
            guard scan == group else { throw MobileCoreError.invalidSession }
            try records.write(name: "vision-index", value: rows)
        }

        func clear() {
            scan = nil
        }

        func analyse(_ encoded: String, group: String) throws -> [String: Any] {
            guard encoded.utf8.count <= 2_000_000, UUID(uuidString: group) != nil,
                  let data = Data(base64Encoded: encoded),
                  let source = CGImageSourceCreateWithData(data as CFData, nil) else {
                throw NSError(domain: "PhotosVision", code: 2)
            }
            if scan != group {
                clear()
                scan = group
            }
            let image = try NativeImages.thumbnail(source, edge: 640)
            let classifier = VNClassifyImageRequest()
            try VNImageRequestHandler(cgImage: image, options: [:]).perform([classifier])
            let terms = (classifier.results ?? []).filter { $0.confidence >= 0.12 }.prefix(12).map { $0.identifier }
            return ["terms": Array(terms)]
        }
    }

    static func text(_ handle: String) throws -> [String: Any] {
        let folder = try NativeImages.directory(); defer { try? FileManager.default.removeItem(at: folder) }
        let file = try NativeImages.exported(handle, into: folder), source = try NativeImages.source(file)
        let image = try NativeImages.thumbnail(source, edge: 4096)
        let request = VNRecognizeTextRequest(); request.recognitionLevel = .accurate; request.usesLanguageCorrection = true
        if #available(iOS 16.0, *) { request.automaticallyDetectsLanguage = true }
        try VNImageRequestHandler(cgImage: image, options: [:]).perform([request])
        let lines: [[String: Any]] = (request.results ?? []).compactMap { observation in
            guard let candidate = observation.topCandidates(1).first else { return nil }
            let box = observation.boundingBox
            // Vision maps ranges in the recognised string back to the oriented image.
            let text = candidate.string
            let words: [[String: Any]] = text.split(whereSeparator: { $0.isWhitespace }).compactMap { word in
                let range = word.startIndex..<word.endIndex
                guard let bounds = try? candidate.boundingBox(for: range)?.boundingBox,
                      !bounds.isEmpty else { return nil }
                let offsets = NSRange(range, in: text)
                return ["start": offsets.location, "end": NSMaxRange(offsets),
                        "box": [bounds.minX, 1-bounds.maxY, bounds.width, bounds.height]]
            }
            return ["text": text, "words": words, "confidence": candidate.confidence, "box": [box.minX,1-box.maxY,box.width,box.height]]
        }
        return ["text": lines.compactMap { $0["text"] as? String }.joined(separator: "\n"), "lines": lines]
    }
}
