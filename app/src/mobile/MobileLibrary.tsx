import { MobileSheet } from "./MobileSheet";
import {
  orderPhotos,
  forSave,
  nudgeBlock,
  sortAlbums,
  type AlbumPhotoOrder,
  type AlbumSort,
} from "../lib/albumView";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useLang, useT, useTn } from "../lib/i18n";
import { PhotoCameraIcon, MotionPhotoIcon, FaceIcon, FilterFramesIcon, PanoramaIcon, RawIcon, SearchIcon, PencilIcon, ShareIcon, VisibilityIcon, VisibilityOffIcon, PlayArrowIcon, CloseIcon, MoreHorizIcon, FitScreenIcon, CollectionsIcon, CheckIcon, LibraryAddIcon, LibraryRemoveIcon, LabelIcon, LockIcon, ArrowUpIcon, ArrowDownIcon, OfflinePinIcon, TrashIcon, ImageIcon, ArrowBackIcon, HeartIcon, FolderIcon } from "../components/icons";
import type { AlbumSummary } from "../../../sidecar/proton/albums";
import type { Invitation } from "../../../sidecar/proton/sharing";
import type { ProtectionStatus, TimelineItem } from "./contracts";
import type { MobileRuntime } from "./runtime";
import type { MobileNodeDetails } from "./proton/organisation";
import { MobileCover } from "./MobileCover";
import { MobileGrid } from "./MobileGrid";
import { matchesVisual, ScanControls, VisualSuggestions, useMobileDiscovery, type PhotoGroup } from "./MobileDiscovery";
import { MobileSlideshow } from "./MobileSlideshow";
import { MobileFixDates } from "./MobileFixDates";
import { MobileViewer } from "./MobileViewer";
import { MobileNavigation, MobileDock, MobileAlbumLinks, type GalleryPage } from "./MobileNavigation";
import { MobileSharing } from "./MobileSharing";
import { MobileSettings } from "./MobileSettings";
import { MapView } from "../components/MapView";
import { COLLAGE_MAX } from "../lib/collageLayout";
import { useMobileMetadata } from "./useMobileMetadata";
import { MobileImport } from "./MobileImport";
import { MobileCollage } from "./MobileCollage";
import { MobilePhotoTools } from "./MobilePhotoTools";
import { MobileCalendar } from "./MobileCalendar";
import { MobileOfflineControls } from "./MobileOfflineControls";
import { onThisDay, seasons } from "../lib/memories";
import { MOBILE_DESTINATIONS, type MobileRoute } from "./navigation";

import { readMobilePreferences } from "./preferences";
import type { DriveImportNode } from "./proton/driveImport";
import { useDriveBrowser } from "./useDriveBrowser";

