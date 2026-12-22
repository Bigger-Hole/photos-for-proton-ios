import { describe, it, expect } from "vitest";
import { drivePage } from "./driveImport";

// Helper to create an async generator from an array
async function* arrayToAsyncGenerator<T>(arr: T[]) {
  for (const item of arr) {
    yield item;
  }
}

describe("drivePage", () => {
  it("returns folders and supported media, excludes text files", async () => {
    const nodes = [
      { uid: "1", type: "folder", mediaType: undefined, name: { ok: true, value: "folder1" } },
      { uid: "2", type: "file", mediaType: "image/jpeg", name: { ok: true, value: "image1" } },
      { uid: "4", type: "file", mediaType: "video/mp4", name: { ok: true, value: "video" } },
      { uid: "3", type: "file", mediaType: "text/plain", name: { ok: true, value: "text1" } },
    ];
    const iterator = arrayToAsyncGenerator(nodes);
    const result = await drivePage(iterator, new AbortController().signal);
    expect(result.items).toHaveLength(3);
    expect(result.items.map(i => i.uid)).toEqual(["1", "2", "4"]);
  });

  it("paginates 60 then 1 with done true", async () => {
    const nodes = Array.from({ length: 61 }, (_, i) => ({ uid: String(i), type: "file", mediaType: "image/jpeg", name: { ok: true, value: `file${i}` } }));
    const iterator = arrayToAsyncGenerator(nodes);
    const first = await drivePage(iterator, new AbortController().signal);
    expect(first.items).toHaveLength(60);
    expect(first.done).toBe(false);
    const second = await drivePage(iterator, new AbortController().signal);
    expect(second.items).toHaveLength(1);
    expect(second.done).toBe(true);
  });

  it("rejects when signal is aborted", async () => {
    const nodes = [
      { uid: "1", type: "file", mediaType: "image/jpeg", name: { ok: true, value: "image1" } },
    ];
    const iterator = arrayToAsyncGenerator(nodes);
    const controller = new AbortController();
    controller.abort();
    await expect(drivePage(iterator, controller.signal)).rejects.toThrow();
  });
});