import { describe, expect, it } from "vitest";
import { createDesktopTransport, createMobileTransport } from "./serviceTransport";

describe("shared service transport", () => {
  it("preserves the desktop Rust RPC envelope and call ID", async () => {
    const transport = createDesktopTransport(async (command, args) => {
      if (command !== "rpc" || args?.method !== "getTimeline" || args.callId !== 7) throw new Error("Wrong desktop protocol");
      return { ok: true, result: [{ uid: "photo" }] };
    });
    expect(await transport.call("getTimeline", {}, 7)).toEqual({ ok: true, result: [{ uid: "photo" }] });
  });
  it("dispatches mobile calls directly and supplies their cancellation signal", async () => {
    const abort = new AbortController();
    const transport = createMobileTransport(async (method, params, signal) => {
      if (signal !== abort.signal) throw new Error("Lost cancellation"); return { method, uid: params.uid };
    });
    expect(await transport.call("getOriginal", { uid: "photo" }, 7, abort.signal)).toEqual({ ok: true, result: { method: "getOriginal", uid: "photo" } });
    expect(transport.retryConnectionErrors).toBe(false);
  });
  it("does not expose arbitrary SDK errors or secrets in mobile error envelopes", async () => {
    const transport = createMobileTransport(async () => { throw new Error("accessToken=private"); });
    const result = await transport.call("getTimeline", {}, null);
    expect(result).toEqual({ ok: false, error: "Mobile request failed" }); expect(JSON.stringify(result)).not.toContain("private");
  });
});
