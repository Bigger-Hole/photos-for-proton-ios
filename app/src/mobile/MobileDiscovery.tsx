import { useEffect, useMemo, useRef, useState } from "react";
import type { TimelineItem } from "./contracts";
import type { MobileRuntime } from "./runtime";

export type PhotoGroup = { title: string; uids: string[] };
type Finding = { terms: string[]; people: number[]; digest?: string };
type ScanKind = "visual" | "duplicates";

const equivalents: Record<string, string> = {
  dogs: "dog", puppies: "dog", puppy: "dog", cats: "cat", kitten: "cat", kittens: "cat",
  beaches: "beach", oceans: "ocean", mountains: "mountain", woods: "forest",
  automobiles: "car", automobile: "car", cars: "car", flowers: "flower", meals: "food",
};
const filler = new Set("a an the and of at in on with my me show find photo photos picture pictures taken from".split(" "));

export function visualTerms(query: string) {
  return (query.toLowerCase().match(/[a-z]+/g) ?? [])
    .filter(word => !filler.has(word))
    .map(word => equivalents[word] ?? word);
}

export function matchesVisual(query: string, labels: string[]) {
  const required = visualTerms(query);
  const available = new Set(labels.flatMap(visualTerms));
  return required.length > 0 && required.every(word => available.has(word));
}

