import { useEffect, useRef, type ReactNode } from "react";
import { useT } from "../lib/i18n";
import {
  FaceIcon, SearchIcon, ContentCopyIcon, CalendarViewIcon,
  UploadArrowIcon,
  MapIcon,
  CollectionsIcon,
  OfflinePinIcon,
  LabelIcon,
  LockIcon,
  PersonAddIcon,
  CalendarIcon,
  GearIcon,
  FolderIcon,
  HeartIcon,
  NavAlbumsIcon,
  NavPhotosIcon,
  NavSharedIcon,
  NavTrashIcon,
} from "../components/icons";
import { MOBILE_DESTINATIONS, type MobileRoute } from "./navigation";
const icons: Record<MobileRoute, typeof NavPhotosIcon> = {
  people: FaceIcon,
  duplicates: ContentCopyIcon,
  fixdates: CalendarViewIcon,
  map: MapIcon,
  collection: CollectionsIcon,
  offline: OfflinePinIcon,
  labels: LabelIcon,
  hidden: LockIcon,
  library: NavPhotosIcon,
  drive: FolderIcon,
  favorites: HeartIcon,
  albums: NavAlbumsIcon,
  shared: NavSharedIcon,
  calendar: CalendarIcon,
  trash: NavTrashIcon,
  settings: GearIcon,
};
export function MobileNavigation({
  route,
  email,
  onNavigate,
  onClose,
  onLock,
  onSignOut,
  onAddAccount,
  otherAccounts,
  onImport,
  pinned = false,
  driveEnabled = true,
}: {
  pinned?: boolean;
  driveEnabled?: boolean;
  route: MobileRoute;
  email: string;
  onNavigate: (route: MobileRoute) => void;
  onClose: () => void;
  onLock: () => void;
  onSignOut: () => void;
  onAddAccount?: () => void;
  otherAccounts?: ReactNode;
  onImport?: () => void;
}) {
  const t = useT();
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    if (pinned) return;
    const previous = document.activeElement as HTMLElement | null;
    panel.current?.querySelector<HTMLButtonElement>("button")?.focus();
    return () => previous?.focus();
  }, [pinned]);
  const entries = MOBILE_DESTINATIONS.filter((item) => item.enabled && (driveEnabled || item.key !== "drive"));
  const groups = [...new Set(entries.map((item) => item.group))];
  return (
    <div
      className={pinned ? "mobile-sidebar-wrapper" : "mobile-drawer-backdrop"}
      onClick={pinned ? undefined : onClose}
    >
      <nav
        ref={panel}
        className={pinned ? "mobile-drawer mobile-sidebar" : "mobile-drawer"}
        aria-label={t("mobile.menu")}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(event) => {
          if (pinned) return;
          if (event.key === "Escape") {
            event.preventDefault();
            onClose();
          }
          if (event.key === "Tab") {
            const buttons = [
              ...panel.current!.querySelectorAll<HTMLButtonElement>("button"),
            ];
            const first = buttons[0],
              last = buttons[buttons.length - 1];
            if (event.shiftKey && document.activeElement === first) {
              event.preventDefault();
              last.focus();
            } else if (!event.shiftKey && document.activeElement === last) {
              event.preventDefault();
              first.focus();
            }
          }
        }}
      >
        <header>
          <strong>Photos for Proton</strong>
          {!pinned && (
            <button aria-label={t("common.close")} onClick={onClose}>
              ×
            </button>
          )}
        </header>
        <div className="mobile-drawer-pages">
          {groups.map((group) => (
            <section key={group}>
              {group && <h2>{t(group)}</h2>}
              {group === "sidebar.utilities" && onImport && <button onClick={() => { onImport(); onClose(); }}><UploadArrowIcon size={20}/><span>{t("mobile.importPhotos")}</span></button>}
              {entries
                .filter((item) => item.group === group)
                .map((item) => {
                  const Icon = icons[item.key];
                  return (
                    <button
                      key={item.key}
                      aria-current={route === item.key ? "page" : undefined}
                      onClick={() => {
                        onNavigate(item.key);
                        onClose();
                      }}
                    >
                      {Icon && <Icon size={20} />}
                      <span>{t(item.label)}</span>
                    </button>
                  );
                })}
            </section>
          ))}
        </div>
        <footer>
          {otherAccounts ? (
            <details className="mobile-drawer-account">
              <summary aria-label={`${t("mobile.switchAccount")}: ${email}`}>{email}</summary>
              <div className="mobile-account-options">{otherAccounts}</div>
            </details>
          ) : <p>{email}</p>}
          {onAddAccount && (
            <button type="button" onClick={onAddAccount} aria-label={t("mobile.addAccount")} title={t("mobile.addAccount")}>
              <PersonAddIcon size={20} />
            </button>
          )}
          <button onClick={onLock}>{t("mobile.lock")}</button>
          <button onClick={onSignOut}>{t("profile.signOut")}</button>
        </footer>
      </nav>
    </div>
  );
}

export type GalleryPage = "library" | "albums";

export function MobileDock({ page, onChange }: {
  page: GalleryPage;
  onChange: (next: GalleryPage | "search") => void;
}) {
  const t = useT();
  return <nav className="mobile-dock" aria-label={t("nav.photos")}>
    {([
      ["library", NavPhotosIcon, t("nav.photos")],
      ["albums", NavAlbumsIcon, t("nav.albums")],
      ["search", SearchIcon, t("photos.search")],
    ] as const).map(([key, Icon, label]) =>
      <button key={key} aria-current={page === key ? "page" : undefined} onClick={() => onChange(key)}>
        <Icon size={19}/>{label}
      </button>)}
  </nav>;
}

export function MobileAlbumLinks({ driveEnabled, onNavigate }: {
  driveEnabled: boolean;
  onNavigate: (next: MobileRoute) => void;
}) {
  const t = useT();
  const links: MobileRoute[] = ["collection", "map", "offline", "hidden", "people", "shared"];
  if (driveEnabled) links.push("drive");
  return <div className="mobile-album-links">
    {links.map(key => {
      const Icon = icons[key];
      const entry = MOBILE_DESTINATIONS.find(item => item.key === key)!;
      return <button key={key} data-route={key} onClick={() => onNavigate(key)}>
        <Icon size={20}/>{t(entry.label)}
      </button>;
    })}
  </div>;
}
