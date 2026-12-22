/// Serial-queue capability binding: stable account identity for filenames,
/// current authenticated session identity for rejecting late operations.
public final class AccountRecordBinding {
    private let session: () -> String?
    private var accountId: String?
    private var sessionUid: String?
    public init(session: @escaping () -> String?) { self.session = session }
    public func bind(accountId: String, sessionUid: String) throws {
        guard !accountId.isEmpty, accountId.utf8.count <= 1024, !sessionUid.isEmpty, session() == sessionUid else { throw MobileCoreError.invalidSession }
        if self.sessionUid == sessionUid, let held = self.accountId, held != accountId { throw MobileCoreError.invalidSession }
        self.accountId = accountId; self.sessionUid = sessionUid
    }
    public func account() throws -> String {
        guard let accountId, let sessionUid, session() == sessionUid else { throw MobileCoreError.invalidSession }
        return accountId
    }
    public func require(accountId: String, sessionUid: String) throws {
        guard try account() == accountId, self.sessionUid == sessionUid else { throw MobileCoreError.invalidSession }
    }
    public func clear() { accountId = nil; sessionUid = nil }
}
