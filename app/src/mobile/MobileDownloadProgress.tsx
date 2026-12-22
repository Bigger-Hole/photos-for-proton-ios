import React from 'react';

export function formatDownloadSize(value: number): string {
  const bytes = Number.isFinite(value) && value > 0 ? value : 0;
  const gb = bytes >= 1024 ** 3;
  return `${new Intl.NumberFormat(undefined,{minimumFractionDigits:1,maximumFractionDigits:2}).format(bytes / 1024 ** (gb ? 3 : 2))} ${gb ? "GB" : "MB"}`;
}
export type DownloadProgress = {
  downloaded: number;
  total: number | null;
  verified: boolean;
};

export const MobileDownloadProgress: React.FC<{ progress: DownloadProgress | null }> = ({ progress }) => {
  progress ??= {downloaded:0,total:null,verified:false};

  const { downloaded, total, verified } = progress;

  const safeDownloaded = Number.isFinite(downloaded) && downloaded >= 0 ? downloaded : 0;
  const safeTotal = total !== null && Number.isFinite(total) && total > 0 ? total : null;

  const percent = verified ? 100 : safeTotal
    ? Math.min(99, Math.max(0, Math.floor((safeDownloaded / safeTotal) * 100)))
    : 0;

  const isIndeterminate = !verified && safeTotal === null;
  const isVerifying = safeTotal !== null && safeDownloaded >= safeTotal && !verified;



  return (
    <div className="mobile-download-progress-container">
      <progress
        className="mobile-download-progress"
        aria-label="Download progress"
        max={100}
        value={isIndeterminate ? undefined : percent}
      />
      <div className="mobile-download-progress-text">
        {formatDownloadSize(safeDownloaded)}{safeTotal ? ` / ${formatDownloadSize(safeTotal)}` : ""}
        {isVerifying && <small> · Verifying download…</small>}
      </div>
    </div>
  );
};