type Result = { uid: string; ok: boolean; already?: boolean; error?: string };
type Prompt = {
  title: string;
  message?: string;
  input?: boolean;
  initial?: string;
  allowEmpty?: boolean;
  confirm: string;
  run: (value: string) => Promise<void>;
};
export function MobileLibrary({
  items,
  loading,
  preferCachedPreviews,
  runtime,
  email,
  accountOptions,
  onAddAccount,
  otherAccounts,
  onRefresh,
  onLock,
  onSignOut,
  onProtectionChanged,
  initialRoute = "library",
  onRequestHidden,
}: {
  items: TimelineItem[];
  loading: boolean;
  preferCachedPreviews?: boolean;
  runtime: MobileRuntime;
  email: string;
  accountOptions?: ReactNode;
  onAddAccount?: () => void;
  otherAccounts?: ReactNode;
  onRefresh: (removed?: string[]) => void;
  onLock: () => void;
  onSignOut: () => void;
  onProtectionChanged: (status: ProtectionStatus) => void;
  initialRoute?: MobileRoute;
  onRequestHidden?: () => Promise<boolean>;
}) {
  const t = useT(),
    tn = useTn(),
    { lang } = useLang();
  const [searchFrom, setSearchFrom] = useState<GalleryPage | null>(null);
  const [addingPhotos, setAddingPhotos] = useState<Set<string> | null>(null);
  const [showTools, setShowTools] = useState(false);
  const [grouping, setGrouping] = useState<"day"|"month"|"year">("day");

  const gallery = useRef<HTMLDivElement>(null);
  const swipe = useRef<{ x: number; y: number } | null>(null);
  const [driveEnabled, setDriveEnabled] = useState(() => readMobilePreferences().driveEnabled);
  const [route, setRoute] = useState<MobileRoute>(
    () => initialRoute === "library" ? readMobilePreferences().landing
      : initialRoute === "drive" && !driveEnabled ? "library" : initialRoute,
  ),
    [menu, setMenu] = useState(false),
    [album, setAlbum] = useState<AlbumSummary | null>(null);
  const [albums, setAlbums] = useState<AlbumSummary[]>([]),
    [rows, setRows] = useState<TimelineItem[]>([]),
    [nodes, setNodes] = useState<MobileNodeDetails[]>([]),
    [invitations, setInvitations] = useState<Invitation[]>([]);
  const [albumOrdering, setAlbumOrdering] = useState<{
    mode: AlbumPhotoOrder | null;
    order: string[];
  }>({ mode: null, order: [] });
  const [albumSearch, setAlbumSearch] = useState(false);
  const [albumSort, setAlbumSort] = useState<AlbumSort>("activity");
  const [revision, setRevision] = useState(0),
    [reading, setReading] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState<string | null>(null);
  const [drivePath, setDrivePath] = useState<DriveImportNode[]>([]);
  const [driveRevision, setDriveRevision] = useState(0);
  const inDrive = route === "drive";
  const driveUid = drivePath.at(-1)?.uid;
  const driveBreadcrumbs = useRef<HTMLElement>(null);
  useEffect(() => {
    const breadcrumbs = driveBreadcrumbs.current;
    if (breadcrumbs) breadcrumbs.scrollLeft = breadcrumbs.scrollWidth;
  }, [driveUid, inDrive]);
  const drive = useDriveBrowser(runtime, inDrive && driveEnabled, driveUid, driveRevision);
  const driveMedia = useMemo(() => drive.items.filter(node => !node.folder).map(node => ({
    uid: node.uid,
    captureTime: node.captureTime ?? 0,
    tags: node.mime.startsWith("video/") ? [2] : [],
  })), [drive.items]);
  const driveNames = useMemo(() => new Map(drive.items.map(node => [node.uid, node.name])), [drive.items]);
  const [importing, setImporting] = useState(false);
  const [collage, setCollage] = useState<string[] | null>(null);
  const gridPreviews = useRef<ReadonlyMap<string, string>>(new Map());
  const [viewerUid, setViewer] = useState<string | null>(null),
    [selecting, setSelecting] = useState(false),
    [selected, setSelected] = useState(new Set<string>());
  const [favoriteChanges, setFavoriteChanges] = useState<ReadonlyMap<string, boolean>>(new Map());
  const refreshFavorites = useRef(false);
  useEffect(() => {
    // Refresh after the viewer closes so removing a favorite cannot replace the
    // current photo with the next row in the filtered Favorites grid.
    if (viewerUid !== null || !refreshFavorites.current) return;
    refreshFavorites.current = false;
    setRevision(value => value + 1);
    onRefresh();
  }, [viewerUid, favoriteChanges, onRefresh]);

  useEffect(() => {
    const updated = route === "albums" || route === "hidden" || route === "offline" ? rows : items;
    setFavoriteChanges(current => {
      if (!current.size) return current;
      const next = new Map(current);
      for (const item of updated) {
        const value = current.get(item.uid);
        if (value !== undefined && value === item.tags.includes(0)) next.delete(item.uid);
      }
      return next.size === current.size ? current : next;
    });
  }, [items, rows, route]);

  function withFavorite(item: TimelineItem): TimelineItem {
    const value = favoriteChanges.get(item.uid);
    if (value === undefined || value === item.tags.includes(0)) return item;
    return { ...item, tags: value ? [...item.tags, 0] : item.tags.filter(tag => tag !== 0) };
  }

  async function saveViewerFavorite(uid: string, favorite: boolean) {
    const result = await runtime.call("setFavorite", { uids: [uid], favorite });
    const entry = Array.isArray(result) ? (result as Result[]).find(row => row.uid === uid) : undefined;
    if (!entry?.ok && !entry?.already) throw new Error("Could not update favorite");
    if (!mounted.current) return;
    refreshFavorites.current = true;
    setFavoriteChanges(current => new Map(current).set(uid, favorite));
  }

  const [query, setQuery] = useState(""),
    [kind, setKind] = useState("all"),
    [day, setDay] = useState(""),
    [oldest, setOldest] = useState(false);
  const [prompt, setPrompt] = useState<Prompt | null>(null),
    [addToAlbum, setAddToAlbum] = useState(false),
    [albumPicker, setAlbumPicker] = useState<AlbumSummary[]>([]);
  const [labelRows, setLabelRows] = useState<
      { name: string; keys: string[] }[]
    >([]),
    [labelName, setLabelName] = useState<string | null>(null);
  const [hiddenTab, setHiddenTab] = useState<"photos" | "albums">("photos");
  const [pendingSync, setPendingSync] = useState(false);
  const [itemMenuUid, setItemMenuUid] = useState<string | null>(null);
  const [offlineMode, setOfflineMode] = useState(false);
  const [offlineUids,setOfflineUids] = useState<ReadonlySet<string>>(new Set());
  useEffect(()=>{
    if (inDrive) return;
    const abort=new AbortController();
    void runtime.call("getOfflinePhotos",{hiddenAccess:route === "hidden"},abort.signal).then(value=>{
      if(!abort.signal.aborted && Array.isArray(value))setOfflineUids(new Set(value.filter(row=>typeof row?.uid === "string").map(row=>row.uid)));
    }).catch(()=>{});
    return ()=>abort.abort();
  },[runtime,revision,route,inDrive]);
  const [place, setPlace] = useState<{ title: string; uids: string[] } | null>(
    null,
  );
  const [memory, setMemory] = useState<{
    title: string;
    uids: string[];
  } | null>(null);
  const discovery = useMobileDiscovery(runtime, items);
  const [slideshow, setSlideshow] = useState<TimelineItem[] | null>(null);
  const [searchCatalog, setSearchCatalog] = useState<{ albums: AlbumSummary[]; labels: typeof labelRows }>({ albums: [], labels: [] });
  const searching = route === "library" && Boolean(query.trim());
  useEffect(() => {
    if (!searching) return;
    const controller = new AbortController();
    const { signal } = controller;
    void Promise.allSettled([
      runtime.call("getAlbums", {}, signal),
      runtime.call("getLabels", {}, signal),
    ]).then(([albumsResult, labelsResult]) => {
      if (signal.aborted) return;
      setSearchCatalog({
        albums: albumsResult.status === "fulfilled" && Array.isArray(albumsResult.value) ? albumsResult.value : [],
        labels: labelsResult.status === "fulfilled" && Array.isArray(labelsResult.value) ? labelsResult.value : [],
      });
    });
    return () => controller.abort();
  }, [revision, runtime, searching]);
  const searchText = query.trim().toLocaleLowerCase();
  const searchMatches = useMemo(() => {
    const includes = (name: string) => name.toLocaleLowerCase().includes(searchText);
    const labels = searching ? searchCatalog.labels.filter(label => includes(label.name)) : [];
    return {
      labels,
      albums: searching ? searchCatalog.albums.filter(album => includes(album.name)) : [],
      labelKeys: new Set(labels.flatMap(label => label.keys)),
    };
  }, [searchCatalog, searching, searchText]);
  const offlineUpdated = useCallback(() => {
    setRevision((value) => value + 1);
  }, []);
  async function removeViewerOffline(uid: string, signal?: AbortSignal) {
    await runtime.call("removeOffline", { uids: [uid] }, signal);
    if (signal?.aborted) return;
    setOfflineUids(current => new Set([...current].filter(saved => saved !== uid)));
    offlineUpdated();
  }
  const [sharing, setSharing] = useState<string | null>(null);
  const [withMe, setWithMe] = useState(false),
    [nodeViewer, setNodeViewer] = useState<MobileNodeDetails | null>(null);
  const indexedItems =
    route === "albums" || route === "offline" || route === "hidden"
      ? rows
      : items;
  const metadata = useMobileMetadata(
    indexedItems,
    runtime,
    (route === "fixdates" && !offlineMode) || route === "map" ||
      (!inDrive && !!query.trim() && (route !== "albums" || album !== null)),
  );
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    setAlbumSearch(false);
    setQuery("");
    setKind("all");
    setDay("");
  }, [route, driveUid]);

  const navigate = useCallback(
    (next: MobileRoute) => {
      setSearchFrom(null);
      if (next === "hidden") {
        void onRequestHidden?.().then((authorized) => {
          if (authorized && mounted.current) {
            setRoute("hidden");
            setAlbum(null);
            setViewer(null);
            setSelected(new Set());
          }
        });
        return;
      }
      if (route === "hidden") void runtime.call("leaveHidden");
      setDrivePath([]);
      setPlace(null);
      setMemory(null);
      setRoute(next);
      setLabelName(null);
      setAlbum(null);
      setViewer(null);
      setSelected(new Set());
      setSelecting(false);
      setError(null);
    },
    [onRequestHidden, route, runtime],
  );
  const checkSync = useCallback(async () => {
    try {
      const status = (await runtime.call("collectionSyncStatus")) as {
        pending?: string[];
        offline?: boolean;
      };
      if (!mounted.current) return;
      const pending =
        Array.isArray(status.pending) && status.pending.length > 0;
      setPendingSync(pending);
      setOfflineMode(status.offline === true);
      if (pending && !status.offline) {
        const result = (await runtime.call("syncCollections")) as {
          pending: string[];
        };
        if (mounted.current) setPendingSync(result.pending.length > 0);
      }
    } catch {
      /* Local pending changes stay sealed and will retry. */
    }
  }, [runtime]);
  useEffect(() => {
    void checkSync();
    const timer = setInterval(() => void checkSync(), 30000);
    return () => clearInterval(timer);
  }, [checkSync]);
  const refresh = () => {
    if (inDrive) {
      setViewer(null);
      setDriveRevision(value => value + 1);
      return;
    }
    setRevision((value) => value + 1);
    onRefresh();
  };
  useEffect(() => {
    const abort = new AbortController();
    setError(null);
    setRows([]);
    setNodes([]);
    setInvitations([]);
    setReading(false);
    if (
      !["albums", "trash", "shared", "hidden", "labels", "offline"].includes(
        route,
      )
    )
      return;
    setReading(true);
    void (async () => {
      if (route === "offline") {
        const result = await runtime.call("getOfflinePhotos", {}, abort.signal);
        if (!abort.signal.aborted) setRows(result as TimelineItem[]);
      } else if (route === "labels") {
        const result = (await runtime.call(
          "getLabels",
          {},
          abort.signal,
        )) as typeof labelRows;
        if (!abort.signal.aborted) setLabelRows(result);
      } else if (route === "hidden" && !album) {
        const [photos, albums] = await Promise.all([
          runtime.call("getHiddenPhotos", {}, abort.signal),
          runtime.call("getHiddenAlbums", {}, abort.signal),
        ]);
        if (!abort.signal.aborted) {
          setRows(photos as TimelineItem[]);
          setAlbums(albums as AlbumSummary[]);
        }
      } else if (route === "albums" || route === "hidden") {
        if (album) {
          const ordering = (await runtime.call(
            "getAlbumOrder",
            { uid: album.uid },
            abort.signal,
          )) as typeof albumOrdering;
          if (!abort.signal.aborted) setAlbumOrdering(ordering);
          const photos = (await runtime.call(
            "getAlbumPhotos",
            {
              uid: album.uid,
              ...(route === "hidden" ? { hiddenAccess: true } : {}),
            },
            abort.signal,
          )) as { uid: string; captureTime: number; tags?: number[] }[];
          if (!abort.signal.aborted)
            setRows(
              photos.map((photo) => ({
                ...photo,
                tags:
                  photo.tags ??
                  items.find((item) => item.uid === photo.uid)?.tags ??
                  [],
              })),
            );
        } else {
          const result = (await runtime.call(
            "getAlbums",
            {},
            abort.signal,
          )) as AlbumSummary[];
          if (!abort.signal.aborted) setAlbums(result);
        }
      } else {
        const result = (await runtime.call(
          route === "trash" ? "listTrashed" : "getShared",
          { withMe },
          abort.signal,
        )) as MobileNodeDetails[];
        if (!abort.signal.aborted) setNodes(result);
        if (route === "shared") {
          const pending = (await runtime.call(
            "listInvitations",
            {},
            abort.signal,
          )) as Invitation[];
          if (!abort.signal.aborted) setInvitations(pending);
        }
      }
    })()
      .catch(() => {
        if (!abort.signal.aborted) setError(t("mobile.libraryError"));
      })
      .finally(() => {
        if (!abort.signal.aborted) setReading(false);
      });
    return () => abort.abort();
  }, [runtime, route, album, revision, t, withMe]);
  const gridSource = inDrive ? driveMedia :
    route === "albums" || route === "hidden" || route === "offline" ? rows : items;
  const sortedGrid = useMemo(() => album ? gridSource :
    orderPhotos(gridSource, oldest ? "oldest" : "newest"), [album, gridSource, oldest]);
  const driveFolders = useMemo(() => drive.items.filter(node => node.folder).sort((a,b) => {
    const delta = (a.captureTime ?? 0) - (b.captureTime ?? 0);
    return (oldest ? delta : -delta) || a.name.localeCompare(b.name);
  }), [drive.items, oldest]);
  const visible = useMemo(() => {
    let source = sortedGrid;
    if (route === "labels" && labelName) {
      const keys = new Set(
        labelRows.find((row) => row.name === labelName)?.keys ?? [],
      );
      source = source.filter((item) =>
        keys.has(item.uid.slice(item.uid.lastIndexOf("~") + 1)),
      );
    }
    if (memory) {
      const uids = new Set(memory.uids);
      source = source.filter((item) => uids.has(item.uid));
    }
    if (route === "map" && place) {
      const uids = new Set(place.uids);
      source = source.filter((item) => uids.has(item.uid));
    }
    if (query.trim() && gridPageRoute(route, album, labelName, memory, place)) {
      const text = query.trim().toLocaleLowerCase();
      source = source.filter(item => {
        const name = inDrive ? driveNames.get(item.uid) : metadata.byUid.get(item.uid)?.name;
        if (name?.toLocaleLowerCase().includes(text)) return true;
        if (route !== "library") return false;
        return searchMatches.labelKeys.has(item.uid.slice(item.uid.lastIndexOf("~") + 1)) ||
          matchesVisual(text, discovery.findings.get(item.uid)?.terms ?? []);
      });
    }
    if (route === "favorites")
      source = source.filter((item) => item.tags.includes(0));
    if (kind.startsWith("tag:"))
      source = source.filter((item) =>
        item.tags.includes(Number(kind.slice(4))),
      );
    else if (kind !== "all")
      source = source.filter(
        (item) => item.tags.includes(2) === (kind === "video"),
      );
    if (day)
      source = source.filter((item) => localDay(item.captureTime) === day);
    if (album)
      return orderPhotos(
        source,
        albumOrdering.mode ?? "newest",
        albumOrdering.order,
      );
    return source;
  }, [
    sortedGrid,
    inDrive,
    driveNames,
    route,
    kind,
    day,
    labelName,
    labelRows,
    album,
    albumOrdering,
    memory,
    place,
    query,
    metadata.revision,
    discovery.findings,
    searchMatches,
  ]);
  const viewerIndex = !viewerUid ? -1 : visible.findIndex(item => item.uid === viewerUid);
  const viewedItem = visible[viewerIndex];
  const viewedUid = viewedItem?.uid;
  const [photoLabels, setPhotoLabels] = useState<{ uid: string; labels: string[] }>();
  useEffect(() => {
    if (!viewedUid || inDrive) return;
    const abort = new AbortController();
    void runtime.call("getPhotoLabels", { uid: viewedUid }, abort.signal).then(result => {
      if (!abort.signal.aborted && Array.isArray(result)) {
        setPhotoLabels({ uid: viewedUid, labels: result.filter(label => typeof label === "string") });
      }
    }).catch(() => {});
    return () => abort.abort();
  }, [viewedUid, runtime, revision, inDrive]);
  const viewerLabels = photoLabels?.uid === viewedUid ? photoLabels?.labels : undefined;
  const title =
    album?.name ??
    labelName ??
    memory?.title ??
    place?.title ??
    t(
      MOBILE_DESTINATIONS.find((item) => item.key === route)?.label ??
        "nav.library",
    );
  const toggle = (uid: string) =>
    setSelected((old) => {
      const next = new Set(old);
      if (next.has(uid)) next.delete(uid);
      else next.add(uid);
      return next;
    });
  async function operate(method: string, params: Record<string, unknown>) {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const result = await runtime.call(method, params);
      if (!mounted.current) return;
      if (Array.isArray(result)) {
        const failed = (result as Result[]).filter(
          (item) => !item.ok && !item.already,
        );
        if (failed.length)
          setError(t("mobile.partialFailure", { count: failed.length }));
      }
      if (method === "deletePhotosForever" && Array.isArray(result)) {
        const removed = new Set((result as Result[]).filter(row => row.ok || row.already).map(row => row.uid));
        setNodes(previous => previous.filter(node => !removed.has(node.uid)));
        setSelected(previous => new Set([...previous].filter(uid => !removed.has(uid))));
        return;
      }
      if (method !== "setAlbumOrder") {
        setSelected(new Set());
        setSelecting(false);
      }
      setAddToAlbum(false);
      setRevision((value) => value + 1);
      if (
        [
          "setFavorite",
          "trashPhotos",
          "restorePhotos",
          "deletePhotosForever",
          "deleteAlbum",
          "setHidden",
          "removePhotosFromAlbum",
        ].includes(method)
      ) {
        const removes = method === "trashPhotos" || method === "deletePhotosForever" || (method === "setHidden" && params.hidden === true && params.kind !== "albums");
        const requested = Array.isArray(params.uids) ? params.uids.filter((uid): uid is string => typeof uid === "string") : [];
        const successful = Array.isArray(result) ? new Set((result as Result[]).filter(row=>row.ok || row.already).map(row=>row.uid)) : new Set(requested);
        onRefresh(removes ? requested.filter(uid=>successful.has(uid)) : undefined);
      }
      void checkSync();
    } catch {
      if (mounted.current) setError(t("mobile.operationError"));
      throw new Error("Operation failed");
    } finally {
      if (mounted.current) setBusy(false);
    }
  }
  const perform = (method: string, params: Record<string, unknown>) => {
    void operate(method, params).catch(() => {});
  };
  const selectedUids = [...selected];
  const itemMenu = itemMenuUid ? visible.find(item => item.uid === itemMenuUid) : undefined;
  useEffect(() => setItemMenuUid(null), [route, album?.uid, driveUid]);
  function editLabels(uids: string[], labels?: string[]) {
    setPrompt({
      title: t("selection.labels"),
      message: t("mobile.replaceLabels"),
      input: true,
      initial: labels?.join(", "),
      allowEmpty: true,
      confirm: t("mobile.save"),
      run: async (value) => {
        await operate("setPhotoLabels", {
          uids,
          labels: value
            .split(",")
            .map((label) => label.trim())
            .filter(Boolean),
        });
      },
    });
  }
  function hidePhotos(uids: string[]) {
    setPrompt({
      title: t("hidden.confirmTitle"),
      message: t("hidden.confirmMessage"),
      confirm: t("mobile.hide"),
      run: async () => {
        await operate("setHidden", { kind: "photos", uids, hidden: true });
      },
    });
  }

  function moveSelected(by: -1 | 1) {
    if (!album) return;
    const link = (uid: string) => uid.slice(uid.lastIndexOf("~") + 1);
    const shown = visible.map((item) => link(item.uid));
    const arranged = nudgeBlock(shown, new Set(selectedUids.map(link)), by);
    const order = forSave(albumOrdering.order, arranged);
    void operate("setAlbumOrder", { uid: album.uid, mode: "custom", order })
      .then(() => setAlbumOrdering({ mode: "custom", order }))
      .catch(() => {});
  }
  function trash() {
    setPrompt({
      title: t("mobile.trashTitle"),
      message: t("mobile.trashMessage", { count: selected.size }),
      confirm: t("selection.trash"),
      run: async () => {
        await operate("trashPhotos", { uids: selectedUids });
      },
    });
  }
  function deleteForever(uids: string[]) {
    setPrompt({
      title: t("mobile.deleteForever"),
      message: t("mobile.permanentMessage", { count: uids.length }),
      confirm: t("mobile.deleteForever"),
      run: async () => {
        for (let offset = 0; offset < uids.length; offset += 1000)
          await operate("deletePhotosForever", {
            uids: uids.slice(offset, offset + 1000),
          });
      },
    });
  }
  function newAlbum() {
    setPrompt({
      title: t("albums.newTitle"),
      input: true,
      confirm: t("albums.create"),
      run: async (name) => {
        await operate("createAlbum", { name });
      },
    });
  }
  function deleteAlbum() {
    if (!album) return;
    setPrompt({
      title: t("albums.delete"),
      message: t("mobile.deleteAlbumMessage"),
      confirm: t("albums.delete"),
      run: async () => {
        const result = (await runtime.call("deleteAlbum", {
          uid: album.uid,
        })) as { status: string; count?: number };
        if (result.status === "photosNotInTimeline") {
          setPrompt({
            title: t("mobile.keepAlbumPhotos"),
            message: t("mobile.albumOnlyMessage", { count: result.count ?? 0 }),
            confirm: t("mobile.keepAndDelete"),
            run: async () => {
              await operate("deleteAlbum", {
                uid: album.uid,
                saveToTimeline: true,
              });
              setAlbum(null);
            },
          });
          return;
        }
        setAlbum(null);
        refresh();
      },
    });
  }
  const gridPage =
    inDrive ||
    route === "library" ||
    route === "favorites" ||
    route === "offline" ||
    memory !== null ||
    (route === "map" && place !== null) ||
    (route === "albums" && album !== null) ||
    (route === "calendar" && !!day) ||
    (route === "hidden" && (!!album || hiddenTab === "photos")) ||
    (route === "labels" && !!labelName);
  useEffect(() => { setShowTools(false); }, [route, album?.uid, searchFrom, selecting]);
  const page = !searchFrom && !selecting && !memory && !album &&
    (route === "library" || route === "albums") ? route : null;
  function changePage(next: GalleryPage | "search") {
    if (!page) return;
    if (page === next) {
      const list = gallery.current?.querySelector(".mobile-scroller, .mobile-page");
      if (list) list.scrollTop = 0;
    } else if (next === "search") {
      navigate("library");
      setDay("");
      setKind("all");
      setQuery("");
      setSearchFrom(page);
    } else navigate(next);
  }
  function back() {
    if (searchFrom) {
      setQuery("");
      navigate(searchFrom);
    } else if (memory) setMemory(null);
    else if (place) setPlace(null);
    else if (labelName) setLabelName(null);
    else if (route === "calendar" && day) setDay("");
    else if (album) { setAlbum(null); setQuery(""); setKind("all"); setDay(""); }
    else if (inDrive && drivePath.length) {
      setDrivePath(path => path.slice(0, -1));
    } else {
      navigate(["albums", "drive", "collection", "map", "offline", "hidden", "shared"].includes(route) ? "albums" : "library");
    }
  }
  const groupControls = <div className="mobile-group-controls">
    {(["day","month","year"] as const).map(unit=><button key={unit} aria-pressed={grouping===unit} onClick={()=>setGrouping(unit)}>{unit}</button>)}
  </div>;
  const pickerOpen = addingPhotos !== null;
  const availablePhotos = useMemo(() => {
    if (!pickerOpen || !album) return [];
    const existing = new Set(rows.map(item => item.uid));
    return items.filter(item => !existing.has(item.uid));
  }, [pickerOpen, album, rows, items]);
  const slideshowButton = !searchFrom && !selecting && ["library", "albums", "favorites", "collection", "labels"].includes(route) &&
              visible.filter(item => !item.tags.includes(2)).length > 1 &&
              <button onClick={() => setSlideshow(visible.filter(item => !item.tags.includes(2)))}>{album && <PlayArrowIcon size={21}/>}Slideshow</button>;
  const searchInput = <input
    type="search" autoFocus
    aria-label={route === "library" ? "Search photos, albums and labels" : t("mobile.searchFilenames")}
    placeholder={route === "library" ? "Search photos, albums and labels" : t("mobile.searchFilenames")}
    value={query} onChange={event => setQuery(event.target.value)}
  />;
  const matches = searching && (
    <div className="mobile-matches">
      {searchMatches.albums.length > 0 && <h2>{t("nav.albums")}</h2>}
      <div className="mobile-match-rail">
        {searchMatches.albums.map(match => <button key={match.uid} onClick={() => { navigate("albums"); setAlbum(match); }}>
          <MobileCover runtime={runtime} uid={match.coverUid}/>{match.name}
          <small>{tn("common.photoCount", match.photoCount)}</small>
        </button>)}
        {searchMatches.labels.map(match => <button key={match.name} onClick={() => { navigate("labels"); setLabelName(match.name); }}>Label · {match.name}</button>)}
      </div>
    </div>
  );
  return (
    <div className="mobile-library-shell">
      <div className="mobile-library" ref={gallery}
        onTouchStart={event => {
          const target = event.target as Element;
          const touch = event.touches[0];
          swipe.current = page && event.touches.length === 1 &&
            target.closest(".mobile-page, .mobile-scroller, .mobile-empty") &&
            !target.closest(".mobile-tools, input, select, .mobile-feature-tools")
            ? { x: touch.clientX, y: touch.clientY } : null;
        }}
        onTouchCancel={() => { swipe.current = null; }}
        onTouchEnd={event => {
          const start = swipe.current;
          swipe.current = null;
          if (!start || !page || event.touches.length) return;
          const touch = event.changedTouches[0];
          const dx = touch.clientX - start.x;
          if (Math.abs(dx) < 65 || Math.abs(dx) < 2 * Math.abs(touch.clientY - start.y)) return;
          if (page === "library" && dx < 0) changePage("albums");
          if (page === "albums" && dx > 0) changePage("library");
        }}>
        <header className="mobile-header">
          {!page && !selecting && (
            <button aria-label={t("common.back")} onClick={back}><ArrowBackIcon size={22}/></button>
          )}
          {searchFrom && !selecting ? searchInput : <>
          <button className="mobile-avatar" aria-label={t("mobile.menu")} title={email} onClick={() => setMenu(true)}>
            {email.slice(0, 1).toUpperCase()}
          </button>
          <div>
            <h1>{route === "library" ? t("nav.photos") : title}</h1>
            {gridPage && <p>{tn("common.photoCount", visible.length)}</p>}
          </div>
          <button
            aria-label={t("mobile.refresh")}
            disabled={inDrive ? drive.loading : loading || reading || busy}
            onClick={refresh}
          >
            ↻
          </button>
          {gridPage && !inDrive && (
            <button
              onClick={() => {
                setSelecting(!selecting);
                setSelected(new Set());
              }}
            >
              {t(selecting ? "common.cancel" : "mobile.select")}
            </button>
          )}
          </>}
          {gridPage && !selecting && <button aria-label="More actions" aria-expanded={showTools} onClick={()=>setShowTools(!showTools)}><MoreHorizIcon size={22}/></button>}
        </header>
        <MobileOfflineControls runtime={runtime} onUpdated={offlineUpdated} />
        {offlineMode && (
          <div className="mobile-sync-status" role="status">
            {t("mobile.offlineMode")}
          </div>
        )}
        {pendingSync && (
          <div className="mobile-sync-status" role="status">
            {t("mobile.syncPending")}
            <button onClick={() => void checkSync()}>
              {t("mobile.syncNow")}
            </button>
          </div>
        )}
        {route === "hidden" && !album && (
          <div className="mobile-tools">
            <button
              aria-pressed={hiddenTab === "photos"}
              onClick={() => {
                setHiddenTab("photos");
                setSelected(new Set());
              }}
            >
              {t("hidden.photos")}
            </button>
            <button
              aria-pressed={hiddenTab === "albums"}
              onClick={() => {
                setHiddenTab("albums");
                setSelected(new Set());
              }}
            >
              {t("hidden.albums")}
            </button>
          </div>
        )}
        {error && (
          <p className="mobile-error" role="alert">
            {error}
          </p>
        )}
        {album && addingPhotos && (
          <MobileSheet dismiss={() => !busy && setAddingPhotos(null)}>
            <section className="mobile-dialog mobile-add-photos" role="dialog" aria-modal="true" aria-label="Add photos"
              onKeyDown={event => { if (event.key === "Escape" && !busy) setAddingPhotos(null); }}>
              <h2>Add photos</h2>
              {availablePhotos.length ? (
                <MobileGrid items={availablePhotos} runtime={runtime} selected={addingPhotos}
                  preferCachedPreviews={preferCachedPreviews}
                  onOpen={index => {
                    if (busy) return;
                    const uid = availablePhotos[index].uid;
                    const next = new Set(addingPhotos);
                    if (next.has(uid)) next.delete(uid);
                    else next.add(uid);
                    setAddingPhotos(next);
                  }}/>
              ) : <p>No more photos to add</p>}
              <button className="mobile-primary" disabled={busy || !addingPhotos.size}
                onClick={() => {
                  perform("addPhotosToAlbum", {albumUid: album.uid, uids: [...addingPhotos]});
                  setAddingPhotos(null);
                }}>Add photos ({addingPhotos.size})</button>
            </section>
          </MobileSheet>
        )}
        {album && showTools && (
          <MobileSheet dismiss={() => setShowTools(false)}>
          <section className="mobile-dialog mobile-album-actions" role="dialog" aria-modal="true" aria-label="More actions"
            onClick={event=>event.stopPropagation()} onKeyDown={event=>{if(event.key==="Escape")setShowTools(false);}}>
            <h2 tabIndex={-1} ref={node => { if (node && !node.parentElement?.contains(document.activeElement)) node.focus({preventScroll:true}); }}>More actions</h2>
            <small>Sort by</small>
            <div>
              {(["newest","oldest","custom"] as const).map(mode=><button key={mode} disabled={busy}
                aria-pressed={(albumOrdering.mode ?? "newest")===mode}
                onClick={()=>void operate("setAlbumOrder",{uid:album.uid,mode})
                  .then(()=>setAlbumOrdering(old=>({...old,mode}))).catch(()=>{})}>
                {t(mode==="custom" ? "mobile.customOrder" : mode==="oldest" ? "mobile.oldest" : "mobile.newest")}
              </button>)}
            </div>
            {albumOrdering.mode !== "custom" && <><small>Group by</small>{groupControls}</>}
            <small>What you can do</small>
            <div className="mobile-album-buttons" onClick={event=>{if((event.target as Element).closest("button"))setShowTools(false);}}>
            <button disabled={reading || busy || offlineMode} onClick={() => setAddingPhotos(new Set())}>
              <LibraryAddIcon size={20}/>Add photos
            </button>
            <button
              onClick={() =>
                setPrompt({
                  title: t("albums.renameTitle"),
                  input: true,
                  initial: album.name,
                  confirm: t("albums.rename"),
                  run: async (name) => {
                    await operate("renameAlbum", { uid: album.uid, name });
                    setAlbum({ ...album, name });
                  },
                })
              }
            >
              <PencilIcon size={20}/>{t("albums.rename")}
            </button>
            <button onClick={() => setSharing(album.uid)}>
              <ShareIcon size={20}/>{t("mobile.share")}
            </button>
            <button
              onClick={() =>
                setPrompt({
                  title: t(
                    route === "hidden" ? "mobile.unhide" : "hidden.hideAlbum",
                  ),
                  confirm: t(
                    route === "hidden" ? "mobile.unhide" : "mobile.hide",
                  ),
                  run: async () => {
                    await operate("setHidden", {
                      kind: "albums",
                      uids: [album.uid],
                      hidden: route !== "hidden",
                    });
                    setAlbum(null);
                  },
                })
              }
            >
              {route === "hidden" ? <VisibilityIcon size={20}/> : <VisibilityOffIcon size={20}/>}{t(route === "hidden" ? "mobile.unhide" : "mobile.hide")}
            </button>
            <button
              disabled={busy || offlineMode}
              onClick={() => perform("keepAlbumOffline", { uid: album.uid })}
            >
              <OfflinePinIcon size={20}/>{t("selection.offlineAdd")}
            </button>
            <button disabled={busy || visible.length < 2} onClick={() => { setSelected(new Set()); setSelecting(true); }}>
              <ArrowUpIcon size={20}/>Arrange photos
            </button>
            {slideshowButton}
            <button onClick={deleteAlbum}><TrashIcon size={20}/>{t("albums.delete")}</button>
            </div>
          </section></MobileSheet>
        )}
        {gridPage && (
          <>
            {searchFrom && !selecting && <>
              {(!query || discovery.running) && <ScanControls discovery={discovery} kind="visual" offline={offlineMode} />}
              {!discovery.running && <VisualSuggestions findings={discovery.findings} query={query} onSelect={setQuery} />}
            </>}
            <div hidden={!showTools && !album && !inDrive}>
            <MobilePhotoTools
              key={searchFrom ? "search" : route}
              extra={!album && slideshowButton}
              gallery={page === "library" || !!searchFrom}
              search={<>
                {!searchFrom && searchInput}
              {!inDrive && query && metadata.reading && (
                <small role="status">
                  {t("mobile.searchProgress", {
                    done: metadata.done,
                    total: metadata.total,
                  })}
                </small>
              )}
              {!inDrive && query && metadata.failed && (
                <small role="alert">{t("mobile.searchIncomplete")}</small>
              )}
</>}
              filters={<>              <select
                aria-label={t("mobile.mediaType")}
                value={kind}
                onChange={(e) => setKind(e.target.value)}
              >
                <option value="all">{t("mobile.allMedia")}</option>
                <option value="photo">{t("mobile.photosOnly")}</option>
                <option value="video">{t("mobile.videosOnly")}</option>
                {!inDrive && <option value="tag:0">{t("library.favorites")}</option>}
                {!inDrive && [1, 3, 4, 5, 6, 7, 8, 9].map((tag) => (
                  <option key={tag} value={`tag:${tag}`}>
                    {t(`mobile.category.${tag}`)}
                  </option>
                ))}
              </select>
</>}
              date={<>              <label className="mobile-date-filter">
                {t("mobile.date")}
                <input
                  aria-label={t("mobile.date")}
                  type="date" autoFocus
                  value={day}
                  onChange={(e) => setDay(e.target.value)}
                />
              </label>
</>}
              sort={!album && (
                <> <select aria-label="Sort photos" value={oldest ? "oldest" : "newest"} onChange={event=>setOldest(event.target.value === "oldest")}>
                  <option value="newest">{t("mobile.newest")}</option>
                  <option value="oldest">{t("mobile.oldest")}</option>
                </select>{!inDrive && !searchFrom && groupControls}</>
              )}
              active={!!query || kind !== "all" || !!day}
              onClear={() => { setQuery(""); setKind("all"); setDay(""); }}
            />
            </div>
            {(page === "library" || searchFrom) && (
              <div className="mobile-category-rail">
                {["tag:0", "tag:1", "video", "photo", "tag:3", "tag:4", "tag:5", "tag:6", "tag:7", "tag:8", "tag:9"].map((value, index) => {
                  const Icon = [HeartIcon, FitScreenIcon, PlayArrowIcon, ImageIcon, PhotoCameraIcon, MotionPhotoIcon,
                    FaceIcon, FilterFramesIcon, CollectionsIcon, PanoramaIcon, RawIcon][index];
                  return <button key={value} aria-pressed={kind === value} onClick={() => setKind(kind === value ? "all" : value)}>
                    <Icon size={16}/>
                    {value === "tag:0" ? t("library.favorites") : value === "photo" ? t("nav.photos") :
                      value === "video" ? t("mobile.videosOnly") : t(`mobile.category.${value.slice(4)}`)}
                  </button>;
                })}
              </div>
            )}
            {searchFrom && metadata.failed && query && <small role="alert">{t("mobile.searchIncomplete")}</small>}
            {searchFrom && metadata.reading && query && <small role="status">{t("mobile.searchProgress",{done:metadata.done,total:metadata.total})}</small>}
            {selecting && (
              <div className="mobile-tools mobile-selection">
                <strong>{selected.size}</strong>
                <button
                  disabled={
                    selected.size < 2 ||
                    selected.size > COLLAGE_MAX ||
                    visible.some(
                      (item) => selected.has(item.uid) && item.tags.includes(2),
                    )
                  }
                  onClick={() => setCollage(selectedUids)}
                >
                  <CollectionsIcon size={20}/><span className="mobile-sr-only">{t("mobile.createCollage")}</span>
                </button>
                <button
                  onClick={() =>
                    setSelected(
                      new Set(visible.slice(0, 1000).map((item) => item.uid)),
                    )
                  }
                >
                  <CheckIcon size={20}/><span className="mobile-sr-only">{t("mobile.selectPage")}</span>
                </button>
                <button
                  disabled={!selected.size || busy}
                  onClick={() =>
                    perform("setFavorite", {
                      uids: selectedUids,
                      favorite: true,
                    })
                  }
                >
                  <HeartIcon /> +<span className="mobile-sr-only">{t("selection.favorite")}</span>
                </button>
                <button
                  disabled={!selected.size || busy}
                  onClick={() =>
                    perform("setFavorite", {
                      uids: selectedUids,
                      favorite: false,
                    })
                  }
                >
                  <HeartIcon /> −<span className="mobile-sr-only">{t("selection.unfavorite")}</span>
                </button>
                <button
                  disabled={!selected.size || busy}
                  onClick={() => {
                    setAddToAlbum(true);
                    void runtime
                      .call("getAlbums")
                      .then((value) => setAlbumPicker(value as AlbumSummary[]))
                      .catch(() => setError(t("mobile.libraryError")));
                  }}
                >
                  <LibraryAddIcon size={20}/><span className="mobile-sr-only">{t("selection.addToAlbum")}</span>
                </button>
                {album && (
                  <>
                    <button
                      disabled={!selected.size || busy}
                      onClick={() =>
                        perform("removePhotosFromAlbum", {
                          albumUid: album.uid,
                          uids: selectedUids,
                        })
                      }
                    >
                      <LibraryRemoveIcon size={20}/><span className="mobile-sr-only">{t("mobile.removeFromAlbum")}</span>
                    </button>
                    <button
                      disabled={selected.size !== 1 || busy}
                      onClick={() =>
                        perform("setAlbumCover", {
                          uid: album.uid,
                          coverUid: selectedUids[0],
                        })
                      }
                    >
                      <ImageIcon size={20}/><span className="mobile-sr-only">{t("mobile.albumCover")}</span>
                    </button>
                  </>
                )}
                <button
                  disabled={!selected.size || busy}
                  onClick={() => editLabels(selectedUids)}
                >
                  <LabelIcon size={20}/><span className="mobile-sr-only">{t("selection.labels")}</span>
                </button>
                {route === "hidden" ? (
                  <button
                    disabled={!selected.size || busy}
                    onClick={() =>
                      perform("setHidden", {
                        kind: "photos",
                        uids: selectedUids,
                        hidden: false,
                      })
                    }
                  >
                    <LockIcon size={20}/><span className="mobile-sr-only">{t("mobile.unhide")}</span>
                  </button>
                ) : (
                  <button
                    disabled={!selected.size || busy}
                    onClick={() => hidePhotos(selectedUids)}
                  >
                    <LockIcon size={20}/><span className="mobile-sr-only">{t("mobile.hide")}</span>
                  </button>
                )}
                {album && (
                  <>
                    <button
                      disabled={!selected.size || busy}
                      onClick={() => moveSelected(-1)}
                    >
                      <ArrowUpIcon size={20}/><span className="mobile-sr-only">{t("mobile.moveEarlier")}</span>
                    </button>
                    <button
                      disabled={!selected.size || busy}
                      onClick={() => moveSelected(1)}
                    >
                      <ArrowDownIcon size={20}/><span className="mobile-sr-only">{t("mobile.moveLater")}</span>
                    </button>
                  </>
                )}
                <button
                  disabled={!selected.size || busy || offlineMode}
                  onClick={() => perform("keepOffline", { uids: selectedUids })}
                >
                  <OfflinePinIcon size={20}/><span className="mobile-sr-only">{t("selection.offlineAdd")}</span>
                </button>
                {route === "offline" && (
                  <button
                    disabled={!selected.size || busy}
                    onClick={() =>
                      setPrompt({
                        title: t("selection.offlineRemove"),
                        message: t("mobile.removeDownloadsMessage"),
                        confirm: t("mobile.remove"),
                        run: async () => {
                          await operate("removeOffline", {
                            uids: selectedUids,
                          });
                        },
                      })
                    }
                  >
                    <OfflinePinIcon size={20}/><span className="mobile-sr-only">{t("selection.offlineRemove")}</span>
                  </button>
                )}
                <button disabled={!selected.size || busy} onClick={trash}>
                  <TrashIcon size={20}/><span className="mobile-sr-only">{t("selection.trash")}</span>
                </button>
              </div>
            )}
            {inDrive && (
              <>
                {drivePath.length > 0 && (
                  <nav ref={driveBreadcrumbs} className="mobile-drive-breadcrumbs" aria-label={t("mobile.driveFolders")}>
                    <ol role="list">
                      <li><button onClick={() => setDrivePath([])}>{t("mobile.drive")}</button></li>
                      {drivePath.map((folder, index) => (
                        <li key={folder.uid}>
                          <span aria-hidden="true">›</span>
                          {index === drivePath.length - 1
                            ? <span aria-current="location">{folder.name}</span>
                            : <button onClick={() => setDrivePath(drivePath.slice(0, index + 1))}>{folder.name}</button>}
                        </li>
                      ))}
                    </ol>
                  </nav>
                )}
                {drive.failed && <p className="mobile-error" role="alert">{t("mobile.driveError")}</p>}
              </>
            )}
            {visible.length || (inDrive && drive.items.some(node => node.folder)) ? (
              <MobileGrid
                grouping={inDrive || searchFrom || (album && albumOrdering.mode==="custom") ? undefined : grouping}
                header={!inDrive ? matches : (
                <div className="mobile-drive-folders">
                  {driveFolders.map(folder => (
                    <button key={folder.uid} onClick={() => setDrivePath([...drivePath, folder])}>
                      <FolderIcon size={20} /> {folder.name}
                    </button>
                  ))}
                </div>
                )}
                key={JSON.stringify([driveUid, searchFrom, album?.uid, album ? albumOrdering.mode : oldest])}
                names={inDrive ? driveNames : undefined}
                offline={inDrive ? undefined : offlineUids}
                items={!inDrive && favoriteChanges.size ? visible.map(withFavorite) : visible}
                runtime={runtime}
                previewRef={gridPreviews}
                preferCachedPreviews={!inDrive && preferCachedPreviews}
                onActions={selecting ? undefined : index => setItemMenuUid(visible[index]?.uid ?? null)}
                selected={selecting ? selected : undefined}
                onOpen={(index) => {
                  if (selecting) toggle(visible[index].uid);
                  else setViewer(visible[index].uid);
                }}
              />
            ) : (
              <div className="mobile-page">{matches}<div className="mobile-empty">
                {t(
                  (inDrive ? drive.loading : loading || reading)
                    ? "common.loading"
                    : inDrive
                      ? "mobile.driveEmpty"
                      : route === "hidden"
                      ? "hidden.emptyTitle"
                      : "mobile.empty",
                )}
              </div></div>
            )}
          </>
        )}
        {route === "albums" && !album && (
          <div className="mobile-page">
            <MobileAlbumLinks driveEnabled={driveEnabled} onNavigate={navigate} />
            <div className="mobile-tools mobile-album-toolbar">
              <button
                aria-label={albumSearch ? t("common.cancel") : t("albums.searchHint")}
                aria-expanded={albumSearch}
                onClick={() => { setQuery(""); setAlbumSearch(!albumSearch); }}
              >
                {albumSearch ? <CloseIcon size={20}/> : <SearchIcon size={20}/>}
              </button>
              {albumSearch ? (
                <input
                  autoFocus type="search"
                  aria-label={t("albums.searchHint")}
                  placeholder={t("albums.searchHint")}
                  value={query}
                  onInput={(e) => setQuery(e.currentTarget.value)}
                  onKeyDown={e => {
                    if (e.key === "Escape") { setQuery(""); setAlbumSearch(false); }
                  }}
                />
              ) : <>
              <select
                aria-label={t("mobile.albumSort")}
                value={albumSort}
                onChange={(event) =>
                  setAlbumSort(event.target.value as AlbumSort)
                }
              >
                <option value="activity">{t("albums.sortActivity")}</option>
                <option value="name">{t("albums.sortName")}</option>
                <option value="count">{t("albums.sortCount")}</option>
              </select>
              <button onClick={newAlbum}>{t("albums.newAlbum")}</button>
              </>}
            </div>
            <div className="mobile-albums">
              {sortAlbums(albums, albumSort)
                .filter((a) =>
                  a.name
                    .toLocaleLowerCase()
                    .includes(query.toLocaleLowerCase()),
                )
                .map((a) => (
                  <button
                    key={a.uid}
                    onClick={() => {
                      setAlbumSearch(false);
                      setQuery("");
                      setAlbum(a);
                      setRows([]);
                    }}
                  >
                    <MobileCover runtime={runtime} uid={a.coverUid}/><strong>{a.name}</strong>
                    <small>{tn("common.photoCount", a.photoCount)}</small>
                  </button>
                ))}
            </div>
            {!albums.length && (
              <p>{t(reading ? "common.loading" : "albums.none")}</p>
            )}
          </div>
        )}
        {route === "hidden" && !album && hiddenTab === "albums" && (
          <div className="mobile-page">
            <div className="mobile-albums">
              {albums.map((a) => (
                <button
                  key={a.uid}
                  onClick={() => {
                    setAlbum(a);
                    setRows([]);
                  }}
                >
                  <MobileCover runtime={runtime} uid={a.coverUid}/><strong>{a.name}</strong>
                  <small>{tn("common.photoCount", a.photoCount)}</small>
                </button>
              ))}
            </div>
            {!albums.length && (
              <p>{t(reading ? "common.loading" : "hidden.emptyTitle")}</p>
            )}
          </div>
        )}
        {route === "labels" && !labelName && (
          <div className="mobile-page">
            <div className="mobile-tools">
              <button
                onClick={() =>
                  setPrompt({
                    title: t("mobile.newLabel"),
                    input: true,
                    confirm: t("mobile.save"),
                    run: async (name) => {
                      await operate("createLabel", { name });
                    },
                  })
                }
              >
                {t("mobile.newLabel")}
              </button>
            </div>
            {labelRows.map((label) => (
              <article className="mobile-node" key={label.name}>
                <button onClick={() => setLabelName(label.name)}>
                  {label.name} · {label.keys.length}
                </button>
                <button
                  onClick={() =>
                    setPrompt({
                      title: t("mobile.renameLabel"),
                      input: true,
                      initial: label.name,
                      confirm: t("mobile.save"),
                      run: async (name) => {
                        await operate("renameLabel", {
                          from: label.name,
                          to: name,
                        });
                      },
                    })
                  }
                >
                  {t("albums.rename")}
                </button>
                <button className="mobile-label-delete" aria-label={t("mobile.deleteLabel")}
                  onClick={() =>
                    setPrompt({
                      title: t("mobile.deleteLabel"),
                      message: t("mobile.deleteLabelMessage"),
                      confirm: t("mobile.deleteLabel"),
                      run: async () => {
                        await operate("deleteLabel", { name: label.name });
                      },
                    })
                  }
                >
                  <TrashIcon size={20}/>
                </button>
              </article>
            ))}
            {!labelRows.length && (
              <p>{t(reading ? "common.loading" : "mobile.noLabels")}</p>
            )}
          </div>
        )}
        {route === "map" && !place && (
          <MapView
            points={items.flatMap((item) => {
              const geo = metadata.byUid.get(item.uid)?.geo;
              return geo
                ? [
                    {
                      uid: item.uid,
                      lat: geo[0],
                      lon: geo[1],
                      captureTime: item.captureTime,
                    },
                  ]
                : [];
            })}
            progress={
              metadata.reading
                ? { done: metadata.done, total: metadata.total }
                : null
            }
            settled={!metadata.reading && !metadata.failed}
            onOpen={(uids) => setPlace({ title: t("library.map"), uids })}
            onOpenPlace={(title, uids) => setPlace({ title, uids })}
          />
        )}
        {route === "calendar" && !day && (
          <MobileCalendar items={items} runtime={runtime} onOpenDay={setDay} />
        )}
        {route === "fixdates" && <MobileFixDates items={items} metadata={metadata} offline={offlineMode} runtime={runtime} onSaved={refresh} />}
        {route === "duplicates" && !memory && (
          <div className="mobile-page">
            <ScanControls discovery={discovery} kind="duplicates" offline={offlineMode} />
            <DiscoveryGroups runtime={runtime} groups={discovery.groups[route]} onOpen={setMemory} />
          </div>
        )}
        {route === "collection" && !memory && (
          <div className="mobile-page">
            <h2>Themed Memories</h2>
            <ScanControls discovery={discovery} kind="visual" offline={offlineMode} />
            <DiscoveryGroups runtime={runtime} groups={discovery.groups.memories} onOpen={setMemory} />
            <h2>{t("library.onThisDay")}</h2>
            <div className="mobile-albums">
              {onThisDay(items).map((group) => (
                <button
                  key={group.yearsAgo}
                  onClick={() =>
                    setMemory({
                      title: tn("library.yearsAgo", group.yearsAgo),
                      uids: group.uids,
                    })
                  }
                >
                  <strong>{tn("library.yearsAgo", group.yearsAgo)}</strong>
                  <MobileCover runtime={runtime} uid={group.uids[0]}/><small>{tn("common.photoCount", group.uids.length)}</small>
                </button>
              ))}
            </div>
            {!onThisDay(items).length && <p>{t("mobile.noAnniversary")}</p>}
            <h2>{t("library.seasons")}</h2>
            <div className="mobile-albums">
              {seasons(items).map((group) => (
                <button
                  key={`${group.year}-${group.season}`}
                  onClick={() =>
                    setMemory({
                      title: `${t(`library.season.${group.season}`)} ${group.year}`,
                      uids: group.uids,
                    })
                  }
                >
                  <strong>
                    {t(`library.season.${group.season}`)} {group.year}
                  </strong>
                  <MobileCover runtime={runtime} uid={group.uids[0]}/><small>{tn("common.photoCount", group.uids.length)}</small>
                </button>
              ))}
            </div>
          </div>
        )}
        {(route === "trash" || route === "shared") && (
          <div className="mobile-page">
            {route === "shared" && (
              <div className="mobile-tools">
                <button aria-pressed={!withMe} onClick={() => setWithMe(false)}>
                  {t("mobile.sharedByMe")}
                </button>
                <button aria-pressed={withMe} onClick={() => setWithMe(true)}>
                  {t("mobile.sharedWithMe")}
                </button>
              </div>
            )}
            {route === "trash" && nodes.length > 0 && (
              <div className="mobile-tools">
                <button
                  disabled={!selected.size || busy}
                  onClick={() =>
                    perform("restorePhotos", { uids: selectedUids })
                  }
                >
                  {t("selection.restore")}
                </button>
                <button
                  disabled={!selected.size || busy}
                  onClick={() => deleteForever(selectedUids)}
                >
                  {t("mobile.deleteForever")}
                </button>
                <button
                  disabled={busy}
                  onClick={() => deleteForever(nodes.map((item) => item.uid))}
                >
                  {t("trash.emptyAction")}
                </button>
              </div>
            )}
            {invitations.map((inv) => (
              <article className="mobile-node" key={inv.uid}>
                <strong>{inv.name}</strong>
                <button
                  disabled={busy}
                  onClick={() => perform("acceptInvitation", { uid: inv.uid })}
                >
                  {t("mobile.accept")}
                </button>
                <button
                  disabled={busy}
                  onClick={() => perform("declineInvitation", { uid: inv.uid })}
                >
                  {t("mobile.decline")}
                </button>
              </article>
            ))}
            {route === "trash" && nodes.length > 0 && <div className="mobile-trash-grid"><MobileGrid offline={offlineUids} items={nodes} runtime={runtime} selected={selected} onOpen={(index) => toggle(nodes[index].uid)} /></div>}
            {(route === "trash" ? [] : nodes).map((node) => (
              <label className="mobile-node" key={node.uid}>
                {route === "trash" && (
                  <input
                    type="checkbox"
                    checked={selected.has(node.uid)}
                    onChange={() => toggle(node.uid)}
                  />
                )}
                <span>
                  {route === "shared" ? (
                    <button
                      onClick={() => {
                        if (node.type === "album") {
                          setRoute("albums");
                          setAlbum({
                            uid: node.uid,
                            name: node.name,
                            photoCount: 0,
                            coverUid: null,
                            lastActivityTime: 0,
                          });
                        } else setNodeViewer(node);
                      }}
                    >
                      {node.name}
                    </button>
                  ) : (
                    <strong>{node.name}</strong>
                  )}
                  <small>
                    {new Intl.DateTimeFormat(lang, {
                      dateStyle: "medium",
                    }).format(node.captureTime || Date.now())}
                  </small>
                </span>
                {route === "shared" && (
                  <button onClick={() => setSharing(node.uid)}>
                    {t("mobile.share")}
                  </button>
                )}
              </label>
            ))}
            {!nodes.length && !invitations.length && (
              <p>
                {t(
                  reading
                    ? "common.loading"
                    : route === "trash"
                      ? "trash.emptyTitle"
                      : "mobile.noShares",
                )}
              </p>
            )}
          </div>
        )}
        {route === "settings" && (
          <MobileSettings
            onImport={() => setImporting(true)} onLock={onLock}
            runtime={runtime}
            email={email}
            accountOptions={accountOptions}
            onProtectionChanged={onProtectionChanged}
            onNavigate={navigate}
            onDriveEnabledChange={setDriveEnabled}
          />
        )}
        {importing && (
          <MobileImport
            runtime={runtime}
            albumUid={album?.uid}
            onClose={() => setImporting(false)}
            onUpdated={refresh}
          />
        )}
        {collage && (
          <MobileCollage
            uids={collage}
            items={visible}
            runtime={runtime}
            onClose={() => setCollage(null)}
            onSaved={() => {
              setCollage(null);
              setSelecting(false);
              setSelected(new Set());
              refresh();
            }}
          />
        )}
        {slideshow && <MobileSlideshow photos={slideshow} runtime={runtime} onClose={() => setSlideshow(null)} />}

        {viewedItem && (
          <MobileViewer
            key={viewedItem.uid}
            previewUrl={gridPreviews.current.get(viewedItem.uid)}
            item={inDrive ? viewedItem : withFavorite(viewedItem)}
            source={inDrive ? "drive" : undefined}
            displayName={inDrive ? driveNames.get(viewedItem.uid) : undefined}
            labels={viewerLabels}
            onSavedEdit={offlineMode || inDrive || ["hidden", "offline", "trash"].includes(route) ? undefined : refresh}
            runtime={runtime}
            onClose={() => setViewer(null)}
            onPrevious={viewerIndex > 0 ? () => setViewer(visible[viewerIndex - 1].uid) : undefined}
            onNext={
              viewerIndex + 1 < visible.length
                ? () => setViewer(visible[viewerIndex + 1].uid)
                : undefined
            }
            offline={!inDrive && offlineUids.has(viewedItem.uid)}
            onRenamed={({uid,name})=>metadata.rename(uid,name)}
            onRemoveOffline={inDrive ? undefined : async (signal) => {
              await removeViewerOffline(viewedItem.uid, signal);
              if (!signal.aborted && route === "offline") setViewer(null);
            }}
            onKeepOffline={inDrive ? undefined : async (signal) => {
              const uid = viewedItem.uid;
              await runtime.call("keepOffline", { uids: [uid] }, signal);
              while (!signal.aborted) {
                const status = await runtime.call("offlineStatus", {}, signal) as { pending: number; running: boolean; paused: boolean };
                const saved = await runtime.call("getOfflinePhotos", { hiddenAccess: route === "hidden" }, signal);
                if (signal.aborted) return;
                if (Array.isArray(saved) && saved.some(row => row.uid === uid)) {
                  offlineUpdated();
                  setOfflineUids(current => new Set([...current, uid]));
                  return;
                }
                if (status.paused) return;
                if (!status.running) throw new Error("Could not save for offline use");
                await new Promise(resolve => setTimeout(resolve, 750));
              }
            }}
            onLabels={inDrive ? undefined : () => editLabels([viewedItem.uid], viewerLabels)}
            onHide={inDrive ? undefined : () => {
              setViewer(null);
              if (route === "hidden")
                perform("setHidden", {
                  kind: "photos",
                  uids: [viewedItem.uid],
                  hidden: false,
                });
              else hidePhotos([viewedItem.uid]);
            }}
            hidden={route === "hidden"}
            onFavorite={inDrive ? undefined : favorite => saveViewerFavorite(viewedItem.uid, favorite)}
            onTrash={inDrive ? undefined : () => {
              setPrompt({
                title: t("mobile.trashTitle"),
                message: t("mobile.trashMessage", { count: 1 }),
                confirm: t("selection.trash"),
                run: async () => {
                  await operate("trashPhotos", { uids: [viewedItem.uid] });
                  setViewer(null);
                },
              });
            }}
          />
        )}
        {nodeViewer && (
          <MobileViewer
            key={nodeViewer.uid}
            item={nodeViewer}
            offline={offlineUids.has(nodeViewer.uid)}
            onRemoveOffline={signal => removeViewerOffline(nodeViewer.uid, signal)}
            onRenamed={({uid,name})=>{metadata.rename(uid,name);setNodeViewer(old=>old?.uid===uid?{...old,name}:old);}}
            runtime={runtime}
            onClose={() => setNodeViewer(null)}
          />
        )}
        {sharing && (
          <MobileSharing
            uid={sharing}
            runtime={runtime}
            onClose={() => setSharing(null)}
          />
        )}
        {page && !menu && !viewerUid && !slideshow && <MobileDock page={page} onChange={changePage} />}
        {menu && (
          <MobileNavigation
            driveEnabled={driveEnabled}
            route={route}
            email={email}
            onNavigate={navigate}
            onClose={() => setMenu(false)}
            onLock={onLock}
            onSignOut={onSignOut}
            onAddAccount={onAddAccount}
            otherAccounts={otherAccounts}
            onImport={() => setImporting(true)}
          />
        )}
        {prompt && (
          <MobilePrompt
            key={`${prompt.title}-${prompt.message ?? ""}`}
            prompt={prompt}
            onClose={() => setPrompt(null)}
            onDone={() =>
              setPrompt((current) => (current === prompt ? null : current))
            }
          />
        )}
        {itemMenu && (
          <MobileSheet dismiss={() => setItemMenuUid(null)}>
            <section className="mobile-dialog" role="dialog" aria-modal="true" aria-label="Item actions"
              onClick={event => event.stopPropagation()}
              onKeyDown={event => { if (event.key === "Escape") setItemMenuUid(null); }}>
              <button autoFocus onClick={() => { setItemMenuUid(null); setViewer(itemMenu.uid); }}>Open</button>
              {!inDrive && <>
                <button onClick={() => { setItemMenuUid(null); setSelecting(true); toggle(itemMenu.uid); }}>Select</button>
                <button onClick={() => {
                  setItemMenuUid(null);
                  const favorite = withFavorite(itemMenu).tags.includes(0);
                  void saveViewerFavorite(itemMenu.uid, !favorite).catch(() => setError(t("mobile.operationError")));
                }}>{withFavorite(itemMenu).tags.includes(0) ? "Remove from favorites" : "Add to favorites"}</button>
                <button disabled={offlineMode && !offlineUids.has(itemMenu.uid)} onClick={() => {
                  setItemMenuUid(null);
                  if (offlineUids.has(itemMenu.uid)) {
                    void removeViewerOffline(itemMenu.uid).catch(() => setError(t("mobile.operationError")));
                  } else perform("keepOffline", { uids: [itemMenu.uid] });
                }}>{t(offlineUids.has(itemMenu.uid) ? "selection.offlineRemove" : "selection.offlineAdd")}</button>
                <button onClick={() => { setItemMenuUid(null); editLabels([itemMenu.uid]); }}>Edit labels</button>
              </>}
            </section>
          </MobileSheet>
        )}
        {addToAlbum && (
          <MobileSheet dismiss={() => !busy && setAddToAlbum(false)}>
            <section
              className="mobile-dialog"
              role="dialog"
              aria-modal="true"
              aria-label={t("albums.addTitle")}
            >
              <h2>{t("albums.addTitle")}</h2>
              {albumPicker.map((a) => (
                <button
                  key={a.uid}
                  disabled={busy}
                  onClick={() =>
                    perform("addPhotosToAlbum", {
                      albumUid: a.uid,
                      uids: selectedUids,
                    })
                  }
                >
                  {a.name}
                </button>
              ))}
            </section>
          </MobileSheet>
        )}
      </div>
    </div>
  );
}
function localDay(time: number) {
  const date = new Date(time);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}
