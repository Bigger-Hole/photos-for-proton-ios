// @vitest-environment happy-dom
import {act} from "react";
import {createRoot} from "react-dom/client";
import {expect,it,vi} from "vitest";
import {LangProvider} from "../lib/i18n";
import {MobileGrid} from "./MobileGrid";
import type {MobileRuntime} from "./runtime";
vi.mock("@tauri-apps/api/event",()=>({listen:async()=>()=>{},emit:async()=>{}}));
(globalThis as Record<string,unknown>).IS_REACT_ACT_ENVIRONMENT=true;
it("paints a persisted preview before network verification and releases the superseded URL",async()=>{
 vi.stubGlobal("ResizeObserver",class{observe(){}disconnect(){}});
 let finish!:(rows:{uid:string;dataUrl:string}[])=>void;
 const verified=new Promise(resolve=>{finish=resolve;});
 const runtime={call:vi.fn(async(method:string)=>method==="getCachedThumbnails"?[{uid:"photo",dataUrl:"blob:cached"}]:verified),releaseThumbnails:vi.fn()} as unknown as MobileRuntime;
 const host=document.createElement("div"),root=createRoot(host);document.body.append(host);
 try{
  await act(async()=>root.render(<LangProvider><MobileGrid header={<button>Folder</button>} items={[{uid:"photo",captureTime:1,tags:[]}]} runtime={runtime} onOpen={()=>{}}/></LangProvider>));
  expect(host.querySelector(".mobile-scroller button")?.textContent).toBe("Folder");
  expect(host.querySelector("img")?.getAttribute("src")).toBe("blob:cached");
  await act(async()=>finish([{uid:"photo",dataUrl:"blob:verified"}]));
  expect(host.querySelector("img")?.getAttribute("src")).toBe("blob:verified");expect(runtime.releaseThumbnails).toHaveBeenCalledWith(["blob:cached"]);
 }finally{await act(async()=>root.unmount());host.remove();vi.unstubAllGlobals();}
 expect(runtime.releaseThumbnails).toHaveBeenCalledWith(["blob:verified"]);
});

it("re-verifies overlapping cached tiles when scrolling cancels the prior verification",async()=>{
 vi.stubGlobal("ResizeObserver",class{observe(){}disconnect(){}});
 let finish!:(rows:{uid:string;dataUrl:string}[])=>void;
 const pending=new Promise(resolve=>{finish=resolve;});let checks=0;
 const runtime={call:vi.fn(async(method:string,p:{uids:string[]})=>{
  if(method==="getCachedThumbnails")return p.uids.map(uid=>({uid,dataUrl:"blob:cached-"+uid}));
  if(++checks===1)return pending;
  return p.uids.map(uid=>({uid,dataUrl:"blob:verified-"+uid}));
 }),releaseThumbnails:vi.fn()} as unknown as MobileRuntime;
 const host=document.createElement("div"),root=createRoot(host);document.body.append(host);
 const item=(uid:string)=>({uid,captureTime:1,tags:[]});
 try{
  await act(async()=>root.render(<LangProvider><MobileGrid items={[item("overlap")]} runtime={runtime} onOpen={()=>{}}/></LangProvider>));
  await act(async()=>root.render(<LangProvider><MobileGrid items={[item("overlap"),item("new")]} runtime={runtime} onOpen={()=>{}}/></LangProvider>));
  const calls=vi.mocked(runtime.call).mock.calls.filter(call=>call[0]==="getThumbnails");
  expect(calls).toHaveLength(2);expect(calls[0][2]?.aborted).toBe(true);expect(calls[1][1]).toEqual({uids:["overlap","new"]});
  await act(async()=>finish([{uid:"overlap",dataUrl:"blob:late-old"}]));
  expect(runtime.releaseThumbnails).toHaveBeenCalledWith(["blob:late-old"]);
  expect(host.querySelector("img")?.getAttribute("src")).toBe("blob:verified-overlap");
 }finally{await act(async()=>root.unmount());host.remove();vi.unstubAllGlobals();}
});

it("shows distinct offline and selected indicators for photos and videos",async()=>{
 vi.stubGlobal("ResizeObserver",class{observe(){}disconnect(){}});
 const runtime={call:async()=>[],releaseThumbnails(){}} as unknown as MobileRuntime;
 const host=document.createElement("div"),root=createRoot(host);document.body.append(host);
 try{
  await act(async()=>root.render(<LangProvider><MobileGrid items={[{uid:"photo",captureTime:1,tags:[]},{uid:"video",captureTime:1,tags:[2]}]} selected={new Set(["photo"])} offline={new Set(["photo","video"])} runtime={runtime} onOpen={()=>{}}/></LangProvider>));
  expect(host.querySelectorAll('.mobile-offline-badge[aria-label="Available offline"]')).toHaveLength(2);
  expect(host.querySelectorAll('.mobile-selected[data-selected="true"]')).toHaveLength(1);
  expect(host.querySelector('button[aria-pressed="true"] .mobile-offline-badge')).not.toBeNull();
  expect(host.querySelector('button[aria-pressed="false"] .mobile-type')).not.toBeNull();
 }finally{await act(async()=>root.unmount());host.remove();vi.unstubAllGlobals();}
});

it("starts each local day on a new row and opens the original index after a partial row",async()=>{
 vi.stubGlobal("ResizeObserver",class{observe(){}disconnect(){}});
 const runtime={call:async()=>[],releaseThumbnails(){}} as unknown as MobileRuntime;
 const host=document.createElement("div"),root=createRoot(host), open=vi.fn();
 const items=[10,10,10,10,6,6].map((day,index)=>({uid:String(index),captureTime:new Date(2026,11,day).getTime(),tags:[]}));
 try{
  await act(async()=>root.render(<LangProvider><MobileGrid grouping="day" items={items} runtime={runtime} onOpen={open}/></LangProvider>));
  expect(Array.from(host.querySelectorAll("h2 small"),el=>el.textContent)).toEqual(["4 photos","2 photos"]);
  const tiles=host.querySelectorAll<HTMLButtonElement>(".mobile-tile");
  expect(tiles[4].style.left).toEqual(tiles[0].style.left);
  tiles[4].click();
  expect(open).toHaveBeenCalledWith(4);
 }finally{await act(async()=>root.unmount());vi.unstubAllGlobals();}
});

it("starts fetching the first tiles while later cache reads are pending", async () => {
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  const items = Array.from({length: 12}, (_, i) => ({uid: String(i), captureTime: 1, tags: []}));
  let finish!: (value: never[]) => void;
  const pending = new Promise<never[]>(resolve => { finish = resolve; });
  const call = vi.fn(async (method: string, {uids}: {uids: string[]}) => {
    if (method === "getCachedThumbnails") return uids.includes("8") ? pending : [];
    return uids.map(uid => ({uid, dataUrl: "blob:" + uid}));
  });
  const runtime = {call, releaseThumbnails: vi.fn()} as unknown as MobileRuntime;
  const host = document.createElement("div"), root = createRoot(host);
  document.body.append(host);
  try {
    await act(async () => root.render(<LangProvider><MobileGrid items={items} runtime={runtime} onOpen={() => {}}/></LangProvider>));
    expect(host.querySelector("img")?.getAttribute("src")).toBe("blob:0");
    expect(call.mock.calls.some(([method, p]) => method === "getCachedThumbnails" && p.uids.includes("8"))).toBe(true);
  } finally { await act(async () => root.unmount()); finish([]); host.remove(); vi.unstubAllGlobals(); }
});
