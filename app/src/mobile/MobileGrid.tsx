import { readMobilePreferences, saveMobilePreferences } from "./preferences";
import {CloudIcon,CheckIcon,OfflinePinIcon} from "../components/icons";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useLang, useT, useTn } from "../lib/i18n";
import type { TimelineItem } from "./contracts";
import type { MobileRuntime } from "./runtime";

export function MobileGrid({
  grouping,
  header,
  items,
  runtime,
  onOpen,
  selected,
  offline,
  names,
  onActions,
  previewRef,
  preferCachedPreviews = false,
}: {
  grouping?: "day" | "month" | "year";
  header?: React.ReactNode;
  items: TimelineItem[];
  runtime: MobileRuntime;
  onOpen: (index: number) => void;
  selected?: ReadonlySet<string>;
  offline?: ReadonlySet<string>;
  names?: ReadonlyMap<string, string>;
  onActions?: (index: number) => void;
  previewRef?: { current: ReadonlyMap<string, string> };
  preferCachedPreviews?: boolean;
}) {
  const t = useT(), tn = useTn();
  const { lang } = useLang();
  const press = useRef<{ x: number; y: number; timer: number } | null>(null);
  const suppressClick = useRef<string | null>(null);
  const cancelPress = () => {
    if (press.current) window.clearTimeout(press.current.timer);
    press.current = null;
  };
  useEffect(() => cancelPress, []);
  const prefix = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const [layout, setLayout] = useState({ width: 350, height: 700, top: 0 });
  const [thumbs, setThumbs] = useState<Map<string, string>>(new Map());
  useLayoutEffect(() => {
    if (!previewRef) return;
    previewRef.current = thumbs;
    return () => { previewRef.current = new Map(); };
  }, [previewRef, thumbs]);
  const cache = useRef(new Map<string, string>());
  useEffect(() => {
    const element = scroller.current!;
    const observer = new ResizeObserver(() =>
      setLayout((old) => ({
        ...old,
        top: Math.max(0, element.scrollTop - (prefix.current?.offsetHeight ?? 0)),
        width: element.clientWidth,
        height: element.clientHeight,
      })),
    );
    observer.observe(element);
    if (prefix.current) observer.observe(prefix.current);
    return () => observer.disconnect();
  }, []);
  const [preferredColumns, setColumns] = useState(() => readMobilePreferences().columns);
  const columns = preferredColumns || Math.max(3, Math.floor(layout.width / 120));
  const inset = names ? 12 : grouping ? 15 : 0;
  const cell = Math.max(1, (layout.width - inset * 2 - (columns - 1) * 5) / columns);
  const height = names ? cell : cell * 1.22;
  const formatter = useMemo(() => new Intl.DateTimeFormat(lang, {
    year: "numeric", month: grouping === "year" ? undefined : "long",
    day: grouping === "day" ? "numeric" : undefined,
  }), [lang, grouping]);

  // Only adjacent captures belong together. Never reorder a custom album.
  const grid = useMemo(() => {
    const rows: {start:number; end:number; top:number; count:number}[] = [];
    const period = (item: TimelineItem) => {
      const d = new Date(item.captureTime);
      const year = d.getFullYear(), month = year * 12 + d.getMonth();
      return grouping === "year" ? year : grouping === "month" ? month : month * 32 + d.getDate();
    };
    let top = 0, start = 0;
    while (start < items.length) {
      let end = items.length;
      if (grouping) {
        const date = period(items[start]);
        end = start + 1;
        while (end < items.length && period(items[end]) === date) end++;
        top += 70;
      }
      for (let i = start; i < end; i += columns) {
        rows.push({start:i, end:Math.min(i + columns,end), top, count:grouping && i === start ? end - start : 0});
        top += height + 5;
      }
      start = end;
    }
    return {rows, top};
  }, [items, columns, height, grouping]);
  function rowAt(y:number) {
    let low = 0, high = grid.rows.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      if (grid.rows[mid].top + height < y) low = mid + 1;
      else high = mid;
    }
    return low;
  }
  const rows = grid.rows.slice(Math.max(0,rowAt(layout.top)-3), rowAt(layout.top + layout.height)+4);
  const first = rows[0]?.start ?? 0;
  const visible = items.slice(first, rows.at(-1)?.end ?? first);
  const positions = rows.flatMap(row => Array.from({length:row.end-row.start},(_,col)=>({
    position:"absolute" as const, top:row.top, left:col*(cell+5), width:cell, height,
  })));
  const key = visible.map((i) => i.uid).join("|");
  const pinch = useRef<number | null>(null);
  const anchor = useRef<{index:number; offset:number} | null>(null);
  useLayoutEffect(() => {
    const target = anchor.current;
    if (!target || !scroller.current) return;
    anchor.current = null;
    const row = grid.rows.find(r => r.end > target.index);
    if (row) scroller.current.scrollTop = row.top - target.offset;
  }, [grid]);
  useEffect(() => {
    const abort = new AbortController();
    const wanted = new Set(visible.map((i) => i.uid));
    const released: string[] = [];
    for (const [uid, url] of cache.current)
      if (!wanted.has(uid)) {
        released.push(url);
        cache.current.delete(uid);
      }
    runtime.releaseThumbnails(released);
    setThumbs(new Map(cache.current));
    async function readSaved(uids: string[]) {
      if (names) return;
      const missing = uids.filter(uid => !cache.current.has(uid));
      for (let offset = 0; offset < missing.length && !abort.signal.aborted; offset += 8) {
        try {
          const saved = await runtime.call("getCachedThumbnails",{uids:missing.slice(offset,offset+8)},abort.signal) as {uid:string;dataUrl:string}[];
          if (abort.signal.aborted) {runtime.releaseThumbnails(saved.map(row=>row.dataUrl));return;}
          for (const row of saved) cache.current.set(row.uid,row.dataUrl);
          setThumbs(new Map(cache.current));
        } catch {if(abort.signal.aborted)return;}
      }
    }
    async function verifyBatch(uids: string[]) {
      const verify = uids.filter(uid => !preferCachedPreviews || !cache.current.has(uid));
      if (!verify.length || abort.signal.aborted) return;
      try {
        const result = (await runtime.call(
          names ? "driveThumbnails" : "getThumbnails",
          { uids: verify },
          abort.signal,
        )) as { uid: string; dataUrl: string }[];
        if (abort.signal.aborted) {
          runtime.releaseThumbnails(result.map((r) => r.dataUrl));
          return;
        }
        for (const row of result) {
          const old=cache.current.get(row.uid);if(old && old!==row.dataUrl)runtime.releaseThumbnails([old]);
          cache.current.set(row.uid,row.dataUrl);
        }
        setThumbs(new Map(cache.current));
      } catch {
        if (abort.signal.aborted) return;
      }
    }
    void (async () => {
      // Start the first network batch while reading the remaining saved tiles.
      const uids = visible.map(item => item.uid);
      const first = uids.slice(0, 8);
      await readSaved(first);
      await Promise.all([verifyBatch(first), readSaved(uids.slice(8))]);
      for (let offset = 8; offset < uids.length && !abort.signal.aborted; offset += 8) {
        await verifyBatch(uids.slice(offset, offset + 8));
      }
    })();
    return () => abort.abort();
  }, [key, runtime, Boolean(names), preferCachedPreviews]);
  useEffect(
    () => () => {
      runtime.releaseThumbnails([...cache.current.values()]);
      cache.current.clear();
    },
    [runtime],
  );
  return (
    <div
      className="mobile-scroller"
      ref={scroller}
      style={{touchAction:names ? "auto" : "pan-x pan-y"}}
      onTouchStart={event => {
        if (names || event.touches.length !== 2) return;
        cancelPress();
        const [a,b] = Array.from(event.touches);
        pinch.current = Math.hypot(a.clientX-b.clientX,a.clientY-b.clientY);
      }}
      onTouchCancel={() => { pinch.current = null; }}
      onTouchEnd={() => { pinch.current = null; }}
      onTouchMove={event => {
        if (!pinch.current || event.touches.length !== 2) return;
        const [a,b] = Array.from(event.touches);
        const ratio = Math.hypot(a.clientX-b.clientX,a.clientY-b.clientY) / pinch.current;
        if (ratio > .8 && ratio < 1.25) return;
        pinch.current = null;
        const next = Math.min(6,Math.max(2,columns + (ratio < 1 ? 1 : -1)));
        if (next === columns) return;
        const y = (a.clientY+b.clientY)/2 - event.currentTarget.getBoundingClientRect().top;
        const row = grid.rows[rowAt(layout.top+y)];
        if (row) anchor.current = {index:row.start, offset:row.top-event.currentTarget.scrollTop};
        setColumns(next);
        saveMobilePreferences({columns:next});
      }}
      onScroll={(event) => {
        const top = Math.max(0, event.currentTarget.scrollTop - (prefix.current?.offsetHeight ?? 0));
        setLayout((old) => ({ ...old, top }));
      }}
    >
      <div ref={prefix}>{header}</div>
      <div style={{height:grid.top,position:"relative"}}>
        <div className="mobile-grid" style={{insetInline:inset}}>
          {rows.map(row => row.count > 0 && (
            <h2 key={"heading-"+row.start} className="mobile-period" style={{top:row.top-70}}>
              {formatter.format(items[row.start].captureTime)}
              <small>{tn("common.photoCount",row.count)}</small>
            </h2>
          ))}
          {visible.map((item, index) => (
            <button
              key={item.uid}
              className="mobile-tile" style={positions[index]}
              aria-pressed={selected ? selected.has(item.uid) : undefined}
              aria-label={names?.get(item.uid) ?? `${t(
                item.tags.includes(2) ? "mobile.openVideo" : "mobile.openPhoto",
                { number: first + index + 1 },
              )}${offline?.has(item.uid) ? " · Available offline" : ""}`}
              aria-haspopup={onActions ? "dialog" : undefined}
              onPointerDown={(event) => {
                cancelPress();
                suppressClick.current = null;
                if (!onActions || event.button !== 0) return;
                press.current = {
                  x: event.clientX, y: event.clientY,
                  timer: window.setTimeout(() => {
                    press.current = null;
                    suppressClick.current = item.uid;
                    onActions(first + index);
                  }, 500),
                };
              }}
              onPointerMove={(event) => {
                const start = press.current;
                if (start && Math.hypot(start.x - event.clientX, start.y - event.clientY) > 10) cancelPress();
              }}
              onPointerUp={cancelPress}
              onPointerCancel={cancelPress}
              onPointerLeave={cancelPress}
              onContextMenu={(event) => {
                if (!onActions) return;
                event.preventDefault();
                cancelPress();
                if (suppressClick.current === item.uid) return;
                suppressClick.current = item.uid;
                onActions(first + index);
              }}
              onClick={(event) => {
                if (event.detail > 0 && suppressClick.current === item.uid) return;
                onOpen(first + index);
              }}
            >
              {thumbs.get(item.uid) && (
                <img src={thumbs.get(item.uid)} alt="" decoding="async" />
              )}
              {names && <span className="mobile-drive-filename">{names.get(item.uid)}</span>}
              {selected && (
                <span className="mobile-selected" data-selected={selected.has(item.uid)} aria-hidden="true">
                  {selected.has(item.uid) ? <CheckIcon size={18}/> : null}
                </span>
              )}
              {!names && offline && !offline.has(item.uid) && <span className="mobile-cloud" aria-hidden="true"><CloudIcon size={14} filled/></span>}
              {offline?.has(item.uid) && <span className="mobile-offline-badge" role="img" aria-label="Available offline" title="Available offline"><OfflinePinIcon size={21}/></span>}
              {item.tags.includes(2) && (
                <span className="mobile-type" aria-hidden="true">
                  ▶
                </span>
              )}
              {item.tags.includes(0) && (
                <span className="mobile-favourite" aria-hidden="true">
                  ♥
                </span>
              )}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
