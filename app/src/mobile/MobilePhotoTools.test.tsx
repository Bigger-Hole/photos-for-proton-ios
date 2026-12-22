// @vitest-environment happy-dom
import {act} from "react";
import {createRoot} from "react-dom/client";
import {expect,it,vi} from "vitest";
import {MobilePhotoTools} from "./MobilePhotoTools";
(globalThis as Record<string,unknown>).IS_REACT_ACT_ENVIRONMENT=true;
it("opens one icon panel at a time, focuses search and clears without a scrolling option strip",async()=>{
 const host=document.createElement("div"),root=createRoot(host),clear=vi.fn();document.body.append(host);
 const button=(name:string)=>host.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!;
 try{
  await act(async()=>root.render(<MobilePhotoTools active onClear={clear} search={<input autoFocus type="search"/>} filters={<select aria-label="Media"><option>All</option></select>} date={<input type="date"/>} sort={<select aria-label="Sort photos"><option>Newest</option></select>}/>));
  expect(host.querySelectorAll(".mobile-photo-toolbar > button")).toHaveLength(5);
  expect(host.querySelector("input")).toBeNull();
  await act(async()=>button("Search").click());expect(document.activeElement).toBe(host.querySelector('input[type="search"]'));
  await act(async()=>button("Filter").click());expect(host.querySelector('input[type="search"]')).toBeNull();expect(button("Filter").getAttribute("aria-expanded")).toBe("true");
  await act(async()=>button("Clear filters").click());expect(clear).toHaveBeenCalledOnce();expect(host.querySelectorAll('[aria-expanded="true"]')).toHaveLength(0);
  await act(async()=>button("Date").click());expect(host.querySelector('input[type="date"]')).not.toBeNull();
  await act(async()=>document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true})));expect(host.querySelector('input[type="date"]')).toBeNull();
 }finally{await act(async()=>root.unmount());host.remove();}
});
