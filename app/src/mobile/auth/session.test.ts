import { describe, expect, it } from "vitest";
import type { MobileSessionStore, SavedMobileSession } from "../contracts";
import { MobileSessionController, validateSavedSession } from "./session";

const original: SavedMobileSession = {
  version: 1,
  uid: "user",
  accessToken: "old-access",
  refreshToken: "old-refresh",
  keyPassword: "key-pass",
};
const renewed: SavedMobileSession = {
  ...original,
  accessToken: "new-access",
  refreshToken: "new-refresh",
};
function deferred<T>() {
  let resolve!: (x: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { resolve, promise };
}
function storage() {
  let value: SavedMobileSession | null = null;
  const store: MobileSessionStore = {
    read: async () => value,
    write: async (s) => {
      value = { ...s };
    },
    clear: async () => {
      value = null;
    },
  };
  return { store, value: () => value };
}

describe("protected mobile session", () => {
  it.each([
    null,
    {},
    { ...original, version: 2 },
    { ...original, uid: "" },
    { ...original, keyPassword: 42 },
  ])("rejects invalid stored records %j", (value) => {
    expect(() => validateSavedSession(value)).toThrow();
  });
  it("restores a validated record without treating read failure as an absent vault", async () => {
    const saved = storage();
    await saved.store.write(original);
    const session = new MobileSessionController(
      saved.store,
      async () => renewed,
    );
    await expect(session.restore()).resolves.toBe(true);
    expect(session.snapshot()).toEqual(original);
    const blocked = new MobileSessionController(
      {
        ...saved.store,
        read: async () => {
          throw new Error("device locked");
        },
      },
      async () => renewed,
    );
    await expect(blocked.restore()).rejects.toThrow();
    expect(saved.value()).toEqual(original);
  });
  it("shares one token rotation and persists it before authorising subsequent requests", async () => {
    const saved = storage();
    let rotations = 0;
    const rotation = deferred<SavedMobileSession>();
    const session = new MobileSessionController(saved.store, async () => {
      rotations++;
      return rotation.promise;
    });
    await session.signIn(original);
    const a = session.refresh();
    const b = session.refresh();
    rotation.resolve(renewed);
    await Promise.all([a, b]);
    expect(rotations).toBe(1);
    expect(saved.value()).toEqual(renewed);
    expect(session.snapshot()).toEqual(renewed);
  });
  it("finishes saving an in-flight rotation on lock without reopening the session", async () => {
    const saved = storage();
    const rotation = deferred<SavedMobileSession>();
    const session = new MobileSessionController(
      saved.store,
      () => rotation.promise,
    );
    await session.signIn(original);
    const refreshing = session.refresh();
    const rejected = expect(refreshing).rejects.toThrow(/closed/i);
    const locking = session.lock();
    expect(() => session.snapshot()).toThrow();
    rotation.resolve(renewed);
    await locking;
    await rejected;
    expect(saved.value()).toEqual(renewed);
    expect(() => session.snapshot()).toThrow();
  });
  it("clears after a returning rotation on sign-out and revokes the latest token", async () => {
    const saved = storage();
    const rotation = deferred<SavedMobileSession>();
    let revoked = "";
    const session = new MobileSessionController(
      saved.store,
      () => rotation.promise,
    );
    await session.signIn(original);
    const refreshing = session.refresh();
    const rejected = expect(refreshing).rejects.toThrow(/closed/i);
    const signingOut = session.signOut(async (record) => {
      revoked = record.accessToken;
    });
    rotation.resolve(renewed);
    await signingOut;
    await rejected;
    expect(revoked).toBe("new-access");
    expect(saved.value()).toBeNull();
    expect(() => session.snapshot()).toThrow();
  });
  it("refuses to keep using rotated tokens if their protected write fails", async () => {
    const saved = storage();
    let writes = 0;
    const store = {
      ...saved.store,
      write: async (s: SavedMobileSession) => {
        if (++writes > 1) throw new Error("Keychain unavailable");
        await saved.store.write(s);
      },
    };
    const session = new MobileSessionController(store, async () => renewed);
    await session.signIn(original);
    await expect(session.refresh()).rejects.toThrow(/save/i);
    expect(() => session.snapshot()).toThrow();
    expect(saved.value()).toEqual(original);
  });
  it("notifies the lock boundary when a returning token cannot be protected", async () => {
    const saved = storage();
    let writes = 0;
    let invalidated = 0;
    const session = new MobileSessionController(
      {
        ...saved.store,
        write: async (record) => {
          if (++writes > 1) throw new Error("Keychain unavailable");
          await saved.store.write(record);
        },
      },
      async () => renewed,
      () => {
        invalidated++;
      },
    );
    await session.signIn(original);
    const signal = session.signal;
    await expect(session.refresh()).rejects.toThrow(/save/i);
    expect(signal.aborted).toBe(true);
    expect(invalidated).toBe(1);
  });
  it("reports failed remote revocation but still clears local credentials", async () => {
    const saved = storage();
    const session = new MobileSessionController(
      saved.store,
      async () => renewed,
    );
    await session.signIn(original);
    await expect(
      session.signOut(async () => {
        throw new Error("offline");
      }),
    ).rejects.toThrow();
    expect(saved.value()).toBeNull();
    expect(() => session.snapshot()).toThrow();
  });
  it("does not restore an old read after sign-out", async () => {
    const read = deferred<SavedMobileSession | null>();
    const saved = storage();
    const session = new MobileSessionController(
      { ...saved.store, read: () => read.promise },
      async () => renewed,
    );
    const restoring = session.restore();
    const rejected = expect(restoring).rejects.toThrow(/closed/i);
    await session.signOut(async () => {});
    read.resolve(original);
    await rejected;
    expect(() => session.snapshot()).toThrow();
    expect(saved.value()).toBeNull();
  });
});
