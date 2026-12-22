// @vitest-environment happy-dom
import {act} from "react";
import {createRoot} from "react-dom/client";
import {expect,it,vi} from "vitest";
import {LangProvider} from "../lib/i18n";
import {MobileApp} from "./MobileApp";
import type {MobileRuntime} from "./runtime";
import type {createNativeMobileAdapters} from "./native";
vi.mock("@tauri-apps/api/event",()=>({listen:async()=>()=>{},emit:async()=>{}}));
vi.mock("./MobileLibrary",()=>({MobileLibrary:({items,onRefresh}:{items:{uid:string}[];onRefresh:()=>void})=><div>{items.map(item=><span key={item.uid}>{item.uid}</span>)}<button onClick={()=>onRefresh()}>Refresh</button></div>}));
(globalThis as Record<string,unknown>).IS_REACT_ACT_ENVIRONMENT=true;
it("refreshes privacy before publishing and applies an empty snapshot even if the subsequent load fails",async()=>{
 let refreshes=0;
 const runtime={call:vi.fn(async(method:string)=>{
  if(method==="lockStatus")return {hasSession:true,mode:"biometric",needsSetup:false,unlocked:true,biometricAvailable:true};
  if(method==="restoreSession")return {status:"ok",email:"fixture@example.test"};
  if(method==="refreshCollections"){refreshes++;return {};}
  if(method==="cachedTimeline")return refreshes===1?[{uid:"previously-visible",captureTime:1,tags:[]}]:[];
  if(method==="getSyncedSettings")return [];
  if(method==="startTimeline"){if(refreshes>1)throw Error("offline");return {run:1};}
  return {items:[{uid:"previously-visible",captureTime:1,tags:[]}],done:true,error:null};
 }),onLocked:()=>()=>{},close:async()=>{}} as unknown as MobileRuntime;
 const native={clearCover:async()=>{},onLifecycle:async()=>({unregister(){}}),onSignInClosed:async()=>({unregister(){}})} as unknown as ReturnType<typeof createNativeMobileAdapters>;
 vi.stubGlobal("requestAnimationFrame",(fn:FrameRequestCallback)=>setTimeout(()=>fn(0),0));
 const host=document.createElement("div"),root=createRoot(host);document.body.append(host);
 try{
  await act(async()=>root.render(<LangProvider><MobileApp runtime={runtime} native={native}/></LangProvider>));
  expect(host.textContent).toContain("previously-visible");
  await act(async()=>host.querySelector<HTMLButtonElement>("button")!.click());
  expect(refreshes).toBe(2);expect(host.textContent).not.toContain("previously-visible");
  const calls=vi.mocked(runtime.call).mock.calls.map(c=>c[0]);expect(calls.indexOf("refreshCollections")).toBeLessThan(calls.indexOf("cachedTimeline"));
 }finally{await act(async()=>root.unmount());host.remove();vi.unstubAllGlobals();}
});
