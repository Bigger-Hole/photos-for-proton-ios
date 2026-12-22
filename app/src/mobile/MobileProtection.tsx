import { useState, type FormEvent } from "react";
import { useT, useTn } from "../lib/i18n";
import type { LockMode } from "./contracts";

export function MobileProtection({
  biometricAvailable,
  initialMode,
  onConfirm,
}: {
  biometricAvailable: boolean;
  initialMode?: LockMode;
  onConfirm: (mode: LockMode, password?: string, hiddenPolicy?: { mode: "password" | "biometric"; password?: string }) => Promise<void>;
}) {
  const t = useT(),
    tn = useTn();
  const [mode, setMode] = useState<LockMode>(
    initialMode ?? (biometricAvailable ? "biometric" : "password"),
  );
  const [hiddenBiometric, setHiddenBiometric] = useState(false);
  const [hiddenPassword, setHiddenPassword] = useState("");
  const [hiddenRepeat, setHiddenRepeat] = useState("");
  const [step, setStep] = useState<"choose" | "password">("choose");
  const [password, setPassword] = useState(""),
    [repeat, setRepeat] = useState("");
  const [error, setError] = useState<string | null>(null),
    [busy, setBusy] = useState(false);
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setError(null);
    if (mode === "password" && step === "choose") {
      setStep("password");
      return;
    }
    if (mode === "password") {
      if ([...password].length < 8) {
        setError(tn("protect.tooShort", 8, { n: 8 }));
        return;
      }
      if (password !== repeat) {
        setError(t("protect.mismatch"));
        return;
      }
    }
    if (!initialMode && !hiddenBiometric && ([...hiddenPassword].length < 8 || hiddenPassword !== hiddenRepeat || (mode === "password" && hiddenPassword === password))) {
      setError("Choose a separate Hidden password of at least 8 characters and repeat it."); return;
    }
    setBusy(true);
    try {
      if (initialMode) await onConfirm(mode, mode === "password" ? password : undefined);
      else await onConfirm(mode, mode === "password" ? password : undefined, { mode: hiddenBiometric ? "biometric" : "password", password: hiddenBiometric ? undefined : hiddenPassword });
      setHiddenPassword(""); setHiddenRepeat("");
      setPassword("");
      setRepeat("");
    } catch {
      setError(t("mobile.protectionError"));
    } finally {
      setBusy(false);
    }
  }
  return (
    <form
      className="mobile-protection-form"
      onSubmit={(event) => void submit(event)}
    >
      <h2>{t("mobile.protectTitle")}</h2>
      {step === "choose" ? (
        <>
          <p>{t("mobile.protectIntro")}</p>
          {(
            [
              ...(biometricAvailable
                ? [
                    [
                      "biometric",
                      "mobile.biometric",
                      "mobile.biometricDescription",
                    ],
                  ]
                : []),
              ["password", "protect.password", "protect.passwordDesc"],
              [
                "device",
                "protect.device",
                "mobile.deviceProtectionDescription",
              ],
            ] as [LockMode, string, string][]
          ).map(([choice, label, description]) => (
            <label className="mobile-lock-choice" key={choice}>
              <input
                type="radio"
                name="mobile-protection"
                value={choice}
                checked={mode === choice}
                onChange={() => setMode(choice)}
                disabled={busy}
              />
              <span>
                <strong>{t(label)}</strong>
                <small>{t(description)}</small>
              </span>
            </label>
          ))}
        </>
      ) : (
        <>
          <p>{t("protect.passwordDesc")}</p>
          <label>
            <span>{t("protect.newPassword")}</span>
            <input
              type="password"
              autoComplete="new-password"
              autoFocus
              maxLength={1024}
              value={password}
              onInput={(event) => setPassword(event.currentTarget.value)}
              disabled={busy}
            />
          </label>
          <label>
            <span>{t("protect.repeatPassword")}</span>
            <input
              type="password"
              autoComplete="new-password"
              maxLength={1024}
              value={repeat}
              onInput={(event) => setRepeat(event.currentTarget.value)}
              disabled={busy}
            />
          </label>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setStep("choose");
              setPassword("");
              setRepeat("");
              setError(null);
            }}
          >
            {t("common.back")}
          </button>
        </>
      )}
      {!initialMode && <fieldset disabled={busy}><legend>Hidden protection</legend>
        <p>Choose a separate password for Hidden, or explicitly allow Face ID / device authentication. Existing Hidden protection is kept when signing in again.</p>
        {biometricAvailable && <label><input type="checkbox" checked={hiddenBiometric} onChange={(e) => setHiddenBiometric(e.target.checked)} />Allow Face ID / device authentication for Hidden</label>}
        {!hiddenBiometric && <><label>Hidden password<input type="password" autoComplete="new-password" maxLength={1024} value={hiddenPassword} onInput={(e) => setHiddenPassword(e.currentTarget.value)} /></label><label>Repeat Hidden password<input type="password" autoComplete="new-password" maxLength={1024} value={hiddenRepeat} onInput={(e) => setHiddenRepeat(e.currentTarget.value)} /></label></>}
      </fieldset>}
      {error && (
        <p className="mobile-error" role="alert">
          {error}
        </p>
      )}
      <button className="mobile-primary" type="submit" disabled={busy}>
        {t(busy ? "common.loading" : "protect.continue")}
      </button>
    </form>
  );
}
