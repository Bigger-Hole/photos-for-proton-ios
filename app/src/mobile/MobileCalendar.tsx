import { useEffect, useMemo, useState } from "react";
import {
  bucketByDay,
  dayKey,
  monthCells,
  monthKeyOf,
  monthTotals,
  stepMonth,
  weekStart,
  yearSpan,
} from "../lib/calendarDays";
import { useLang, useT, useTn } from "../lib/i18n";
import type { TimelineItem } from "./contracts";
import type { MobileRuntime } from "./runtime";
export function MobileCalendar({
  items,
  runtime,
  onOpenDay,
}: {
  items: TimelineItem[];
  runtime: MobileRuntime;
  onOpenDay: (day: string) => void;
}) {
  const { lang } = useLang(),
    t = useT(),
    tn = useTn();
  const days = useMemo(
    () => bucketByDay([...items].sort((a, b) => b.captureTime - a.captureTime)),
    [items],
  );
  const [month, setMonth] = useState(() => {
    const date = new Date(items[0]?.captureTime || Date.now());
    return { year: date.getFullYear(), month: date.getMonth() };
  });
  const [thumbs, setThumbs] = useState<Record<string, string>>({});
  const first = weekStart(lang),
    prefix = monthKeyOf(month.year, month.month),
    totals = monthTotals(days, month.year, month.month),
    span = yearSpan(days);
  const covers = [...days]
    .filter(([day]) => day.startsWith(prefix))
    .map(([, bucket]) => bucket.cover);
  useEffect(() => {
    const abort = new AbortController(),
      urls: string[] = [];
    setThumbs({});
    void (async () => {
      for (let i = 0; i < covers.length; i += 8) {
        if (abort.signal.aborted) break;
        try {
          const result = (await runtime.call(
            "getThumbnails",
            { uids: covers.slice(i, i + 8) },
            abort.signal,
          )) as { uid: string; dataUrl: string }[];
          if (abort.signal.aborted) {
            runtime.releaseThumbnails(result.map((row) => row.dataUrl));
            break;
          }
          urls.push(...result.map((row) => row.dataUrl));
          setThumbs((old) => ({
            ...old,
            ...Object.fromEntries(result.map((row) => [row.uid, row.dataUrl])),
          }));
        } catch {
          if (abort.signal.aborted) break;
        }
      }
    })();
    return () => {
      abort.abort();
      runtime.releaseThumbnails(urls);
    };
  }, [runtime, prefix, covers.join("|")]);
  const weekdays = Array.from({ length: 7 }, (_, i) =>
    new Date(2024, 0, 1 + ((first - 1 + i) % 7)).toLocaleDateString(lang, {
      weekday: "short",
    }),
  );
  return (
    <div className="mobile-page mobile-calendar">
      <div className="mobile-tools">
        <button
          aria-label={t("mobile.previousMonth")}
          onClick={() => setMonth(stepMonth(month.year, month.month, -1))}
        >
          ‹
        </button>
        <select
          aria-label={t("mobile.month")}
          value={month.month}
          onChange={(e) =>
            setMonth({ ...month, month: Number(e.target.value) })
          }
        >
          {Array.from({ length: 12 }, (_, i) => (
            <option key={i} value={i}>
              {new Date(2000, i, 1).toLocaleDateString(lang, { month: "long" })}
            </option>
          ))}
        </select>
        <select
          aria-label={t("mobile.year")}
          value={month.year}
          onChange={(e) => setMonth({ ...month, year: Number(e.target.value) })}
        >
          {Array.from(
            {
              length: Math.min(
                300,
                Math.max(span?.[1] ?? month.year, month.year) -
                  Math.min(span?.[0] ?? month.year, month.year) +
                  1,
              ),
            },
            (_, i) => Math.max(span?.[1] ?? month.year, month.year) - i,
          ).map((y) => (
            <option key={y} value={y}>
              {y}
            </option>
          ))}
        </select>
        <button
          aria-label={t("mobile.nextMonth")}
          onClick={() => setMonth(stepMonth(month.year, month.month, 1))}
        >
          ›
        </button>
        <button
          onClick={() => {
            const now = new Date();
            setMonth({ year: now.getFullYear(), month: now.getMonth() });
          }}
        >
          {t("mobile.today")}
        </button>
      </div>
      <p>{tn("common.photoCount", totals.photos)}</p>
      <div className="mobile-calendar-grid">
        {weekdays.map((label, i) => (
          <small key={`w${i}`}>{label}</small>
        ))}
        {monthCells(month.year, month.month, first).map((day, i) => {
          if (!day) return <span key={`blank${i}`} />;
          const key = `${prefix}-${String(day).padStart(2, "0")}`,
            bucket = days.get(key);
          return (
            <button
              key={key}
              disabled={!bucket}
              aria-current={key === dayKey(Date.now()) ? "date" : undefined}
              aria-label={`${new Date(month.year, month.month, day).toLocaleDateString(lang, { dateStyle: "full" })}, ${tn("common.photoCount", bucket?.uids.length ?? 0)}`}
              onClick={() => onOpenDay(key)}
            >
              {bucket && thumbs[bucket.cover] && (
                <img src={thumbs[bucket.cover]} alt="" />
              )}
              <span>{day}</span>
              {bucket && <small>{bucket.uids.length}</small>}
            </button>
          );
        })}
      </div>
    </div>
  );
}
