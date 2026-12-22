import Foundation
import Security
import CryptoKit

public enum PinPolicy {
    // Same leaf SPKI set as sidecar/proton/tlsPins.ts. Never replace trust validation.
    public static let protonPins: Set<String> = [
        "drtmcR2kFkM8qJClsuWgUzxgBkePfRCkRpqUesyDmeE=",
        "YRGlaY0jyJ4Jw2/4M8FIftwbDIQfh8Sdro96CeEel54=",
        "AfMENBVvOS8MnISprtvyPsjKlPooqh8nMB/pvCrpJpw=",
        "CT56BhOTmj5ZIPgb/xD5mH8rY3BLo/MlhP7oPyJUEDo=",
        "35Dx28/uzN3LeltkCBQ8RHK0tlNSa2kCpCRGNp34Gxc=",
        "qYIukVc63DEITct8sFT7ebIq5qsWmuscaIKeJx+5J5A="
    ]
    public static func isPinnedHost(_ host: String) -> Bool {
        let host = host.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: "."))
        return host == "proton.me" || host.hasSuffix(".proton.me")
    }
    public static func evaluate(_ trust: SecTrust, host: String, pins: Set<String> = protonPins) -> Bool {
        guard SecTrustSetPolicies(trust, SecPolicyCreateSSL(true, host as CFString)) == errSecSuccess,
              SecTrustEvaluateWithError(trust, nil) else { return false }
        if !isPinnedHost(host) { return true }
        guard let chain = SecTrustCopyCertificateChain(trust) as? [SecCertificate], let leaf = chain.first,
              let pin = try? spkiPin(certificate: SecCertificateCopyData(leaf) as Data) else { return false }
        return pins.contains(pin)
    }

    // Extract the complete DER SubjectPublicKeyInfo, including algorithm parameters.
    // Raw SecKey exports do not have the same encoding (especially for EC keys).
    public static func spkiPin(certificate: Data) throws -> String {
        struct Field { let tag: UInt8; let start: Int; let body: Int; let end: Int }
        func field(_ start: Int, limit: Int) throws -> Field {
            guard start >= 0, start + 2 <= limit, limit <= certificate.count else { throw MobileCoreError.malformedCertificate }
            var cursor = start + 1
            let first = Int(certificate[cursor]); cursor += 1
            var length = first
            if first >= 128 {
                let count = first & 0x7f
                guard count > 0, count <= 4, cursor + count <= limit, certificate[cursor] != 0 else { throw MobileCoreError.malformedCertificate }
                length = 0
                for _ in 0..<count { length = (length << 8) | Int(certificate[cursor]); cursor += 1 }
                guard length >= 128 else { throw MobileCoreError.malformedCertificate }
            }
            guard length <= limit - cursor else { throw MobileCoreError.malformedCertificate }
            return Field(tag: certificate[start], start: start, body: cursor, end: cursor + length)
        }
        let root = try field(0, limit: certificate.count)
        guard root.tag == 0x30, root.end == certificate.count else { throw MobileCoreError.malformedCertificate }
        let tbs = try field(root.body, limit: root.end)
        guard tbs.tag == 0x30 else { throw MobileCoreError.malformedCertificate }
        var cursor = tbs.body
        let version = try field(cursor, limit: tbs.end)
        if version.tag == 0xa0 { cursor = version.end }
        for expected: UInt8 in [0x02, 0x30, 0x30, 0x30, 0x30] {
            let item = try field(cursor, limit: tbs.end)
            guard item.tag == expected else { throw MobileCoreError.malformedCertificate }
            cursor = item.end
        }
        let spki = try field(cursor, limit: tbs.end)
        guard spki.tag == 0x30 else { throw MobileCoreError.malformedCertificate }
        let algorithm = try field(spki.body, limit: spki.end)
        let key = try field(algorithm.end, limit: spki.end)
        guard algorithm.tag == 0x30, key.tag == 0x03, key.end == spki.end, key.body < key.end else { throw MobileCoreError.malformedCertificate }
        return Data(SHA256.hash(data: certificate[spki.start..<spki.end])).base64EncodedString()
    }
}