export function useMobileDiscovery(runtime: MobileRuntime, items: TimelineItem[]) {
  const [findings, setFindings] = useState<ReadonlyMap<string, Finding>>(new Map());
  const [status, setStatus] = useState<{ kind: ScanKind; done: number; total: number; failed: number; indexed?: number }>();
  const [running, setRunning] = useState(false);
  const request = useRef<AbortController | null>(null);
  const scanId = useRef(crypto.randomUUID());
  const allowed = useMemo(() => new Set(items.map(item => item.uid)), [items]);
  useEffect(() => () => {
    request.current?.abort();
  }, [runtime]);
  useEffect(() => {
    setFindings(previous => {
      const filtered = new Map([...previous].filter(([uid]) => allowed.has(uid)));
      return filtered.size === previous.size ? previous : filtered;
    });
  }, [allowed]);

  async function scan(kind: ScanKind) {
    if (request.current) return;
    const controller = new AbortController();
    const { signal } = controller;
    request.current = controller;
    const candidates = kind === "visual" ? items.filter(item => !item.tags.includes(2)) : items;
    if (kind === "visual") scanId.current = crypto.randomUUID();
    const group = scanId.current;
    setFindings(previous => new Map([...previous].map(([uid, value]) => [
      uid, kind === "visual" ? { ...value, people: [], terms: [] } : { ...value, digest: undefined },
    ])));
    setRunning(true);
    let done = 0;
    let failed = 0;
    setStatus({ kind, done, total: candidates.length, failed });
    try {
      if (kind === "duplicates") {
        const sizes = new Map<string, number>();
        const counts = new Map<number, number>();
        for (let i = 0; i < candidates.length && !signal.aborted; i += 40) {
          const uids = candidates.slice(i, i + 40).map(item => item.uid);
          try {
            const rows = await runtime.call("getMetadata", {uids}, signal) as {uid:string; originalSize?:number}[];
            for (const {uid, originalSize} of rows) {
              if (originalSize && Number.isSafeInteger(originalSize) && originalSize > 0) sizes.set(uid, originalSize);
            }
          } catch {
            // Missing byte counts are measured during hashing below.
          }
          if (!signal.aborted) setStatus({kind, done, failed, total:candidates.length, indexed:Math.min(i+40,candidates.length)});
        }
        for (const size of sizes.values()) counts.set(size, (counts.get(size) ?? 0) + 1);
        async function compare(batch: TimelineItem[]) {
          const matches = new Map<string, string>();
          let cursor = 0;
          async function worker() {
            while (!signal.aborted && cursor < batch.length) {
              const {uid} = batch[cursor++];
              try {
                const {digest,size} = await runtime.call("getOriginalDigest", {uid}, signal) as {digest:string;size:number};
                if (!digest) throw new Error("Digest unavailable");
                if (!sizes.has(uid)) counts.set(size, (counts.get(size) ?? 0) + 1);
                matches.set(uid, digest);
              } catch {
                if (!signal.aborted) failed++;
              }
              if (!signal.aborted) setStatus({kind, done:++done, total:candidates.length, failed});
            }
          }
          await Promise.all([worker(),worker()]);
          if (!signal.aborted && matches.size) setFindings(previous => {
            const next = new Map(previous);
            for (const [uid,digest] of matches) next.set(uid,{terms:[], people:[], ...next.get(uid), digest});
            return next;
          });
        }
        // Compare unknown lengths first so they can also match a unique known length.
        await compare(candidates.filter(item => !sizes.has(item.uid)));
        const possible = candidates.filter(item => (counts.get(sizes.get(item.uid)!) ?? 0) > 1);
        if (signal.aborted) return;
        done = candidates.length - possible.length;
        setStatus({kind, done, total:candidates.length, failed});
        for (let i = 0; i < possible.length && !signal.aborted; i += 40) await compare(possible.slice(i,i+40));
        return;
      }
      for (const item of candidates) {
        if (signal.aborted) break;
        try {
          let result: Partial<Finding>;
          const previews = await runtime.call("getThumbnails", { uids: [item.uid], analysis: true }, signal) as { dataUrl: string }[];
          try {
            if (!previews[0]?.dataUrl) throw new Error("Preview unavailable");
            const blob = await (await fetch(previews[0].dataUrl, { signal })).blob();
            if (blob.size > 1_500_000) throw new Error("Preview too large");
            const encoded = await new Promise<string>((resolve, reject) => {
              const reader = new FileReader();
              reader.onerror = reject;
              reader.onload = () => resolve(String(reader.result).split(",")[1]);
              reader.readAsDataURL(blob);
            });
            signal.throwIfAborted();
            result = await runtime.call("analysePreview", { encoded, group }, signal) as Pick<Finding, "terms" | "people">;
          } finally {
            runtime.releaseThumbnails(previews.map(preview => preview.dataUrl));
          }
          if (!signal.aborted) setFindings(previous => new Map(previous).set(item.uid, {
            terms: [], people: [], ...previous.get(item.uid), ...result,
          }));
        } catch {
          if (!signal.aborted) failed++;
        }
        if (!signal.aborted) setStatus({ kind, done: ++done, total: candidates.length, failed });
      }
    } finally {
      if (request.current === controller) {
        request.current = null;
        setRunning(false);
      }
    }
  }

  const groups = useMemo(() => {
    const people = new Map<number, string[]>();
    const duplicates = new Map<string, string[]>();
    function add<Key>(map: Map<Key, string[]>, key: Key, uid: string) {
      const existing = map.get(key);
      if (existing) existing.push(uid);
      else map.set(key, [uid]);
    }
    for (const [uid, finding] of findings) {
      if (!allowed.has(uid)) continue;
      for (const id of finding.people) add(people, id, uid);
      if (finding.digest) add(duplicates, finding.digest, uid);
    }
    const themes = [
      { title: "Pets", words: ["dog", "cat", "pet"] },
      { title: "Outdoors", words: ["beach", "forest", "mountain", "lake", "waterfall"] },
      { title: "Around the Table", words: ["food", "meal", "cake", "restaurant"] },
    ];
    return {
      people: [...people].sort((a,b) => b[1].length - a[1].length).map(([id, uids]) => ({ title: `Person ${id}`, uids })),
      duplicates: [...duplicates.values()].filter(uids => uids.length > 1).map((uids, index) => ({ title: `Duplicate group ${index + 1}`, uids })),
      memories: themes.map(({ title, words }) => ({
        title, uids: [...findings].filter(([uid, finding]) => allowed.has(uid) && words.some(word => matchesVisual(word, finding.terms))).map(([uid]) => uid),
      })).filter(group => group.uids.length > 1),
    };
  }, [allowed, findings]);

  return { findings, groups, status, running, scan, stop: () => request.current?.abort() };
}

export function ScanControls({ discovery, kind, offline }: {
  discovery: ReturnType<typeof useMobileDiscovery>; kind: ScanKind; offline: boolean;
}) {
  const { running, status, scan, stop } = discovery;
  return <div className="mobile-feature-tools">
    <button disabled={offline || running} onClick={() => void scan(kind)}>
      {kind === "visual" ? "Analyse photos on this device" : "Find exact duplicates"}
    </button>
    {kind === "duplicates" && !running && <small>Downloads originals with matching or unknown sizes to compare contents. Review matches before removing any copy.</small>}
    {running && status?.kind === kind && <button onClick={stop}>Stop scan</button>}
    {status?.kind === kind && <small role="status">
      {status.indexed !== undefined ? `Reading sizes · ${status.indexed} of ${status.total}` : `${status.done} of ${status.total} checked`}{status.failed ? ` · ${status.failed} unavailable` : ""}
    </small>}
  </div>;
}
