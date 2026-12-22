/** Each auth or viewer attempt owns a lease; late results can never repaint a new one. */
export class MobileGeneration {
  private current: AbortController | null = null;
  begin() {
    this.invalidate();
    const controller = new AbortController();
    this.current = controller;
    return {
      signal: controller.signal,
      active: () => this.current === controller && !controller.signal.aborted,
    };
  }
  invalidate() {
    this.current?.abort();
    this.current = null;
  }
}
