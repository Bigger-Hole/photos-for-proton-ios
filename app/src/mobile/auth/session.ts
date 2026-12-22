import type { MobileSessionStore, SavedMobileSession } from "../contracts";

export function validateSavedSession(value: unknown): SavedMobileSession {
  if (
    !value ||
    typeof value !== "object" ||
    !("version" in value) ||
    value.version !== 1
  )
    throw new Error("Unsupported saved session");
  const record = value as Record<string, unknown>;
  if (
    !["uid", "accessToken", "refreshToken", "keyPassword"].every(
      (key) => typeof record[key] === "string" && record[key].length > 0,
    )
  )
    throw new Error("Invalid saved session");
  return {
    version: 1,
    uid: record.uid as string,
    accessToken: record.accessToken as string,
    refreshToken: record.refreshToken as string,
    keyPassword: record.keyPassword as string,
    ...(typeof record.accountId === "string" && record.accountId
      ? { accountId: record.accountId }
      : {}),
  };
}

/** Serialises protected writes. A lock cannot abandon a refresh after its token was spent. */
export class MobileSessionController {
  private current: SavedMobileSession | null = null;
  private generation = 0;
  private refreshing: Promise<void> | null = null;
  private writes: Promise<unknown> = Promise.resolve();
  private lifetime: AbortController | null = null;

  constructor(
    private readonly store: MobileSessionStore,
    private readonly rotate: (
      record: SavedMobileSession,
    ) => Promise<SavedMobileSession>,
    private readonly onInvalidated: () => void = () => {},
  ) {}

  snapshot(): SavedMobileSession {
    if (!this.current) throw new Error("Session closed");
    return { ...this.current };
  }

  get signal(): AbortSignal {
    if (!this.current || !this.lifetime) throw new Error("Session closed");
    return this.lifetime.signal;
  }

  private invalidate(): void {
    ++this.generation;
    this.current = null;
    this.lifetime?.abort();
    this.lifetime = null;
  }

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const result = this.writes.catch(() => {}).then(work);
    this.writes = result;
    return result;
  }

  async signIn(record: SavedMobileSession): Promise<void> {
    this.invalidate();
    const generation = this.generation;
    const validated = validateSavedSession(record);
    await this.refreshing?.catch(() => {});
    await this.serial(async () => {
      if (generation !== this.generation) throw new Error("Session closed");
      await this.store.write(validated);
    });
    if (generation !== this.generation) throw new Error("Session closed");
    this.current = validated;
    this.lifetime = new AbortController();
  }

  async restore(
    password?: string,
    authenticateDevice = false,
  ): Promise<boolean> {
    this.invalidate();
    const generation = this.generation;
    await this.refreshing?.catch(() => {});
    await this.writes.catch(() => {});
    const value = await this.store.read(password, authenticateDevice);
    if (generation !== this.generation) throw new Error("Session closed");
    if (value === null) return false;
    this.current = validateSavedSession(value);
    this.lifetime = new AbortController();
    return true;
  }

  async bindAccount(accountId: string): Promise<void> {
    const live = this.current;
    if (!live || !accountId || (live.accountId && live.accountId !== accountId))
      throw new Error("Account identity changed");
    const record = { ...live, accountId };
    await this.serial(() => this.store.write(record));
    if (this.current !== live) throw new Error("Session closed");
    Object.assign(live, { accountId });
  }

  refresh(): Promise<void> {
    if (this.refreshing) return this.refreshing;
    const live = this.current;
    const generation = this.generation;
    if (!live) return Promise.reject(new Error("Session closed"));
    const result = (async () => {
      const fresh = validateSavedSession(await this.rotate({ ...live }));
      if (fresh.uid !== live.uid || fresh.keyPassword !== live.keyPassword)
        throw new Error("Invalid refreshed session");
      try {
        // Deliberately save even after lock invalidated the UI: refresh tokens rotate.
        // signOut queues its clear after this write and waits before revoking.
        await this.serial(() => this.store.write(fresh));
      } catch {
        if (this.current === live) {
          this.invalidate();
          this.onInvalidated();
        }
        throw new Error("Could not save refreshed session; sign in again");
      }
      Object.assign(live, fresh);
      if (generation !== this.generation || this.current !== live)
        throw new Error("Session closed");
    })().finally(() => {
      if (this.refreshing === result) this.refreshing = null;
    });
    this.refreshing = result;
    return result;
  }

  async lock(): Promise<void> {
    this.invalidate();
    await this.refreshing?.catch(() => {});
    await this.writes.catch(() => {});
  }

  async signOut(
    revoke: (record: SavedMobileSession) => Promise<void>,
  ): Promise<void> {
    const live = this.current;
    this.invalidate();
    await this.refreshing?.catch(() => {});
    try {
      if (live) await revoke({ ...live });
    } finally {
      await this.serial(() => this.store.clear());
    }
  }
}
