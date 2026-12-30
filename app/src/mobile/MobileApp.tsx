import { MobileSheet } from "./MobileSheet";
import { CameraBackupProvider } from "./CameraBackup";
import { useCallback, useEffect, useRef, useState } from "react";
import { applyTheme } from "../lib/theme";
import {
  mobileSyncedValues,
  applySyncedMobilePreferences,
} from "./preferences";
import { useLang, useT } from "../lib/i18n";
import logo from "./photos-for-proton.svg";
import type { LockMode, MobileAccountProfiles, ProtectionStatus, TimelineItem } from "./contracts";
import type { createNativeMobileAdapters } from "./native";
import type { MobileRuntime } from "./runtime";
import { MobileGeneration } from "./lifecycle";
import { MobileLibrary } from "./MobileLibrary";
import { MobileProtection } from "./MobileProtection";

type Phase =
  | "starting"
  | "signedOut"
  | "initializingSignIn"
  | "waiting"
  | "opening"
  | "locked"
  | "protect"
  | "library";
type Page = { items: TimelineItem[]; done: boolean; error: string | null };
const painted = () =>
  new Promise<void>((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
  );

export function MobileApp({
  runtime,
  native,
}: {
  runtime: MobileRuntime;
  native: ReturnType<typeof createNativeMobileAdapters>;
}) {
  const t = useT();
  const { setLang } = useLang();
  const [phase, setPhase] = useState<Phase>("starting");
  const phaseRef = useRef<Phase>("starting");
  const [accounts, setAccounts] = useState<MobileAccountProfiles | null>(null);
  const [accountError, setAccountError] = useState(false);
  const [email, setEmail] = useState("");
  const [url, setUrl] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [items, setItems] = useState<TimelineItem[]>([]);
  const [preferCachedPreviews, setPreferCachedPreviews] = useState(false);
  const [loading, setLoading] = useState(false);
  const hiddenIntent = useRef(false);
  const [hiddenWanted, setHiddenWanted] = useState(false);
  const [entryRoute, setEntryRoute] = useState<"library" | "hidden">("library");
  const [logout, setLogout] = useState(false);
  const [protection, setProtection] = useState<ProtectionStatus | null>(null);
  const protectionRef = useRef<ProtectionStatus | null>(null);
  const rememberProtection = useCallback((value: ProtectionStatus) => {
    protectionRef.current = value;
    setProtection(value);
  }, []);
  const [password, setPassword] = useState("");
  const autoTried = useRef(false);
  const lastActive = useRef(true);
  const auth = useRef(new MobileGeneration());
  const listing = useRef(new MobileGeneration());
  const polling = useRef(false);
  const needsLibraryRetry = useRef(false);
  const loadingLibrary = useRef(false);
  const transition = useCallback((next: Phase) => {
    if (next !== "waiting") setUrl("");
    phaseRef.current = next;
    setPhase(next);
  }, []);
  const load = useCallback(async (automatic = false) => {
    const lease = listing.current.begin();
    loadingLibrary.current = true;
    needsLibraryRetry.current = false;
    setLoading(true);
    setError(null);
    let offset = 0;
    let privacyReady = false;
    try {
      const sync = await runtime.call("refreshCollections", { privacyOnly: automatic }, lease.signal) as
        { offline?: boolean } | undefined;
      if (!lease.active()) return;
      const cached = await runtime.call("cachedTimeline", { withFreshness: true }, lease.signal) as
        TimelineItem[] | { items: TimelineItem[]; fresh: boolean } | undefined;
      if (!lease.active()) return;
      const cachedItems = Array.isArray(cached) ? cached : cached?.items ?? [];
      const reuseCache = automatic && !Array.isArray(cached) && cached?.fresh === true;
      setPreferCachedPreviews(reuseCache);
      const refreshedItems: TimelineItem[] = [];
      setItems(cachedItems);
      privacyReady = true;
      needsLibraryRetry.current = sync?.offline === true;
      void runtime.call("getSyncedSettings", { values: mobileSyncedValues() }, lease.signal)
        .then((value) => {
          if (!lease.active()) return;
          const preferences = applySyncedMobilePreferences(value as { key: string; value: unknown }[]);
          applyTheme(preferences.theme, preferences.palette, preferences.amoled, false);
          if (preferences.lang) setLang(preferences.lang);
        })
        .catch(() => {});
      if (reuseCache || (sync?.offline && cachedItems.length)) return;
      const { run } = (await runtime.call("startTimeline", {}, lease.signal)) as { run: number };
      while (lease.active()) {
        const page = (await runtime.call(
          "timelinePage",
          { run, offset, limit: 200 },
          lease.signal,
        )) as Page;
        if (!lease.active()) return;
        if (page.error) throw new Error("Library unavailable");
        if (page.items.length) {
          offset += page.items.length;
          refreshedItems.push(...page.items);
          if (!cachedItems.length && !page.done) setItems([...refreshedItems]);
        }
        if (page.done) {
          setItems(refreshedItems);
          break;
        }
        if (!page.items.length)
          await new Promise((resolve) => setTimeout(resolve, 200));
      }
    } catch {
      if (lease.active()) {
        needsLibraryRetry.current = true;
        if (!privacyReady) setItems([]);
        setError("mobile.libraryError");
      }
    } finally {
      if (lease.active()) {
        loadingLibrary.current = false;
        setLoading(false);
      }
    }
  }, [runtime, setLang]);
  const opened = useCallback(
    async (
      result: {
        status: string;
        email?: string | null;
        protection?: ProtectionStatus;
      },
      lease: ReturnType<MobileGeneration["begin"]>,
    ) => {
      if (!lease.active()) return;
      if (result.status === "protect") {
        const policy =
          result.protection ??
          ((await runtime.call("lockStatus")) as ProtectionStatus);
        if (!lease.active()) return;
        rememberProtection(policy);
        transition("protect");
      } else if (result.status === "ok" && result.email) {
        setEntryRoute(hiddenIntent.current ? "hidden" : "library");
        hiddenIntent.current = false;
        setHiddenWanted(false);
        setEmail(result.email);
        transition("library");
        void load(true);
      } else transition("signedOut");
      await painted();
      if (lease.active()) await native.clearCover();
    },
    [load, native, rememberProtection, runtime, transition],
  );
  const restore = useCallback(
    async (secret?: string) => {
      autoTried.current = true;
      setPassword("");
      const lease = auth.current.begin();
      transition("opening");
      setError(null);
      const params = {
        ...(secret === undefined ? {} : { password: secret }),
        ...(hiddenIntent.current ? { hidden: true } : {}),
      };
      try {
        await opened(
          (await (Object.keys(params).length
            ? runtime.call("restoreSession", params)
            : runtime.call("restoreSession"))) as {
            status: string;
            email?: string;
          },
          lease,
        );
      } catch {
        if (lease.active()) {
          transition("locked");
          setError("lock.failed");
          await painted();
          await native.clearCover();
        }
      }
    },
    [native, opened, runtime, transition],
  );
  const lock = useCallback(async () => {
    hiddenIntent.current = false;
    setHiddenWanted(false);
    setEntryRoute("library");
    auth.current.invalidate();
    listing.current.invalidate();
    setItems([]);
    setEmail("");
    setLogout(false);
    setPassword("");
    transition("locked");
    setError(null);
    try {
      await runtime.call("lock");
    } catch {
      setError("lock.failed");
    }
    await painted();
    await native.clearCover();
  }, [native, runtime, transition]);
  useEffect(() => {
    let mounted = true;
    void (async () => {
      try {
        const policy = (await runtime.call("lockStatus")) as ProtectionStatus;
        if (!mounted) return;
        rememberProtection(policy);
        if (policy.hasSession && policy.mode !== "password") await restore();
        else {
          transition(policy.hasSession ? "locked" : "signedOut");
          await painted();
          if (mounted) await native.clearCover();
        }
      } catch {
        if (mounted) {
          transition("locked");
          setError("lock.failed");
          await painted();
          await native.clearCover();
        }
      }
    })();
    const removeLocked = runtime.onLocked(() => {
      hiddenIntent.current = false;
      setHiddenWanted(false);
      setEntryRoute("library");
      auth.current.invalidate();
      listing.current.invalidate();
      setItems([]);
      setEmail("");
      setLogout(false);
      transition("locked");
      setError("mobile.sessionExpired");
      void painted()
        .then(() => native.clearCover())
        .catch(() => {});
    });
    const retryLibrary = () => {
      if (lastActive.current && phaseRef.current === "library" &&
          needsLibraryRetry.current && !loadingLibrary.current)
        void load();
    };
    window.addEventListener("online", retryLibrary);
    const listener = native.onLifecycle((event) => {
      void runtime
        .call("setAppActive", { active: event.active })
        .catch(() => {});
      const returning = event.active && !lastActive.current;
      lastActive.current = event.active;
      if (!event.active && phaseRef.current !== "opening")
        autoTried.current = false;
      const autoUnlock = () => {
        const policy = protectionRef.current;
        if (
          lastActive.current &&
          phaseRef.current === "locked" &&
          policy?.hasSession &&
          policy.mode !== "password" &&
          !autoTried.current
        )
          void restore();
      };
      if (!event.active && phaseRef.current === "protect") void lock();
      else if (event.locked) void lock().then(autoUnlock);
      else if (returning && phaseRef.current === "locked") autoUnlock();
      else if (returning && phaseRef.current === "library") retryLibrary();
      else if (event.active && phaseRef.current === "waiting")
        void runtime
          .call("browserLoginStatus", { nudge: true })
          .catch(() => {});
    });
    const browserClosed = native.onSignInClosed(() => {
      if (
        phaseRef.current !== "waiting" &&
        phaseRef.current !== "initializingSignIn"
      )
        return;
      auth.current.invalidate();
      transition("signedOut");
      void runtime
        .call("cancelBrowserLogin")
        .catch(() => setError("mobile.signInError"));
    });
    return () => {
      mounted = false;
      removeLocked();
      window.removeEventListener("online", retryLibrary);
      auth.current.invalidate();
      listing.current.invalidate();
      void listener.then((l) => l.unregister());
      void browserClosed.then((l) => l.unregister());
      void runtime.close().catch(() => {});
    };
  }, [load, lock, native, rememberProtection, restore, runtime, transition]);
  useEffect(() => {
    if (phase !== "waiting") return;
    const timer = setInterval(() => {
      if (polling.current) return;
      polling.current = true;
      void (async () => {
        const attempt = authLease.current;
        try {
          const result = (await runtime.call("browserLoginStatus")) as {
            status: string;
            email?: string;
          };
          if (!attempt?.active()) return;
          if (result.status === "ok" || result.status === "protect")
            await opened(result, attempt);
          else if (result.status === "error" || result.status === "cancelled") {
            transition("signedOut");
            setError("mobile.signInError");
          }
        } catch {
          if (phaseRef.current === "waiting") {
            transition("signedOut");
            setError("mobile.signInError");
          }
        } finally {
          polling.current = false;
        }
      })();
    }, 1000);
    return () => clearInterval(timer);
  }, [opened, phase, runtime, transition]);
  const authLease = useRef<ReturnType<MobileGeneration["begin"]> | null>(null);
  const [hiddenPrompt, setHiddenPrompt] = useState(false);
  const hiddenPending = useRef(false);
  const [hiddenSecret, setHiddenSecret] = useState("");
  const [hiddenError, setHiddenError] = useState(false);
  const hiddenResolve = useRef<((ok: boolean) => void) | null>(null);
  const hiddenAttempt = useRef(0);
  const dismissHidden = () => {
    hiddenAttempt.current++;
    hiddenPending.current = false;
    hiddenResolve.current?.(false); hiddenResolve.current = null;
    setHiddenPrompt(false); setHiddenSecret("");
    void runtime.call("leaveHidden");
  };
  const requestHidden = async (): Promise<boolean> => {
    if (hiddenPending.current || hiddenResolve.current || phaseRef.current !== "library") return false;
    hiddenPending.current = true;
    const attempt = ++hiddenAttempt.current;
    const active = () => attempt === hiddenAttempt.current && phaseRef.current === "library";
    try {
      const status = await runtime.call("hiddenStatus") as { mode: string | null };
      if (!active()) return false;
      if (status.mode !== "password") {
        try {
          await runtime.call("authenticateHidden", { password: "" });
          return active();
        } catch {
          // Cancelling the system prompt leaves the current page in place.
          return false;
        }
      }
      setHiddenSecret(""); setHiddenError(false);
      setHiddenPrompt(true);
      return new Promise<boolean>((resolve) => { hiddenResolve.current = resolve; });
    } catch {
      if (active()) setError("mobile.protectionError");
      return false;
    } finally {
      if (attempt === hiddenAttempt.current) hiddenPending.current = false;
    }
  };
  const unlockHidden = async () => {
    const attempt = ++hiddenAttempt.current;
    const secret = hiddenSecret; setHiddenSecret(""); setHiddenError(false);
    try {
      await runtime.call("authenticateHidden", { password: secret });
      if (attempt !== hiddenAttempt.current || phaseRef.current !== "library") return;
      hiddenResolve.current?.(true); hiddenResolve.current = null; setHiddenPrompt(false);
    } catch { if (attempt === hiddenAttempt.current) setHiddenError(true); }
  };
  useEffect(() => { if (phase !== "library" && (hiddenPending.current || hiddenResolve.current)) dismissHidden(); }, [phase]);
  const signIn = async () => {
    const attempt = auth.current.begin();
    authLease.current = attempt;
    transition("initializingSignIn");
    setError(null);
    try {
      const result = (await runtime.call("startBrowserLogin")) as {
        url: string;
      };
      if (!attempt.active()) return;
      setUrl(result.url);
      transition("waiting");
      await runtime.openSignIn(result.url);
    } catch {
      if (attempt.active()) {
        transition("signedOut");
        setError("mobile.signInError");
      }
    }
  };
  const cancel = async () => {
    auth.current.invalidate();
    transition("signedOut");
    setUrl("");
    try {
      await runtime.call("cancelBrowserLogin");
    } catch {
      setError("mobile.signInError");
    }
  };
  const protect = async (mode: LockMode, secret?: string, hiddenPolicy?: { mode: "password" | "biometric"; password?: string }) => {
    const attempt = auth.current.begin();
    authLease.current = attempt;
    const result = (await runtime.call("protectSession", {
      mode, hiddenPolicy,
      ...(secret === undefined ? {} : { password: secret }),
    })) as { status: string; email?: string };
    if (!attempt.active()) return;
    const policy = (await runtime.call("lockStatus")) as ProtectionStatus;
    if (!attempt.active()) return;
    rememberProtection(policy);
    await opened(result, attempt);
  };
  const cancelProtection = async () => {
    await lock();
    if (!protectionRef.current?.hasSession) transition("signedOut");
  };
  useEffect(() => {
    setAccounts(null);
    if (phase !== "library" && phase !== "signedOut") return;
    let active = true;
    void runtime.call("accountProfiles").then((result) => {
      if (active && result) setAccounts(result as MobileAccountProfiles);
    }).catch(() => {});
    return () => { active = false; };
  }, [phase, runtime]);

  const switchAccount = async (id?: string) => {
    if (!["library", "locked", "signedOut"].includes(phaseRef.current)) return;
    const attempt = auth.current.begin();
    listing.current.invalidate();
    hiddenIntent.current = false;
    setHiddenWanted(false);
    setEntryRoute("library");
    setPassword("");
    setEmail("");
    setItems([]);
    setAccounts(null);
    setLogout(false);
    setPreferCachedPreviews(false);
    setError(null);
    setAccountError(false);
    transition("opening");
    try {
      const policy = await runtime.call("switchAccount", { id }) as ProtectionStatus;
      if (!attempt.active()) return;
      rememberProtection(policy);
      if (policy.hasSession && policy.mode !== "password") await restore();
      else transition(policy.hasSession ? "locked" : "signedOut");
    } catch {
      if (!attempt.active()) return;
      const policy = await runtime.call("lockStatus").catch(() => protectionRef.current) as ProtectionStatus | null;
      if (!attempt.active()) return;
      if (policy) rememberProtection(policy);
      transition(policy?.hasSession ? "locked" : "signedOut");
      setAccountError(true);
    }
  };

  const signOut = async () => {
    dismissHidden();
    hiddenIntent.current = false;
    setEntryRoute("library");
    setHiddenWanted(false);
    setHiddenError(false);
    auth.current.invalidate();
    listing.current.invalidate();
    setItems([]);
    setLogout(false);
    setEmail("");
    transition("opening");
    setError(null);
    try {
      await runtime.call("signOut");
      protectionRef.current = null;
      setProtection(null);
      setPassword("");
      transition("signedOut");
    } catch {
      transition("locked");
      setError("mobile.signOutError");
    }
  };

  const otherAccounts = accounts?.profiles?.flatMap(({ id, label }, index) =>
    id === accounts.active ? [] : [
      <button key={id} type="button" onClick={() => void switchAccount(id)}>
        {label || `Account ${index + 1}`}
      </button>,
    ],
  );
  const showAccountOptions = (otherAccounts?.length ?? 0) > 0;

  return (
    <main className="mobile-app">
      {phase === "library" ? (
        <>
          <CameraBackupProvider key={email} email={email} runtime={runtime} refresh={load}>
          <MobileLibrary
            items={items}
            loading={loading}
            preferCachedPreviews={preferCachedPreviews}
            runtime={runtime}
            email={email}
            onAddAccount={() => void switchAccount()}
            otherAccounts={showAccountOptions ? otherAccounts : undefined}
            accountOptions={<div className="mobile-account-options">
              {otherAccounts}
              <button type="button" onClick={() => void switchAccount()}>{t("mobile.addAccount")}</button>
            </div>}
            initialRoute={entryRoute}
            onRequestHidden={requestHidden}
            onRefresh={(removed) => { if (removed?.length) { const ids = new Set(removed); setItems(old=>old.filter(item=>!ids.has(item.uid))); } void load(); }}
            onLock={() => void lock()}
            onSignOut={() => setLogout(true)}
            onProtectionChanged={rememberProtection}
          />
          </CameraBackupProvider>
          {error && (
            <div className="mobile-error" role="alert">
              {t(error)}
            </div>
          )}
        </>
      ) : (
        <section
          className={`mobile-card${phase === "protect" ? " mobile-setup-card" : ""}`}
        >
          <img className="mobile-logo" src={logo} alt="" />
          <h1>Photos for Proton</h1>
          {phase !== "protect" && (
            <p>
              {t(
                phase === "locked"
                  ? hiddenWanted
                    ? "hidden.authPrompt"
                    : "mobile.locked"
                  : "login.subtitle",
              )}
            </p>
          )}
          {error && (
            <p className="mobile-error" role="alert">
              {t(error)}
            </p>
          )}
          {phase === "starting" || phase === "opening" ? (
            <p role="status">{t("common.loading")}</p>
          ) : phase === "initializingSignIn" ? (
            <>
              <p role="status">{t("common.loading")}</p>
              <button onClick={() => void cancel()}>
                {t("common.cancel")}
              </button>
            </>
          ) : phase === "waiting" ? (
            <>
              <p>{t("login.browserWaiting")}</p>
              <button
                className="mobile-primary"
                onClick={() =>
                  void runtime
                    .openSignIn(url)
                    .catch(() => setError("login.browserNotOpened"))
                }
              >
                {t("login.browserOpenAgain")}
              </button>
              <button onClick={() => void cancel()}>
                {t("common.cancel")}
              </button>
            </>
          ) : phase === "protect" ? (
            <>
              <MobileProtection
                biometricAvailable={protection?.biometricAvailable ?? false}
                onConfirm={protect}
              />
              <button onClick={() => void cancelProtection()}>
                {t("common.cancel")}
              </button>
            </>
          ) : phase === "locked" ? (
            <>
              {protection?.mode === "password" ? (
                <form
                  className="mobile-protection-form"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void restore(password);
                  }}
                >
                  <label>
                    {t("protect.password")}
                    <input
                      type="password"
                      autoComplete="current-password"
                      maxLength={1024}
                      value={password}
                      onInput={(event) =>
                        setPassword(event.currentTarget.value)
                      }
                    />
                  </label>
                  <button className="mobile-primary" type="submit">
                    {t("lock.unlock")}
                  </button>
                </form>
              ) : (
                <button
                  className="mobile-primary"
                  onClick={() => void restore()}
                >
                  {t("lock.unlock")}
                </button>
              )}
              {hiddenWanted ? (
                <button
                  onClick={() => {
                    hiddenIntent.current = false;
                    setHiddenWanted(false);
                  }}
                >
                  {t("common.cancel")}
                </button>
              ) : (
                !protection?.hasSession && (
                  <button onClick={() => void signIn()}>
                    {t("login.withBrowser")}
                  </button>
                )
              )}
            </>
          ) : (
            <>
              <button className="mobile-primary" onClick={() => void signIn()}>
                {t("login.withBrowser")}
              </button>
              <small>{t("login.withBrowserHint")}</small>
            </>
          )}
          {phase === "signedOut" && showAccountOptions && (
            <details className="mobile-saved-accounts">
              <summary>Switch account</summary>
              {otherAccounts}
            </details>
          )}
          {accountError && <p role="alert" className="mobile-error">Could not switch accounts. Please try again.</p>}
          <small className="mobile-unofficial">{t("login.unofficial")}</small>
        </section>
      )}
      {hiddenPrompt && phase === "library" && <MobileSheet dismiss={() => dismissHidden()}><form className="mobile-dialog" role="dialog" aria-modal="true" aria-label="Unlock Hidden" onSubmit={(event) => { event.preventDefault(); void unlockHidden(); }}>
        <h2>Unlock Hidden</h2>
        <label>Password<input autoFocus type="password" autoComplete="current-password" value={hiddenSecret} onChange={(e) => setHiddenSecret(e.target.value)} /></label>
        {hiddenError && <p role="alert">Authentication failed or cancelled.</p>}
        <button type="submit">Unlock Hidden</button><button type="button" onClick={dismissHidden}>Cancel</button>
      </form></MobileSheet>}
      {logout && (
        <MobileSheet dismiss={() => setLogout(false)}>
          <section
            className="mobile-dialog"
            role="dialog"
            aria-modal="true"
            aria-label={t("mobile.account")}
          >
            <h2>{t("mobile.account")}</h2>
            <p>{email}</p>
            <p>Camera backup will stop for this account. Hidden photos stay in Proton and will be locked on this device.</p>
            <button
              onClick={() => {
                setLogout(false);
                void lock();
              }}
            >
              {t("mobile.lock")}
            </button>
            <button onClick={() => void signOut()}>
              {t("profile.signOut")}
            </button>
            <button onClick={() => setLogout(false)}>
              {t("common.close")}
            </button>
          </section>
        </MobileSheet>
      )}
    </main>
  );
}
