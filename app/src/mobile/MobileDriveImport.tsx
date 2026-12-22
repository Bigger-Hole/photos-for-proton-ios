import { useEffect, useRef, useState } from "react";
import type { MobileRuntime } from "./runtime";
import type { DriveImportNode } from "./proton/driveImport";
type Folder = { uid?: string; name: string };
type Page = { uid: string; token: string; done: boolean; items: DriveImportNode[] };
export function MobileDriveImport({runtime, albumUid, onBack, onUpdated}: {runtime: MobileRuntime; albumUid?: string; onBack: () => void; onUpdated: () => void}) {
  const [path, setPath] = useState<Folder[]>([{name: "My files"}]);
  const [items, setItems] = useState<DriveImportNode[]>([]);
  const [thumbs, setThumbs] = useState<Record<string,string>>({});
  const [selected, setSelected] = useState(new Set<string>());
  const [page, setPage] = useState<Page | null>(null);
  const [loading, setLoading] = useState(false), [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [results, setResults] = useState<Record<string,string>>({});
  const request = useRef<AbortController | null>(null), imports = useRef<AbortController | null>(null);
  const urls = useRef<string[]>([]), mounted = useRef(true);
  function release() { runtime.releaseThumbnails(urls.current); urls.current = []; }
  async function load(next: Folder[], token?: string) {
    request.current?.abort();
    const abort = new AbortController(); request.current = abort;
    setLoading(true); setError("");
    if (!token) { release(); setThumbs({}); setItems([]); setSelected(new Set()); setResults({}); setPage(null); }
    try {
      const result = await runtime.call("driveFolder", {uid: next.at(-1)?.uid, token}, abort.signal) as Page;
      if (abort.signal.aborted || !mounted.current) return;
      setPath(next.length === 1 ? [{name: "My files", uid: result.uid}] : next);
      setPage(result); setItems(old => token ? [...old, ...result.items] : result.items);
      const media = result.items.filter(row => !row.folder);
      for (let i=0; i<media.length; i+=8) {
        if (abort.signal.aborted) return;
        try {
          const previews = await runtime.call("driveThumbnails", {uids: media.slice(i,i+8).map(row=>row.uid)}, abort.signal) as {uid:string;dataUrl:string}[];
          if (abort.signal.aborted || !mounted.current) { runtime.releaseThumbnails(previews.map(row=>row.dataUrl)); return; }
          urls.current.push(...previews.map(row=>row.dataUrl));
          setThumbs(old => ({...old, ...Object.fromEntries(previews.map(row=>[row.uid,row.dataUrl]))}));
        } catch { if (abort.signal.aborted) return; /* A missing preview must not hide an importable item. */ }
      }
    } catch { if (!abort.signal.aborted && mounted.current) setError("Could not load this folder. Check your connection and retry."); }
    finally { if (!abort.signal.aborted && mounted.current) setLoading(false); }
  }
  useEffect(() => {
    mounted.current = true; void load([{name:"My files"}]);
    return () => { mounted.current = false; request.current?.abort(); imports.current?.abort(); release(); void runtime.call("cancelDriveListing").catch(()=>{}); };
  }, [runtime]);
  async function start() {
    if (busy) return;
    const abort = new AbortController(); imports.current = abort; setBusy(true);
    for (const uid of selected) {
      if (abort.signal.aborted || !mounted.current) break;
      setResults(old=>({...old,[uid]:"Importing…"}));
      try {
        const result = await runtime.call("importDrivePhoto", {uid,skipDuplicates:true,albumUid}, abort.signal) as {status:"uploaded"|"skipped";albumFailed:boolean};
        if (!mounted.current) break;
        setResults(old=>({...old,[uid]:(result.status === "uploaded" ? "Imported" : "Already in Photos") + (result.albumFailed ? " · Could not add to album" : "")}));
        setSelected(old=>{const copy=new Set(old);copy.delete(uid);return copy;});
        onUpdated();
      } catch { if (mounted.current) setResults(old=>({...old,[uid]:abort.signal.aborted ? "Cancelled · check Photos before retrying" : "Failed · select to retry"})); }
    }
    if (mounted.current) setBusy(false);
  }
  return <section aria-label="Import from Proton Drive">
    <h3>Import from Proton Drive</h3><p>Select photos or MP4 / QuickTime videos from My files. Originals stay in Drive.</p>
    <nav aria-label="Folder path">{path.map((folder,index)=><button key={index} disabled={busy || loading || index===path.length-1} onClick={()=>void load(path.slice(0,index+1))}>{folder.name}</button>)}</nav>
    {path.length>1 && <button disabled={busy || loading} onClick={()=>void load(path.slice(0,-1))}>Back to parent folder</button>}
    {loading && <p role="status">Loading previews…</p>}{error && <p role="alert">{error}<button disabled={busy || loading} onClick={()=>void load(path)}>Retry</button></p>}
    {!loading && !error && !items.length && <p>No supported photos or videos in this folder.</p>}
    <ul className="mobile-drive-grid">{items.map(item=><li key={item.uid}>{item.folder ? <button disabled={busy || loading} onClick={()=>void load([...path,{uid:item.uid,name:item.name}])}>📁 {item.name}</button> : <label>{thumbs[item.uid] && <img src={thumbs[item.uid]} alt="" />}<input type="checkbox" disabled={busy} checked={selected.has(item.uid)} onChange={()=>setSelected(old=>{const copy=new Set(old);copy.has(item.uid)?copy.delete(item.uid):copy.add(item.uid);return copy;})}/>{item.mime.startsWith("video/") ? "Video · " : ""}{item.name}<small role="status">{results[item.uid]}</small></label>}</li>)}</ul>
    {page && !page.done && <button disabled={loading || busy} onClick={()=>void load(path,page.token)}>Load more</button>}
    {busy ? <button onClick={()=>imports.current?.abort()}>Cancel import</button> : <button disabled={!selected.size || loading} onClick={()=>void start()}>Import selected ({selected.size})</button>}
    <button onClick={()=>{request.current?.abort();imports.current?.abort();onBack();}}>Back to import options</button>
  </section>;
}