function MobilePrompt({
  prompt,
  onClose,
  onDone,
}: {
  prompt: Prompt;
  onClose: () => void;
  onDone: () => void;
}) {
  const t = useT();
  const [value, setValue] = useState(prompt.initial ?? ""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(false);
  return (
    <MobileSheet className={prompt.input ? "mobile-dialog-backdrop mobile-input-backdrop" : "mobile-dialog-backdrop mobile-confirm"} dismiss={() => !busy && onClose()}>
      <form
        className="mobile-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={prompt.title}
        onSubmit={(event) => {
          event.preventDefault();
          if (busy) return;
          setBusy(true);
          setError(false);
          void prompt
            .run(value)
            .then(onDone)
            .catch(() => setError(true))
            .finally(() => setBusy(false));
        }}
      >
        <h2>{prompt.title}</h2>
        {prompt.message && <p>{prompt.message}</p>}
        {prompt.input && (
          <input
            autoFocus
            aria-label={prompt.title}
            maxLength={255}
            value={value}
            onInput={(e) => setValue(e.currentTarget.value)}
          />
        )}{" "}
        {error && <p role="alert">{t("mobile.operationError")}</p>}
        <button
          type="submit"
          disabled={busy || (prompt.input && !prompt.allowEmpty && !value.trim())}
        >
          {busy ? <progress aria-label={prompt.confirm} /> : prompt.confirm}
        </button>
        <button type="button" disabled={busy} onClick={onClose}>
          {t("common.cancel")}
        </button>
      </form>
    </MobileSheet>
  );
}

function gridPageRoute(
  route: MobileRoute,
  album: unknown,
  label: unknown,
  memory: unknown,
  place: unknown,
) {
  return (
    ["library", "drive", "favorites", "offline", "calendar", "hidden"].includes(route) ||
    ((route === "albums" || route === "hidden") && !!album) ||
    (route === "labels" && !!label) ||
    !!memory ||
    (route === "map" && !!place)
  );
}

function DiscoveryGroups({ runtime, groups, onOpen }: { runtime: MobileRuntime; groups: PhotoGroup[]; onOpen: (group: PhotoGroup) => void }) {
  const tn = useTn();
  return <div className="mobile-albums">{groups.map(group => <button key={group.title} onClick={() => onOpen(group)}>
    <MobileCover runtime={runtime} uid={group.uids[0]}/><strong>{group.title}</strong>
    <small>{tn("common.photoCount", group.uids.length)}</small>
  </button>)}</div>;
}
