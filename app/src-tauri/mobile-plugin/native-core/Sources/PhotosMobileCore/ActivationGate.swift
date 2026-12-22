/// Main-thread handoff from a system authentication sheet to the active app.
/// Authentication may reply before UIKit has delivered didBecomeActive.
public final class ActivationGate {
    private var pending: [() -> Void] = []
    public init() {}
    public func run(isActive: Bool, _ operation: @escaping () -> Void) {
        if isActive { operation() } else { pending.append(operation) }
    }
    public func activate() {
        let ready = pending
        pending.removeAll()
        ready.forEach { $0() }
    }
}
