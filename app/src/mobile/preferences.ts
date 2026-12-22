import { LANGS, type Lang } from "../lib/i18n";
import {
  PICKABLE_PALETTES,
  type PaletteKey,
  type ThemeMode,
} from "../lib/theme";
export type MobilePreferences = {
  theme: ThemeMode;
  palette: PaletteKey;
  amoled: boolean;
  wifi: boolean;
  skip: boolean;
  strip: boolean;
  driveEnabled: boolean;
  landing: "library" | "albums";
  columns: number;
  lang?: Lang;
};
const key = "pfp.ios.appearance.v1";
export function readMobilePreferences(): MobilePreferences {
  let data: Partial<MobilePreferences> = {};
  try {
    data = JSON.parse(localStorage.getItem(key) ?? "{}");
  } catch {}
  return {
    theme: ["light", "dark", "system"].includes(data.theme ?? "")
      ? data.theme!
      : "system",
    palette: PICKABLE_PALETTES.some((p) => p.key === data.palette)
      ? data.palette!
      : "default",
    amoled: data.amoled === true,
    wifi: data.wifi === true,
    skip: data.skip !== false,
    strip: data.strip === true,
    driveEnabled: data.driveEnabled !== false,
    landing: data.landing === "albums" ? "albums" : "library",
    columns: [2, 3, 4, 5, 6].includes(data.columns ?? 0) ? data.columns! : 0,
    ...(LANGS.some((l) => l.value === data.lang) ? { lang: data.lang } : {}),
  };
}
export function saveMobilePreferences(change: Partial<MobilePreferences>) {
  const next = { ...readMobilePreferences(), ...change };
  localStorage.setItem(key, JSON.stringify(next));
  return next;
}
export const mobileLanguageStorage = {
  async read() {
    return readMobilePreferences().lang;
  },
  async write(lang: Lang) {
    saveMobilePreferences({ lang });
  },
};

/** The exact sync IDs used by desktop; security and backup preferences stay device-local. */
export function mobileSyncedValues(
  change = readMobilePreferences(),
): { id: string; x: unknown }[] {
  return [
    { id: "appearance.theme", x: change.theme },
    { id: "appearance.palette", x: change.palette },
    { id: "appearance.amoled", x: change.amoled },
    ...(change.lang ? [{ id: "appearance.language", x: change.lang }] : []),
  ];
}
export function applySyncedMobilePreferences(
  values: { key: string; value: unknown }[],
) {
  const next: Partial<MobilePreferences> = {};
  for (const { key, value } of values) {
    if (
      key === "appearance.theme" &&
      (value === null || ["light", "dark", "system"].includes(String(value)))
    )
      next.theme = (value ?? "system") as ThemeMode;
    if (
      key === "appearance.palette" &&
      (value === null || PICKABLE_PALETTES.some((p) => p.key === value))
    )
      next.palette = (value ?? "default") as PaletteKey;
    if (
      key === "appearance.amoled" &&
      (value === null || typeof value === "boolean")
    )
      next.amoled = value === true;
    if (
      key === "appearance.language" &&
      LANGS.some((lang) => lang.value === value)
    )
      next.lang = value as Lang;
  }
  return saveMobilePreferences(next);
}
