import Foundation

public enum MobileCoreError: Error {
    case unsafeRequest, malformedCertificate, cancelled, missingRequest, invalidResponse, bodyTooLarge, tooManyRequests, invalidSession, keychain(Int32)
}

public enum RequestPolicy {
    public static func validate(url: URL, headers: [String: String]) throws {
        guard url.scheme?.lowercased() == "https", url.host != nil, url.user == nil, url.password == nil else { throw MobileCoreError.unsafeRequest }
        let hasCredentials = headers.contains { key, _ in ["authorization", "x-pm-uid"].contains(key.lowercased()) }
        if hasCredentials {
            guard url.host?.lowercased() == "drive-api.proton.me", url.port == nil || url.port == 443 else { throw MobileCoreError.unsafeRequest }
        }
    }
}
