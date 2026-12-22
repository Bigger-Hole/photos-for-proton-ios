import { afterEach, expect, it, vi } from "vitest";
import { createCipheriv, randomBytes } from "node:crypto";
import type { createNativeMobileAdapters } from "./native";
const fixture = vi.hoisted(() => ({
  invalidated: undefined as (() => void) | undefined,
  signIn: vi.fn(async () => "fixture@example.test"),
  prepareProtectedAccount: vi.fn(async () => {}),
  lock: vi.fn(async () => {}),
  restore: vi.fn(async (): Promise<string | null> => null),
  collection: vi.fn(async () => ({ photos: [], albums: [] })),
}));
vi.mock("./proton/photos", () => ({
  createMobilePhotosService: (_deps: unknown, invalidated?: () => void) => {
    fixture.invalidated = invalidated;
    return {
      signIn: fixture.signIn,
      prepareProtectedAccount: fixture.prepareProtectedAccount,
      lock: fixture.lock,
      restore: fixture.restore,
      signOut: async () => {},
      releaseThumbnails() {},
      collectionAction: fixture.collection,
    };
  },
}));
import { createMobileRuntime } from "./runtime";
function native() {
  return {
    http: {
      fetch: async (url: string) =>
        new Response(
          JSON.stringify(
            url.endsWith("/forks")
              ? { Code: 1000, Selector: "fixture", UserCode: "code" }
              : answer,
          ),
          { status: 200 },
        ),
    },
    store: {
      read: async () => null,
      write: async () => {},
      clear: async () => {},
    },
    media: {},
    setPrivate: vi.fn(async () => {}),
    openingStage: async () => {},
    openSignIn: async () => ({ presentation: "external" }),
    closeSignIn: vi.fn(async () => {}),
    protectionStatus: async () => ({
      hasSession: true,
      needsSetup: false,
      mode: "biometric",
      unlocked: true,
      biometricAvailable: true,
    }),
    configureProtection: vi.fn(async () => {}),
    hiddenStatus: async () => ({mode: "biometric", configured: true}),
    configureHidden: vi.fn(async () => {}),
    authenticateHidden: vi.fn(async () => {}),
    lockSessionKey: vi.fn(async () => {}),
  } as unknown as ReturnType<typeof createNativeMobileAdapters>;
}
let answer: Record<string, unknown>;
function forkAnswer(url: string) {
  const payload = new URLSearchParams(new URL(url).hash.slice(1)).get(
    "payload",
  )!;
  const key = Buffer.from(payload.split(":")[2], "base64");
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(Buffer.from("fork"));
  const encrypted = Buffer.concat([
    cipher.update(JSON.stringify({ keyPassword: "fixture" })),
    cipher.final(),
  ]);
  return {
    Code: 1000,
    Payload: Buffer.concat([nonce, encrypted, cipher.getAuthTag()]).toString(
      "base64",
    ),
    UID: "uid",
    AccessToken: "access",
    RefreshToken: "refresh",
  };
}
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  fixture.signIn.mockClear();
  fixture.prepareProtectedAccount.mockClear();
  fixture.lock.mockClear();
  fixture.restore.mockReset();
  fixture.collection.mockClear();
});
it("a foreground nudge cannot consume the completed sign-in before the UI polls", async () => {
  vi.useFakeTimers();
  const runtime = createMobileRuntime(native());
  let decrypted = false;
  const decrypt = crypto.subtle.decrypt.bind(crypto.subtle);
  vi.spyOn(crypto.subtle, "decrypt").mockImplementation(async (...args) => {
    const result = await decrypt(...args);
    decrypted = true;
    return result;
  });
  const { url } = (await runtime.call("startBrowserLogin")) as { url: string };
  const payload = new URLSearchParams(new URL(url).hash.slice(1)).get(
    "payload",
  )!;
  const key = Buffer.from(payload.split(":")[2], "base64");
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  cipher.setAAD(Buffer.from("fork"));
  const encrypted = Buffer.concat([
    cipher.update(JSON.stringify({ keyPassword: "fixture" })),
    cipher.final(),
  ]);
  answer = {
    Code: 1000,
    Payload: Buffer.concat([nonce, encrypted, cipher.getAuthTag()]).toString(
      "base64",
    ),
    UID: "uid",
    AccessToken: "access",
    RefreshToken: "refresh",
  };
  await vi.advanceTimersByTimeAsync(5000);
  await vi.waitFor(() => expect(decrypted).toBe(true));
  await runtime.call("browserLoginStatus", { nudge: true });
  expect(fixture.signIn).not.toHaveBeenCalled();
  await expect(runtime.call("browserLoginStatus")).resolves.toMatchObject({
    status: "ok",
    email: "fixture@example.test",
  });
});
it("an unrecoverable session failure closes native access and notifies the visible library", async () => {
  const adapters = native();
  const runtime = createMobileRuntime(adapters);
  const locked = vi.fn();
  runtime.onLocked(locked);
  fixture.invalidated!();
  await vi.waitFor(() => expect(fixture.lock).toHaveBeenCalledOnce());
  expect(locked).toHaveBeenCalledOnce();
  expect(adapters.setPrivate).toHaveBeenCalledWith(false);
  await expect(runtime.call("sessionStatus")).resolves.toMatchObject({
    status: "locked",
  });
});
it("keeps polling in the system browser sheet and closes it before opening private UI", async () => {
  vi.useFakeTimers();
  const adapters = native();
  adapters.openSignIn = async () => ({ presentation: "sheet" as const });
  const runtime = createMobileRuntime(adapters);
  let decrypted = false;
  const decrypt = crypto.subtle.decrypt.bind(crypto.subtle);
  vi.spyOn(crypto.subtle, "decrypt").mockImplementation(async (...args) => {
    const result = await decrypt(...args);
    decrypted = true;
    return result;
  });
  const { url } = (await runtime.call("startBrowserLogin")) as { url: string };
  answer = forkAnswer(url);
  await runtime.openSignIn(url);
  await vi.advanceTimersByTimeAsync(5000);
  await vi.waitFor(() => expect(decrypted).toBe(true));
  await expect(runtime.call("browserLoginStatus")).resolves.toMatchObject({
    status: "ok",
  });
  expect(adapters.closeSignIn).toHaveBeenCalledOnce();
  expect(
    vi.mocked(adapters.closeSignIn).mock.invocationCallOrder[0],
  ).toBeLessThan(vi.mocked(adapters.setPrivate).mock.invocationCallOrder[0]);
});
it("cancelling the browser invalidates the fork and dismisses its sheet", async () => {
  const adapters = native();
  const runtime = createMobileRuntime(adapters);
  await runtime.call("startBrowserLogin");
  await runtime.call("cancelBrowserLogin");
  expect(adapters.closeSignIn).toHaveBeenCalledOnce();
  await expect(runtime.call("browserLoginStatus")).resolves.toMatchObject({
    status: "cancelled",
  });
  expect(fixture.signIn).not.toHaveBeenCalled();
});
it("does not save a first sign-in until the user chooses and configures app protection", async () => {
  vi.useFakeTimers();
  const adapters = native();
  adapters.protectionStatus = async () => ({
    hasSession: false,
    needsSetup: true,
    mode: null,
    unlocked: false,
    biometricAvailable: true,
  });
  const runtime = createMobileRuntime(adapters);
  let decrypted = false;
  const decrypt = crypto.subtle.decrypt.bind(crypto.subtle);
  vi.spyOn(crypto.subtle, "decrypt").mockImplementation(async (...args) => {
    const value = await decrypt(...args);
    decrypted = true;
    return value;
  });
  const { url } = (await runtime.call("startBrowserLogin")) as { url: string };
  answer = forkAnswer(url);
  await vi.advanceTimersByTimeAsync(5000);
  await vi.waitFor(() => expect(decrypted).toBe(true));
  await expect(runtime.call("browserLoginStatus")).resolves.toMatchObject({
    status: "protect",
  });
  expect(fixture.signIn).not.toHaveBeenCalled();
  adapters.hiddenStatus = vi.fn(async () => ({mode: null, configured: false}));
  await expect(
    runtime.call("protectSession", {
      mode: "password",
      password: "fixture-password",
      hiddenPolicy: {mode: "password", password: "separate-hidden-password"},
    }),
  ).resolves.toMatchObject({ status: "ok" });
  expect(adapters.configureProtection).toHaveBeenCalledWith(
    "password",
    "fixture-password",
  );
  expect(
    vi.mocked(adapters.configureProtection).mock.invocationCallOrder[0],
  ).toBeLessThan(fixture.signIn.mock.invocationCallOrder[0]);
  expect(adapters.configureHidden).toHaveBeenCalledWith("password", "separate-hidden-password");
  expect(fixture.prepareProtectedAccount.mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(adapters.hiddenStatus).mock.invocationCallOrder[0]);
});
it("releases the native password write key only after an in-flight lock finishes", async () => {
  const adapters = native();
  const runtime = createMobileRuntime(adapters);
  let finish!: () => void;
  fixture.lock.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  const locking = runtime.call("lock");
  await vi.waitFor(() => expect(fixture.lock).toHaveBeenCalledOnce());
  expect(adapters.lockSessionKey).not.toHaveBeenCalled();
  finish();
  await locking;
  expect(adapters.lockSessionKey).toHaveBeenCalledOnce();
});
it("ignores protection status from a cancelled fork when a new sign-in has started", async () => {
  vi.useFakeTimers();
  const adapters = native();
  const runtime = createMobileRuntime(adapters);
  let decrypted = false;
  const decrypt = crypto.subtle.decrypt.bind(crypto.subtle);
  vi.spyOn(crypto.subtle, "decrypt").mockImplementation(async (...args) => {
    const value = await decrypt(...args);
    decrypted = true;
    return value;
  });
  const { url } = (await runtime.call("startBrowserLogin")) as { url: string };
  answer = forkAnswer(url);
  await vi.advanceTimersByTimeAsync(5000);
  await vi.waitFor(() => expect(decrypted).toBe(true));
  let resolve!: (
    value: Awaited<ReturnType<typeof adapters.protectionStatus>>,
  ) => void;
  adapters.protectionStatus = () =>
    new Promise((r) => {
      resolve = r;
    });
  const status = runtime.call("browserLoginStatus");
  await runtime.call("cancelBrowserLogin");
  await runtime.call("startBrowserLogin");
  resolve({
    hasSession: true,
    needsSetup: false,
    mode: "device",
    unlocked: true,
    biometricAvailable: true,
  });
  await expect(status).resolves.toMatchObject({ status: "cancelled" });
  expect(fixture.signIn).not.toHaveBeenCalled();
  await runtime.call("cancelBrowserLogin");
});

