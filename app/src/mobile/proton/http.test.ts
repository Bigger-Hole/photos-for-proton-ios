import { afterEach, describe, expect, it, vi } from "vitest";
import { MobileSessionController } from "../auth/session";
import type { SavedMobileSession } from "../contracts";
import { createSdkHttpClient } from "./http";

const record: SavedMobileSession = {
  version: 1,
  uid: "user",
  accessToken: "access",
  refreshToken: "refresh",
  keyPassword: "key",
};
async function sessions(
  refresh = async () => ({
    ...record,
    accessToken: "new-access",
    refreshToken: "new-refresh",
  }),
) {
  const session = new MobileSessionController(
    { read: async () => null, write: async () => {}, clear: async () => {} },
    refresh,
  );
  await session.signIn(record);
  return session;
}
const request = (url = "https://drive-api.proton.me/drive/v2/shares") => ({
  url,
  method: "GET",
  headers: new Headers(),
  timeoutMs: 1000,
});
afterEach(() => vi.useRealTimers());

describe("mobile SDK HTTP boundary", () => {
  it("attaches credentials only to the exact API origin, stripping inherited ones elsewhere", async () => {
    const sent: {
      url: string;
      auth: string | null;
      uid: string | null;
      storage: string | null;
      redirect: RequestRedirect | undefined;
    }[] = [];
    const client = createSdkHttpClient(
      {
        fetch: async (url, init) => {
          const h = new Headers(init.headers);
          sent.push({
            url,
            auth: h.get("Authorization"),
            uid: h.get("x-pm-uid"),
            storage: h.get("pm-storage-token"),
            redirect: init.redirect,
          });
          return new Response("{}");
        },
      },
      await sessions(),
    );
    const urls = [
      "https://drive-api.proton.me/drive/v2/shares",
      "https://drive-api.proton.me.attacker.test/x",
      "https://storage.proton.me/file",
      "https://drive-api.proton.me:444/x",
    ];
    for (const url of urls) {
      const r = request(url);
      r.headers.set("Authorization", "stale-secret");
      r.headers.set("x-pm-uid", "stale-user");
      r.headers.set("pm-storage-token", "cdn-only");
      await (await client.fetchJson(r)).text();
    }
    expect(sent.map((s) => [s.auth, s.uid])).toEqual([
      ["Bearer access", "user"],
      [null, null],
      [null, null],
      [null, null],
    ]);
    expect(
      sent.every((s) => s.redirect === "error" && s.storage === "cdn-only"),
    ).toBe(true);
  });
  it.each([
    "http://drive-api.proton.me/x",
    "https://user:pass@drive-api.proton.me/x",
    "file:///private/data",
  ])("rejects unsafe URL %s without sending", async (url) => {
    let sent = false;
    const client = createSdkHttpClient(
      {
        fetch: async () => {
          sent = true;
          return new Response("{}");
        },
      },
      await sessions(),
    );
    await expect(client.fetchJson(request(url))).rejects.toThrow();
    expect(sent).toBe(false);
  });
  it("retries an API 401 once with persisted rotated credentials", async () => {
    const auth: (string | null)[] = [];
    const client = createSdkHttpClient(
      {
        fetch: async (_url, init) => {
          auth.push(new Headers(init.headers).get("Authorization"));
          return new Response("{}", { status: auth.length === 1 ? 401 : 200 });
        },
      },
      await sessions(),
    );
    expect((await client.fetchJson(request())).status).toBe(200);
    expect(auth).toEqual(["Bearer access", "Bearer new-access"]);
  });
  it("does not rotate account tokens for a storage-server 401", async () => {
    let rotations = 0;
    const session = await sessions(async () => {
      rotations++;
      return record;
    });
    const client = createSdkHttpClient(
      { fetch: async () => new Response(null, { status: 401 }) },
      session,
    );
    expect(
      (await client.fetchBlob(request("https://storage.proton.me/file")))
        .status,
    ).toBe(401);
    expect(rotations).toBe(0);
  });
  it("forwards the caller's cancellation and rejects already cancelled requests without sending", async () => {
    const controller = new AbortController();
    controller.abort();
    let sent = false;
    const client = createSdkHttpClient(
      {
        fetch: async () => {
          sent = true;
          return new Response("{}");
        },
      },
      await sessions(),
    );
    await expect(
      client.fetchJson({ ...request(), signal: controller.signal }),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(sent).toBe(false);
  });
  it("keeps the timeout live through a stalled response body", async () => {
    vi.useFakeTimers();
    const client = createSdkHttpClient(
      {
        fetch: async (_url, init) =>
          new Response(
            new ReadableStream({
              start(out) {
                init.signal!.addEventListener(
                  "abort",
                  () => out.error(init.signal!.reason),
                  { once: true },
                );
              },
            }),
          ),
      },
      await sessions(),
    );
    const response = await client.fetchBlob(request());
    const reading = response.text();
    const rejected = expect(reading).rejects.toMatchObject({
      name: "TimeoutError",
    });
    await vi.advanceTimersByTimeAsync(1000);
    await rejected;
  });
  it("reports server time from the metadata response", async () => {
    const dates: string[] = [];
    const client = createSdkHttpClient(
      {
        fetch: async () =>
          new Response("{}", {
            headers: { "x-pm-date": "Thu, 17 Dec 2026 13:00:00 GMT" },
          }),
      },
      await sessions(),
      (date) => dates.push(date.toISOString()),
    );
    await (await client.fetchJson(request())).text();
    expect(dates).toEqual(["2026-12-17T13:00:00.000Z"]);
  });
  it("rejects a late response after the same account has locked and reopened", async () => {
    let finish!: (response: Response) => void;
    const response = new Promise<Response>((resolve) => {
      finish = resolve;
    });
    const session = await sessions();
    const client = createSdkHttpClient({ fetch: () => response }, session);
    const call = client.fetchJson(request());
    const rejected = expect(call).rejects.toMatchObject({ name: "AbortError" });
    await session.lock();
    await session.signIn(record);
    finish(new Response("private old response"));
    await rejected;
  });
});
