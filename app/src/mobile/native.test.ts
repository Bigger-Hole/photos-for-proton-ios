import { describe, expect, it } from "vitest";
import { createNativeMobileAdapters } from "./native";

describe("iOS bridge streaming", () => {
  it("reconstructs a Response from bounded native chunks", async () => {
    let reads = 0;
    const native = createNativeMobileAdapters({
      request: async (payload) => {
        if (payload.action === "http_start")
          return { status: 200, headers: { "x-fixture": "present" } };
        if (payload.action === "http_read")
          return ++reads === 1
            ? { data: btoa("hello"), done: false }
            : { data: "", done: true };
        return {};
      },
    });
    const response = await native.http.fetch(
      "https://storage.proton.me/file",
      {},
    );
    expect(response.headers.get("x-fixture")).toBe("present");
    expect(await response.text()).toBe("hello");
  });
  it("cancels a native start even if its headers have not arrived", async () => {
    const abort = new AbortController();
    let cancelled = "";
    const native = createNativeMobileAdapters({
      request: async (payload) => {
        if (payload.action === "http_start") return new Promise(() => {});
        if (payload.action === "http_cancel") cancelled = String(payload.id);
        return {};
      },
    });
    const result = native.http.fetch("https://storage.proton.me/file", {
      signal: abort.signal,
    });
    const rejected = expect(result).rejects.toMatchObject({
      name: "AbortError",
    });
    abort.abort();
    await rejected;
    expect(cancelled).toMatch(/^[0-9a-f-]{36}$/);
  });
  it("rejects a native chunk exceeding 256 KiB instead of buffering it", async () => {
    const native = createNativeMobileAdapters({
      request: async (payload) =>
        payload.action === "http_start"
          ? { status: 200, headers: {} }
          : { data: "A".repeat(400000), done: false },
    });
    const response = await native.http.fetch(
      "https://storage.proton.me/file",
      {},
    );
    await expect(response.arrayBuffer()).rejects.toThrow(/chunk/i);
  });
  it("rejects unsupported stored-session versions without starting a fresh session", async () => {
    const native = createNativeMobileAdapters({
      request: async () => ({ value: '{"version":2}' }),
    });
    await expect(native.store.read()).rejects.toThrow();
  });
  it("does not construct a body for a 204 response", async () => {
    const native = createNativeMobileAdapters({
      request: async () => ({ status: 204, headers: {} }),
    });
    const response = await native.http.fetch(
      "https://drive-api.proton.me/auth/v4",
      { method: "DELETE" },
    );
    expect(response.status).toBe(204);
    expect(await response.text()).toBe("");
  });
});
it("streams an SDK binary body to native in bounded chunks and keeps generated multipart headers", async () => {
  const calls: Record<string, unknown>[] = [];
  const native = createNativeMobileAdapters({
    request: async (payload) => {
      calls.push(payload);
      if (payload.action === "http_start") return { status: 204, headers: {} };
      return {};
    },
  });
  const form = new FormData();
  form.append("block", new Blob([new Uint8Array(700000).fill(9)]), "block.bin");
  await native.http.fetch("https://storage.proton.me/fixture", {
    method: "POST",
    body: form,
  });
  const chunks = calls.filter((c) => c.action === "http_body_write");
  expect(chunks.length).toBeGreaterThan(2);
  expect(chunks.every((c) => atob(c.data as string).length <= 262144)).toBe(
    true,
  );
  const start = calls.find((c) => c.action === "http_start")!;
  expect(start.bodyId).toBe(start.id);
  expect((start.headers as Record<string, string>)["content-type"]).toMatch(
    /^multipart\/form-data; boundary=/,
  );
});
