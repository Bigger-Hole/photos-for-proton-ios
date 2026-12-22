// Proton's existing fork protocol, using browser WebCrypto rather than Node crypto.
export const SIGN_IN_PAGE = "https://account.proton.me/desktop/login";
export const FORK_CLIENT_ID = "external-drive";
export const FORK_NUDGE_GAP_MS = 1000;
const DEFAULT_TIMING = { first: 5000, every: 5000, giveUp: 10 * 60_000 };

export type ForkedSession = {
  uid: string;
  accessToken: string;
  refreshToken: string;
  keyPassword: string;
};
export type ForkApi = {
  init(): Promise<{ selector: string; userCode: string }>;
  status(
    selector: string,
  ): Promise<(Omit<ForkedSession, "keyPassword"> & { payload: string }) | null>;
  discard(selector: string): Promise<void>;
};
export type BrowserSignInState =
  | { state: "waiting"; url: string }
  | { state: "done"; session: ForkedSession }
  | { state: "cancelled" }
  | { state: "failed"; error: string };

export function signInUrl(userCode: string): { url: string; key: Uint8Array } {
  const key = crypto.getRandomValues(new Uint8Array(32));
  const encoded = btoa(String.fromCharCode(...key));
  return {
    url: `${SIGN_IN_PAGE}?app=drive&pv=3#payload=${encodeURIComponent(`0:${userCode}:${encoded}:${FORK_CLIENT_ID}`)}`,
    key,
  };
}

export async function openForkPayload(
  key: Uint8Array,
  payload: string,
): Promise<string> {
  if (
    key.length !== 32 ||
    payload.length > 1024 * 1024 ||
    payload.length % 4 !== 0 ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(payload)
  ) {
    throw new Error("Malformed sign-in answer");
  }
  const bytes = Uint8Array.from(atob(payload), (c) => c.charCodeAt(0));
  if (bytes.length < 28) throw new Error("Malformed sign-in answer");
  const aes = await crypto.subtle.importKey(
    "raw",
    Uint8Array.from(key),
    { name: "AES-GCM" },
    false,
    ["decrypt"],
  );
  const plain = await crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: bytes.slice(0, 12),
      additionalData: new TextEncoder().encode("fork"),
      tagLength: 128,
    },
    aes,
    bytes.slice(12),
  );
  try {
    const body: unknown = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(plain),
    );
    if (
      !body ||
      typeof body !== "object" ||
      !("keyPassword" in body) ||
      typeof body.keyPassword !== "string" ||
      !body.keyPassword
    ) {
      throw new Error("No key password in sign-in answer");
    }
    return body.keyPassword;
  } finally {
    new Uint8Array(plain).fill(0);
  }
}

type Attempt = {
  selector?: string;
  key?: Uint8Array;
  stopped: boolean;
  completed: boolean;
  discarded: boolean;
  busy: boolean;
  lastPoll: number;
  expiry?: ReturnType<typeof setTimeout>;
  wake?: () => void;
};

/** Internal auth controller. Only a sanitised projection of state belongs in the UI. */
export class MobileBrowserSignIn {
  private value: BrowserSignInState = { state: "cancelled" };
  private current: Attempt | null = null;
  private foreground = true;

  constructor(
    private readonly api: ForkApi,
    private readonly timing = DEFAULT_TIMING,
  ) {}

  state(): BrowserSignInState {
    return this.value;
  }

  setActive(active: boolean): void {
    this.foreground = active;
    if (active) this.checkNow();
  }

  async start(): Promise<string> {
    this.cancel();
    const attempt: Attempt = {
      stopped: false,
      completed: false,
      discarded: false,
      busy: false,
      lastPoll: -Infinity,
    };
    this.current = attempt;
    try {
      const fork = await this.api.init();
      attempt.selector = fork.selector;
      if (!this.active(attempt)) {
        this.discard(attempt);
        throw new Error("Sign-in cancelled");
      }
      if (!fork.selector || !fork.userCode) throw new Error("Malformed fork");
      const { url, key } = signInUrl(fork.userCode);
      attempt.key = key;
      this.value = { state: "waiting", url };
      attempt.expiry = setTimeout(
        () => this.finish(attempt, { state: "failed", error: "timeout" }),
        this.timing.giveUp,
      );
      void this.poll(attempt);
      return url;
    } catch {
      if (!this.active(attempt)) throw new Error("Sign-in cancelled");
      this.finish(attempt, { state: "failed", error: "sign-in failed" });
      throw new Error("Sign-in failed");
    }
  }

  checkNow(): void {
    const attempt = this.current;
    if (
      attempt &&
      this.active(attempt) &&
      !attempt.busy &&
      Date.now() - attempt.lastPoll >= FORK_NUDGE_GAP_MS
    )
      attempt.wake?.();
  }

  cancel(): void {
    if (this.current) this.stop(this.current);
    this.current = null;
    this.value = { state: "cancelled" };
  }

  private active(attempt: Attempt): boolean {
    return this.current === attempt && !attempt.stopped;
  }

  private discard(attempt: Attempt): void {
    if (!attempt.selector || attempt.discarded || attempt.completed) return;
    attempt.discarded = true;
    void this.api.discard(attempt.selector).catch(() => {});
  }

  private stop(attempt: Attempt): void {
    attempt.stopped = true;
    clearTimeout(attempt.expiry);
    attempt.wake?.();
    attempt.key?.fill(0);
    this.discard(attempt);
  }

  private finish(attempt: Attempt, state: BrowserSignInState): void {
    if (!this.active(attempt)) return;
    attempt.completed = state.state === "done";
    this.value = state;
    this.stop(attempt);
  }

  private wait(attempt: Attempt, delay: number): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        attempt.wake = undefined;
        resolve();
      };
      const timer = setTimeout(done, delay);
      attempt.wake = done;
    });
  }

  private async poll(attempt: Attempt): Promise<void> {
    let delay = this.timing.first;
    try {
      while (this.active(attempt)) {
        await this.wait(attempt, delay);
        if (!this.active(attempt)) return;
        if (!this.foreground) {
          delay = this.timing.every;
          continue;
        }
        attempt.busy = true;
        attempt.lastPoll = Date.now();
        let result: Awaited<ReturnType<ForkApi["status"]>>;
        try {
          result = await this.api.status(attempt.selector!);
        } catch (error) {
          if (error instanceof DOMException && error.name === "TimeoutError") {
            attempt.busy = false;
            delay = this.timing.every;
            continue;
          }
          throw error;
        }
        if (!this.active(attempt)) return;
        if (result) {
          if (
            ![
              result.uid,
              result.accessToken,
              result.refreshToken,
              result.payload,
            ].every((s) => typeof s === "string" && s.length > 0)
          )
            throw new Error("Malformed fork");
          const keyPassword = await openForkPayload(
            attempt.key!,
            result.payload,
          );
          if (!this.active(attempt)) return;
          this.finish(attempt, {
            state: "done",
            session: {
              uid: result.uid,
              accessToken: result.accessToken,
              refreshToken: result.refreshToken,
              keyPassword,
            },
          });
          return;
        }
        attempt.busy = false;
        delay = this.timing.every;
      }
    } catch {
      this.finish(attempt, { state: "failed", error: "sign-in failed" });
    }
  }
}
