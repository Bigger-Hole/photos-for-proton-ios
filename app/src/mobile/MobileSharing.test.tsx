// @vitest-environment happy-dom
import {act} from "react";
import {createRoot} from "react-dom/client";
import {expect,it,vi} from "vitest";
import {LangProvider} from "../lib/i18n";
import {MobileSharing} from "./MobileSharing";
import type {MobileRuntime} from "./runtime";
vi.mock("@tauri-apps/api/event",()=>({listen:async()=>()=>{},emit:async()=>{}}));
(globalThis as Record<string,unknown>).IS_REACT_ACT_ENVIRONMENT=true;

it("keeps sharing actions separate and dismisses only on a backdrop tap", async () => {
  const call = vi.fn(async () => ({ canShare: true, supportsPublicLink: true, people: [] }));
  const runtime = { call } as unknown as MobileRuntime;
  const close = vi.fn();
  const host = document.createElement("div"), root = createRoot(host);
  document.body.append(host);
  try {
    await act(async () => root.render(<LangProvider><MobileSharing uid="photo" runtime={runtime} onClose={close}/></LangProvider>));
    expect(host.querySelector("form")).toBeNull();
    const actions = host.querySelectorAll<HTMLButtonElement>(".mobile-share-actions button");
    await act(async () => actions[0].click());
    expect(host.querySelector('input[inputmode="email"]')).toBeTruthy();
    await act(async () => actions[1].click());
    expect(host.querySelector('input[inputmode="email"]')).toBeNull();
    expect(call).toHaveBeenCalledTimes(1);
    expect(close).not.toHaveBeenCalled();
    await act(async () => host.querySelector<HTMLElement>(".mobile-sheet-dismiss")!.click());
    expect(close).toHaveBeenCalledOnce();
  } finally { await act(async () => root.unmount()); host.remove(); }
});
