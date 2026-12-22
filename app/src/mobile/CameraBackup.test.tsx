// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { CameraBackupProvider, CameraBackupSettings } from "./CameraBackup";
import { saveMobilePreferences } from "./preferences";
import type { MobileRuntime } from "./runtime";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

it("requires opt-in and checks Wi-Fi again before every automatic upload", async () => {
  const host = document.createElement("div"),
    root = createRoot(host);
  const refresh = vi.fn();
  let enabled = false,
    uploads = 0;
  const call = vi.fn(async (method: string, { mode }: { mode?: string }) => {
    if (method === "wifiConnected") return uploads === 0;
    if (method === "cameraUpload") {
      uploads++;
      return { status: "uploaded" };
    }
    if (mode === "enable") enabled = true;
    if (mode === "disable") enabled = false;
    return { enabled, pending: 2 };
  });
  saveMobilePreferences({ wifi: true });
  try {
    await act(async () =>
      root.render(
        <CameraBackupProvider
          runtime={{ call } as unknown as MobileRuntime}
          email="a@example.org"
          refresh={refresh}
        >
          <CameraBackupSettings />
        </CameraBackupProvider>,
      ),
    );
    expect(uploads).toBe(0);
    expect(call.mock.calls.map((row) => row[1].mode)).toEqual(["status"]);
    await act(async () => host.querySelector("input")!.click());
    expect(uploads).toBe(1);
    expect(refresh).toHaveBeenCalledOnce();
    expect(host.textContent).toContain("Waiting for Wi-Fi · 1 remaining");
    await act(async () => host.querySelector("input")!.click());
    expect(enabled).toBe(false);
  } finally {
    await act(async () => root.unmount());
    localStorage.clear();
  }
});

it("cancels a pending scan when the account changes", async () => {
  const root = createRoot(document.createElement("div"));
  let first: AbortSignal | undefined;
  const call = vi.fn(
    async (_method: string, { mode }: { mode: string }, signal: AbortSignal) => {
      if (mode === "scan") {
        first = signal;
        return new Promise(() => {});
      }
      return { enabled: !first };
    },
  );
  const runtime = { call } as unknown as MobileRuntime;
  for (const email of ["one", "two"])
    await act(async () =>
      root.render(
        <CameraBackupProvider
          key={email}
          runtime={runtime}
          email={email}
          refresh={() => {}}
        >
          <CameraBackupSettings />
        </CameraBackupProvider>,
      ),
    );
  expect(first?.aborted).toBe(true);
  expect(call.mock.calls.every((row) => row[0] !== "cameraUpload")).toBe(true);
  await act(async () => root.unmount());
});
