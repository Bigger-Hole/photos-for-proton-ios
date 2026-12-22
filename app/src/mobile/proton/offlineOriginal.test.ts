import { describe, expect, it, vi } from "vitest";
import { trySavedOriginal } from "./offlineOriginal";

function fixture(offline = false) {
  const controller = new AbortController();
  const saved = { uid: "photo", name: "Renamed.jpg", revision: "r1", mime: "image/jpeg", size: 5, captureTime: 0, tags: [] };
  const original = { url: "http://127.0.0.1/fixture", size: 5, mime: "image/jpeg", name: "Before.jpg", handle: "handle" };
  const opts = {
    uid: "photo", offline, signal: controller.signal,
    list: vi.fn(async () => [saved]), open: vi.fn(async () => original),
    discard: vi.fn(async () => {}), currentRevision: vi.fn(async () => "r1"),
  };
  return { controller, opts, original };
}

describe("offline original recovery", () => {
  it("opens the matching saved copy and preserves its current name", async () => {
    const { opts, original } = fixture();
    expect(await trySavedOriginal(opts)).toEqual({ ...original, name: "Renamed.jpg" });
    expect(opts.currentRevision).toHaveBeenCalledWith("photo");
  });
  it("opens a saved original while offline without an SDK request", async () => {
    const { opts } = fixture(true);
    expect((await trySavedOriginal(opts))?.handle).toBe("handle");
    expect(opts.currentRevision).not.toHaveBeenCalled();
  });
  it("permits online fallback for missing, mismatched or unreadable saved media", async () => {
    const { opts } = fixture();
    opts.list.mockRejectedValueOnce("Could not read offline files");
    await expect(trySavedOriginal(opts)).resolves.toBeNull();
    opts.list.mockResolvedValueOnce([]);
    await expect(trySavedOriginal(opts)).resolves.toBeNull();
    opts.currentRevision.mockResolvedValueOnce("r2");
    await expect(trySavedOriginal(opts)).resolves.toBeNull();
    opts.open.mockRejectedValueOnce(new Error("Could not open offline original"));
    await expect(trySavedOriginal(opts)).resolves.toBeNull();
  });
  it("propagates media and session authorization errors and SDK failures", async () => {
    const { opts } = fixture();
    opts.list.mockRejectedValueOnce("Media locked");
    await expect(trySavedOriginal(opts)).rejects.toBe("Media locked");
    opts.open.mockRejectedValueOnce("Unlock account data before using offline files");
    await expect(trySavedOriginal(opts)).rejects.toBe("Unlock account data before using offline files");
    opts.currentRevision.mockRejectedValueOnce(new Error("SDK forbidden"));
    await expect(trySavedOriginal(opts)).rejects.toThrow("SDK forbidden");
  });
  it("fails offline without a usable copy and without querying the SDK", async () => {
    const { opts } = fixture(true);
    opts.list.mockResolvedValueOnce([]);
    await expect(trySavedOriginal(opts)).rejects.toThrow("offline");
    opts.open.mockRejectedValueOnce("Original is not available offline");
    await expect(trySavedOriginal(opts)).rejects.toBe("Original is not available offline");
    expect(opts.currentRevision).not.toHaveBeenCalled();
  });
  it("discards a handle allocated after cancellation and rejects the cancelled request", async () => {
    const { controller, opts, original } = fixture();
    const failure = new Error("Cancelled");
    opts.open.mockImplementationOnce(async () => { controller.abort(failure); return original; });
    await expect(trySavedOriginal(opts)).rejects.toBe(failure);
    expect(opts.discard).toHaveBeenCalledExactlyOnceWith("handle");
  });
  it("does not mask a cancellation as a retryable cache miss", async () => {
    const { controller, opts } = fixture();
    const failure = new Error("Closed");
    opts.list.mockImplementationOnce(async () => { controller.abort(failure); throw "Could not read offline files"; });
    await expect(trySavedOriginal(opts)).rejects.toBe(failure);
    expect(opts.open).not.toHaveBeenCalled();
  });
});
