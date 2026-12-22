import { useEffect, useState } from "react";
import type { TimelineItem } from "./contracts";
import type { MobileRuntime } from "./runtime";

export function MobileSlideshow({ photos, runtime, onClose }: {
  photos: TimelineItem[]; runtime: MobileRuntime; onClose: () => void;
}) {
  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(true);
  const [preview, setPreview] = useState<{ uid: string; url?: string }>();
  const uid = photos[index]?.uid;
  useEffect(() => {
    if (!uid) return;
    const controller = new AbortController();
    let urls: string[] = [];
    const load = async () => {
      try {
        const response = await runtime.call("getThumbnails", { uids: [uid] }, controller.signal) as { dataUrl: string }[];
        urls = response.map(row => row.dataUrl);
        if (controller.signal.aborted) runtime.releaseThumbnails(urls);
        else setPreview({ uid, url: urls[0] });
      } catch {
        if (!controller.signal.aborted) setPreview({ uid });
      }
    };
    void load();
    return () => {
      controller.abort();
      runtime.releaseThumbnails(urls);
    };
  }, [runtime, uid]);
  useEffect(() => {
    if (!playing || preview?.uid !== uid || photos.length < 2) return;
    const timer = window.setTimeout(() => setIndex(current => (current + 1) % photos.length), 3500);
    return () => window.clearTimeout(timer);
  }, [playing, photos.length, preview, uid]);
  return <section className="mobile-slideshow" role="dialog" aria-modal="true" aria-label="Slideshow">
    <header><span>{index + 1} / {photos.length}</span><button onClick={onClose}>Close</button></header>
    {preview?.uid === uid && preview?.url ? <img src={preview.url} alt={`Photo ${index + 1}`}/> :
      <p role="status">{preview?.uid === uid ? "Preview unavailable" : "Loading preview…"}</p>}
    <footer>
      <button onClick={() => setIndex((index + photos.length - 1) % photos.length)}>Previous</button>
      <button onClick={() => setPlaying(!playing)}>{playing ? "Pause" : "Play"}</button>
      <button onClick={() => setIndex((index + 1) % photos.length)}>Next</button>
    </footer>
  </section>;
}
