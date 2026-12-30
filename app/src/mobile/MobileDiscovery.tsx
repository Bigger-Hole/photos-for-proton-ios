import { useEffect, useMemo, useRef, useState } from "react";
import type { TimelineItem } from "./contracts";
import type { MobileRuntime } from "./runtime";

export type PhotoGroup = { title: string; uids: string[] };
type Finding = { terms: string[]; digest?: string };
type ScanKind = "visual" | "duplicates";

const equivalents: Record<string, string> = {
  birds: "bird", horses: "horse", bikes: "bicycle", bike: "bicycle", bicycles: "bicycle",
  trees: "tree", forests: "forest", lakes: "lake", sunsets: "sunset", buildings: "building",
  planes: "airplane", aeroplane: "airplane", airplanes: "airplane", boats: "boat",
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
  type Saved = Pick<Finding, "terms"> & { captureTime: number };
  const cache = useRef(new Map<string, Saved>());
  const [ready, setReady] = useState(false);
  const [storageError, setStorageError] = useState(false);
  const writable = useRef(false);
  useEffect(() => {
    let active = true;
    const group = crypto.randomUUID();
    scanId.current = group;
    cache.current.clear();
    writable.current = false;
    setReady(false);
    setFindings(new Map());
    void runtime.call("loadVisualIndex", { group }).then(value => {
      if (!active) return;
      const rows = new Map<string, Saved>(JSON.parse(String(value)));
      cache.current = rows;
      writable.current = true;
      setStorageError(false);
    }).catch(() => { if (active) setStorageError(true); })
      .finally(() => { if (active) setReady(true); });
    return () => { active = false; request.current?.abort(); };
  }, [runtime]);
  useEffect(() => {
    if (!ready) return;
    setFindings(previous => {
      const next = new Map<string, Finding>();
      for (const item of items) {
        const saved = cache.current.get(item.uid);
        const digest = previous.get(item.uid)?.digest;
        if (saved?.captureTime === item.captureTime && !item.tags.includes(2)) next.set(item.uid, { ...saved, digest });
        else if (digest) next.set(item.uid, { terms: [], digest });
      }
      return next;
    });
  }, [items, ready]);

  async function scan(kind: ScanKind) {
    if (request.current) return;
    const controller = new AbortController();
    const { signal } = controller;
    request.current = controller;
    const candidates = kind === "visual" ? items.filter(item => !item.tags.includes(2) && cache.current.get(item.uid)?.captureTime !== item.captureTime) : items;
    let pending = 0;
    async function checkpoint() {
      if (!pending || !writable.current || group !== scanId.current) return;
      pending = 0;
      try {
        await runtime.call("saveVisualIndex", { group, value: JSON.stringify([...cache.current]) });
        setStorageError(false);
      } catch { setStorageError(true); }
    }
    const group = scanId.current;
    if (kind === "duplicates") setFindings(previous => new Map([...previous].map(([uid, value]) => [
      uid, { ...value, digest: undefined },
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
            for (const [uid,digest] of matches) next.set(uid,{terms:[], ...next.get(uid), digest});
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
          const previews = await runtime.call("getThumbnails", { uids: [item.uid], analysis: true }, signal) as { dataUrl: string }[];
          const encoded = previews[0]?.dataUrl.split(";base64,")[1];
          if (!encoded || encoded.length > 2_000_000) throw new Error("Preview unavailable");
          signal.throwIfAborted();
          const result = await runtime.call("analysePreview", { encoded, group }, signal) as Pick<Finding, "terms">;
          if (!signal.aborted) {
            cache.current.set(item.uid, { ...result, captureTime: item.captureTime });
            setFindings(previous => new Map(previous).set(item.uid, { ...previous.get(item.uid), ...result }));
            if (++pending >= 50 || done === 0) await checkpoint();
          }
        } catch {
          if (!signal.aborted) failed++;
        }
        if (!signal.aborted) setStatus({ kind, done: ++done, total: candidates.length, failed });
      }
    } finally {
      await checkpoint();
      if (request.current === controller) {
        request.current = null;
        setRunning(false);
      }
    }
  }

  const groups = useMemo(() => {
    const duplicates = new Map<string, string[]>();
    function add<Key>(map: Map<Key, string[]>, key: Key, uid: string) {
      const existing = map.get(key);
      if (existing) existing.push(uid);
      else map.set(key, [uid]);
    }
    for (const [uid, finding] of findings) {
      if (!allowed.has(uid)) continue;
      if (finding.digest) add(duplicates, finding.digest, uid);
    }
    const themes = [
      { title: "Pets", words: ["dog", "cat", "pet"] },
      { title: "Outdoors", words: ["beach", "forest", "mountain", "lake", "waterfall"] },
      { title: "Around the Table", words: ["food", "meal", "cake", "restaurant"] },
    ];
    return {
      duplicates: [...duplicates.values()].filter(uids => uids.length > 1).map((uids, index) => ({ title: `Duplicate group ${index + 1}`, uids })),
      memories: themes.map(({ title, words }) => ({
        title, uids: [...findings].filter(([uid, finding]) => allowed.has(uid) && words.some(word => matchesVisual(word, finding.terms))).map(([uid]) => uid),
      })).filter(group => group.uids.length > 1),
    };
  }, [allowed, findings]);

  return { findings, groups, status, running, ready, storageError, scan, stop: () => request.current?.abort() };
}

export function ScanControls({ discovery, kind, offline }: {
  discovery: ReturnType<typeof useMobileDiscovery>; kind: ScanKind; offline: boolean;
}) {
  const { running, status, scan, stop } = discovery;
  const visual = kind === "visual";
  return <div className="mobile-feature-tools mobile-scan">
    <div>
      <strong>{visual ? "Objects and scenes (Beta)" : "Exact duplicates"}</strong>
      <small>{visual ? discovery.storageError ? "Could not save results. This scan is available until lock."
        : "Find objects and scenes. Results are encrypted on this device. Only new photos need scanning."
        : "Compares originals with matching or unknown sizes. Review matches before deleting."}</small>
    </div>
    {running && status?.kind === kind ? <button onClick={stop}>Stop scan</button> :
      <button disabled={offline || running || (visual && !discovery.ready)} onClick={() => void scan(kind)}>
        {visual ? "Analyse photos" : "Find exact duplicates"}
      </button>}
    {status?.kind === kind && <small role="status">
      {status.indexed !== undefined ? `Reading sizes · ${status.indexed} of ${status.total}` : `${status.done} of ${status.total} checked`}{status.failed ? ` · ${status.failed} unavailable` : ""}
    </small>}
  </div>;
}

export function VisualSuggestions({ findings, query, onSelect }: {
  findings: ReadonlyMap<string, Finding>;
  query: string;
  onSelect: (term: string) => void;
}) {
  const terms = useMemo(() => {
    const counts = new Map<string, number>();
    for (const finding of findings.values()) {
      const labels = finding.terms.map(term => term.replaceAll("_", " ").toLowerCase().trim());
      for (const label of new Set(labels)) {
        if (visualTerms(label).length) counts.set(label, (counts.get(label) ?? 0) + 1);
      }
    }
    return [...counts].sort((a, b) => b[1] - a[1]).map(([label]) => label);
  }, [findings]);
  const text = query.trim().toLowerCase();
  const suggestions = terms.filter(term => term !== text && term.startsWith(text)).slice(0, 8);
  if (!suggestions.length) return null;
  return <div className="mobile-visual-terms" role="group" aria-label="Objects and scenes (Beta)">
    {suggestions.map(term => <button key={term} onClick={() => onSelect(term)}>{term}</button>)}
  </div>;
}
