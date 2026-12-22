import { useEffect, useState } from "react";
import { useT } from "../lib/i18n";
import type { MobileRuntime } from "./runtime";
type DownloadStatus = {
  running: boolean;
  paused: boolean;
  done: number;
  total: number;
  pending: number;
  failed: number;
};
/** The durable queue belongs to the unlocked service, so navigating never cancels a download. */
export function MobileOfflineControls({
  runtime,
  onUpdated,
}: {
  runtime: MobileRuntime;
  onUpdated: () => void;
}) {
  const t = useT();
  const [status, setStatus] = useState<DownloadStatus | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    let live = true,
      polling = false,
      previous = -1,
      first = true;
    async function poll() {
      if (polling) return;
      polling = true;
      try {
        let next = (await runtime.call("offlineStatus")) as DownloadStatus;
        if (!live) return;
        if (first && next.pending > 0 && !next.paused && !next.running) {
          next = (await runtime.call("resumeOffline")) as DownloadStatus;
        }
        first = false;
        if (!live) return;
        setStatus(next);
        if (previous >= 0 && next.pending !== previous) onUpdated();
        previous = next.pending;
      } catch {
        /* Account may be locking; never retry outside this component's lifetime. */
      } finally {
        polling = false;
      }
    }
    void poll();
    const timer = setInterval(() => void poll(), 1500);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [runtime, onUpdated]);
  if (!status || (!status.pending && !error)) return null;
  return (
    <div className="mobile-download-status" role="status">
      <span>
        {t(
          status.paused
            ? "mobile.downloadsPaused"
            : status.running
              ? "mobile.downloadsProgress"
              : "mobile.downloadsPending",
          { done: status.done, total: status.total, count: status.pending },
        )}
      </span>
      <progress aria-label="Offline download progress" max={Math.max(status.total, 1)} value={Math.max(0,Math.min(status.done,status.total))} />
      {!!status.failed && (
        <small>{t("mobile.downloadsFailed", { count: status.failed })}</small>
      )}
      {error && <small role="alert">{t("mobile.operationError")}</small>}
      <button
        onClick={() => {
          setError(false);
          void runtime
            .call(status.running ? "pauseOffline" : "resumeOffline")
            .then((value) => setStatus(value as DownloadStatus))
            .catch(() => setError(true));
        }}
      >
        {t(status.running ? "mobile.pauseDownloads" : "mobile.resumeDownloads")}
      </button>
    </div>
  );
}
