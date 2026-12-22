// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { MobileEditDetails } from "./MobileEditTools";
import type { MobileRuntime } from "./runtime";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

it("passes the selected video edits to export and restores the player on close", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  const video = document.createElement("video");
  video.pause = vi.fn();
  const call = vi.fn().mockResolvedValue({ uid: "copy" });
  const onSaved = vi.fn();
  const click = async (name: string) =>
    act(async () => {
      const button = [...host.querySelectorAll("button")].find(
        (b) => (b.getAttribute("aria-label") || b.textContent) === name,
      );
      expect(button, name).toBeDefined();
      button!.click();
    });
  try {
    await act(async () =>
      root.render(
        <MobileEditDetails
          kind="trim"
          duration={18}
          video={video}
          runtime={{ call } as unknown as MobileRuntime}
          original={{ name: "sample.mp4", handle: "sample" }}
          item={{ uid: "123", captureTime: 0, tags: [] }}
          onClose={vi.fn()}
          onSaved={onSaved}
        />,
      ),
    );
    await act(async () => {
      video.currentTime = 6;
      video.dispatchEvent(new Event("timeupdate"));
    });
    for (const choice of ["Split", "Earlier", "Video speed"]) await click(choice);
    for (const choice of ["Crop", "1:1", "Filter", "Sepia", "Audio"])
      await click(choice);
    await act(async () =>
      host.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click(),
    );
    expect(video.muted).toBe(true);
    const music = new File(["audio"], "track.mp3", { type: "audio/mpeg" });
    const picker = host.querySelector<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(picker, "files", { value: [music] });
    await act(async () => {
      picker.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await click("Save a copy");
    expect(call).toHaveBeenCalledWith(
      "saveVideoTrim",
      expect.objectContaining({
        uid: "123",
        mute: true, music, gain: 0.5,
        videoEffects: { filter: "Sepia", ratio: 1, contrast: 1, saturation: 1, speed: 1.5, clips: [{start:6,end:18},{start:0,end:6}] },
      }),
      expect.anything(),
    );
    expect(onSaved).toHaveBeenCalledWith(false);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
  expect(video.muted).toBe(false);
  expect(video.style.filter).toBe("");
});

it("keeps the imported source on both sides of a split and restores the viewer", async () => {
  const host = document.body.appendChild(document.createElement("div"));
  const video = document.body.appendChild(document.createElement("video"));
  const root = createRoot(host);
  const call = vi.fn().mockResolvedValue({uid:"copy"});
  const file = new File(["fixture"], "second.mp4", {type:"video/mp4"});
  const extra = document.createElement("video");
  Object.defineProperty(extra, "duration", {value: 12});
  try {
    await act(async () => root.render(
      <MobileEditDetails kind="trim" duration={8} video={video}
        runtime={{call} as unknown as MobileRuntime}
        original={{name:"first.mp4",handle:"first"}}
        item={{uid:"1",captureTime:0,tags:[]}}
        onClose={vi.fn()} onSaved={vi.fn()} />
    ));
    const picker = host.querySelector<HTMLInputElement>('input[accept="video/*"]')!;
    Object.defineProperty(picker,"files",{value:[file]});
    const create = vi.spyOn(document, "createElement").mockReturnValueOnce(extra);
    await act(async () => {
      picker.dispatchEvent(new Event("change", {bubbles:true}));
      extra.dispatchEvent(new Event("loadedmetadata"));
    });
    create.mockRestore();
    expect(video.style.display).toBe("none");
    await act(async () => {
      extra.currentTime = 4;
      extra.dispatchEvent(new Event("timeupdate"));
    });
    await act(async () => [...host.querySelectorAll("button")].find(b => b.textContent === "Split")!.click());
    await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Save a copy"]')!.click());
    expect(call.mock.calls[0][1].videoEffects.clips).toEqual([
      {start:0,end:8}, {start:0,end:4,file}, {start:4,end:12,file}
    ]);
  } finally {
    vi.restoreAllMocks();
    await act(async () => root.unmount());
    host.remove();
    video.remove();
  }
  expect(video.style.display).toBe("");
  expect(extra.isConnected).toBe(false);
});
