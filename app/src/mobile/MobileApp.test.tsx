// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { LangProvider } from "../lib/i18n";
import { MobileApp } from "./MobileApp";
import type { MobileRuntime } from "./runtime";
import type { createNativeMobileAdapters } from "./native";
vi.mock("@tauri-apps/api/event", () => ({
  listen: async () => () => {},
  emit: async () => {},
}));
vi.mock("../components/TopStrip", () => ({ TopStrip: () => null }));
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
it("lets the user cancel an unfinished fork without opening its late URL", async () => {
  let resolve!: (result: unknown) => void;
  const pending = new Promise((r) => {
    resolve = r;
  });
  const runtime = {
    call: vi.fn(async (method: string) =>
      method === "lockStatus"
        ? {
            hasSession: false,
            mode: null,
            needsSetup: true,
            biometricAvailable: true,
            unlocked: false,
          }
        : method === "accountProfiles"
          ? { active: "first", profiles: [{ id: "first" }, { id: "second" }] }
        : method === "restoreSession"
          ? { status: "none" }
          : method === "startBrowserLogin"
            ? pending
            : {},
    ),
    openSignIn: vi.fn(async () => {}),
    close: async () => {},
    onLocked: () => () => {},
  } as unknown as MobileRuntime;
  const native = {
    clearCover: async () => {},
    onLifecycle: async () => ({ unregister() {} }),
    onSignInClosed: async () => ({ unregister() {} }),
  } as unknown as ReturnType<typeof createNativeMobileAdapters>;
  vi.stubGlobal("requestAnimationFrame", (fn: FrameRequestCallback) =>
    setTimeout(() => fn(0), 0),
  );
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => {
      root.render(
        <LangProvider>
          <MobileApp runtime={runtime} native={native} />
        </LangProvider>,
      );
    });
    const button = (label: string) =>
      [...host.querySelectorAll("button")].find((node) =>
        node.textContent?.includes(label),
      );
    const chooser = host.querySelector<HTMLDetailsElement>(".mobile-saved-accounts");
    expect(chooser?.open).toBe(false);
    expect(button("Account 2")?.closest("details")).toBe(chooser);
    await act(async () => button("Sign in with your browser")!.click());
    expect(button("Account 2")).toBeUndefined();
    expect(button("Cancel")).toBeDefined();
    await act(async () => button("Cancel")!.click());
    await act(async () => {
      resolve({
        url: "https://account.proton.me/desktop/login#payload=fixture",
      });
    });
    expect(runtime.openSignIn).not.toHaveBeenCalled();
    expect(runtime.call).toHaveBeenCalledWith("cancelBrowserLogin");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
it("erases the visible library when a protected refresh cannot be saved", async () => {
  let invalidated = () => {};
  const runtime = {
    call: async (method: string) =>
      method === "lockStatus"
        ? {
            hasSession: true,
            mode: "biometric",
            needsSetup: false,
            biometricAvailable: true,
            unlocked: false,
          }
        : method === "restoreSession"
          ? { status: "ok", email: "fixture@example.test" }
          : method === "startTimeline"
            ? { run: 1 }
            : { items: [], done: true, error: null },
    close: async () => {},
    onLocked: (handler: () => void) => {
      invalidated = handler;
      return () => {};
    },
  } as unknown as MobileRuntime;
  const native = {
    clearCover: async () => {},
    onLifecycle: async () => ({ unregister() {} }),
    onSignInClosed: async () => ({ unregister() {} }),
  } as unknown as ReturnType<typeof createNativeMobileAdapters>;
  vi.stubGlobal("requestAnimationFrame", (fn: FrameRequestCallback) =>
    setTimeout(() => fn(0), 0),
  );
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => {
      root.render(
        <LangProvider>
          <MobileApp runtime={runtime} native={native} />
        </LangProvider>,
      );
    });
    expect(host.querySelector(".mobile-header")).not.toBeNull();
    await act(async () => invalidated());
    expect(host.querySelector(".mobile-header")).toBeNull();
    expect(host.textContent).toContain("Please sign in again");
    expect(host.textContent).not.toContain("fixture@example.test");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
it("cancels a waiting login when the native browser sheet is closed", async () => {
  let closed = () => {};
  const runtime = {
    call: vi.fn(async (method: string) =>
      method === "lockStatus"
        ? {
            hasSession: false,
            mode: null,
            needsSetup: true,
            biometricAvailable: true,
            unlocked: false,
          }
        : method === "restoreSession"
          ? { status: "none" }
          : method === "startBrowserLogin"
            ? { url: "https://account.proton.me/desktop/login#payload=fixture" }
            : {},
    ),
    openSignIn: async () => {},
    close: async () => {},
    onLocked: () => () => {},
  } as unknown as MobileRuntime;
  const native = {
    clearCover: async () => {},
    onLifecycle: async () => ({ unregister() {} }),
    onSignInClosed: async (handler: () => void) => {
      closed = handler;
      return { unregister() {} };
    },
  } as unknown as ReturnType<typeof createNativeMobileAdapters>;
  vi.stubGlobal("requestAnimationFrame", (fn: FrameRequestCallback) =>
    setTimeout(() => fn(0), 0),
  );
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => {
      root.render(
        <LangProvider>
          <MobileApp runtime={runtime} native={native} />
        </LangProvider>,
      );
    });
    await act(async () =>
      [...host.querySelectorAll("button")]
        .find((b) => b.textContent?.includes("Sign in with your browser"))!
        .click(),
    );
    expect(host.textContent).toContain("Open the page again");
    await act(async () => closed());
    expect(runtime.call).toHaveBeenCalledWith("cancelBrowserLogin");
    expect(host.textContent).not.toContain("Open the page again");
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
it("asks for the app password at startup instead of starting device authentication", async () => {
  const runtime = {
    call: vi.fn(async (method: string) =>
      method === "lockStatus"
        ? {
            hasSession: true,
            needsSetup: false,
            mode: "password",
            unlocked: false,
            biometricAvailable: true,
          }
        : { status: "none" },
    ),
    close: async () => {},
    onLocked: () => () => {},
  } as unknown as MobileRuntime;
  const native = {
    clearCover: async () => {},
    onLifecycle: async () => ({ unregister() {} }),
    onSignInClosed: async () => ({ unregister() {} }),
  } as unknown as ReturnType<typeof createNativeMobileAdapters>;
  vi.stubGlobal("requestAnimationFrame", (fn: FrameRequestCallback) =>
    setTimeout(() => fn(0), 0),
  );
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => {
      root.render(
        <LangProvider>
          <MobileApp runtime={runtime} native={native} />
        </LangProvider>,
      );
    });
    expect(runtime.call).not.toHaveBeenCalledWith("restoreSession");
    expect(host.querySelector('input[type="password"]')).not.toBeNull();
    expect([...host.querySelectorAll("button")].some(
      button => button.textContent?.trim() === "Sign in with your browser",
    )).toBe(false);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
it("automatically unlocks biometric mode once on returning and does not loop after cancellation", async () => {
  let lifecycle = (_event: { active: boolean; locked: boolean }) => {};
  let restores = 0;
  const runtime = {
    call: vi.fn(async (method: string) => {
      if (method === "lockStatus")
        return {
          hasSession: true,
          needsSetup: false,
          mode: "biometric",
          unlocked: false,
          biometricAvailable: true,
        };
      if (method === "restoreSession") {
        if (++restores > 1) throw new Error("cancelled");
        return { status: "ok", email: "fixture@example.test" };
      }
      if (method === "startTimeline") return { run: 1 };
      return { items: [], done: true, error: null };
    }),
    close: async () => {},
    onLocked: () => () => {},
  } as unknown as MobileRuntime;
  const native = {
    clearCover: async () => {},
    onLifecycle: async (handler: typeof lifecycle) => {
      lifecycle = handler;
      return { unregister() {} };
    },
    onSignInClosed: async () => ({ unregister() {} }),
  } as unknown as ReturnType<typeof createNativeMobileAdapters>;
  vi.stubGlobal("requestAnimationFrame", (fn: FrameRequestCallback) =>
    setTimeout(() => fn(0), 0),
  );
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => {
      root.render(
        <LangProvider>
          <MobileApp runtime={runtime} native={native} />
        </LangProvider>,
      );
    });
    expect(restores).toBe(1);
    await act(async () => lifecycle({ active: false, locked: true }));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 10));
      lifecycle({ active: true, locked: false });
      await new Promise((r) => setTimeout(r, 10));
    });
    expect(restores).toBe(2);
    await act(async () => lifecycle({ active: true, locked: true }));
    expect(restores).toBe(2);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
