import "./byteBase64";
import { mediaTypeForExtension } from "../../lib/fileTypes";
import { startRangePlayback, verifiedRangeReader } from "./rangePlayback";
import { trySavedOriginal } from "./offlineOriginal";
import { drivePage, supportedDriveMedia } from "./driveImport";
import type { DownloadProgress } from "../MobileDownloadProgress";
import { PreviewCache } from "./previewCache";
import { uploadSelectedPhoto, type SelectedPhoto } from "./imports";
import { saveMobileEdit, type MobileEditUpload } from "./edits";
import { createOfflineManager } from "./offline";
import {
  ProtonDriveClient,
  ThumbnailType,
  type DownloadController,
  type ThumbnailResult,
  type ProtonDriveClientContructorParameters,
} from "@protontech/drive-sdk";
import { ProtonDrivePhotosClient } from "@protontech/drive-sdk/dist/protonDrivePhotosClient.js";
import { updateServerTimeWithUpdateTimestamp } from "@protontech/crypto/serverTime";
import { BoundedCache } from "../../../../shared/proton/boundedCache";
import { createMobileAccount } from "../auth/account";
import { MobileSessionController } from "../auth/session";
import type {
  MobileHttp,
  MobileMedia,
  MobileSessionStore,
  SavedMobileSession,
  TimelineItem,
} from "../contracts";
import {
  closeMobileCrypto,
  CryptoProxy,
  initMobileCrypto,
  mobileOpenPGP,
  mobileSrp,
} from "./crypto";
import { createSdkHttpClient, protonJson, refreshMobileSession, MobileApiError } from "./http";
import { linkedSignals } from "../signals";
import { createMobileOrganisation, details } from "./organisation";
import {
  openMobileCollections,
  type MobileCollections,
  type MobileRecords,
} from "./collections";
import {
  collectionKeys,
  loadCollectionCopies,
  uploadPendingCollections,
  CollectionPrivacyError,
} from "./collectionSync";
import { createSnapshotEnvelope } from "../../../../shared/proton/envelope";
import { listAlbumPhotos } from "../../../../sidecar/proton/albums";
import { visibleAlbums } from "../../../../shared/proton/galleryPrivacy";
import { isGoneOnDrive, linkOf } from "../../../../shared/proton/hidden";
import type { AlbumPhotoMode } from "../../../../shared/proton/jsonSnapshots";

export interface MobilePhotosClient {
  getMyPhotosRootFolder(): Promise<unknown>;
  iterateTimeline(
    signal?: AbortSignal,
  ): AsyncIterable<{ nodeUid: string; captureTime: Date; tags: number[] }>;
  iterateThumbnails(
    uids: string[],
    type: ThumbnailType,
    signal?: AbortSignal,
  ): AsyncIterable<ThumbnailResult>;
  getNode(uid: string): Promise<{
    uid: string;
    name: { ok: true; value: string } | { ok: false; error: unknown };
    mediaType?: string;
    activeRevision?: { uid: string };
    photo?: { relatedPhotoNodeUids?: string[] };
  }>;
  getFileDownloader(
    uid: string,
    signal?: AbortSignal,
  ): Promise<{
    getClaimedSizeInBytes?(): number | undefined;
    downloadToStream(stream: WritableStream<Uint8Array>): DownloadController;
  }>;
}
const check = (signal: AbortSignal) => {
  if (signal.aborted)
    throw signal.reason ?? new DOMException("Cancelled", "AbortError");
};

export async function* readTimeline(
  client: MobilePhotosClient,
  signal: AbortSignal,
  hidden: (uid: string) => boolean = () => false,
): AsyncGenerator<TimelineItem> {
  check(signal);
  await client.getMyPhotosRootFolder();
  check(signal);
  for await (const item of client.iterateTimeline(signal)) {
    check(signal);
    const captureTime = item.captureTime.getTime();
    if (!item.nodeUid || !Number.isFinite(captureTime))
      throw new Error("Invalid photo timeline item");
    if (hidden(item.nodeUid)) continue;
    yield { uid: item.nodeUid, captureTime, tags: [...item.tags] };
  }
}

export async function downloadPhoto(
  client: MobilePhotosClient,
  uid: string,
  sink: MobileMedia,
  parentSignal: AbortSignal,
  onProgress?: (progress: DownloadProgress) => void,
  onPlayback?: (handle: string, completion: Promise<unknown>) => void,
  allowRanges = true,
) {
  check(parentSignal);
  const node = await client.getNode(uid);
  check(parentSignal);
  if (!node.activeRevision) throw new Error("Original unavailable");
  const name = node.name.ok ? node.name.value : "Photo";
  const extension = /\.([^./]+)$/.exec(name)?.[1];
  const mime = node.mediaType && node.mediaType !== "application/octet-stream"
    ? node.mediaType
    : (extension && mediaTypeForExtension(extension)) || "application/octet-stream";
  const metadata = { revision: node.activeRevision.uid, mime, name };
  let handleToDiscard: string | undefined;
  const transfer = new AbortController();
  const { signal, dispose } = linkedSignals(parentSignal, transfer.signal);
  let streaming = false;
  const fail = async (error: unknown) => {
    transfer.abort(error);
    if (handleToDiscard) await sink.discard(handleToDiscard).catch(() => {});
    throw error;
  };
  try {
    check(signal);
    const downloader = await client.getFileDownloader(uid, signal);
    check(signal);
    const claimed = downloader.getClaimedSizeInBytes?.();
    const total = typeof claimed === "number" && Number.isSafeInteger(claimed) && claimed > 0 ? claimed : null;
    if (allowRanges && onPlayback && total && mime.startsWith("video/") &&
        sink.beginRangedPlayback && sink.nextPlaybackRange && sink.writePlaybackRange) {
      const read = verifiedRangeReader(
        downloader, metadata.revision, total, signal, () => transfer.abort(),
      );
      if (read) {
        const { completion, ...location } = await startRangePlayback(sink, mime, total, read, signal);
        handleToDiscard = location.handle;
        const settled = completion.finally(() => {
          transfer.abort();
          dispose();
        });
        onPlayback(location.handle, settled);
        check(signal);
        streaming = true;
        return { ...metadata, ...location };
      }
    }
    const handle = await sink.begin(uid, metadata.revision, mime);
    handleToDiscard = handle;
    check(signal);
    let downloaded = 0;
    onProgress?.({downloaded,total,verified:false});
    const writable = new WritableStream<Uint8Array>({
      async write(bytes) {
        for (let offset = 0; offset < bytes.byteLength; offset += 256 * 1024) {
          check(signal);
          const chunk = bytes.subarray(offset, offset + 256 * 1024);
          await sink.write(handle, chunk);
          check(signal);
          downloaded += chunk.byteLength;
          onProgress?.({downloaded,total,verified:false});
        }
      },
    });
    const playback = onPlayback && sink.beginPlayback && total && mime.startsWith("video/")
      ? await sink.beginPlayback(handle, total).catch(() => null)
      : null;
    check(signal);
    const controller = downloader.downloadToStream(writable);
    const completion = (async () => {
      await controller.completion();
      check(signal);
      const result = await sink.finish(handle);
      check(signal);
      onProgress?.({downloaded,total:downloaded,verified:true});
      return result;
    })();
    if (playback && onPlayback) {
      onPlayback(handle, completion.catch(fail).finally(dispose));
      streaming = true;
      return { ...metadata, handle, ...playback, streaming: true };
    }
    return { ...metadata, handle, ...await completion };
  } catch (error) {
    return await fail(error);
  } finally {
    if (!streaming) dispose();
  }
}

