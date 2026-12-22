// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { LangProvider } from "../lib/i18n";
import { MobileNavigation } from "./MobileNavigation";
vi.mock("@tauri-apps/api/event", () => ({
  listen: async () => () => {},
  emit: async () => {},
}));
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
it("keeps the Mac groups, selects a destination and closes on Escape", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const navigate = vi.fn(),
    close = vi.fn(),
    importPhotos = vi.fn();
  try {
    await act(async () =>
      root.render(
        <LangProvider>
          <MobileNavigation
            route="library"
            email="fixture@example.test"
            onNavigate={navigate}
            onClose={close}
            onLock={() => {}}
            onSignOut={() => {}}
            onImport={importPhotos}
          />
        </LangProvider>,
      ),
    );
    const buttons = [...host.querySelectorAll("button")];
    for (const title of ["People", "Duplicates", "Fix dates"]) expect(buttons.find(b => b.textContent?.includes(title))?.querySelector("svg")).toBeTruthy();
    expect(host.textContent).toContain("Collections");
    const importer=buttons.find(button=>button.textContent?.includes("Import photos"))!;
    expect(importer.closest("section")?.querySelector("h2")?.textContent).toBe("Utilities");
    await act(async()=>importer.click());expect(importPhotos).toHaveBeenCalledOnce();
    expect(
      buttons
        .find((b) => b.textContent?.includes("Library"))
        ?.getAttribute("aria-current"),
    ).toBe("page");
    await act(async () =>
      buttons.find((b) => b.textContent?.includes("Albums"))!.click(),
    );
    expect(navigate).toHaveBeenCalledWith("albums");
    await act(async () =>
      host
        .querySelector("nav")!
        .dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
        ),
    );
    expect(close).toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
