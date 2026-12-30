import { CameraBackupSettings } from "./CameraBackup";
import {
  ArrowBackIcon,
  BackupIcon,
  FolderIcon,
  LockIcon,
  PaletteIcon,
  PersonAddIcon,
  SearchIcon,
  TuneIcon,
  ChevronRightIcon,
} from "../components/icons";
import { MOBILE_DESTINATIONS, type MobileRoute } from "./navigation";
import { useEffect, useState, type ReactNode } from "react";
import { LANGS, useLang, useT } from "../lib/i18n";
import {
  applyTheme,
  PICKABLE_PALETTES,
  type PaletteKey,
  type ThemeMode,
} from "../lib/theme";
import { formatBytes } from "../components/ProfileMenu";
import type { MobileRuntime } from "./runtime";
import type { ProtectionStatus } from "./contracts";
import { MobileProtection } from "./MobileProtection";
import {
  readMobilePreferences,
  saveMobilePreferences,
  mobileSyncedValues,
} from "./preferences";
import { version } from "../../src-tauri/tauri.ios.conf.json";

export function MobileSettings({
  runtime,
  email,
  accountOptions,
  onNavigate, onImport, onLock,
  onProtectionChanged,
  onDriveEnabledChange,
}: {
  runtime: MobileRuntime;
  email: string;
  accountOptions?: ReactNode;
  onImport?: () => void;
  onLock?: () => void;
  onNavigate: (route: MobileRoute) => void;
  onDriveEnabledChange?: (enabled: boolean) => void;
  onProtectionChanged: (status: ProtectionStatus) => void;
}) {
  const t = useT(),
    { lang, setLang } = useLang();
  const [appearance, setAppearance] = useState(readMobilePreferences);
  const [policy, setPolicy] = useState<ProtectionStatus | null>(null),
    [changing, setChanging] = useState(false),
    [error, setError] = useState(false);
  const [account, setAccount] = useState<{
    displayName: string;
    usedSpace: number;
    maxSpace: number;
  } | null>(null);
  useEffect(() => {
    let live = true;
    void runtime.call("getAccountInfo").then(info => {
      if (live) setAccount(info as typeof account);
    }).catch(() => { if (live) setError(true); });
    void runtime.call("lockStatus").then(status => {
      if (live) setPolicy(status as ProtectionStatus);
    }).catch(() => { if (live) setError(true); });
    return () => {
      live = false;
    };
  }, [runtime]);
  function change(next: Partial<typeof appearance>) {
    const merged = { ...appearance, ...next };
    setError(false);
    void runtime
      .call("setSyncedSettings", {
        values: mobileSyncedValues(merged).filter((value) =>
          Object.prototype.hasOwnProperty.call(
            next,
            (
              {
                "appearance.theme": "theme",
                "appearance.palette": "palette",
                "appearance.amoled": "amoled",
                "appearance.language": "lang",
              } as Record<string, string>
            )[value.id] ?? "",
          ),
        ),
      })
      .then(() => {
        const saved = saveMobilePreferences(next);
        setAppearance(saved);
        applyTheme(saved.theme, saved.palette, saved.amoled, false);
      })
      .catch(() => setError(true));
  }
  const [search, setSearch] = useState("");
  const query = search.trim().toLocaleLowerCase();
  const [page, setPage] = useState<"Sync" | "Privacy & security" | null>(null);
  const toggle = (key: "wifi" | "skip" | "strip", title: string, hint: string) =>
    <label className="mobile-check"><span>{title}<small>{hint}</small></span>
      <input type="checkbox" role="switch" checked={appearance[key]} onChange={event =>
        setAppearance(saveMobilePreferences({ [key]: event.currentTarget.checked }))}/>
    </label>;
  if (page) return <div className="mobile-page mobile-settings mobile-subpage">
    <header><button disabled={changing} onClick={() => setPage(null)}><ArrowBackIcon size={20}/><span className="mobile-sr-only">Back</span></button><strong>{page}</strong></header>
    {page === "Sync" ? <>
      <button className="sync-now" onClick={onImport}><BackupIcon size={20}/>Sync now</button>
      <h3>Network usage</h3>
      <section>{toggle("wifi", "Start uploads on Wi-Fi only", "Checks before each selected photo. An upload in progress can finish over cellular.")}</section>
      <h3>What gets backed up</h3>
      <section>Selected photos<small>Choose up to 200 photos per upload to {email}. Keep the app open while uploading.</small>
        {toggle("skip", "Skip duplicates", "Default for new photo uploads. You can change this before uploading.")}
      </section>
      <h3>How backup runs</h3>
      <CameraBackupSettings />
      {account && <section><progress max={account.maxSpace || 1} value={account.usedSpace}/><small>{formatBytes(account.usedSpace)} / {formatBytes(account.maxSpace)}</small></section>}
    </> : <>
      <h3>Privacy</h3>
      <section>{toggle("strip", "Remove metadata from photo exports", "Export a still JPEG without original metadata from the viewer. Proton links and video exports are unchanged.")}</section>
      <h3>Security</h3>
      <section>App Lock
          {changing && policy ? (
            <>
              <MobileProtection
                biometricAvailable={policy.biometricAvailable}
                initialMode={policy.mode ?? undefined}
                onConfirm={async (mode, password) => {
                  const value = (await runtime.call("changeProtection", {
                    mode,
                    ...(password === undefined ? {} : { password }),
                  })) as ProtectionStatus;
                  setPolicy(value);
                  onProtectionChanged(value);
                  setChanging(false);
                }}
              />
              <button onClick={() => setChanging(false)}>
                {t("common.cancel")}
              </button>
            </>
          ) : (
            <>
              <p>
                {policy?.mode
                  ? t(
                      policy.mode === "password"
                        ? "protect.password"
                        : policy.mode === "device"
                          ? "protect.device"
                          : "mobile.biometric",
                    )
                  : error ? t("mobile.settingsError") : t("common.loading")}
              </p>
              <button disabled={!policy?.mode} onClick={() => setChanging(true)}>
                {t("mobile.changeProtection")}
              </button>
            </>
          )}

      {!changing && <button onClick={onLock}>Lock now</button>}
      </section>
      {!changing && <section><button data-route="hidden" onClick={() => onNavigate("hidden")}>Hidden Photos<ChevronRightIcon size={18}/></button>
        <small>Open your protected collection using its separate unlock method.</small></section>}
    </>}
  </div>;
  const sections = [
    {
      title: t("mobile.account"),
      icon: PersonAddIcon,
      keywords: email,
      content: (
        <>
          <p>{account?.displayName}</p>
          <p>{email}</p>
          {accountOptions}
          {account && (
            <>
              <progress max={account.maxSpace || 1} value={account.usedSpace} />
              <p>
                {formatBytes(account.usedSpace)} /{" "}
                {formatBytes(account.maxSpace)}
              </p>
            </>
          )}
        </>
      ),
    },
    {
      title: "Backup & storage",
      icon: BackupIcon,
      keywords: t("mobile.backup") + " sync wifi upload",
      routes: ["duplicates", "trash", "offline", "fixdates"],
      content: (
        <>
          <button data-route="sync" onClick={() => setPage("Sync")}>Sync<ChevronRightIcon size={18}/></button>
        </>
      ),
    },
    {
      title: t("mobile.drive"),
      icon: FolderIcon,
      keywords: t("mobile.driveEnabled"),
      routes: appearance.driveEnabled ? ["drive"] : [],
      content: (
        <>
          <label className="mobile-check">
            <input
              type="checkbox"
              checked={appearance.driveEnabled}
              onChange={(event) => {
                const driveEnabled = event.currentTarget.checked;
                setAppearance(saveMobilePreferences({ driveEnabled }));
                onDriveEnabledChange?.(driveEnabled);
              }}
            />
            {t("mobile.driveEnabled")}
          </label>
        </>
      ),
    },
    {
      title: "Appearance & language",
      icon: PaletteIcon,
      keywords: [
        t("settings.theme"),
        t("settings.language"),
        t("settings.palette"),
        t("mobile.pureBlack"),
        "grid columns landing tab",
      ].join(" "),
      content: (
        <>
          <label>
            {t("settings.theme")}
            <select
              value={appearance.theme}
              onChange={(e) => change({ theme: e.target.value as ThemeMode })}
            >
              {(["system", "light", "dark"] as const).map((value) => (
                <option key={value} value={value}>
                  {t(`settings.theme.${value}`)}
                </option>
              ))}
            </select>
          </label>
          <label>
            {t("settings.palette")}
            <select
              value={appearance.palette}
              onChange={(e) =>
                change({ palette: e.target.value as PaletteKey })
              }
            >
              {PICKABLE_PALETTES.map((p) => (
                <option key={p.key} value={p.key}>
                  {t(p.labelKey)}
                </option>
              ))}
            </select>
          </label>
          <label className="mobile-check">
            <input
              type="checkbox"
              checked={appearance.amoled}
              onChange={(e) => change({ amoled: e.target.checked })}
            />
            {t("mobile.pureBlack")}
          </label>
          <label>
            {t("settings.language")}
            <select
              value={lang}
              onChange={(e) => {
                const language = e.target.value as typeof lang;
                void runtime
                  .call("setSyncedSettings", {
                    values: [{ id: "appearance.language", x: language }],
                  })
                  .then(() => setLang(language))
                  .catch(() => setError(true));
              }}
            >
              {LANGS.map((l) => (
                <option key={l.value} value={l.value}>
                  {l.label}
                </option>
              ))}
            </select>
          </label>
          <label>
            Landing tab
            <select
              aria-label="Landing tab"
              value={appearance.landing}
              onChange={(event) =>
                setAppearance(
                  saveMobilePreferences({
                    landing:
                      event.target.value === "albums" ? "albums" : "library",
                  }),
                )
              }
            >
              <option value="library">{t("nav.photos")}</option>
              <option value="albums">{t("nav.albums")}</option>
            </select>
          </label>
          <label>
            Grid columns
            <select
              aria-label="Grid columns"
              value={appearance.columns}
              onChange={(event) =>
                setAppearance(
                  saveMobilePreferences({
                    columns: Number(event.target.value),
                  }),
                )
              }
            >
              <option value={0}>Automatic</option>
              {[2, 3, 4, 5, 6].map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </label>
        </>
      ),
    },
    {
      title: "Library",
      icon: TuneIcon,
      keywords: "",
      routes: ["labels", "map", "calendar"],
      content: null,
    },
    {
      title: "Privacy",
      icon: LockIcon,
      keywords: "security password biometric app lock hidden photos strip metadata export",
      content: <button data-route="privacy" onClick={() => setPage("Privacy & security")}>Privacy &amp; security<ChevronRightIcon size={18}/></button>,
    },
  ];
  const groups = sections.map((section) => {
    const links = MOBILE_DESTINATIONS.filter((item) =>
      section.routes?.includes(item.key),
    );
    const match = [
      section.title,
      section.keywords,
      ...links.map((item) => t(item.label)),
    ]
      .join(" ")
      .toLocaleLowerCase()
      .includes(query);
    return { ...section, links, match };
  });
  return (
    <div className="mobile-page mobile-settings">
      <small className="mobile-version">Photos for Proton · Version {version}</small>
      <div className="mobile-settings-search">
        <SearchIcon size={20} />
        <input
          type="search"
          aria-label="Search settings"
          placeholder="Search settings"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
      </div>
      {!groups.some((group) => group.match) && (
        <p role="status">No matching settings</p>
      )}
      {groups.map(({ title, icon: Icon, content, links, match }, index) => (
        <details key={index} hidden={!match} open={!!query || index < 2}>
          <summary>
            <Icon size={21} />
            {title}
            <ChevronRightIcon size={18} />
          </summary>
          <div>
            {content}
            {links.map((item) => (
              <button
                key={item.key}
                data-route={item.key}
                onClick={() => onNavigate(item.key)}
              >
                {t(item.label)}
                <ChevronRightIcon size={18} />
              </button>
            ))}
          </div>
        </details>
      ))}
      {error && (
        <p className="mobile-error" role="alert">
          {t("mobile.settingsError")}
        </p>
      )}
    </div>
  );
}