/** One service per mobile webview. No Node service, filesystem shim or remote host. */
export function createMobilePhotosService(
  deps: {
    http: MobileHttp;
    store: MobileSessionStore;
    media: MobileMedia;
    openingStage?: (stage: string) => Promise<void>;
    bootstrapAccount?: (
      accountId: string,
      sessionUid: string,
    ) => Promise<string | null>;
    accountRecords?: (
      accountId: string,
      sessionUid: string,
    ) => Promise<MobileRecords>;
  },
  onSessionInvalidated: () => void = () => {},
) {
  const stage = (name: string) => {
    void deps.openingStage?.(name).catch(() => {});
  };
  const sessions = new MobileSessionController(
    deps.store,
    (record) => refreshMobileSession(deps.http, record),
    onSessionInvalidated,
  );
  const entities = new BoundedCache<string>(2000);
  const keys = new BoundedCache<
    Awaited<
      ReturnType<
        ProtonDriveClientContructorParameters["cryptoCache"]["getEntity"]
      >
    >
  >(512);
  const thumbnailUrls = new Set<string>();
  const thumbnailRevisions = new Map<string, Promise<string>>();
  function thumbnailRevision(sdk: MobilePhotosClient, uid: string) {
    const existing = thumbnailRevisions.get(uid);
    if (existing) return existing;
    const pending = sdk.getNode(uid).then(node => node.activeRevision?.uid ?? "");
    thumbnailRevisions.set(uid, pending);
    void pending.finally(() => {
      if (thumbnailRevisions.get(uid) === pending) thumbnailRevisions.delete(uid);
    }).catch(() => {});
    return pending;
  }
  const downloadProgress = new Map<string,DownloadProgress>();
  let client: MobilePhotosClient | null = null;
  let opening: Promise<string> | null = null;
  let generation = 0;
  let account: Awaited<ReturnType<typeof createMobileAccount>> | null = null;
  let sdkParameters: ProtonDriveClientContructorParameters | null = null;
  let files: ProtonDriveClient | null = null;
  const driveListings = new Map<"browse" | "import", { token: string; uid: string; requestedUid: string | undefined; abort: AbortController; iterator: AsyncIterator<any> }>();
  let collections: MobileCollections | null = null;
  let preparing: Promise<MobileCollections> | null = null;
  let preparingPrivacy: Promise<MobileCollections> | null = null;
  let collectionsReady = false;
  let offlineMode = false;
  const viewerHandles = new Set<string>();
  const viewerPlayback = new Map<string, { completion: Promise<unknown>; controller: AbortController }>();
  function cancelViewerPlayback() {
    for (const { controller } of viewerPlayback.values()) controller.abort();
    viewerPlayback.clear();
  }
  let accountBootstrap: {
    v: 1;
    accountId: string;
    user: Record<string, unknown>;
    addresses: Record<string, unknown>;
  } | null = null;
  let records: MobileRecords | null = null;
  let previews: PreviewCache | null = null;
  let syncing: Promise<{ pending: string[] }> | null = null;
  const envelope = createSnapshotEnvelope(CryptoProxy);
  const sdkHttp = createSdkHttpClient(
    deps.http,
    sessions,
    updateServerTimeWithUpdateTimestamp,
  );
  const api = async (path: string) => {
    const response = await sdkHttp.fetchJson({
      url: `https://drive-api.proton.me${path}`,
      method: "GET",
      headers: new Headers(),
      timeoutMs: 30_000,
    });
    const data = (await response.json()) as Record<string, unknown>;
    if (!response.ok || (data.Code !== undefined && data.Code !== 1000))
      throw new MobileApiError(
        response.status,
        typeof data.Code === "number" ? data.Code : undefined,
      );
    return data;
  };
  async function build(expected: number): Promise<string> {
    stage("crypto_start");
    const cryptoReady = initMobileCrypto();
    void cryptoReady.catch(() => {});
    stage("account_start");
    const saved = sessions.snapshot();
    let cached: typeof accountBootstrap = null;
    if (saved.accountId && deps.bootstrapAccount) {
      try {
        const raw = await deps.bootstrapAccount(saved.accountId, saved.uid);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (
            parsed.v === 1 &&
            parsed.accountId === saved.accountId &&
            parsed.user?.User?.ID === saved.accountId &&
            Array.isArray(parsed.addresses?.Addresses)
          )
            cached = parsed;
        }
      } catch {
        /* A missing cache never replaces a live account lookup. */
      }
    }
    const data: Partial<{
      user: Record<string, unknown>;
      addresses: Record<string, unknown>;
    }> = {};
    const accountPart = async (kind: "user" | "addresses") => {
      try {
        const value = await api(
          kind === "user" ? "/core/v4/users" : "/core/v4/addresses",
        );
        data[kind] = value;
        return value;
      } catch (error) {
        if (
          !cached ||
          (error instanceof MobileApiError &&
            (error.status === 401 || error.status === 403))
        )
          throw error;
        offlineMode = true;
        data[kind] = cached[kind];
        return cached[kind];
      }
    };
    await cryptoReady;
    const openedAccount = await createMobileAccount(
      {
        user: () => accountPart("user"),
        addresses: () => accountPart("addresses"),
        publicKeys: (email) =>
          api(
            `/core/v4/keys/all?Email=${encodeURIComponent(email)}&InternalOnly=1`,
          ),
      },
      saved.keyPassword,
      CryptoProxy,
    );
    if (saved.accountId && openedAccount.accountId !== saved.accountId)
      throw new Error("Account identity changed");
    if (data.user && data.addresses)
      accountBootstrap = {
        v: 1,
        accountId: openedAccount.accountId,
        user: data.user,
        addresses: data.addresses,
      };
    if (expected !== generation) throw new Error("Session closed");
    const parameters: ProtonDriveClientContructorParameters = {
      httpClient: sdkHttp,
      account: openedAccount,
      entitiesCache: entities,
      cryptoCache: keys,
      openPGPCryptoModule: mobileOpenPGP(),
      srpModule: mobileSrp(async () => {
        const data = await api("/core/v4/auth/modulus");
        if (
          typeof data.Modulus !== "string" ||
          typeof data.ModulusID !== "string"
        )
          throw new Error("Invalid signed modulus");
        return { modulus: data.Modulus, modulusId: data.ModulusID };
      }),
      telemetry: {
        getLogger: () => ({ debug() {}, info() {}, warn() {}, error() {} }),
        recordMetric() {},
      },
    };
    account = openedAccount;
    sdkParameters = parameters;
    client = new ProtonDrivePhotosClient(parameters);
    const email = (await openedAccount.getOwnPrimaryAddress()).email;
    stage("account_ready");
    return email;
  }
  function active(): { client: MobilePhotosClient; signal: AbortSignal } {
    if (!client) throw new Error("Not signed in");
    return { client, signal: sessions.signal };
  }
  function filesClient() {
    active();
    if (!sdkParameters) throw new Error("Session closed");
    return (files ??= new ProtonDriveClient(sdkParameters));
  }
  async function readHiddenMembers(
    state: MobileCollections,
    photos: MobilePhotosClient,
    signal: AbortSignal,
  ) {
    const wanted = state.hidden().albums;
    if (!wanted.length) return;
    const root = (await photos.getMyPhotosRootFolder()) as { uid: string };
    const volume = root.uid.slice(0, root.uid.lastIndexOf("~"));
    const members = new Map<string, string[]>();
    let shared: Map<string, string> | null = null;
    for (const hint of wanted) {
      signal.throwIfAborted();
      let uid = hint.includes("~") ? hint : `${volume}~${hint}`;
      try {
        members.set(
          uid,
          (await listAlbumPhotos(photos, uid)).map((photo) => photo.uid),
        );
      } catch (error) {
        if (!isGoneOnDrive(error)) throw error;
        if (!shared) {
          shared = new Map();
          for await (const id of (photos as any).iterateSharedWithMeNodeUids(
            signal,
          )) {
            signal.throwIfAborted();
            shared.set(linkOf(id), id);
          }
        }
        const other = shared.get(linkOf(uid));
        if (other) {
          uid = other;
          members.set(
            uid,
            (await listAlbumPhotos(photos, uid)).map((photo) => photo.uid),
          );
        } else await state.albumGone(uid);
      }
    }
    await state.updateHiddenMembers(members);
  }
  function prepareCollections(force = false, privacyOnly = false): Promise<MobileCollections> {
    if (preparing) return privacyOnly ? preparingPrivacy! : preparing;
    if (collections && collectionsReady && !force)
      return Promise.resolve(collections);
    collectionsReady = false;
    const live = active(),
      owner = account,
      expected = generation;
    const assertCurrent = () => {
      check(live.signal);
      if (expected !== generation) throw new Error("Session closed");
    };
    let privacyReady!: (state: MobileCollections) => void;
    let privacyFailed!: (error: unknown) => void;
    const privacy = new Promise<MobileCollections>((resolve, reject) => {
      privacyReady = resolve;
      privacyFailed = reject;
    });
    void privacy.catch(() => {});
    preparingPrivacy = privacy;
    const pending = (async () => {
      if (!owner || !deps.accountRecords)
        throw new Error("Account data storage unavailable");
      let state = collections;
      if (!state) {
        records = await deps.accountRecords(
          owner.accountId,
          sessions.snapshot().uid,
        );
        previews = new PreviewCache(records, live.signal);
        await sessions.bindAccount(owner.accountId);
        if (accountBootstrap)
          await records.write(
            "account-bootstrap",
            JSON.stringify(accountBootstrap),
          );
        state = await openMobileCollections(records);
        try {
          assertCurrent();
        } catch (error) {
          state.close();
          throw error;
        }
        collections = state;
      }
      if (offlineMode && !force) {
        if (!state.hasPrivacyBaseline())
          throw new Error("Connect once to prepare private library data");
        collectionsReady = true;
        return state;
      }
      try {
        const fileClient = filesClient();
        const keys = await collectionKeys(owner);
        assertCurrent();
        const copies = await loadCollectionCopies(
          fileClient,
          envelope,
          keys,
          live.signal,
          async (hidden) => {
            assertCurrent();
            await state.takeInHidden(hidden);
            await readHiddenMembers(state, live.client, live.signal);
            assertCurrent();
            await state.ensurePrivacyBaseline();
            assertCurrent();
            offlineMode = false;
            privacyReady(state);
          },
        );
        assertCurrent();
        await state.takeInLabels(copies.labels);
        await state.takeInAlbumOrders(copies.albumOrders);
        await state.takeInSettings(copies.settings);
        assertCurrent();
        offlineMode = false;
      } catch (error) {
        if (
          error instanceof CollectionPrivacyError ||
          !state.hasPrivacyBaseline() ||
          (error instanceof MobileApiError &&
            (error.status === 401 || error.status === 403))
        )
          throw error;
        assertCurrent();
        offlineMode = true;
      }
      collectionsReady = true;
      return state;
    })();
    preparing = pending;
    void pending.then(privacyReady, privacyFailed).finally(() => {
      if (preparing === pending) {
        preparing = null;
        preparingPrivacy = null;
      }
    });
    return privacyOnly ? privacy : pending;
  }
  function syncCollections(): Promise<{ pending: string[] }> {
    if (syncing) return syncing;
    const pending = (async () => {
      const state = await prepareCollections(),
        owner = account,
        live = active();
      if (!owner) throw new Error("Session closed");
      await uploadPendingCollections(
        state,
        filesClient(),
        owner,
        envelope,
        live.signal,
      );
      return { pending: state.pending(), offline: offlineMode };
    })();
    syncing = pending;
    void pending
      .finally(() => {
        if (syncing === pending) syncing = null;
      })
      .catch(() => {});
    return pending;
  }
  async function clearRuntime() {
    downloadProgress.clear();
    cancelViewerPlayback();
    client = null;
    await offline.close();
    viewerHandles.clear();
    collections?.close();
    collections = null;
    collectionsReady = false;
    await preparing?.catch(() => {});
    preparing = null;
    await syncing?.catch(() => {});
    syncing = null;
    for (const listing of driveListings.values()) listing.abort.abort();
    driveListings.clear();
    files = null;
    records = null;
    previews = null;
    accountBootstrap = null;
    offlineMode = false;
    account = null;
    sdkParameters = null;
    for (const url of thumbnailUrls) URL.revokeObjectURL(url);
    thumbnailUrls.clear();
    thumbnailRevisions.clear();
    await opening?.catch(() => {});
    try {
      await Promise.all([entities.clear(), keys.clear(), deps.media.clear()]);
    } finally {
      await closeMobileCrypto();
    }
  }
  const organisation = createMobileOrganisation(active);
  const offline = createOfflineManager({
    records: async () => {
      await prepareCollections();
      if (!records) throw new Error("Account data storage unavailable");
      return records;
    },
    lifetime: () => active().signal,
    list: async () => (await deps.media.listOffline?.()) ?? [],
    remove: async (uid) => {
      if (!deps.media.removeOffline)
        throw new Error("Offline storage unavailable");
      await deps.media.removeOffline(uid);
    },
    cancelWrites: async () => {
      await deps.media.cancelOfflineWrites?.();
    },
    download: async (uid, signal) => {
      const live = active(),
        linked = linkedSignals(live.signal, signal);
      try {
        const node = (await live.client.getNode(uid)) as any;
        if (
          ((await deps.media.listOffline?.()) ?? []).some(
            (item) =>
              item.uid === uid && item.revision === node.activeRevision?.uid,
          )
        )
          return;
        const original = await downloadPhoto(
          live.client,
          uid,
          deps.media,
          linked.signal,
        );
        try {
          if (!deps.media.pin) throw new Error("Offline storage unavailable");
          let thumbnail: Uint8Array | undefined;
          try {
            for await (const item of live.client.iterateThumbnails(
              [uid],
              ThumbnailType.Type1,
              linked.signal,
            ))
              if (item.ok && item.thumbnail.byteLength <= 262144)
                thumbnail = item.thumbnail;
          } catch {}
          check(linked.signal);
          await deps.media.pin(original.handle, {
            thumbnail,
            name: original.name,
            captureTime: new Date(
              node.photo?.captureTime ?? node.creationTime ?? 0,
            ).getTime(),
            tags: node.photo?.tags ?? [],
          });
        } finally {
          await deps.media.discard(original.handle);
        }
        check(linked.signal);
      } finally {
        linked.dispose();
      }
    },
  });
  return {
    async prepareProtectedAccount() {
      const live = active(), owner = account, expected = generation;
      if (!owner || !deps.accountRecords) throw new Error("Account data storage unavailable");
      await deps.accountRecords(owner.accountId, sessions.snapshot().uid);
      check(live.signal);
      if (expected !== generation) throw new Error("Session closed");
      await sessions.bindAccount(owner.accountId);
      check(live.signal);
    },
    cancelDriveListing(scope: "browse" | "import" = "import") {
      driveListings.get(scope)?.abort.abort();
      driveListings.delete(scope);
    },
    async driveFolder(uid: string | undefined, token: string | undefined, signal?: AbortSignal, scope: "browse" | "import" = "import") {
      const live = active(), linked = linkedSignals(live.signal, signal);
      try {
        check(linked.signal);
        if (!token) {
          const sdk = filesClient();
          const folder = uid ? await sdk.getNode(uid) : await sdk.getMyFilesRootFolder();
          check(linked.signal);
          if (folder.type !== "folder") throw new Error("Choose a folder");
          driveListings.get(scope)?.abort.abort();
          const abort = new AbortController();
          driveListings.set(scope, { token: crypto.randomUUID(), uid: folder.uid, requestedUid: uid, abort, iterator: sdk.iterateFolderChildren(folder.uid, {}, abort.signal)[Symbol.asyncIterator]() });
        }
        const listing = driveListings.get(scope);
        if (!listing || listing.requestedUid !== uid || (token && token !== listing.token)) throw new Error("Folder listing expired");
        const cancel = () => listing.abort.abort();
        linked.signal.addEventListener("abort", cancel, {once: true});
        try {
          const page = await drivePage(listing.iterator, linked.signal, scope === "browse");
          check(linked.signal);
          if (driveListings.get(scope) !== listing) throw new Error("Folder listing expired");
          if (page.done) driveListings.delete(scope);
          return { ...page, token: listing.token, uid: listing.uid };
        } catch (error) {
          if (driveListings.get(scope) === listing) driveListings.delete(scope);
          listing.abort.abort();
          throw error;
        } finally { linked.signal.removeEventListener("abort", cancel); }
      } finally { linked.dispose(); }
    },
    async driveDetails(uid: string, signal?: AbortSignal) {
      const live = active();
      const node = await filesClient().getNode(uid);
      check(live.signal);
      signal?.throwIfAborted();
      return details(node);
    },
    async driveThumbnails(uids: string[], signal?: AbortSignal) {
      const live = active(), linked = linkedSignals(live.signal, signal), result: { uid: string; dataUrl: string }[] = [];
      try {
        for await (const item of filesClient().iterateThumbnails(uids.slice(0, 8), ThumbnailType.Type1, linked.signal)) {
          check(linked.signal);
          if (item.ok) { const url = URL.createObjectURL(new Blob([item.thumbnail], { type: "image/jpeg" })); thumbnailUrls.add(url); result.push({ uid: item.nodeUid, dataUrl: url }); }
        }
        return result;
      } catch (error) { for (const item of result) { URL.revokeObjectURL(item.dataUrl); thumbnailUrls.delete(item.dataUrl); } throw error; }
      finally { linked.dispose(); }
    },
    async stageDriveImport(uid: string, signal?: AbortSignal) {
      const live = active(), linked = linkedSignals(live.signal, signal);
      try {
        const sdk = filesClient(), node = await sdk.getNode(uid);
        check(linked.signal);
        if (!supportedDriveMedia(node.mediaType ?? "")) throw new Error("Unsupported media");
        return await downloadPhoto(sdk as unknown as MobilePhotosClient, uid, deps.media, linked.signal);
      } finally { linked.dispose(); }
    },
    async importSelectedPhoto(input: SelectedPhoto, signal?: AbortSignal) {
      await prepareCollections();
      if (offlineMode)
        throw new Error("Connect to Proton Drive to import photos");
      const live = active();
      const linked = linkedSignals(live.signal, signal);
      try {
        return await uploadSelectedPhoto(live.client, input, linked.signal);
      } finally {
        linked.dispose();
      }
    },
    async savePhotoEdit(input: MobileEditUpload, signal?: AbortSignal) {
      const live = active();
      const linked = linkedSignals(live.signal, signal);
      try {
        const state = await prepareCollections();
        check(linked.signal);
        if (offlineMode) throw new Error("Connect to Proton Drive to save an edit");
        return await saveMobileEdit(live.client, state, input, linked.signal);
      } finally {
        linked.dispose();
      }
    },
    async organisation(method: string, params: Record<string, unknown> = {}) {
      const state = await prepareCollections();
      if (offlineMode && method === "renamePhoto") throw new Error("Connect to Proton Drive to rename pictures");
      if (method === "renamePhoto" && typeof params.uid === "string" && state.isHiddenPhoto(params.uid) && params.hiddenAccess !== true) throw new Error("Unlock Hidden first");
      if (/^(trash|restore|delete|empty|set|remove)/.test(method)) {
        if (method === "deletePhotosForever" && Array.isArray(params.uids)) await previews?.remove(params.uids.filter((uid): uid is string=>typeof uid==="string")).catch(()=>{});
        if (method === "emptyTrash") await previews?.clear().catch(()=>{});
        if (/^(trash|restore|delete|empty|remove)/.test(method)) await records?.write("timeline-cache", "[]").catch(() => {});
      }
      if (offlineMode && method === "getMetadata") {
        const wanted = new Set(Array.isArray(params.uids) ? params.uids : []);
        return (await offline.list())
          .filter((item) => wanted.has(item.uid))
          .map((item) => ({
            ...item,
            mediaType: item.mime,
            geo: null,
            camera: null,
          }));
      }
      if (offlineMode && method === "getAlbums")
        return (await offline.albums())
          .filter((album) => !state.isHiddenAlbum(album.uid))
          .map((album) => ({
            uid: album.uid,
            name: album.name,
            photoCount: album.uids.length,
            coverUid: null,
            lastActivityTime: 0,
          }));
      if (offlineMode && method === "getAlbumPhotos") {
        const album = (await offline.albums()).find(
          (album) => album.uid === params.uid,
        );
        if (!album) throw new Error("Album is not downloaded");
        const photos = await offline.list();
        const members = new Set(album.uids);
        return photos.filter(
          (item) =>
            members.has(item.uid) &&
            (params.hiddenAccess === true || !state.isHiddenPhoto(item.uid)),
        );
      }
      const result = await organisation.call(method, params);
      if(method === "renamePhoto") {
        const renamed=result as {uid:string;name:string;offlineNamePending?:boolean};
        try{await offline.rename(renamed.uid,renamed.name);}catch{renamed.offlineNamePending=true;}
      }
      if (method === "getAlbums" && Array.isArray(result))
        return visibleAlbums(
          result,
          (uid) => state.isHiddenAlbum(uid),
          state.hiddenPhotoTest(),
        );
      if (
        method === "getAlbumPhotos" &&
        Array.isArray(result) &&
        params.hiddenAccess !== true
      ) {
        const hidden = state.hiddenPhotoTest();
        return result.filter((row) => !hidden(row.uid));
      }
      if (method === "getShared" && Array.isArray(result)) {
        const hidden = state.hiddenPhotoTest();
        return result.filter(
          (row) => !hidden(row.uid) && !state.isHiddenAlbum(row.uid),
        );
      }
      if (
        method === "deleteAlbum" &&
        (result as { status?: string })?.status === "deleted" &&
        typeof params.uid === "string" &&
        state.isHiddenAlbum(params.uid)
      )
        await state.albumGone(params.uid);
      if (
        ["addPhotosToAlbum", "removePhotosFromAlbum"].includes(method) &&
        typeof params.albumUid === "string" &&
        state.isHiddenAlbum(params.albumUid)
      )
        await readHiddenMembers(state, active().client, active().signal);
      return result;
    },
    async collectionAction(
      method: string,
      params: Record<string, unknown> = {},
    ) {
      const refreshing = method === "refreshCollections";
      const state = await prepareCollections(refreshing, refreshing && params.privacyOnly === true);
      const uid = () => {
        if (typeof params.uid !== "string" || !params.uid)
          throw new Error("Invalid item");
        return params.uid;
      };
      const uids = () => {
        if (
          !Array.isArray(params.uids) ||
          !params.uids.every((id) => typeof id === "string")
        )
          throw new Error("Invalid selection");
        return params.uids as string[];
      };
      const name = (key = "name") => {
        if (typeof params[key] !== "string") throw new Error("Invalid label");
        return params[key] as string;
      };
      switch (method) {
        case "getOfflinePhotos": {
          const hidden = state.hiddenPhotoTest();
          return (await offline.list()).filter(
            (item) => params.hiddenAccess === true || !hidden(item.uid),
          );
        }
        case "keepOffline":
          return offline.start(uids());
        case "offlineStatus":
          return offline.status();
        case "resumeOffline":
          return offline.start();
        case "pauseOffline":
          return offline.pause();
        case "keepAlbumOffline": {
          const id = uid(),
            node = await active().client.getNode(id);
          return offline.keepAlbum({
            uid: id,
            name: node.name.ok ? node.name.value : "Album",
            uids: (await listAlbumPhotos(active().client, id)).map(
              (item) => item.uid,
            ),
          });
        }
        case "removeOffline":
          return offline.remove(uids());
        case "getHiddenState":
          return state.hidden();
        case "getHiddenPhotos": {
          if (offlineMode) {
            const direct = new Set(state.hidden().photos);
            return (await offline.list()).filter((item) =>
              direct.has(linkOf(item.uid)),
            );
          }
          const live = active(),
            snapshot = state.hidden(),
            direct = new Set(snapshot.photos);
          if (!direct.size) return [];
          const wanted = new Map<string, string>();
          for await (const photo of live.client.iterateTimeline(live.signal)) {
            check(live.signal);
            if (direct.has(linkOf(photo.nodeUid)))
              wanted.set(linkOf(photo.nodeUid), photo.nodeUid);
          }
          if (wanted.size < direct.size)
            for await (const id of (
              live.client as any
            ).iterateSharedWithMeNodeUids(live.signal)) {
              check(live.signal);
              if (direct.has(linkOf(id))) wanted.set(linkOf(id), id);
            }
          const root = (await live.client.getMyPhotosRootFolder()) as {
            uid: string;
          };
          const volume = root.uid.slice(0, root.uid.lastIndexOf("~"));
          const ids = [...direct].map(
              (id) => wanted.get(id) ?? `${volume}~${id}`,
            ),
            result: TimelineItem[] = [];
          for (let offset = 0; offset < ids.length; offset += 50)
            for await (const node of (live.client as any).iterateNodes(
              ids.slice(offset, offset + 50),
              live.signal,
            )) {
              check(live.signal);
              if (node?.uid && !node.missingUid) {
                const date = new Date(
                  node.photo?.captureTime ?? node.creationTime ?? 0,
                ).getTime();
                result.push({
                  uid: node.uid,
                  captureTime: Number.isFinite(date) ? date : 0,
                  tags: node.photo?.tags ?? [],
                });
              }
            }
          return result.sort((a, b) => b.captureTime - a.captureTime);
        }
        case "getHiddenAlbums": {
          if (offlineMode)
            return (await offline.albums())
              .filter((album) => state.isHiddenAlbum(album.uid))
              .map((album) => ({
                uid: album.uid,
                name: album.name,
                photoCount: album.uids.length,
                coverUid: null,
                lastActivityTime: 0,
              }));
          const albums = (await organisation.call("getAlbums")) as {
            uid: string;
          }[];
          return albums.filter((album) => state.isHiddenAlbum(album.uid));
        }
        case "setHidden": {
          const kind = params.kind === "albums" ? "albums" : "photos",
            selected = uids();
          if (typeof params.hidden !== "boolean")
            throw new Error("Choose hidden state");
          const members = new Map<string, string[]>();
          if (kind === "albums" && params.hidden)
            for (const id of selected)
              members.set(
                id,
                (await listAlbumPhotos(active().client, id)).map(
                  (item) => item.uid,
                ),
              );
          return state.hide(kind, selected, params.hidden, members);
        }
        case "getSyncedSettings":
          if (Array.isArray(params.values))
            await state.seedSettings(
              params.values as { id: string; x: unknown }[],
            );
          return state.settingsValues();
        case "setSyncedSettings":
          if (
            !Array.isArray(params.values) ||
            params.values.length > 20 ||
            !params.values.every(
              (value) => value && typeof value.id === "string",
            )
          )
            throw new Error("Invalid settings");
          await state.setSettings(
            params.values as { id: string; x: unknown }[],
          );
          return state.settingsValues();
        case "getLabels":
          return state.labels();
        case "getPhotoLabels":
          return state.photoLabels(uid());
        case "setPhotoLabels": {
          if (
            !Array.isArray(params.labels) ||
            !params.labels.every((value) => typeof value === "string")
          )
            throw new Error("Invalid labels");
          await state.setPhotoLabels(uids(), params.labels as string[]);
          return { ok: true };
        }
        case "createLabel":
          await state.createLabel(name());
          return { ok: true };
        case "renameLabel":
          await state.renameLabel(name("from"), name("to"));
          return { ok: true };
        case "deleteLabel":
          await state.deleteLabel(name());
          return { ok: true };
        case "getAlbumOrder":
          return state.albumOrder(uid());
        case "setAlbumOrder": {
          if (
            params.order !== undefined &&
            (!Array.isArray(params.order) ||
              !params.order.every((value) => typeof value === "string"))
          )
            throw new Error("Invalid album order");
          await state.setAlbumOrder(
            uid(),
            params.mode as AlbumPhotoMode,
            params.order as string[] | undefined,
          );
          return { ok: true };
        }
        case "refreshCollections":
        case "collectionSyncStatus":
          return { pending: state.pending(), offline: offlineMode };
        case "syncCollections":
          return syncCollections();
        default:
          throw new Error("Unknown collection action");
      }
    },
    async accountInfo() {
      active();
      const result = await api("/core/v4/users");
      const user = result.User as Record<string, unknown> | undefined;
      return {
        displayName: String(user?.DisplayName || user?.Name || ""),
        usedSpace: Number(user?.UsedDriveSpace) || Number(user?.UsedSpace) || 0,
        maxSpace: Number(user?.MaxDriveSpace) || Number(user?.MaxSpace) || 0,
      };
    },
    async signIn(record: SavedMobileSession) {
      const expected = ++generation;
      stage("session_save");
      await sessions.signIn(record);
      stage("session_saved");
      const pending = build(expected);
      opening = pending;
      try {
        return await pending;
      } finally {
        if (opening === pending) opening = null;
      }
    },
    async restore(
      password?: string,
      authenticateDevice = false,
    ): Promise<string | null> {
      const expected = ++generation;
      if (!(await sessions.restore(password, authenticateDevice))) return null;
      const pending = build(expected);
      opening = pending;
      try {
        return await pending;
      } finally {
        if (opening === pending) opening = null;
      }
    },
    async lock() {
      ++generation;
      client = null;
      await sessions.lock();
      await clearRuntime();
    },
    async signOut() {
      ++generation;
      client = null;
      try {
        await sessions.signOut(async (record) => {
          await protonJson(deps.http, "/auth/v4", {
            method: "DELETE",
            session: record,
          });
        });
      } finally {
        await clearRuntime();
      }
    },
    async cachedTimeline(withFreshness = false) {
      const state = await prepareCollections(false, true);
      let items: TimelineItem[] = [], fresh = false;
      try {
        const cached = JSON.parse(await records?.read("timeline-cache") ?? "[]");
        const rows: TimelineItem[] = Array.isArray(cached) ? cached : cached.items;
        items = rows.filter(row => typeof row.uid === "string" && Number.isFinite(row.captureTime) && Array.isArray(row.tags) && !state.isHiddenPhoto(row.uid));
        const age = Date.now() - cached.completedAt;
        fresh = Number.isFinite(cached.completedAt) && age >= 0 && age < 5 * 60_000;
      } catch { /* older releases and empty caches can refresh normally */ }
      return withFreshness ? { items, fresh } : items;
    },
    async *timeline(signal?: AbortSignal) {
      const live = active();
      const linked = linkedSignals(live.signal, signal);
      try {
        const state = await prepareCollections(false, true);
        if (offlineMode) {
          for (const item of await offline.list()) {
            check(linked.signal);
            if (!state.isHiddenPhoto(item.uid))
              yield {
                uid: item.uid,
                captureTime: item.captureTime,
                tags: item.tags,
              };
          }
          return;
        }
        const saved: TimelineItem[] = [];
        let complete = true;
        const hidden = state.hiddenPhotoTest();
        for await (const item of readTimeline(live.client, linked.signal)) {
          if (saved.length < 20000) saved.push(item);
          else complete = false;
          if (!hidden(item.uid)) yield item;
        }
        check(linked.signal);
        // Every read reapplies the current privacy rules before returning rows.
        await records?.write("timeline-cache", JSON.stringify({
          items: saved, completedAt: complete ? Date.now() : null,
        })).catch(() => {});
      } finally {
        linked.dispose();
      }
    },
    async cachedThumbnails(uids: string[], signal?: AbortSignal) {
      const live = active(), linked = linkedSignals(live.signal, signal), result: {uid:string;url:string}[]=[];
      try {
        await prepareCollections(false, true);
        for (const uid of [...new Set(uids)].slice(0,8)) {
          check(linked.signal);
          const bytes = await previews?.get(uid).catch(()=>null);
          check(linked.signal);
          if (bytes?.byteLength) { const url=URL.createObjectURL(new Blob([bytes as BlobPart],{type:"image/jpeg"})); thumbnailUrls.add(url);result.push({uid,url}); }
        }
        return result;
      } catch(error) {for(const item of result){URL.revokeObjectURL(item.url);thumbnailUrls.delete(item.url);}throw error;}
      finally {linked.dispose();}
    },
    async thumbnails(uids: string[], signal?: AbortSignal, analysis = false) {
      const live = active();
      const linked = linkedSignals(live.signal, signal);
      const result: { uid: string; url: string }[] = [];
      // Vision consumes bytes directly. WKWebView can block fetch(blob:) under connect-src.
      const add = (uid: string, bytes: Uint8Array) => {
        check(linked.signal);
        if (analysis) {
          if (bytes.byteLength && bytes.byteLength <= 1_500_000)
            result.push({ uid, url: "data:image/jpeg;base64," + bytes.toBase64() });
          return;
        }
        const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: "image/jpeg" }));
        thumbnailUrls.add(url);
        result.push({ uid, url });
      };
      try {
        if (offlineMode && deps.media.offlineThumbnails) {
          for (const item of await deps.media.offlineThumbnails(uids)) {
            add(item.uid, new Uint8Array(item.thumbnail));
          }
          return result;
        }
        const missing: string[] = [], revisions = new Map<string, string>();
        // Prefer larger previews for object and scene classification.
        if (analysis && uids.length === 1) {
          try {
            for await (const item of live.client.iterateThumbnails(uids, ThumbnailType.Type2, linked.signal)) {
              if (item.ok && item.nodeUid === uids[0] && item.thumbnail.byteLength > 0 && item.thumbnail.byteLength <= 1_500_000) {
                add(item.nodeUid, new Uint8Array(item.thumbnail));
                return result;
              }
            }
          } catch {
            check(linked.signal);
          }
        }
        const candidates = await Promise.all([...new Set(uids)].slice(0, 8).map(async uid => {
          const revision = await thumbnailRevision(live.client, uid).catch(() => "");
          check(linked.signal);
          const cached = revision ? await previews?.get(uid, revision).catch(() => null) : null;
          return { uid, revision, cached };
        }));
        for (const { uid, revision, cached } of candidates) {
          check(linked.signal);
          revisions.set(uid, revision);
          if (cached?.byteLength) add(uid, cached);
          else missing.push(uid);
        }
        const downloaded: {uid:string;revision:string;bytes:Uint8Array}[]=[];
        for (const [uid, bytes] of await fetchGridPreviews(live.client, missing, linked.signal)) {
          add(uid, bytes);
          const revision = revisions.get(uid);
          if (revision) downloaded.push({uid, revision, bytes});
        }
        if (downloaded.length) void previews?.putMany(downloaded).catch(() => {});
        check(linked.signal);
        return result;
      } catch (error) {
        for (const item of result) {
          URL.revokeObjectURL(item.url);
          thumbnailUrls.delete(item.url);
        }
        throw error;
      } finally {
        linked.dispose();
      }
    },
    releaseThumbnails(urls: string[]) {
      for (const url of urls) {
        if (thumbnailUrls.delete(url)) URL.revokeObjectURL(url);
      }
    },
    downloadProgress(uid: string) { active(); return downloadProgress.get(uid) ?? null; },
    async download(uid: string, signal?: AbortSignal, source?: "drive", playback = false, allowRanges = true) {
      const live = active();
      const controller = playback ? new AbortController() : undefined;
      const linked = linkedSignals(live.signal, signal, controller?.signal);
      let streaming = false;
      const progress = (value: DownloadProgress) => { if (!linked.signal.aborted) downloadProgress.set(uid,value); };
      progress({downloaded:0,total:null,verified:false});
      try {
        if (source !== "drive" && deps.media.listOffline && deps.media.openOffline) {
          const original = await trySavedOriginal({
            uid,
            offline: offlineMode,
            signal: linked.signal,
            list: () => offline.list(),
            open: id => deps.media.openOffline!(id),
            discard: handle => deps.media.discard(handle),
            currentRevision: async id => (await live.client.getNode(id)).activeRevision?.uid,
          });
          if (original) {
            if (linked.signal.aborted) {
              await deps.media.discard(original.handle).catch(() => {});
              check(linked.signal);
            }
            viewerHandles.add(original.handle);
            progress({downloaded:original.size,total:original.size,verified:true});
            return original;
          }
        } else if (offlineMode) {
          throw new Error("Original is not available offline");
        }
        const original = await downloadPhoto(
          source === "drive" ? filesClient() as unknown as MobilePhotosClient : live.client,
          uid,
          deps.media,
          linked.signal,
          progress,
          controller && ((handle, completion) => {
            streaming = true;
            viewerPlayback.set(handle, { completion, controller });
            void completion.finally(linked.dispose).catch(() => {});
          }),
          allowRanges,
        );
        viewerHandles.add(original.handle);
        return original;
      } finally {
        if (!streaming) linked.dispose();
      }
    },
    async downloadForExport(uid: string, signal?: AbortSignal, source?: "drive") {
      const live = active();
      const linked = linkedSignals(live.signal, signal);
      try {
        if (offlineMode) throw new Error("Original unavailable");
        if (source !== "drive" && (await prepareCollections(false, true)).isHiddenPhoto(uid))
          throw new Error("Original unavailable");
        const client = source === "drive" ? filesClient() as unknown as MobilePhotosClient : live.client;
        return await downloadPhoto(client, uid, deps.media, linked.signal);
      } finally {
        linked.dispose();
      }
    },
    async downloadIndependent(uid: string, signal?: AbortSignal, motion = false) {
      const live = active();
      const linked = linkedSignals(live.signal, signal);
      try {
        const state = await prepareCollections();
        check(linked.signal);
        if (offlineMode || state.isHiddenPhoto(uid)) throw new Error("Original unavailable");
        if (!motion) return await downloadPhoto(live.client, uid, deps.media, linked.signal);
        const photo = await live.client.getNode(uid);
        for (const related of photo.photo?.relatedPhotoNodeUids ?? []) {
          check(linked.signal);
          if (state.isHiddenPhoto(related)) continue;
          const node = await live.client.getNode(related);
          if (node.mediaType?.startsWith("video/") || (node.name.ok && /\.(mov|mp4|m4v)$/i.test(node.name.value)))
            return await downloadPhoto(live.client, related, deps.media, linked.signal);
        }
        throw new Error("The motion clip is unavailable");
      } finally {
        linked.dispose();
      }
    },
    async waitForOriginal(handle: string) {
      await viewerPlayback.get(handle)?.completion;
    },
    async releaseOriginals() {
      cancelViewerPlayback();
      downloadProgress.clear();
      const handles = [...viewerHandles];
      viewerHandles.clear();
      await Promise.all(handles.map((handle) => deps.media.discard(handle)));
    },
  };
}

// Proton can provide only the larger preview for an album item. Keep successful
// tiles even if another item fails, and never fetch originals for the grid.
export async function fetchGridPreviews(client: MobilePhotosClient, uids: string[], signal: AbortSignal) {
  const pending = new Set(uids);
  const previews = new Map<string, Uint8Array>();
  for (const type of [ThumbnailType.Type1, ThumbnailType.Type2]) {
    check(signal);
    if (!pending.size) break;
    try {
      for await (const item of client.iterateThumbnails([...pending], type, signal)) {
        check(signal);
        if (!item.ok || !pending.has(item.nodeUid) || !item.thumbnail.byteLength ||
            item.thumbnail.byteLength > 1_500_000) continue;
        pending.delete(item.nodeUid);
        previews.set(item.nodeUid, new Uint8Array(item.thumbnail));
      }
    } catch (error) {
      check(signal);
      if (type === ThumbnailType.Type2 && !previews.size) throw error;
    }
  }
  check(signal);
  return previews;
}
