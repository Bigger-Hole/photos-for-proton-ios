// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { LangProvider } from "../lib/i18n";
import { MobileProtection } from "./MobileProtection";
vi.mock("@tauri-apps/api/event", () => ({
  listen: async () => () => {},
  emit: async () => {},
}));
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
it("offers the Mac lock choices and saves only the explicit selected choice", async () => {
  const save = vi.fn(async () => {});
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => {
      root.render(
        <LangProvider>
          <MobileProtection biometricAvailable initialMode="biometric" onConfirm={save} />
        </LangProvider>,
      );
    });
    expect(
      [...host.querySelectorAll<HTMLInputElement>('input[type="radio"]')].map(
        (node) => node.value,
      ),
    ).toEqual(["biometric", "password", "device"]);
    expect(save).not.toHaveBeenCalled();
    await act(async () =>
      host.querySelector<HTMLInputElement>('input[value="device"]')!.click(),
    );
    await act(async () =>
      host.querySelector<HTMLButtonElement>('button[type="submit"]')!.click(),
    );
    expect(save).toHaveBeenCalledExactlyOnceWith("device", undefined);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
it("requires a confirmed app password before passing it to native protection", async () => {
  const save = vi.fn(async () => {});
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => {
      root.render(
        <LangProvider>
          <MobileProtection biometricAvailable onConfirm={save} />
        </LangProvider>,
      );
    });
    await act(async () =>
      host.querySelector<HTMLInputElement>('input[value="password"]')!.click(),
    );
    await act(async () =>
      host.querySelector<HTMLButtonElement>('button[type="submit"]')!.click(),
    );
    const inputs = host.querySelectorAll<HTMLInputElement>(
      'input[type="password"]',
    );
    expect(inputs).toHaveLength(4);
    await act(async () =>
      host
        .querySelector("form")!
        .dispatchEvent(
          new Event("submit", { bubbles: true, cancelable: true }),
        ),
    );
    expect(save).not.toHaveBeenCalled();
    expect(host.textContent).toContain("at least 8");
    const fill = (input: HTMLInputElement, value: string) => {
      Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype,
        "value",
      )!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    };
    await act(async () => {
      fill(inputs[0], "fixture-password");
      fill(inputs[1], "different-password");
      fill(inputs[2], "hidden-password");
      fill(inputs[3], "hidden-password");
    });
    await act(async () =>
      host
        .querySelector("form")!
        .dispatchEvent(
          new Event("submit", { bubbles: true, cancelable: true }),
        ),
    );
    expect(save).not.toHaveBeenCalled();
    expect(host.textContent).toContain("do not match");
    await act(async () => fill(inputs[1], "fixture-password"));
    await act(async () =>
      host
        .querySelector("form")!
        .dispatchEvent(
          new Event("submit", { bubbles: true, cancelable: true }),
        ),
    );
    expect(save).toHaveBeenCalledExactlyOnceWith(
      "password",
      "fixture-password",
      {mode: "password", password: "hidden-password"},
    );
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
