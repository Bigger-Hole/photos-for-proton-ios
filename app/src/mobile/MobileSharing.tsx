import { MobileSheet } from "./MobileSheet";
import { CloseIcon, GearIcon, PersonAddIcon, ShareIcon } from "../components/icons";
import { useEffect, useState } from "react";
import type { SharingInfo } from "../../../sidecar/proton/sharing";
import { useT } from "../lib/i18n";
import type { MobileRuntime } from "./runtime";
export function MobileSharing({
  uid,
  runtime,
  onClose,
}: {
  uid: string;
  runtime: MobileRuntime;
  onClose: () => void;
}) {
  const t = useT();
  const [panel, setPanel] = useState<"link" | "invite" | "access" | null>(null);
  const [copied, setCopied] = useState(false);
  function toggle(next: NonNullable<typeof panel>) {
    setPanel(panel === next ? null : next);
    setStopping(false);
    setCopied(false);
    setError(false);
  }
  const [info, setInfo] = useState<SharingInfo | null>(null),
    [error, setError] = useState(false),
    [busy, setBusy] = useState(false),
    [email, setEmail] = useState(""),
    [role, setRole] = useState("viewer"),
    [stopping, setStopping] = useState(false);
  const [linkOptions, setLinkOptions] = useState(false),
    [password, setPassword] = useState(""),
    [passwordAction, setPasswordAction] = useState("keep"),
    [expiry, setExpiry] = useState(""),
    [expiryAction, setExpiryAction] = useState("keep"),
    [message, setMessage] = useState("");
  useEffect(() => {
    let live = true;
    void runtime
      .call("getSharingInfo", { uid })
      .then((value) => {
        if (live) setInfo(value as SharingInfo);
      })
      .catch(() => {
        if (live) setError(true);
      });
    return () => {
      live = false;
    };
  }, [runtime, uid]);
  async function update(method: string, params: Record<string, unknown> = {}) {
    setBusy(true);
    setError(false);
    try {
      setInfo((await runtime.call(method, { uid, ...params })) as SharingInfo);
      setCopied(false);
      if (method === "invitePeople") setPanel("access");
      setEmail("");
      setPassword("");
      setPasswordAction("keep");
      setExpiryAction("keep");
      setExpiry("");
      setLinkOptions(false);
      setMessage("");
      setStopping(false);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <MobileSheet dismiss={() => onClose()}>
      <section
        className="mobile-dialog mobile-share-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={t("mobile.share")}
      >
        <div className="mobile-share-heading">
          <h2>{t("mobile.share")}</h2>
          <button aria-label={t("common.close")} onClick={onClose}><CloseIcon size={20}/></button>
        </div>
        {!info && !error && <p>{t("common.loading")}</p>}
        {info && (
          <>
            <div className="mobile-share-actions">
              {info.canShare && <button disabled={busy} aria-expanded={panel === "invite"} onClick={() => toggle("invite")}>
                <PersonAddIcon size={24}/>Invite people
              </button>}
              {info.supportsPublicLink && (info.canShare || info.publicLink) && (
                <button disabled={busy} aria-expanded={panel === "link"} onClick={() => toggle("link")}>
                  <ShareIcon size={24}/>{t("mobile.publicLink")}
                </button>
              )}
              <button disabled={busy} aria-expanded={panel === "access"} onClick={() => toggle("access")}>
                <GearIcon size={24}/>Manage access ({info.people.length})
              </button>
            </div>
            {panel === "link" && info.supportsPublicLink && (
              <section>

                {info.publicLink ? (
                  <>
                    <input
                      readOnly
                      aria-label={t("mobile.publicLink")}
                      value={info.publicLink.url}
                      onFocus={(e) => e.currentTarget.select()}
                    />
                    <button
                      disabled={busy}
                      onClick={() =>
                        void runtime
                          .call("copyText", { value: info.publicLink!.url })
                          .then(() => { setCopied(true); setError(false); })
                          .catch(() => { setCopied(false); setError(true); })
                      }
                    >
                      {copied ? "Link copied" : t("mobile.copyLink")}
                    </button>
                    {info.canShare && (
                      <button
                        disabled={busy}
                        onClick={() => void update("removePublicLink")}
                      >
                        {t("mobile.removeLink")}
                      </button>
                    )}
                  </>
                ) : (
                  info.canShare && (
                    <button
                      disabled={busy}
                      onClick={() =>
                        void update("setPublicLink", { options: {} })
                      }
                    >
                      {t("mobile.createLink")}
                    </button>
                  )
                )}
                {info.canShare && (
                  <>
                    <button
                      disabled={busy}
                      onClick={() => setLinkOptions((value) => !value)}
                    >
                      {t("mobile.linkOptions")}
                    </button>
                    {linkOptions && (
                      <form
                        onSubmit={(event) => {
                          event.preventDefault();
                          const options: Record<string, unknown> = {};
                          if (passwordAction === "set")
                            options.customPassword = password;
                          else if (passwordAction === "remove")
                            options.customPassword = null;
                          if (expiryAction === "set")
                            options.expiration = new Date(expiry).getTime();
                          else if (expiryAction === "remove")
                            options.expiration = null;
                          void update("setPublicLink", { options });
                        }}
                      >
                        <label>
                          {t("mobile.linkPassword")}
                          <select
                            value={passwordAction}
                            onChange={(e) => setPasswordAction(e.target.value)}
                          >
                            <option value="keep">
                              {t("mobile.keepCurrent")}
                            </option>
                            <option value="set">
                              {t("mobile.setPassword")}
                            </option>
                            <option value="remove">
                              {t("mobile.removePassword")}
                            </option>
                          </select>
                        </label>
                        {passwordAction === "set" && (
                          <input
                            type="password"
                            autoComplete="new-password"
                            aria-label={t("mobile.linkPassword")}
                            required
                            maxLength={50}
                            value={password}
                            onChange={(e) => setPassword(e.target.value)}
                          />
                        )}
                        <label>
                          {t("mobile.linkExpiry")}
                          <select
                            value={expiryAction}
                            onChange={(e) => setExpiryAction(e.target.value)}
                          >
                            <option value="keep">
                              {t("mobile.keepCurrent")}
                            </option>
                            <option value="set">{t("mobile.setExpiry")}</option>
                            <option value="remove">
                              {t("mobile.noExpiry")}
                            </option>
                          </select>
                        </label>
                        {expiryAction === "set" && (
                          <input
                            type="datetime-local"
                            aria-label={t("mobile.linkExpiry")}
                            required
                            value={expiry}
                            onChange={(e) => setExpiry(e.target.value)}
                            min={new Date()
                              .toLocaleString("sv-SE")
                              .slice(0, 16)
                              .replace(" ", "T")}
                            max={new Date(Date.now() + 90 * 86400000)
                              .toLocaleString("sv-SE")
                              .slice(0, 16)
                              .replace(" ", "T")}
                          />
                        )}
                        {info.publicLink?.hasCustomPassword && (
                          <small>{t("mobile.passwordProtected")}</small>
                        )}
                        {info.publicLink?.expirationTime && (
                          <small>
                            {t("mobile.expires", {
                              date: new Date(
                                info.publicLink.expirationTime,
                              ).toLocaleString(),
                            })}
                          </small>
                        )}
                        <button type="submit" disabled={busy}>
                          {t("mobile.save")}
                        </button>
                      </form>
                    )}
                  </>
                )}
              </section>
            )}
            {panel === "access" && <section>
              <h3>{t("mobile.peopleWithAccess")}</h3>
              {info.people.map((person) => (
                <div className="mobile-node" key={person.email}>
                  <span>
                    {person.email}
                    <small>{person.state}</small>
                  </span>
                  {person.canChangeRole ? (
                    <select
                      aria-label={person.email}
                      disabled={busy}
                      value={person.role}
                      onChange={(e) =>
                        void update("setPersonRole", {
                          email: person.email,
                          role: e.target.value,
                        })
                      }
                    >
                      <option value="viewer">{t("mobile.viewerRole")}</option>
                      <option value="editor">{t("mobile.editorRole")}</option>
                    </select>
                  ) : (
                    <span>{person.role}</span>
                  )}
                  {info.canShare && person.state !== "member" && (
                    <button
                      disabled={busy}
                      onClick={() =>
                        void update("resendInvitation", {
                          invitationUid: person.uid,
                        })
                      }
                    >
                      {t("mobile.resendInvitation")}
                    </button>
                  )}
                  {info.canShare && person.canChangeRole && (
                    <button
                      disabled={busy}
                      onClick={() =>
                        void update("removePerson", { email: person.email })
                      }
                    >
                      {t("mobile.remove")}
                    </button>
                  )}
                </div>
              ))}
            </section>}
            {panel === "invite" && info.canShare && (
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  void update("invitePeople", {
                    emails: email.split(/[;,\s]+/).filter(Boolean),
                    role,
                    message,
                  });
                }}
              >
                <label>
                  {t("mobile.inviteEmail")}
                  <input
                    type="text"
                    inputMode="email"
                    required
                    maxLength={254}
                    autoComplete="off"
                    value={email}
                    onInput={(e) => setEmail(e.currentTarget.value)}
                  />
                </label>
                <select
                  aria-label={t("mobile.role")}
                  value={role}
                  onChange={(e) => setRole(e.target.value)}
                >
                  <option value="viewer">{t("mobile.viewerRole")}</option>
                  <option value="editor">{t("mobile.editorRole")}</option>
                </select>
                <label>
                  {t("mobile.invitationMessage")}
                  <textarea
                    maxLength={500}
                    value={message}
                    onChange={(e) => setMessage(e.target.value)}
                  />
                </label>
                <button disabled={busy || !email.trim()} type="submit">
                  {t("mobile.sendInvitation")}
                </button>
              </form>
            )}
            {panel === "access" && info.canSetEditorsCanShare && (
              <label>
                <input
                  type="checkbox"
                  checked={info.editorsCanShare}
                  disabled={busy}
                  onChange={(e) =>
                    void update("setEditorsCanShare", { on: e.target.checked })
                  }
                />
                {t("mobile.editorsCanShare")}
              </label>
            )}
            {panel === "access" && info.canShare && info.isShared && (
              <button
                disabled={busy}
                onClick={() =>
                  stopping ? void update("stopSharing") : setStopping(true)
                }
              >
                {t(
                  stopping ? "mobile.confirmStopSharing" : "mobile.stopSharing",
                )}
              </button>
            )}
          </>
        )}
        {error && (
          <p className="mobile-error" role="alert">
            {t("mobile.operationError")}
          </p>
        )}

      </section>
    </MobileSheet>
  );
}
