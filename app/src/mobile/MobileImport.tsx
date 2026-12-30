import { MobileSheet } from "./MobileSheet";
import { readMobilePreferences } from "./preferences";
import { useEffect, useRef, useState } from "react";
import { MobileDriveImport } from "./MobileDriveImport";
import { useT } from "../lib/i18n";
import { formatBytes } from "../components/ProfileMenu";
import type { MobileRuntime } from "./runtime";
type Row = {
  file: File;
  status: "pending" | "uploading" | "uploaded" | "skipped" | "failed";
  albumFailed?: boolean;
};
export function MobileImport({
  runtime,
  albumUid,
  onClose,
  onUpdated,
}: {
  runtime: MobileRuntime;
  albumUid?: string;
  onClose: () => void;
  onUpdated: () => void;
}) {
  const [drive, setDrive] = useState(false);
  const t = useT(),
    [rows, setRows] = useState<Row[]>([]),
    [busy, setBusy] = useState(false),
    [skipDuplicates, setSkipDuplicates] = useState(() => readMobilePreferences().skip),
    [paused, setPaused] = useState(false),
    [limited, setLimited] = useState(false),
    [stopping, setStopping] = useState(false);
  const stop = useRef(false),
    live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
      stop.current = true;
    };
  }, []);
  async function start() {
    if (busy) return;
    setPaused(false);
    setBusy(true);
    const wifi = readMobilePreferences().wifi;
    setStopping(false);
    stop.current = false;
    let changed = false;
    for (let index = 0; index < rows.length; index++) {
      if (stop.current || !live.current) break;
      if (!["pending", "failed"].includes(rows[index].status)) continue;
      if (wifi) {
        const connected = await runtime.call("wifiConnected").catch(() => false);
        if (!live.current || stop.current) break;
        if (connected !== true) { setPaused(true); break; }
      }
      setRows((old) =>
        old.map((row, i) =>
          i === index ? { ...row, status: "uploading" } : row,
        ),
      );
      try {
        const result = (await runtime.call("importSelectedPhoto", {
          file: rows[index].file,
          skipDuplicates,
          albumUid,
        })) as { status: "uploaded" | "skipped"; albumFailed: boolean };
        changed ||= result.status === "uploaded" || !!albumUid;
        if (live.current)
          setRows((old) =>
            old.map((row, i) =>
              i === index
                ? {
                    ...row,
                    status: result.status,
                    albumFailed: result.albumFailed,
                  }
                : row,
            ),
          );
      } catch {
        if (live.current)
          setRows((old) =>
            old.map((row, i) =>
              i === index ? { ...row, status: "failed" } : row,
            ),
          );
      }
    }
    if (live.current) {
      setBusy(false);
      setStopping(false);
      if (changed) onUpdated();
    }
  }
  const waiting = rows.some(
    (row) => row.status === "pending" || row.status === "failed",
  );
  return (
    <MobileSheet dismiss={() => !busy && onClose()}>
      <section
        className="mobile-dialog mobile-import"
        role="dialog"
        aria-modal="true"
        aria-label={t("mobile.importPhotos")}
      >
        <h2>{t("mobile.importPhotos")}</h2>
        {drive ? <MobileDriveImport runtime={runtime} albumUid={albumUid} onBack={() => setDrive(false)} onUpdated={onUpdated} /> : <>
        <button disabled={busy || rows.length > 0} onClick={() => setDrive(true)}>Import from Proton Drive / My files</button>
        <p>{t("mobile.manualImportDescription")}</p>
        <label className="mobile-pick-files">
          {t("mobile.choosePhotos")}
          <input
            type="file"
            accept="image/*"
            multiple
            disabled={busy}
            onChange={(e) => {
              const files = [...(e.currentTarget.files ?? [])];
              setPaused(false);
              setLimited(files.length > 200);
              setRows(
                files
                  .slice(0, 200)
                  .map((file) => ({ file, status: "pending" })),
              );
              e.currentTarget.value = "";
            }}
          />
        </label>
        <label className="mobile-check">
          <input
            type="checkbox"
            checked={skipDuplicates}
            disabled={busy}
            onChange={(e) => setSkipDuplicates(e.target.checked)}
          />
          {t("mobile.skipDuplicates")}
        </label>
        {limited && <p role="alert">Only the first 200 photos are selected.</p>}
        {paused && <p role="status">Waiting for Wi-Fi. Connect and start again to resume.</p>}
        {!!rows.length && <progress aria-label="Backup progress" max={rows.length} value={rows.filter(r => ["uploaded","skipped"].includes(r.status)).length}/>}
        <ul className="mobile-import-list">
          {rows.map((row, index) => (
            <li key={`${index}-${row.file.name}`}>
              <span>
                {row.file.name}
                <small>{formatBytes(row.file.size)}</small>
              </span>
              <small role="status">
                {t(`mobile.import.${row.status}`)}
                {row.albumFailed && ` · ${t("mobile.importAlbumFailed")}`}
              </small>
            </li>
          ))}
        </ul>
        {rows.length > 0 && (
          <p>
            {t("mobile.importTotals", {
              done: rows.filter(
                (row) => row.status === "uploaded" || row.status === "skipped",
              ).length,
              total: rows.length,
            })}
          </p>
        )}
        {busy ? (
          <button
            disabled={stopping}
            onClick={() => {
              stop.current = true;
              setStopping(true);
            }}
          >
            {t(stopping ? "mobile.importStopping" : "mobile.importStop")}
          </button>
        ) : (
          <button disabled={!waiting} onClick={() => void start()}>
            {t("mobile.startImport")}
          </button>
        )}
        </>}
        <button disabled={busy} onClick={onClose}>
          {t("common.close")}
        </button>
      </section>
    </MobileSheet>
  );
}
