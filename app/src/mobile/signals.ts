/** AbortSignal.any equivalent for the iOS 16 baseline, with explicit listener cleanup. */
export function linkedSignals(...values: (AbortSignal | undefined)[]) {
  const signals = values.filter((s): s is AbortSignal => !!s);
  const controller = new AbortController();
  const abort = () =>
    controller.abort(
      signals.find((s) => s.aborted)?.reason ??
        new DOMException("Cancelled", "AbortError"),
    );
  const dispose = () => {
    for (const signal of signals) signal.removeEventListener("abort", abort);
  };
  for (const signal of signals)
    signal.addEventListener("abort", abort, { once: true });
  if (signals.some((s) => s.aborted)) abort();
  return { signal: controller.signal, dispose };
}
