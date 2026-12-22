/** Mac destinations: an entry is enabled only with working mobile handlers and a screen. */
export const MOBILE_DESTINATIONS = [
  { key: "library", label: "nav.library", group: "nav.photos", enabled: true },
  { key: "drive", label: "mobile.drive", group: "nav.photos", enabled: true },
  {
    key: "favorites",
    label: "library.favorites",
    group: "nav.photos",
    enabled: true,
  },
  {
    key: "albums",
    label: "nav.albums",
    group: "sidebar.collections",
    enabled: true,
  },
  {
    key: "shared",
    label: "nav.shared",
    group: "sidebar.collections",
    enabled: true,
  },
  {
    key: "people",
    label: "library.people",
    group: "sidebar.collections",
    enabled: true,
  },
  {
    key: "labels",
    label: "library.labels",
    group: "sidebar.collections",
    enabled: true,
  },
  {
    key: "map",
    label: "library.map",
    group: "sidebar.collections",
    enabled: true,
  },
  {
    key: "calendar",
    label: "mobile.calendar",
    group: "sidebar.collections",
    enabled: true,
  },
  {
    key: "collection",
    label: "library.collection",
    group: "sidebar.collections",
    enabled: true,
  },
  {
    key: "offline",
    label: "library.offline",
    group: "sidebar.collections",
    enabled: true,
  },
  {
    key: "duplicates",
    label: "sidebar.duplicates",
    group: "sidebar.utilities",
    enabled: true,
  },
  {
    key: "fixdates",
    label: "fixDates.title",
    group: "sidebar.utilities",
    enabled: true,
  },
  {
    key: "hidden",
    label: "hidden.title",
    group: "sidebar.utilities",
    enabled: true,
  },
  { key: "trash", label: "nav.trash", group: "", enabled: true },
  { key: "settings", label: "settings.title", group: "", enabled: true },
] as const;
export type MobileRoute = (typeof MOBILE_DESTINATIONS)[number]["key"];
