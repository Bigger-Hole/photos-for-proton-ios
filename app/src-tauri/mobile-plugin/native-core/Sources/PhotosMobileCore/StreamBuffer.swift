import Foundation

/// Bounded producer/consumer queue. A slow JavaScript reader backpressures URLSession.
public final class StreamBuffer: @unchecked Sendable {
    public static let capacity = 262144
    private let condition = NSCondition()
    private var bytes = Data()
    private var ended = false
    private var failure: Error?
    private var resumeProducer: (() -> Void)?

    public init() {}
    public func append(_ data: Data) throws {
        var offset = 0
        condition.lock(); defer { condition.unlock() }
        while offset < data.count {
            while bytes.count >= Self.capacity && !ended { condition.wait() }
            if ended { throw failure ?? MobileCoreError.cancelled }
            let count = min(Self.capacity - bytes.count, data.count - offset)
            let start = data.index(data.startIndex, offsetBy: offset)
            bytes.append(data[start..<data.index(start, offsetBy: count)])
            offset += count
            condition.broadcast()
        }
    }
    // URLSession delivers headers and data on a shared queue. Suspend just
    // this task when the reader falls behind, leaving the queue free.
    func offer(_ data: Data, pause: () -> Void, resume: @escaping () -> Void) throws {
        condition.lock(); defer { condition.unlock() }
        if ended { throw failure ?? MobileCoreError.cancelled }
        guard data.count <= 8 * Self.capacity - bytes.count else {
            throw MobileCoreError.bodyTooLarge
        }
        bytes.append(data)
        if bytes.count >= Self.capacity && resumeProducer == nil {
            pause()
            resumeProducer = resume
        }
        condition.broadcast()
    }

    public func read() throws -> Data? {
        condition.lock(); defer { condition.unlock() }
        while bytes.isEmpty && !ended { condition.wait() }
        if let failure { throw failure }
        if bytes.isEmpty { return nil }
        let count = min(bytes.count, Self.capacity)
        let data = Data(bytes.prefix(count))
        if count == bytes.count { bytes = Data() }
        else { bytes.removeFirst(count) }
        if bytes.count < Self.capacity {
            let resume = resumeProducer
            resumeProducer = nil
            resume?()
        }
        condition.broadcast()
        return data
    }
    public func finish(error: Error? = nil) {
        condition.lock(); defer { condition.unlock() }
        ended = true; failure = error
        resumeProducer = nil
        if error != nil { bytes = Data() }
        condition.broadcast()
    }
    public func cancel() { finish(error: MobileCoreError.cancelled) }
}
