import type { ReactNode } from "react";

// A real button gives the whole uncovered area a tappable target in WKWebView.
export function MobileSheet({ children, dismiss, className = "mobile-dialog-backdrop" }: {
  children: ReactNode;
  dismiss: () => void;
  className?: string;
}) {
  return (
    <div className={className}
      onKeyDown={event => { if (event.key === "Escape" && !event.defaultPrevented) dismiss(); }}
      onClick={event => { if (event.target === event.currentTarget) dismiss(); }}>
      <button type="button" className="mobile-sheet-dismiss" aria-label="Dismiss" onClick={dismiss} />
      {children}
    </div>
  );
}
