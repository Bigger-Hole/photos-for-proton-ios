import { useEffect, useRef, useState } from "react";
import { ImageIcon } from "../components/icons";
import type { MobileRuntime } from "./runtime";

export function MobileCover({uid,runtime}:{uid?:string|null;runtime:MobileRuntime}) {
  const holder = useRef<HTMLSpanElement>(null);
  const [url,setUrl] = useState("");
  useEffect(() => {
    setUrl("");
    if (!uid || !holder.current) return;
    const controller = new AbortController();
    let urls:string[] = [];
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry=>entry.isIntersecting)) return;
      observer.disconnect();
      void runtime.call("getThumbnails",{uids:[uid]},controller.signal).then(result=>{
        const rows = result as {uid:string;dataUrl:string}[];
        urls = rows.map(row=>row.dataUrl);
        if (controller.signal.aborted) runtime.releaseThumbnails(urls);
        else setUrl(rows.find(row=>row.uid===uid)?.dataUrl ?? "");
      }).catch(()=>{ /* Keep the placeholder offline. */ });
    },{rootMargin:"160px"});
    observer.observe(holder.current);
    return () => {
      observer.disconnect();
      controller.abort();
      if (urls.length) runtime.releaseThumbnails(urls);
    };
  },[uid,runtime]);
  return <span ref={holder} className="mobile-cover" aria-hidden="true">
    {url ? <img alt="" src={url}/> : <ImageIcon size={28}/>}
  </span>;
}
