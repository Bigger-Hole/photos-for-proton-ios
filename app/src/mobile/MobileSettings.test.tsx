import { version } from "../../src-tauri/tauri.ios.conf.json";
// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { LangProvider } from "../lib/i18n";
import { MobileSettings } from "./MobileSettings";
import { mobileSyncedValues, readMobilePreferences } from "./preferences";
import type { MobileRuntime } from "./runtime";

vi.mock("@tauri-apps/api/event", () => ({
  listen: async () => () => {},
  emit: async () => {},
}));
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

it("filters settings, remembers local layout choices and keeps Drive accessible", async () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  const navigate = vi.fn();
  const runtime = { call: vi.fn(async () => null) } as unknown as MobileRuntime;
  try {
    await act(async () =>
      root.render(
        <LangProvider>
          <MobileSettings
            runtime={runtime}
            email="test@example.org"
            onProtectionChanged={vi.fn()}
            onNavigate={navigate}
          />
        </LangProvider>,
      ),
    );
    expect(host.querySelector(".mobile-version")?.textContent).toContain("Version " + version);
    const search = host.querySelector<HTMLInputElement>(
      'input[type="search"]',
    )!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )!.set!.call(search, "grid");
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(host.querySelectorAll("details:not([hidden])")).toHaveLength(1);
    const synced = mobileSyncedValues();
    for (const [name, value] of [
      ["Grid columns", "5"],
      ["Landing tab", "albums"],
    ]) {
      const field = host.querySelector<HTMLSelectElement>(
        `select[aria-label="${name}"]`,
      )!;
      await act(async () => {
        field.value = value;
        field.dispatchEvent(new Event("change", { bubbles: true }));
      });
    }
    expect(readMobilePreferences()).toMatchObject({
      columns: 5,
      landing: "albums",
      driveEnabled: true,
    });
    expect(mobileSyncedValues()).toEqual(synced);
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )!.set!.call(search, "drive");
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () =>
      host
        .querySelector<HTMLButtonElement>(
          'details:not([hidden]) [data-route="drive"]',
        )!
        .click(),
    );
    expect(navigate).toHaveBeenCalledWith("drive");
  } finally {
    await act(async () => root.unmount());
    localStorage.removeItem("pfp.ios.appearance.v1");
  }
});

it("allows manual sync and app lock even if the account quota is offline", async () => {
  const host = document.createElement("div"),
    root = createRoot(host);
  const onImport = vi.fn(),
    onLock = vi.fn(),
    onNavigate = vi.fn();
  const runtime = {
    call: async (name: string) => {
      if (name === "getAccountInfo") throw Error("offline");
      return { mode: "password", biometricAvailable: false };
    },
  } as unknown as MobileRuntime;
  const click = async (name: string) =>
    act(async () => {
      const button = [...host.querySelectorAll("button")].find(
        (b) => b.textContent?.trim() === name,
      );
      expect(button, name).toBeDefined();
      button!.click();
    });
  try {
    await act(async () =>
      root.render(
        <LangProvider>
          <MobileSettings
            runtime={runtime}
            email="a@example.org"
            onImport={onImport}
            onLock={onLock}
            onNavigate={onNavigate}
            onProtectionChanged={vi.fn()}
          />
        </LangProvider>,
      ),
    );
    await click("Sync");
    for (const input of host.querySelectorAll<HTMLInputElement>(
      '[role="switch"]',
    ))
      await act(async () => input.click());
    expect(readMobilePreferences()).toMatchObject({ wifi: true, skip: false });
    await click("Sync now");
    expect(onImport).toHaveBeenCalledOnce();
    await click("Back");
    await click("Privacy & security");
    await act(async () =>
      host.querySelector<HTMLInputElement>('[role="switch"]')!.click(),
    );
    expect(readMobilePreferences().strip).toBe(true);
    await click("Lock now");
    expect(onLock).toHaveBeenCalledOnce();
    await click("Hidden Photos");
    expect(onNavigate).toHaveBeenCalledWith("hidden");
  } finally {
    await act(async () => root.unmount());
    localStorage.removeItem("pfp.ios.appearance.v1");
  }
});
