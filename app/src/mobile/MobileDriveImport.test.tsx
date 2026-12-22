// @vitest-environment happy-dom
import {act} from "react";
import {createRoot} from "react-dom/client";
import {expect,it,vi} from "vitest";
import {MobileDriveImport} from "./MobileDriveImport";
import type {MobileRuntime} from "./runtime";
(globalThis as Record<string,unknown>).IS_REACT_ACT_ENVIRONMENT=true;
it("navigates real folder pages, previews media, and reports partial import failures",async()=>{
 const updated=vi.fn(),release=vi.fn(),back=vi.fn();
 const runtime={releaseThumbnails:release,call:vi.fn(async(method:string,p:Record<string,unknown>={})=>{
  if(method==="driveFolder")return {uid:p.uid??"root",token:"cursor",done:!!p.token,items:p.uid==="folder"?[]:p.token?[{uid:"bad",name:"Failed.jpg",mime:"image/jpeg",folder:false}]:[{uid:"folder",name:"Holiday",mime:"",folder:true},{uid:"good",name:"Photo.jpg",mime:"image/jpeg",folder:false}]};
  if(method==="driveThumbnails")return (p.uids as string[]).map(uid=>({uid,dataUrl:"blob:"+uid}));
  if(method==="importDrivePhoto"){if(p.uid==="bad")throw Error("Upload failed");return {status:"uploaded",albumFailed:false};}
  return {};
 })} as unknown as MobileRuntime;
 const host=document.createElement("div"),root=createRoot(host);document.body.append(host);
 const button=(label:string)=>[...host.querySelectorAll("button")].find(b=>b.textContent?.includes(label))!;
 try{
  await act(async()=>root.render(<MobileDriveImport runtime={runtime} onBack={back} onUpdated={updated}/>));
  expect(host.querySelector('img')?.getAttribute("src")).toBe("blob:good");
  await act(async()=>button("Holiday").click());expect(host.textContent).toContain("No supported");expect(release).toHaveBeenCalledWith(["blob:good"]);
  await act(async()=>button("Back to parent").click());
  await act(async()=>button("Load more").click());
  await act(async()=>host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]').forEach(input=>input.click()));
  await act(async()=>button("Import selected").click());
  expect(host.textContent).toContain("Imported");expect(host.textContent).toContain("Failed · select to retry");expect(updated).toHaveBeenCalledTimes(1);
  expect(runtime.call).toHaveBeenCalledWith("importDrivePhoto",expect.objectContaining({uid:"good"}),expect.any(AbortSignal));
  expect(host.querySelectorAll<HTMLInputElement>('input:checked')).toHaveLength(1);
 }finally{await act(async()=>root.unmount());host.remove();}
 expect(runtime.call).toHaveBeenCalledWith("cancelDriveListing");
});
