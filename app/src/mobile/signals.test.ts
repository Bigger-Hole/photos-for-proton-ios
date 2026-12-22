import { describe, expect, it } from "vitest";
import { linkedSignals } from "./signals";
describe("mobile request cancellation", () => {
  it("cancels an operation when either its viewer or its session closes", () => {
    for (const trigger of [0, 1]) {
      const controllers = [new AbortController(), new AbortController()];
      const linked = linkedSignals(...controllers.map((c) => c.signal));
      controllers[trigger].abort(new DOMException("Closed", "AbortError"));
      expect(linked.signal.aborted).toBe(true);
      expect(linked.signal.reason.name).toBe("AbortError");
      linked.dispose();
    }
  });
  it("disconnects completed work from later session events", () => {
    const session = new AbortController();
    const linked = linkedSignals(session.signal);
    linked.dispose();
    session.abort();
    expect(linked.signal.aborted).toBe(false);
  });
});
