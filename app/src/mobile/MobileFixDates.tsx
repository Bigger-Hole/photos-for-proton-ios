import { useMemo, useState } from "react";
import { dateProblem } from "../lib/fixDates";
import { useT, useTn } from "../lib/i18n";
import type { TimelineItem } from "./contracts";
import type { MobileRuntime } from "./runtime";
import type { useMobileMetadata } from "./useMobileMetadata";
import { MobileBulkDates } from "./MobileEditTools";

const pageSize = 50;
const dateText = (ms: number) => new Date(ms).toLocaleString();

export function MobileFixDates({ items, metadata, runtime, offline, onSaved }: {
  items: TimelineItem[];
  metadata: ReturnType<typeof useMobileMetadata>;
  runtime: MobileRuntime;
  offline: boolean;
  onSaved: () => void;
}) {
  const t = useT(), tn = useTn();
  const [kept, setKept] = useState(new Set<string>());
  const [picked, setPicked] = useState(new Set<string>());
  const [limit, setLimit] = useState(pageSize);
  const [editing, setEditing] = useState<{photos: TimelineItem[]; names?: Map<string, number>}>();
  const { byUid, revision, failed, reading, done, total } = metadata;
  const rows = useMemo(() => items.flatMap(photo => {
    if (kept.has(photo.uid) || photo.tags.some(tag => tag === 2 || tag === 3)) return [];
    const name = byUid.get(photo.uid)?.name;
    const problem = dateProblem(photo.captureTime, name ?? null);
    return problem ? [{ photo, name, problem }] : [];
  }), [items, kept, byUid, revision]);
  const selected = rows.filter(row => picked.has(row.photo.uid));
  function edit(batch: typeof rows) {
    const names = new Map<string, number>();
    for (const {photo, problem} of batch) if (problem.kind === "name") names.set(photo.uid, problem.nameMs);
    setEditing({photos: batch.map(row => row.photo), names: names.size === batch.length ? names : undefined});
  }
  function keep(batch: typeof rows) {
    const next = new Set(kept), rest = new Set(picked);
    for (const {photo} of batch) {
      next.add(photo.uid);
      rest.delete(photo.uid);
    }
    setKept(next);
    setPicked(rest);
  }
  if (offline) return <p className="mobile-feature-notice">Connect to check and correct photo dates.</p>;
  return <div className="mobile-page">
    <p>{t("fixDates.hint")} Only still photos can be corrected. Kept dates are hidden until you leave this page.</p>
    {reading && <p role="status">{t("fixDates.reading", {done, total})}</p>}
    {(failed || (!reading && items.some(item => !byUid.has(item.uid)))) &&
      <p role="alert">Some filenames could not be checked.</p>}
    {!reading && !failed && !rows.length && items.every(item => byUid.has(item.uid)) && <p>{t("fixDates.empty")}</p>}
    {!!rows.length && <div className="mobile-feature-tools">
      <button onClick={() => setPicked(selected.length === rows.length ? new Set() : new Set(rows.map(row => row.photo.uid)))}>
        {t(selected.length === rows.length ? "fixDates.pickNone" : "fixDates.pickAll")}
      </button>
      {!!selected.length && <>
        <button onClick={() => edit(selected)}>{t("fixDates.changePicked", {count: selected.length})}</button>
        <button onClick={() => keep(selected)}>{t("fixDates.keepPicked", {count: selected.length})}</button>
      </>}
    </div>}
    {rows.slice(0, limit).map(row => {
      const {photo, name, problem} = row;
      const date = dateText(photo.captureTime);
      return <div key={photo.uid} className="mobile-feature-tools mobile-date-row">
        <label><input type="checkbox" checked={picked.has(photo.uid)} onChange={() => {
          const next = new Set(picked);
          if (next.has(photo.uid)) next.delete(photo.uid);
          else next.add(photo.uid);
          setPicked(next);
        }}/> {name || photo.uid}</label>
        <small>{problem.kind === "none" ? t("fixDates.noDate") : problem.kind === "future"
          ? t("fixDates.future", {date}) : t("fixDates.byName", {date, name: dateText(problem.nameMs)})}</small>
        <button onClick={() => keep([row])}>{t("fixDates.keep")}</button>
        <button onClick={() => edit([row])}>{t(problem.kind === "name" ? "fixDates.useName" : "dateEdit.title")}</button>
      </div>;
    })}
    {rows.length > limit && <button onClick={() => setLimit(limit + pageSize)}>{tn("fixDates.more", Math.min(pageSize, rows.length - limit))}</button>}
    {editing && <MobileBulkDates runtime={runtime} photos={editing.photos} nameDates={editing.names}
      onClose={() => setEditing(undefined)} onSaved={onSaved} />}
  </div>;
}
