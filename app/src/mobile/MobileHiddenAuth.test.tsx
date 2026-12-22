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
vi.mock("./MobileLibrary", () => ({
  MobileLibrary: ({
    initialRoute,
    onRequestHidden,
  }: {
    initialRoute: string;
    onRequestHidden: () => Promise<boolean>;
  }) => (
    <div className="mobile-header" data-route={initialRoute}>
      <button onClick={onRequestHidden}>Open Hidden</button>
    </div>
  ),
}));
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
it("authenticates Hidden separately while keeping the library mounted and lets cancellation stay there", async () => {
  const runtime = {
    call: vi.fn(async (method: string) =>
      method === "hiddenStatus" ? {mode:"biometric",configured:true} : method === "lockStatus"
        ? {
            hasSession: true,
            needsSetup: false,
            mode: "biometric",
            unlocked: false,
            biometricAvailable: true,
          }
        : method === "restoreSession"
          ? { status: "ok", email: "fixture@example.test" }
          : method === "startTimeline"
            ? { run: 1 }
            : { items: [], done: true },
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
    await act(async () =>
      root.render(
        <LangProvider>
          <MobileApp runtime={runtime} native={native} />
        </LangProvider>,
      ),
    );
    await act(async () => {
      host.querySelector<HTMLButtonElement>("button")!.click();
      await new Promise((r) => setTimeout(r, 10));
    });
    expect(host.querySelector('[aria-label="Unlock Hidden"]')).not.toBeNull();
    expect(host.querySelector(".mobile-header")?.getAttribute("data-route")).toBe("library");
    const cancel = [...host.querySelectorAll("button")].find(b => b.textContent === "Cancel")!;
    await act(async () => cancel.click());
    expect(host.querySelector('[aria-label="Unlock Hidden"]')).toBeNull();
    expect(runtime.call).not.toHaveBeenCalledWith("restoreSession", {hidden:true});
    expect(runtime.call).not.toHaveBeenCalledWith("lock");
    await act(async () => host.querySelector<HTMLButtonElement>(".mobile-header button")!.click());
    await act(async () => host.querySelector<HTMLFormElement>('[aria-label="Unlock Hidden"]')!.dispatchEvent(new Event("submit", {bubbles:true,cancelable:true})));
    expect(runtime.call).toHaveBeenCalledWith("authenticateHidden", {password:""});
    expect(host.querySelector('[aria-label="Unlock Hidden"]')).toBeNull();
    expect(host.querySelector(".mobile-header")).not.toBeNull();
  } finally {
    await act(async () => root.unmount());
    host.remove();
    vi.unstubAllGlobals();
  }
});
