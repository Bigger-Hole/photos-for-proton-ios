import { createCipheriv, randomBytes } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MobileBrowserSignIn,
  openForkPayload,
  signInUrl,
  type ForkApi,
} from "./browserSignIn";

function seal(key: Uint8Array, body: unknown, aad = "fork") {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(Buffer.from(aad));
  return Buffer.concat([
    nonce,
    cipher.update(JSON.stringify(body)),
    cipher.final(),
    cipher.getAuthTag(),
  ]).toString("base64");
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function keyOf(url: string) {
  const payload = new URLSearchParams(new URL(url).hash.slice(1)).get(
    "payload",
  )!;
  return Buffer.from(payload.split(":")[2], "base64");
}
const answer = (url: string) => ({
  payload: seal(keyOf(url), { keyPassword: "key-password" }),
  uid: "user",
  accessToken: "access",
  refreshToken: "refresh",
});
const timing = { first: 10, every: 100, giveUp: 20_000 };
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("browser-compatible fork encryption", () => {
  it("puts the secret only in Proton's URL fragment and uses independent random keys", () => {
    const a = signInUrl("code");
    const b = signInUrl("code");
    const parsed = new URL(a.url);
    expect(parsed.origin + parsed.pathname).toBe(
      "https://account.proton.me/desktop/login",
    );
    expect(parsed.search).toBe("?app=drive&pv=3");
    expect(new URLSearchParams(parsed.hash.slice(1)).get("payload")).toBe(
      `0:code:${Buffer.from(a.key).toString("base64")}:external-drive`,
    );
    expect(a.url.split("#")[0]).not.toContain(
      Buffer.from(a.key).toString("base64"),
    );
    expect(a.key).not.toEqual(b.key);
  });
  it("decrypts a Node-produced Proton fork envelope using WebCrypto", async () => {
    const { key } = signInUrl("code");
    await expect(
      openForkPayload(key, seal(key, { keyPassword: "key-password" })),
    ).resolves.toBe("key-password");
  });
  it("rejects wrong keys, authenticated context and tampered ciphertext", async () => {
    const { key } = signInUrl("code");
    await expect(
      openForkPayload(randomBytes(32), seal(key, { keyPassword: "secret" })),
    ).rejects.toThrow();
    await expect(
      openForkPayload(key, seal(key, { keyPassword: "secret" }, "other")),
    ).rejects.toThrow();
    const bytes = Buffer.from(seal(key, { keyPassword: "secret" }), "base64");
    bytes[13] ^= 1;
    await expect(
      openForkPayload(key, bytes.toString("base64")),
    ).rejects.toThrow();
  });
  it.each(["AAAA", "not base64!", ""])(
    "rejects malformed envelope %j",
    async (payload) => {
      await expect(openForkPayload(randomBytes(32), payload)).rejects.toThrow();
    },
  );
  it.each([{}, { keyPassword: "" }, { keyPassword: 42 }])(
    "rejects a missing/invalid key password %j",
    async (body) => {
      const { key } = signInUrl("code");
      await expect(openForkPayload(key, seal(key, body))).rejects.toThrow();
    },
  );
});

describe("mobile fork lifecycle", () => {
  it("pauses polling while Safari owns the screen, then resumes on return", async () => {
    vi.useFakeTimers();
    const status = vi.fn(async () => null);
    const login = new MobileBrowserSignIn(
      {
        init: async () => ({ selector: "sel", userCode: "code" }),
        status,
        discard: async () => {},
      },
      timing,
    );
    await login.start();
    login.setActive(false);
    await vi.advanceTimersByTimeAsync(1000);
    expect(status).not.toHaveBeenCalled();
    login.setActive(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(status).toHaveBeenCalledOnce();
    login.cancel();
  });
  it("recovers a request timed out during suspension without discarding the fork", async () => {
    vi.useFakeTimers();
    let url = "";
    let polls = 0;
    const discard = vi.fn(async () => {});
    const login = new MobileBrowserSignIn(
      {
        init: async () => ({ selector: "sel", userCode: "code" }),
        status: async () => {
          if (++polls === 1)
            throw new DOMException("Request timed out", "TimeoutError");
          return answer(url);
        },
        discard,
      },
      timing,
    );
    url = await login.start();
    await vi.advanceTimersByTimeAsync(10);
    expect(login.state().state).toBe("waiting");
    await vi.advanceTimersByTimeAsync(100);
    await vi.waitFor(() => expect(login.state().state).toBe("done"));
    expect(discard).not.toHaveBeenCalled();
  });
  it("polls a pending fork, then returns the authenticated session internally", async () => {
    vi.useFakeTimers();
    let url = "";
    let polls = 0;
    const discard = vi.fn(async () => {});
    const login = new MobileBrowserSignIn(
      {
        init: async () => ({ selector: "sel", userCode: "code" }),
        status: async () => (++polls === 1 ? null : answer(url)),
        discard,
      },
      timing,
    );
    url = await login.start();
    await vi.advanceTimersByTimeAsync(110);
    await vi.waitFor(() => expect(login.state().state).toBe("done"));
    expect(login.state()).toEqual({
      state: "done",
      session: {
        uid: "user",
        accessToken: "access",
        refreshToken: "refresh",
        keyPassword: "key-password",
      },
    });
    expect(discard).not.toHaveBeenCalled();
  });
  it("discards a fork initialised after cancellation and rejects its start", async () => {
    const init = deferred<{ selector: string; userCode: string }>();
    const discarded: string[] = [];
    const login = new MobileBrowserSignIn(
      {
        init: () => init.promise,
        status: async () => null,
        discard: async (id) => {
          discarded.push(id);
        },
      },
      timing,
    );
    const start = login.start();
    const rejected = expect(start).rejects.toThrow(/cancel/i);
    login.cancel();
    init.resolve({ selector: "late", userCode: "code" });
    await rejected;
    expect(login.state()).toEqual({ state: "cancelled" });
    expect(discarded).toEqual(["late"]);
  });
  it("ignores a successful status response after cancellation and discards once", async () => {
    vi.useFakeTimers();
    const status = deferred<Awaited<ReturnType<ForkApi["status"]>>>();
    const discarded: string[] = [];
    const login = new MobileBrowserSignIn(
      {
        init: async () => ({ selector: "sel", userCode: "code" }),
        status: () => status.promise,
        discard: async (id) => {
          discarded.push(id);
        },
      },
      timing,
    );
    const url = await login.start();
    await vi.advanceTimersByTimeAsync(10);
    login.cancel();
    login.cancel();
    status.resolve(answer(url));
    await vi.advanceTimersByTimeAsync(1000);
    expect(login.state()).toEqual({ state: "cancelled" });
    expect(discarded).toEqual(["sel"]);
  });
  it("ignores decryption finishing after cancellation", async () => {
    vi.useFakeTimers();
    const decrypted = deferred<ArrayBuffer>();
    vi.spyOn(crypto.subtle, "decrypt").mockImplementation(
      () => decrypted.promise,
    );
    let url = "";
    const login = new MobileBrowserSignIn(
      {
        init: async () => ({ selector: "sel", userCode: "code" }),
        status: async () => answer(url),
        discard: async () => {},
      },
      timing,
    );
    url = await login.start();
    await vi.advanceTimersByTimeAsync(10);
    login.cancel();
    decrypted.resolve(
      new TextEncoder().encode('{"keyPassword":"secret"}').buffer,
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(login.state()).toEqual({ state: "cancelled" });
  });
  it("keeps a replacement attempt when an older initialisation returns", async () => {
    vi.useFakeTimers();
    const old = deferred<{ selector: string; userCode: string }>();
    let calls = 0;
    const discarded: string[] = [];
    const login = new MobileBrowserSignIn(
      {
        init: () =>
          ++calls === 1
            ? old.promise
            : Promise.resolve({ selector: "new", userCode: "new" }),
        status: async () => null,
        discard: async (id) => {
          discarded.push(id);
        },
      },
      timing,
    );
    const before = login.start();
    const rejected = expect(before).rejects.toThrow(/cancel/i);
    const url = await login.start();
    old.resolve({ selector: "old", userCode: "old" });
    await rejected;
    expect(login.state()).toEqual({ state: "waiting", url });
    expect(discarded).toEqual(["old"]);
    login.cancel();
  });
  it("nudges polling when reopened but suppresses repeated nudges within one second", async () => {
    vi.useFakeTimers();
    let polls = 0;
    const login = new MobileBrowserSignIn(
      {
        init: async () => ({ selector: "sel", userCode: "code" }),
        status: async () => {
          polls++;
          return null;
        },
        discard: async () => {},
      },
      { first: 60_000, every: 60_000, giveUp: 120_000 },
    );
    await login.start();
    login.checkNow();
    await vi.advanceTimersByTimeAsync(0);
    expect(polls).toBe(1);
    login.checkNow();
    await vi.advanceTimersByTimeAsync(999);
    expect(polls).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    login.checkNow();
    await vi.advanceTimersByTimeAsync(0);
    expect(polls).toBe(2);
    login.cancel();
  });
  it("times out a hanging status call and ignores its late response", async () => {
    vi.useFakeTimers();
    const status = deferred<Awaited<ReturnType<ForkApi["status"]>>>();
    const discarded: string[] = [];
    const login = new MobileBrowserSignIn(
      {
        init: async () => ({ selector: "sel", userCode: "code" }),
        status: () => status.promise,
        discard: async (id) => {
          discarded.push(id);
        },
      },
      { first: 10, every: 100, giveUp: 50 },
    );
    const url = await login.start();
    await vi.advanceTimersByTimeAsync(50);
    expect(login.state()).toEqual({ state: "failed", error: "timeout" });
    expect(discarded).toEqual(["sel"]);
    status.resolve(answer(url));
    await vi.advanceTimersByTimeAsync(0);
    expect(login.state().state).toBe("failed");
  });
  it("does not include server-provided secret text in a failure status", async () => {
    vi.useFakeTimers();
    const login = new MobileBrowserSignIn(
      {
        init: async () => ({ selector: "sel", userCode: "code" }),
        status: async () => {
          throw new Error("refreshToken=private");
        },
        discard: async () => {},
      },
      timing,
    );
    await login.start();
    await vi.advanceTimersByTimeAsync(10);
    expect(login.state()).toEqual({ state: "failed", error: "sign-in failed" });
  });
});
