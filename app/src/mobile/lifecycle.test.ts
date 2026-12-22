import { describe, expect, it } from "vitest";
import { MobileGeneration } from "./lifecycle";

describe("mobile UI session boundary", () => {
  it("does not publish an old photo result after lock and reopening the same account", () => {
    const boundary = new MobileGeneration();
    const old = boundary.begin();
    boundary.invalidate();
    const fresh = boundary.begin();
    expect(old.active()).toBe(false);
    expect(old.signal.aborted).toBe(true);
    expect(fresh.active()).toBe(true);
  });
  it("only allows the latest attempt to finish initialising the UI", () => {
    const boundary = new MobileGeneration();
    const old = boundary.begin();
    const next = boundary.begin();
    expect(old.active()).toBe(false);
    expect(next.active()).toBe(true);
  });
});