it("requires separate Hidden authentication and drops that grant on lock", async () => {
  const adapters = native(),
    runtime = createMobileRuntime(adapters);
  await expect(runtime.call("getHiddenState")).rejects.toThrow();
  fixture.restore.mockResolvedValueOnce("fixture@example.test");
  await runtime.call("restoreSession");
  await expect(runtime.call("getHiddenState")).rejects.toThrow();
  await expect(runtime.call("getOfflinePhotos",{hiddenAccess:true})).rejects.toThrow("Unlock Hidden");
  await expect(runtime.call("renamePhoto",{uid:"photo",name:"new.jpg",hiddenAccess:true})).rejects.toThrow("Unlock Hidden");
  await runtime.call("authenticateHidden");
  await expect(runtime.call("getOfflinePhotos",{hiddenAccess:true})).resolves.toBeDefined();
  expect(adapters.authenticateHidden).toHaveBeenCalledOnce();
  expect(fixture.restore).toHaveBeenCalledTimes(1);
  await expect(runtime.call("getHiddenState")).resolves.toMatchObject({
    photos: [],
  });
  await runtime.call("lock");
  await expect(runtime.call("getHiddenState")).rejects.toThrow();
});

it("rejects a late Hidden grant after cancelling or locking without restoring the app", async () => {
  const adapters = native(), runtime = createMobileRuntime(adapters);
  fixture.restore.mockResolvedValueOnce("fixture@example.test");
  await runtime.call("restoreSession");
  let finish!: () => void;
  vi.mocked(adapters.authenticateHidden).mockImplementationOnce(() => new Promise<void>(resolve=>{finish=resolve;}));
  const pending = runtime.call("authenticateHidden");
  const rejected = expect(pending).rejects.toThrow("cancelled");
  await runtime.call("leaveHidden"); finish(); await rejected;
  await expect(runtime.call("getHiddenState")).rejects.toThrow("Unlock Hidden");
  expect(fixture.restore).toHaveBeenCalledTimes(1);
  await runtime.call("authenticateHidden");
  await expect(runtime.call("getHiddenState")).resolves.toMatchObject({photos:[]});
  await runtime.call("leaveHidden");
  await expect(runtime.call("getHiddenState")).rejects.toThrow("Unlock Hidden");
  await runtime.close();
});

it("locks the old profile before switching accounts and requires a fresh Hidden unlock", async () => {
  const adapters = native();
  const select = vi.fn(async (_id?: string) => {});
  adapters.selectAccount = select;
  const runtime = createMobileRuntime(adapters);
  fixture.restore.mockResolvedValueOnce("first@example.test");
  await runtime.call("restoreSession");
  await runtime.call("authenticateHidden");
  await expect(runtime.call("getHiddenState")).resolves.toMatchObject({ photos: [] });
  await expect(runtime.call("switchAccount", { id: "second" })).resolves.toMatchObject({ hasSession: true });
  expect(select).toHaveBeenCalledWith("second");
  expect(fixture.lock).toHaveBeenCalledBefore(select);
  fixture.restore.mockResolvedValueOnce("second@example.test");
  await runtime.call("restoreSession");
  await expect(runtime.call("getHiddenState")).rejects.toThrow("Unlock Hidden");
  await runtime.call("switchAccount");
  expect(select).toHaveBeenLastCalledWith(undefined);
});
