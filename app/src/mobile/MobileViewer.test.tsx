// @vitest-environment happy-dom
import {act} from "react";
import {createRoot} from "react-dom/client";
import {expect,it,vi} from "vitest";
import {LangProvider} from "../lib/i18n";
import {MobileViewer} from "./MobileViewer";
import type {MobileRuntime} from "./runtime";
vi.mock("@tauri-apps/api/event",()=>({listen:async()=>()=>{},emit:async()=>{}}));
(globalThis as Record<string,unknown>).IS_REACT_ACT_ENVIRONMENT=true;
it("groups details with actions, omits unavailable editing, marks offline and renames from the title with cancel/failure handling",async()=>{
 const changed=vi.fn();let fail=false;
 const runtime={call:vi.fn(async(method:string,p:Record<string,unknown>={})=>{
  if(method==="recognizeText")return {text:"Hello world",lines:[{text:"Hello world",box:[0,0,1,1]}]};
  if(method==="getOriginal")return {url:"data:image/png;base64,AA==",size:1024**2,mime:"image/jpeg",name:"Before.jpg",handle:"private"};
  if(method==="renamePhoto"){if(fail)throw Error("Name exists");return {uid:"photo",name:p.name};}
  if(method==="getPhotoDetails")return {uid:"photo",name:"Before.jpg",mediaType:"image/jpeg",size:1024**2,captureTime:1};
  return null;
 })} as unknown as MobileRuntime;
 const host=document.createElement("div"),root=createRoot(host);document.body.append(host);
 const title=()=>host.querySelector<HTMLButtonElement>(".mobile-photo-name")!;
 const submit=async()=>act(async()=>host.querySelector<HTMLFormElement>('form[aria-label="Rename picture"]')!.dispatchEvent(new Event("submit",{bubbles:true,cancelable:true})));
 try{
  await act(async()=>root.render(<LangProvider><MobileViewer item={{uid:"photo",captureTime:1,tags:[]}} offline runtime={runtime} onClose={()=>{}} onKeepOffline={()=>{}} onRenamed={changed}/></LangProvider>));
  const header=host.querySelector(".mobile-viewer-bar")!;expect(host.querySelector(".mobile-viewer-actions .mobile-photo-info")?.getAttribute("aria-label")).toBe("Details");
  await act(async()=>header.querySelector<HTMLButtonElement>('[aria-label="More"]')!.click());
  expect(host.querySelector(".mobile-viewer-more")?.textContent).toContain("Text in photo");
  await act(async()=>[...host.querySelectorAll<HTMLButtonElement>(".mobile-viewer-more button")].find(b=>b.textContent==="Text in photo")!.click());
  const menu=host.querySelector(".mobile-text-menu")!;
  expect(host.querySelector(".mobile-dialog")).toBeNull();
  await act(async()=>menu.querySelector<HTMLButtonElement>("button")!.click());
  expect(runtime.call).toHaveBeenCalledWith("copyText",{value:"Hello world"});
  await act(async()=>menu.querySelector<HTMLButtonElement>("button:last-child")!.click());
  expect(host.querySelector(".mobile-text-menu")).toBeNull();
  expect(host.querySelector(".mobile-viewer-actions")?.textContent).not.toContain("Edit");expect(host.querySelector('.mobile-viewer-offline[aria-label="Available offline"]')).not.toBeNull();
  await act(async()=>title().click());await act(async()=>host.querySelector<HTMLButtonElement>('form button[type="button"]')!.click());expect(vi.mocked(runtime.call).mock.calls.filter(call=>call[0]==="renamePhoto")).toHaveLength(0);
  await act(async()=>title().click());const input=host.querySelector<HTMLInputElement>('form input')!;
  await act(async()=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value")!.set!.call(input,"After.jpg");input.dispatchEvent(new Event("input",{bubbles:true}));});
  fail=true;await submit();expect(host.querySelector('[role="alert"]')?.textContent).toContain("Could not rename");expect(input.value).toBe("After.jpg");
  fail=false;await submit();expect(title().textContent).toBe("After.jpg");expect(changed).toHaveBeenCalledWith({uid:"photo",name:"After.jpg"});
  expect(runtime.call).toHaveBeenCalledWith("renamePhoto",{uid:"photo",name:"After.jpg",hiddenAccess:false},expect.any(AbortSignal));
 }finally{await act(async()=>root.unmount());host.remove();}
});


it("toggles the heart while saving and rolls back a failed change", async () => {
  const runtime = {call: vi.fn(async () => null)} as unknown as MobileRuntime;
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const save = vi.fn<(favorite: boolean) => Promise<void>>();
  let confirm!: () => void;
  let fail!: (error: Error) => void;
  save.mockReturnValueOnce(new Promise<void>(resolve => { confirm = resolve; }));
  save.mockReturnValueOnce(new Promise<void>((_, reject) => { fail = reject; }));
  const render = (tags: number[]) => root.render(
    <LangProvider><MobileViewer item={{uid:"photo",captureTime:1,tags}} runtime={runtime}
      onClose={() => {}} onFavorite={save} /></LangProvider>,
  );
  const heart = () => host.querySelector<HTMLButtonElement>(".mobile-viewer-actions button[aria-pressed]")!;
  try {
    await act(async () => render([]));
    await act(async () => heart().click());
    expect(heart().getAttribute("aria-pressed")).toBe("true");
    expect(heart().disabled).toBe(true);
    expect(save.mock.calls).toEqual([[true]]);
    await act(async () => { render([0]); confirm(); });
    expect(heart().disabled).toBe(false);
    await act(async () => heart().click());
    expect(heart().getAttribute("aria-pressed")).toBe("false");
    await act(async () => fail(new Error("Refused")));
    expect(heart().getAttribute("aria-pressed")).toBe("true");
    expect(host.querySelector("[role=alert]")).not.toBeNull();
    expect(save.mock.calls).toEqual([[true], [false]]);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("navigates horizontally, dismisses with a downward swipe, and ignores pinches", async () => {
  const runtime = {call: vi.fn(async (method: string) => method === "getOriginal"
    ? {url: "data:image/png;base64,AA==", name: "Photo.jpg", mime: "image/jpeg", size: 1, handle: "fixture"}
    : null)} as unknown as MobileRuntime;
  const close = vi.fn();
  const previous = vi.fn();
  const next = vi.fn();
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(
      <LangProvider><MobileViewer item={{uid: "photo", captureTime: 1, tags: []}}
        runtime={runtime} onClose={close} onPrevious={previous} onNext={next} /></LangProvider>,
    ));
    const frame = host.querySelector<HTMLDivElement>(".mobile-image-frame")!;
    frame.setPointerCapture = vi.fn();
    const pointer = (type: string, x: number, y: number, pointerId = 1) =>
      frame.dispatchEvent(new PointerEvent(type, {bubbles: true, pointerId, clientX: x, clientY: y}));
    await act(async () => {
      pointer("pointerdown", 150, 30);
      pointer("pointerup", 20, 30);
      pointer("pointerdown", 20, 30);
      pointer("pointerup", 150, 30);
      pointer("pointerdown", 20, 30);
      pointer("pointerup", 40, 180);
      pointer("pointerdown", 20, 30);
      pointer("pointerdown", 50, 35, 2);
      pointer("pointerup", 150, 30);
      pointer("pointerup", 200, 35, 2);
    });
    const tap = () => {
      pointer("pointerdown", 50, 50);
      pointer("pointerup", 50, 50);
    };
    await act(async () => { tap(); tap(); });
    expect(frame.querySelector("img")?.style.transform).toContain("scale(3)");
    await act(async () => { tap(); tap(); });
    expect(frame.querySelector("img")?.style.transform).toContain("scale(1)");
    await act(async () => {
      pointer("pointerdown", 50, 200);
      pointer("pointerup", 50, 50);
    });
    expect(runtime.call).toHaveBeenCalledWith("getPhotoDetails", {uid:"photo"}, expect.any(AbortSignal));
    expect(next).toHaveBeenCalledOnce();
    expect(previous).toHaveBeenCalledOnce();
    expect(close).toHaveBeenCalledOnce();
    expect(host.querySelector(".mobile-viewer-nav")).toBeNull();
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("reopens the verified video if playback fails while the download is still running", async () => {
  let finishDownload!: () => void;
  const download = new Promise<void>(resolve => { finishDownload = resolve; });
  const url = "http://127.0.0.1/fixture";
  const call = vi.fn(async (method: string) => {
    if (method === "getOriginal") return {url, name: "Clip.mp4", mime: "video/mp4", size: 100, handle: "fixture", streaming: true};
    if (method === "waitForOriginal") return download;
    return null;
  });
  const runtime = {call} as unknown as MobileRuntime;
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(
      <LangProvider><MobileViewer item={{uid: "clip", captureTime: 1, tags: []}}
        runtime={runtime} onClose={() => {}} /></LangProvider>,
    ));
    const initial = host.querySelector("video")!;
    expect(initial.getAttribute("src")).toBe(url);
    await act(async () => initial.dispatchEvent(new Event("error")));
    expect(host.querySelector("video")).toBeNull();
    expect(host.querySelector("[role=status]")).not.toBeNull();
    await act(async () => finishDownload());
    const verified = host.querySelector("video")!;
    expect(verified).not.toBe(initial);
    expect(verified.getAttribute("src")).toBe(url);
    expect(call.mock.calls.filter(([method]) => method === "getOriginal")).toHaveLength(1);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it("keeps the grid preview visible until the original image loads", async () => {
  const runtime = { call: vi.fn(async () => ({ url: "blob:original", name: "a.jpg", mime: "image/jpeg" })) } as unknown as MobileRuntime;
  const host = document.createElement("div"), root = createRoot(host);
  document.body.append(host);
  try {
    await act(async () => root.render(<LangProvider><MobileViewer item={{ uid: "a", captureTime: 1, tags: [] }}
      previewUrl="blob:preview" runtime={runtime} onClose={() => {}}/></LangProvider>));
    expect(host.querySelector(".mobile-viewer-preview")?.getAttribute("src")).toBe("blob:preview");
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 120)); });
    await act(async () => { host.querySelector(".mobile-image-frame img")!.dispatchEvent(new Event("load")); });
    expect(host.querySelector(".mobile-viewer-preview")).toBeNull();
  } finally { await act(async () => root.unmount()); host.remove(); }
});

it("selects a word on a letterboxed photo and adjusts the selection across lines without a sheet", async () => {
  const runtime = {call: vi.fn(async (method: string) => {
    if (method === "getOriginal") return {url: "fixture", name: "Title.jpg", mime: "image/jpeg", size: 1, handle: "photo"};
    if (method === "recognizeText") return {text: "First\nSecond", lines: [
      {text: "First", box: [0, 0, 1, 0.2]},
      {text: "Second line", box: [0, 0.7, 1, 0.1], words: [
        {start: 0, end: 6, box: [0, 0.7, 0.6, 0.1]},
        {start: 7, end: 11, box: [0.7, 0.7, 0.3, 0.1]},
      ]},
    ]};
  })} as unknown as MobileRuntime;
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  vi.useFakeTimers();
  try {
    await act(async () => root.render(
      <LangProvider><MobileViewer item={{uid: "photo", captureTime: 1, tags: []}}
        runtime={runtime} onClose={() => {}} /></LangProvider>
    ));
    const frame = host.querySelector<HTMLDivElement>(".mobile-image-frame")!;
    const image = frame.querySelector("img")!;
    Object.defineProperties(image, {naturalWidth: {value: 200}, naturalHeight: {value: 100}});
    image.getBoundingClientRect = () => new DOMRect(0, 0, 200, 400);
    const press = (type: string) => frame.dispatchEvent(new PointerEvent(type, {
      bubbles: true, pointerId: 1, clientX: 100, clientY: 225,
    }));
    await act(async () => {
      press("pointerdown");
      await vi.advanceTimersByTimeAsync(460);
    });
    expect(host.querySelector(".mobile-text-menu")).not.toBeNull();
    await act(async () => {
      press("pointerup");
    });
    expect(host.querySelector(".mobile-dialog")).toBeNull();
    const menu = host.querySelector(".mobile-text-menu")!;
    const copy = () => act(async () => menu.querySelector<HTMLButtonElement>("button")!.click());
    expect(host.querySelectorAll(".mobile-photo-text i")).toHaveLength(1);
    await copy();
    expect(runtime.call).toHaveBeenCalledWith("copyText", {value: "Second"});
    const handle = host.querySelector<HTMLDivElement>('.mobile-text-handle[data-start="true"] > div')!;
    handle.parentElement!.parentElement!.getBoundingClientRect = () => new DOMRect(0, 150, 200, 100);
    handle.setPointerCapture = vi.fn();
    await act(async () => {
      for (const [type, y] of [["pointerdown", 220], ["pointermove", 155]] as const)
        handle.dispatchEvent(new PointerEvent(type, {bubbles: true, pointerId: 2, clientX: 2, clientY: y}));
    });
    await copy();
    expect(runtime.call).toHaveBeenCalledWith("copyText", {value: "First\nSecond"});
    await act(async () => menu.querySelectorAll("button")[1].click());
    await copy();
    expect(runtime.call).toHaveBeenCalledWith("copyText", {value: "First\nSecond line"});
  } finally {
    vi.useRealTimers();
    await act(async () => root.unmount());
    host.remove();
  }
});
