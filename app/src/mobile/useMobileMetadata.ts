import { useEffect, useMemo, useRef, useState } from "react";
import type { MobileRuntime } from "./runtime";
import type { TimelineItem } from "./contracts";
export type MobilePhotoMetadata = {
  uid: string;
  name: string;
  mediaType: string;
  size: number;
  geo: [number, number] | null;
  camera: string | null;
};
/** Read names and places only when a screen needs them; discard the entire index with the unlocked UI. */
export function useMobileMetadata(
  items: TimelineItem[],
  runtime: MobileRuntime,
  enabled: boolean,
) {
  const cache = useRef(new Map<string, MobilePhotoMetadata>()),
    attempted = useRef(new Set<string>());
  const [revision, setRevision] = useState(0),
    [reading, setReading] = useState(false),
    [failed, setFailed] = useState(false);
  const key = useMemo(() => enabled ? items.map((item) => item.uid).join("|") : "", [enabled, items]);
  const done = useMemo(() => items.filter(item => attempted.current.has(item.uid)).length, [items, revision]);
  useEffect(() => {
    if (!enabled) {
      setReading(false);
      return;
    }
    const abort = new AbortController();
    const missing = items
      .filter((item) => !attempted.current.has(item.uid))
      .map((item) => item.uid);
    setReading(!!missing.length);
    setFailed(false);
    void (async () => {
      let lastPublished = -Infinity;
      let unpublished = false;
      for (let offset = 0; offset < missing.length; offset += 40) {
        if (abort.signal.aborted) break;
        const uids = missing.slice(offset, offset + 40);
        try {
          const rows = (await runtime.call(
            "getMetadata",
            { uids },
            abort.signal,
          )) as MobilePhotoMetadata[];
          if (abort.signal.aborted) break;
          for (const row of rows) cache.current.set(row.uid, row);
          for (const uid of uids) attempted.current.add(uid);
          unpublished = true;
          const now = performance.now();
          if (now - lastPublished >= 80) {
            setRevision((v) => v + 1);
            lastPublished = now;
            unpublished = false;
          }
        } catch {
          if (abort.signal.aborted) break;
          setFailed(true);
          break;
        }
      }
      if (!abort.signal.aborted) {
        if (unpublished) setRevision(v => v + 1);
        setReading(false);
      }
    })();
    return () => abort.abort();
  }, [key, enabled, runtime]);
  return {
    rename(uid: string, name: string) {
      const previous=cache.current.get(uid);
      if(previous){cache.current.set(uid,{...previous,name});setRevision(value=>value+1);}
    },
    byUid: cache.current,
    revision,
    reading,
    failed,
    done,
    total: items.length,
  };
}
