import Foundation
import Vision
import ImageIO
import CoreGraphics

enum NativeVision {
    // These similarity features and the image labels stay in the unlocked session.
    final class PreviewIndex {
        private var scan: String?
        private var representatives: [VNFeaturePrintObservation] = []

        func clear() {
            scan = nil
            representatives.removeAll()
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
            let detector = VNDetectFaceRectanglesRequest()
            try VNImageRequestHandler(cgImage: image, options: [:]).perform([classifier, detector])
            let terms = (classifier.results ?? []).filter { $0.confidence >= 0.12 }.prefix(12).map { $0.identifier }
            let width = CGFloat(image.width), height = CGFloat(image.height)
            var people = Set<Int>()
            for face in (detector.results ?? []).prefix(12) {
                let box = face.boundingBox
                let rect = CGRect(x: box.minX * width, y: (1 - box.maxY) * height, width: box.width * width, height: box.height * height)
                guard rect.width >= 44, rect.height >= 44,
                      let crop = image.cropping(to: rect.integral.intersection(CGRect(x: 0, y: 0, width: width, height: height))) else { continue }
                let feature = VNGenerateImageFeaturePrintRequest()
                feature.revision = VNGenerateImageFeaturePrintRequestRevision1
                try VNImageRequestHandler(cgImage: crop, options: [:]).perform([feature])
                guard let result = feature.results?.first else { continue }
                var best: Int?
                var limit: Float = 6
                for (index, previous) in representatives.enumerated() where !people.contains(index + 1) {
                    var distance: Float = 0
                    try result.computeDistance(&distance, to: previous)
                    if distance < limit {
                        limit = distance
                        best = index
                    }
                }
                if let best { people.insert(best + 1) }
                else if representatives.count < 512 {
                    representatives.append(result)
                    people.insert(representatives.count)
                }
            }
            return ["terms": Array(terms), "people": people.sorted()]
        }
    }

    static func faces(_ encoded: String) throws -> [[String: Any]] {
        guard encoded.utf8.count <= 1_638_400, let data = Data(base64Encoded: encoded), data.count == 640*640*3, let provider = CGDataProvider(data: data as CFData), let image = CGImage(width: 640, height: 640, bitsPerComponent: 8, bitsPerPixel: 24, bytesPerRow: 640*3, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.none.rawValue), provider: provider, decode: nil, shouldInterpolate: false, intent: .defaultIntent) else { throw NSError(domain: "PhotosVision", code: 1) }
        let request = VNDetectFaceLandmarksRequest()
        try VNImageRequestHandler(cgImage: image, options: [:]).perform([request])
        return (request.results ?? []).map { face in
            let b = face.boundingBox
            let minX = Double(b.minX), minY = Double(b.minY), maxX = Double(b.maxX), maxY = Double(b.maxY), width = Double(b.width), height = Double(b.height)
            func eye(_ region: VNFaceLandmarkRegion2D?, fallbackX: Double) -> [Double] {
                guard let region, region.pointCount > 0 else { return [(minX+width*fallbackX)*640, (1-minY-height*0.6)*640] }
                let points = region.normalizedPoints
                let x = points.reduce(0.0) { $0+Double($1.x) } / Double(points.count), y = points.reduce(0.0) { $0+Double($1.y) } / Double(points.count)
                return [(minX+width*x)*640, (1-minY-height*y)*640]
            }
            let left = eye(face.landmarks?.leftEye, fallbackX: 0.32), right = eye(face.landmarks?.rightEye, fallbackX: 0.68)
            let ordered = [left,right].sorted { $0[0] < $1[0] }
            return ["box": [minX*640,(1-maxY)*640,maxX*640,(1-minY)*640], "eyes": ordered.flatMap { $0 }]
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
            return ["text": candidate.string, "confidence": candidate.confidence, "box": [box.minX,1-box.maxY,box.width,box.height]]
        }
        return ["text": lines.compactMap { $0["text"] as? String }.joined(separator: "\n"), "lines": lines]
    }
}
