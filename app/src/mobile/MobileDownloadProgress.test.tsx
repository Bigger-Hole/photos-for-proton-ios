// @vitest-environment happy-dom
import {act} from "react";
import {createRoot} from "react-dom/client";
import {expect,it} from "vitest";
import {MobileDownloadProgress,formatDownloadSize,type DownloadProgress} from "./MobileDownloadProgress";
(globalThis as Record<string,unknown>).IS_REACT_ACT_ENVIRONMENT=true;
it("shows actual progress, stays indeterminate for unknown sizes, and waits for verification before 100%",async()=>{
 const host=document.createElement("div"),root=createRoot(host);
 const render=async(progress:DownloadProgress|null)=>act(async()=>root.render(<MobileDownloadProgress progress={progress}/>));
 try{
  await render(null);expect(host.querySelector("progress")!.hasAttribute("value")).toBe(false);
  await render({downloaded:50,total:100,verified:false});expect(host.querySelector("progress")!.value).toBe(50);
  await render({downloaded:100,total:100,verified:false});expect(host.querySelector("progress")!.value).toBe(99);expect(host.textContent).toContain("Verifying");
  await render({downloaded:100,total:100,verified:true});expect(host.querySelector("progress")!.value).toBe(100);
  await render({downloaded:NaN,total:Infinity,verified:false});expect(host.querySelector("progress")!.hasAttribute("value")).toBe(false);expect(host.textContent).not.toContain("NaN");
 }finally{await act(async()=>root.unmount());}
});

it("uses only MB/GB labels, including small, invalid and large sizes",()=>{
 expect(formatDownloadSize(1024**2*1.5)).toBe("1.5 MB");
 expect(formatDownloadSize(1024**3*2.25)).toBe("2.25 GB");
 expect(formatDownloadSize(0)).toBe("0.0 MB");
 expect(formatDownloadSize(Infinity)).toBe("0.0 MB");
});
