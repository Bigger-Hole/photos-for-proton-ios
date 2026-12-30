import { clearPrivateThumbnailMemory } from "../lib/thumbStore";
import type { LockMode, TimelineItem } from "./contracts";
import type { createNativeMobileAdapters } from "./native";
import { MobileBrowserSignIn, type ForkApi } from "./auth/browserSignIn";
import { createMobilePhotosService } from "./proton/photos";
import { MobileApiError, protonJson } from "./proton/http";
import { MobileGeneration } from "./lifecycle";
import { ORGANISATION_METHODS } from "./proton/organisation";

const COLLECTION_METHODS = new Set([
  "getOfflinePhotos",
  "keepOffline",
  "offlineStatus",
  "resumeOffline",
  "pauseOffline",
  "keepAlbumOffline",
  "removeOffline",
  "getHiddenState",
  "getHiddenPhotos",
  "getHiddenAlbums",
  "setHidden",
  "getLabels",
  "getSyncedSettings",
  "setSyncedSettings",
  "getPhotoLabels",
  "setPhotoLabels",
  "createLabel",
  "renameLabel",
  "deleteLabel",
  "getAlbumOrder",
  "setAlbumOrder",
  "refreshCollections",
  "collectionSyncStatus",
  "syncCollections",
]);
type Adapters = ReturnType<typeof createNativeMobileAdapters>;
type TimelineRun = {
  id: number;
  items: TimelineItem[];
  done: boolean;
  error: string | null;
  abort: AbortController;
};
export function createMobileRuntime(native: Adapters) {
  const lockedListeners = new Set<() => void>();
  const service = createMobilePhotosService(native, () => {
    // Do not await here: the failed refresh must settle before lock can join it.
    boundary.invalidate();
    hiddenAuthorized = false;
    signIn.cancel();
    stopTimeline();
    email = null;
    closing = (async () => {
      try {
        await native.setPrivate(false);
      } finally {
        await lockService();
      }
    })();
    void closing.catch(() => {});
    for (const handler of lockedListeners) handler();
  });
  const boundary = new MobileGeneration();
  let lease: ReturnType<MobileGeneration["begin"]> | null = null;
  let finishing: Promise<string> | null = null;
  let email: string | null = null;
  let timeline: TimelineRun | null = null;
  let nextTimeline = 0;
  let closing: Promise<void> = Promise.resolve();
  let originals: Promise<unknown> = Promise.resolve();
  let foreground = true;
  let hiddenAuthorized = false;
  let hiddenGeneration = 0;
  const fork: ForkApi = {
    async init() {
      const data = await protonJson(native.http, "/auth/v4/sessions/forks");
      if (
        typeof data.Selector !== "string" ||
        typeof data.UserCode !== "string"
      )
        throw new Error("Invalid sign-in code");
      return { selector: data.Selector, userCode: data.UserCode };
    },
    async status(selector) {
      let data: Record<string, unknown>;
      void native.openingStage("fork_poll").catch(() => {});
      try {
        data = await protonJson(
          native.http,
          `/auth/v4/sessions/forks/${encodeURIComponent(selector)}`,
        );
      } catch (error) {
        void native
          .openingStage(
            error instanceof MobileApiError
              ? `fork_http_${error.status}`
              : error instanceof Error
                ? `fork_error_${error.name}`
                : "fork_error_native",
          )
          .catch(() => {});
        if (error instanceof MobileApiError && error.status === 422)
          return null;
        throw error;
      }
      void native.openingStage("fork_reply").catch(() => {});
      if (
        ![data.Payload, data.UID, data.AccessToken, data.RefreshToken].every(
          (v) => typeof v === "string" && !!v,
        )
      )
        throw new Error("Invalid sign-in answer");
      return {
        payload: data.Payload as string,
        uid: data.UID as string,
        accessToken: data.AccessToken as string,
        refreshToken: data.RefreshToken as string,
      };
    },
    async discard(selector) {
      await protonJson(
        native.http,
        `/auth/v4/sessions/forks/${encodeURIComponent(selector)}`,
        { method: "DELETE" },
      );
    },
  };
  const signIn = new MobileBrowserSignIn(fork);
  function stopTimeline() {
    timeline?.abort.abort();
    timeline = null;
  }
  async function lockService() {
    clearPrivateThumbnailMemory();
    try {
      await service.lock();
    } finally {
      await native.lockSessionKey();
    }
  }
  async function signOutService() {
    clearPrivateThumbnailMemory();
    try {
      await service.signOut();
    } finally {
      await native.lockSessionKey();
    }
  }
  async function ready(
    pending: Promise<string | null>,
    attempt: NonNullable<typeof lease>,
  ) {
    try {
      const result = await pending;
      if (!attempt.active()) throw new Error("Session closed");
      if (result) {
        await native.closeSignIn();
        await native.setPrivate(true);
        await native.setAccountLabel?.(result).catch(() => {});
        if (!attempt.active()) throw new Error("Session closed");
      }
      email = result;
      return { status: result ? "ok" : "none", email: result };
    } catch (error) {
      if (attempt.active()) {
        try {
          await native.setPrivate(false);
        } finally {
          await lockService();
        }
      }
      throw error;
    }
  }
  const call = async (
    method: string,
    params: Record<string, unknown> = {},
    signal?: AbortSignal,
  ): Promise<unknown> => {
    if (signal?.aborted) throw signal.reason;
    switch (method) {
      case "restoreSession": {
        await closing.catch(() => {});
        lease = boundary.begin();
        const attempt = lease;
        hiddenAuthorized = false;
        const result = await ready(
          service.restore(
            typeof params.password === "string" ? params.password : undefined,
            params.hidden === true,
          ),
          attempt,
        );
        if (!attempt.active()) throw new Error("Session closed");
        const protection =
          result.status === "ok" ? await native.protectionStatus() : null;
        if (!attempt.active()) throw new Error("Session closed");
        if (protection?.needsSetup) return { ...result, status: "protect" };
        hiddenAuthorized = false;
        return result;
      }
      case "cameraBackup":
        if (!email || !lease?.active() || !["scan", "enable", "disable", "status"].includes(String(params.mode))) throw new Error("Unlock first");
        return native.cameraBackup(String(params.mode));
      case "wifiConnected": return native.wifiConnected();
      case "lockStatus":
        return native.protectionStatus();
      case "startBrowserLogin": {
        await closing.catch(() => {});
        foreground = true;
        signIn.setActive(true);
        lease = boundary.begin();
        finishing = null;
        return { url: await signIn.start() };
      }
      case "setAppActive":
        foreground = params.active === true;
        signIn.setActive(foreground);
        return { ok: true };
      case "browserLoginStatus": {
        if (!foreground) return { status: "waiting" };
        if (params.nudge === true) {
          signIn.checkNow();
          return { status: "waiting" };
        }
        const state = signIn.state();
        const attempt = lease;
        if (state.state === "done" && attempt?.active()) {
          const protection = await native.protectionStatus();
          if (!attempt.active()) return { status: "cancelled" };
          if (!protection.unlocked || protection.needsSetup) {
            await native.closeSignIn();
            return { status: "protect", protection };
          }
          if (!finishing)
            finishing = service.signIn({ version: 1, ...state.session });
          const result = await ready(finishing, attempt);
          signIn.cancel(); // drop the internal plaintext fork result after it is protected
          return result;
        }
        return { status: state.state === "failed" ? "error" : state.state };
      }
      case "protectSession": {
        const attempt = lease;
        const state = signIn.state();
        if (!attempt?.active() || (state.state !== "done" && !email))
          throw new Error("No sign-in is waiting for protection");
        if (
          !["biometric", "password", "device"].includes(params.mode as string)
        )
          throw new Error("Invalid protection choice");
        const mode = params.mode as LockMode;
        const password =
          typeof params.password === "string" ? params.password : undefined;
        await native.configureProtection(mode, password);
        if (!attempt.active()) throw new Error("Session closed");
        if (state.state === "done") {
          finishing = service.signIn({ version: 1, ...state.session });
          const result = await ready(finishing, attempt);
          const policy = params.hiddenPolicy as { mode?: string; password?: string } | undefined;
          try {
            if (policy && (policy.mode === "password" || policy.mode === "biometric")) {
              await service.prepareProtectedAccount();
              if (!attempt.active()) throw new Error("Session closed");
              const existing = await native.hiddenStatus();
              if (!attempt.active()) throw new Error("Session closed");
              if (existing.configured !== true) await native.configureHidden(policy.mode, policy.password);
            }
            if (!attempt.active()) throw new Error("Session closed");
          } catch (error) {
            boundary.invalidate(); email = null; signIn.cancel();
            await native.setPrivate(false); await lockService();
            throw error;
          }
          signIn.cancel();
          return result;
        }
        return ready(Promise.resolve(email), attempt);
      }
      case "changeProtection": {
        if (!email || !lease?.active())
          throw new Error("Unlock before changing protection");
        if (
          !["biometric", "password", "device"].includes(params.mode as string)
        )
          throw new Error("Invalid protection choice");
        await native.configureProtection(
          params.mode as LockMode,
          typeof params.password === "string" ? params.password : undefined,
        );
        return native.protectionStatus();
      }
      case "cancelBrowserLogin": {
        boundary.invalidate();
        signIn.cancel();
        try {
          await native.closeSignIn();
        } finally {
          if (finishing) {
            finishing = null;
            closing = signOutService();
            await closing;
          }
        }
        return { ok: true };
      }
      case "accountProfiles":
        return native.accountProfiles();
      case "lock":
      case "switchAccount": {
        const previousClose = closing;
        boundary.invalidate();
        hiddenAuthorized = false;
        signIn.cancel();
        stopTimeline();
        email = null;
        closing = (async () => {
          await previousClose.catch(() => {});
          try {
            await native.setPrivate(false);
          } finally {
            await lockService();
          }
          if (method === "switchAccount") {
            await originals.catch(() => {});
            await native.selectAccount(typeof params.id === "string" ? params.id : undefined);
          }
        })();
        await closing;
        return method === "switchAccount" ? native.protectionStatus() : { ok: true };
      }
      case "signOut": {
        hiddenGeneration++;
        boundary.invalidate();
        hiddenAuthorized = false;
        signIn.cancel();
        stopTimeline();
        email = null;
        closing = (async () => {
          try {
            await native.setPrivate(false);
          } finally {
            await signOutService();
          }
        })();
        await closing;
        return { ok: true };
      }
      case "hiddenStatus":
        if (!email || !lease?.active()) throw new Error("Unlock first");
        return native.hiddenStatus();
      case "authenticateHidden": {
        if (!email || !lease?.active()) throw new Error("Unlock first");
        const attempt = lease, generation = ++hiddenGeneration;
        hiddenAuthorized = false;
        await native.authenticateHidden(typeof params.password === "string" ? params.password : undefined);
        if (!attempt.active() || generation !== hiddenGeneration) throw new Error("Authentication cancelled");
        hiddenAuthorized = true;
        return { ok: true };
      }
      case "leaveHidden":
        hiddenGeneration++;
        hiddenAuthorized = false;
        return { ok: true };
      case "getAccountInfo":
        return service.accountInfo();
      case "sessionStatus":
        return { status: email ? "ok" : "locked", email };
      case "cachedTimeline": return service.cachedTimeline(params.withFreshness === true);
      case "startTimeline": {
        stopTimeline();
        const run: TimelineRun = {
          id: ++nextTimeline,
          items: [],
          done: false,
          error: null,
          abort: new AbortController(),
        };
        timeline = run;
        void (async () => {
          try {
            for await (const item of service.timeline(run.abort.signal)) {
              if (timeline !== run) return;
              run.items.push(item);
            }
          } catch {
            if (!run.abort.signal.aborted)
              run.error = "Could not load the library";
          } finally {
            run.done = true;
          }
        })();
        return { run: run.id };
      }
      case "timelinePage": {
        if (!timeline || params.run !== timeline.id)
          throw new Error("Timeline expired");
        const offset =
          typeof params.offset === "number" &&
          Number.isSafeInteger(params.offset)
            ? Math.max(0, params.offset)
            : 0;
        const limit =
          typeof params.limit === "number" && Number.isSafeInteger(params.limit)
            ? Math.min(500, Math.max(1, params.limit))
            : 200;
        return {
          items: timeline.items.slice(offset, offset + limit),
          done: timeline.done && offset + limit >= timeline.items.length,
          error: timeline.error,
        };
      }
      case "getCachedThumbnails":
        return (await service.cachedThumbnails(Array.isArray(params.uids) ? params.uids.filter((uid):uid is string=>typeof uid==="string").slice(0,8) : [],signal)).map(row=>({uid:row.uid,dataUrl:row.url}));
      case "getThumbnails":
        return (
          await service.thumbnails(
            Array.isArray(params.uids)
              ? params.uids
                  .filter((uid): uid is string => typeof uid === "string")
                  .slice(0, 8)
              : [],
            signal,
            params.analysis === true,
          )
        ).map((r) => ({ uid: r.uid, dataUrl: r.url }));
      case "recognizeText": {
        if (typeof params.handle !== "string") throw new Error("Invalid photo");
        return native.recognizeText(params.handle);
      }
      case "copyText": {
        if (typeof params.value !== "string") throw new Error("Invalid text");
        return native.copyText(params.value);
      }
      case "cancelDriveListing": service.cancelDriveListing(params.scope === "browse" ? "browse" : "import"); return {ok:true};
      case "driveFolder": return service.driveFolder(typeof params.uid === "string" ? params.uid : undefined, typeof params.token === "string" ? params.token : undefined, signal, params.scope === "browse" ? "browse" : "import");
      case "driveDetails": {
        if (typeof params.uid !== "string") throw new Error("Missing file");
        return service.driveDetails(params.uid, signal);
      }
      case "driveThumbnails": return service.driveThumbnails(Array.isArray(params.uids) ? params.uids.filter((uid): uid is string => typeof uid === "string") : [], signal);
      case "importDrivePhoto": {
        if (typeof params.uid !== "string") throw new Error("Choose media");
        const original = await service.stageDriveImport(params.uid, signal);
        try {
          const meta = await native.inspectImage(original.handle);
          if (signal?.aborted) throw signal.reason;
          const bytes = (value: unknown) => { if (typeof value !== "string") throw new Error("Invalid preview"); return Uint8Array.from(atob(value), c => c.charCodeAt(0)); };
          if (typeof meta.sha1 !== "string" || !/^[a-f0-9]{40}$/.test(meta.sha1)) throw new Error("Invalid media hash");
          return await service.importSelectedPhoto({ ...original, mime: original.mime, sha1: meta.sha1, width: Number(meta.width), height: Number(meta.height), captureTime: typeof meta.captureTime === "number" ? meta.captureTime : Date.now(), latitude: typeof meta.latitude === "number" ? meta.latitude : null, longitude: typeof meta.longitude === "number" ? meta.longitude : null, camera: typeof meta.camera === "string" ? meta.camera : "", small: bytes(meta.small), preview: bytes(meta.preview), skipDuplicates: params.skipDuplicates !== false, albumUid: typeof params.albumUid === "string" ? params.albumUid : undefined }, signal);
        } finally { await native.media.discard(original.handle).catch(() => {}); }
      }
      case "cameraUpload":
      case "importSelectedPhoto": {
        const attempt = lease;
        const automatic = method === "cameraUpload";
        if (automatic && (!email || !attempt?.active())) throw new Error("Unlock first");
        const asset = automatic ? await native.cameraBackup("next") : null;
        if (asset && typeof asset.handle !== "string") return null;
        const file = !automatic && params.file instanceof File ? params.file : null;
        if (!asset && (!file || file.size <= 0 || file.size > 2 * 1024 * 1024 * 1024))
          throw new Error("Select a photo up to 2 GB");
        const handle = asset ? String(asset.handle) : await native.media.begin(
          "selected-import", crypto.randomUUID(), file?.type || "application/octet-stream",
        );
        const reader = file?.stream().getReader();
        try {
          if (asset && !attempt?.active()) throw new Error("Account changed");
          while (reader) {
            if (signal?.aborted) throw signal.reason;
            const part = await reader.read();
            if (part.done) break;
            for (let offset = 0; offset < part.value.length; offset += 262144) {
              if (signal?.aborted) throw signal.reason;
              await native.media.write(
                handle,
                part.value.subarray(offset, offset + 262144),
              );
            }
          }
          const original = await native.media.finish(handle),
            meta = await native.inspectImage(handle);
          if (signal?.aborted) throw signal.reason;
          if (asset && !attempt?.active()) throw new Error("Account changed");
          if (asset && typeof asset.mime === "string" && asset.mime.startsWith("video/")) meta.mime = asset.mime;
          const bytes = (value: unknown) => {
            if (typeof value !== "string")
              throw new Error("Invalid photo thumbnail");
            return Uint8Array.from(atob(value), (c) => c.charCodeAt(0));
          };
          if (
            typeof meta.mime !== "string" ||
            (!meta.mime.startsWith("image/") && !(asset && meta.mime.startsWith("video/"))) ||
            typeof meta.sha1 !== "string" ||
            !/^[a-f0-9]{40}$/.test(meta.sha1)
          )
            throw new Error("Unsupported photo format");
          const result = await service.importSelectedPhoto({
            ...original,
            name: file?.name ?? String(asset?.name),
            mime: meta.mime,
            sha1: meta.sha1,
            width: Number(meta.width),
            height: Number(meta.height),
            captureTime:
              typeof meta.captureTime === "number"
                ? meta.captureTime
                : file?.lastModified || Number(asset?.captureTime) || Date.now(),
            latitude: typeof meta.latitude === "number" ? meta.latitude : null,
            longitude:
              typeof meta.longitude === "number" ? meta.longitude : null,
            camera: typeof meta.camera === "string" ? meta.camera : "",
            small: bytes(meta.small),
            preview: bytes(meta.preview),
            skipDuplicates: params.skipDuplicates !== false,
            albumUid:
              typeof params.albumUid === "string" ? params.albumUid : undefined,
          }, signal);
          if (asset && attempt?.active() && !signal?.aborted) await native.cameraBackup("done", String(asset.id));
          return result;
        } finally {
          await reader?.cancel().catch(() => {});
          reader?.releaseLock();
          await native.media.discard(handle).catch(() => {});
        }
      }
      case "waitForOriginal":
        if (typeof params.handle !== "string") throw new Error("Invalid original");
        return service.waitForOriginal(params.handle);
      case "shareOriginal": {
        if (
          typeof params.handle !== "string" ||
          typeof params.name !== "string"
        )
          throw new Error("Invalid original");
        if (typeof params.uid === "string") {
          const original = await service.downloadForExport(
            params.uid, signal, params.source === "drive" ? "drive" : undefined,
          );
          try {
            signal?.throwIfAborted();
            return await native.shareOriginal(original.handle, params.name, params.strip === true);
          } finally {
            await native.media.discard(original.handle).catch(() => {});
          }
        }
        await service.waitForOriginal(params.handle);
        return native.shareOriginal(params.handle, params.name, params.strip === true);
      }
      case "getCollagePhoto": {
        if (typeof params.uid !== "string") throw new Error("Invalid photo");
        const original = await service.download(params.uid, signal);
        try {
          const decoded = await native.decodeImage(
            original.handle,
            typeof params.maxEdge === "number"
              ? Math.min(4096, Math.max(64, params.maxEdge))
              : 1600,
          );
          if (typeof decoded.handle !== "string")
            throw new Error("Invalid rendered image");
          return { ...decoded, ...(await native.media.finish(decoded.handle)) };
        } finally {
          await native.media.discard(original.handle).catch(() => {});
        }
      }
      case "pickLocation":
        return native.pickLocation(params.latitude, params.longitude);
      case "loadVisualIndex":
        if (typeof params.group !== "string") throw new Error("Invalid scan");
        return native.loadVisualIndex(params.group);
      case "saveVisualIndex":
        if (typeof params.group !== "string" || typeof params.value !== "string") throw new Error("Invalid scan");
        return native.saveVisualIndex(params.group, params.value);
      case "analysePreview":
        if (typeof params.encoded !== "string" || typeof params.group !== "string")
          throw new Error("Invalid preview");
        return native.analysePreview(params.encoded, params.group);
      case "getLiveMotion":
      case "getOriginalDigest": {
        if (typeof params.uid !== "string") throw new Error("Invalid photo");
        const original = await service.downloadIndependent(params.uid, signal, method === "getLiveMotion");
        if (method === "getLiveMotion" && !signal?.aborted) return original;
        try {
          signal?.throwIfAborted();
          return { ...await native.digestOriginal(original.handle), size: original.size };
        } finally {
          await native.media.discard(original.handle).catch(() => {});
        }
      }
      case "saveMetadataCopy":
      case "saveVideoTrim": {
        if (typeof params.uid !== "string") throw new Error("Invalid photo");
        const number = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? value : null;
        const start = number(params.start), end = number(params.end);
        const latitude = number(params.latitude), longitude = number(params.longitude);
        if (method === "saveVideoTrim" && (start === null || end === null || start < 0 || end <= start))
          throw new Error("Invalid trim range");
        if (method === "saveMetadataCopy" && params.captureTime === undefined && params.clearLocation !== true &&
          (latitude === null || longitude === null || Math.abs(latitude) > 90 || Math.abs(longitude) > 180))
          throw new Error("Invalid coordinates");
        const downloaded = typeof params.handle === "string" ? undefined
          : params.source === "drive" ? await service.downloadForExport(params.uid, signal, "drive")
          : await service.downloadIndependent(params.uid, signal);
        const handle = downloaded?.handle ?? params.handle as string;
        let editedHandle: string | undefined;
        const staged = new Map<File, string>();
        async function stage(file: File, kind: "audio" | "video") {
          const existing = staged.get(file);
          if (existing) return existing;
          if (!file.type.startsWith(kind + "/") || !file.size ||
              (kind === "audio" && file.size > 256 * 1024 * 1024))
            throw new Error("Unsupported editor media");
          signal?.throwIfAborted();
          const id = await native.media.begin("editor-" + kind, crypto.randomUUID(), file.type);
          staged.set(file, id);
          for (let offset = 0; offset < file.size; offset += 262144) {
            signal?.throwIfAborted();
            const part = await file.slice(offset, offset + 262144).arrayBuffer();
            await native.media.write(id, new Uint8Array(part));
          }
          await native.media.finish(id);
          return id;
        }
        let effects = params.videoEffects;
        try {
          await service.waitForOriginal(handle);
          if (method === "saveVideoTrim") {
            const timeline = (effects as {clips?: {start:number; end:number; file?: File}[]})?.clips;
            if (timeline) {
              if (!Array.isArray(timeline) || timeline.length > 32) throw new Error("Invalid timeline");
              const clips = [];
              for (const {start, end, file} of timeline) {
                clips.push({start, end, ...(file ? {handle: await stage(file, "video")} : {})});
              }
              effects = {...effects as object, clips};
            }
            if (params.music instanceof File) {
              effects = {...effects as object, musicHandle: await stage(params.music, "audio"), gain: number(params.gain) ?? 0.5};
            }
          }
          signal?.throwIfAborted();
          const encoded = method === "saveVideoTrim"
            ? await native.trimVideo(handle, start!, end!, params.mute === true, effects)
            : await native.editImageMetadata(handle, number(params.captureTime), latitude, longitude, params.clearLocation === true);
          if (typeof encoded.handle === "string") editedHandle = encoded.handle;
          const { mime, small, preview } = encoded;
          if (!editedHandle || typeof small !== "string" || typeof preview !== "string" ||
            (mime !== "image/jpeg" && mime !== "image/png" && mime !== "image/heic" && mime !== "video/mp4"))
            throw new Error("Invalid edited media");
          signal?.throwIfAborted();
          const location = await native.media.finish(editedHandle);
          const bytes = (value: string) => Uint8Array.from(atob(value), char => char.charCodeAt(0));
          return await service.savePhotoEdit({
            ...location, mime, uid: params.uid,
            name: downloaded?.name ?? (typeof params.name === "string" ? params.name : "media"),
            baseRevision: downloaded?.revision ?? (typeof params.baseRevision === "string" ? params.baseRevision : undefined),
            width: Number(encoded.width), height: Number(encoded.height),
            captureTime: number(params.captureTime) ?? number(params.originalCaptureTime),
            latitude: number(encoded.latitude), longitude: number(encoded.longitude),
            camera: typeof encoded.camera === "string" ? encoded.camera : null,
            small: bytes(small), preview: bytes(preview), strip: false, mode: "copy",
          }, signal);
        } finally {
          for (const id of staged.values()) await native.media.discard(id).catch(() => {});
          if (editedHandle) await native.media.discard(editedHandle).catch(() => {});
          if (downloaded) await native.media.discard(handle).catch(() => {});
        }
      }
      case "imageEditorSource": {
        if (typeof params.handle !== "string") throw new Error("Invalid image");
        const decoded = await native.decodeImage(params.handle);
        if (typeof decoded.handle !== "string")
          throw new Error("Invalid rendered image");
        return { ...decoded, ...(await native.media.finish(decoded.handle)) };
      }
      case "releaseImageHandle": {
        if (typeof params.handle === "string")
          await native.media.discard(params.handle);
        return { ok: true };
      }
      case "savePhotoEdit": {
        if (
          typeof params.imageBase64 !== "string" ||
          params.imageBase64.length > 90_000_000 ||
          !params.imageBase64.length
        )
          throw new Error("Invalid image");
        const binary = atob(params.imageBase64);
        const canvas = await native.media.begin(
          "editor-canvas",
          crypto.randomUUID(),
          params.format === "png" ? "image/png" : "image/jpeg",
        );
        let encodedHandle: string | null = null;
        try {
          for (let offset = 0; offset < binary.length; offset += 262144) {
            if (signal?.aborted) throw signal.reason;
            await native.media.write(
              canvas,
              Uint8Array.from(binary.slice(offset, offset + 262144), (c) =>
                c.charCodeAt(0),
              ),
            );
          }
          await native.media.finish(canvas);
          const number = (key: string) =>
            typeof params[key] === "number" && Number.isFinite(params[key])
              ? (params[key] as number)
              : null;
          const metadata = {
            captureTime: number("captureTime"),
            latitude: number("latitude"),
            longitude: number("longitude"),
          };
          const format = params.format === "png" ? "png" : "jpeg";
          const encoded = await native.encodeImage(
            canvas,
            typeof params.originalHandle === "string"
              ? params.originalHandle
              : undefined,
            metadata,
            format,
            params.strip === true,
          );
          if (
            typeof encoded.handle !== "string" ||
            typeof encoded.small !== "string" ||
            typeof encoded.preview !== "string"
          )
            throw new Error("Invalid encoded image");
          encodedHandle = encoded.handle;
          const original = await native.media.finish(encodedHandle);
          const bytes = (value: string) =>
            Uint8Array.from(atob(value), (c) => c.charCodeAt(0));
          if (params.exportOnly === true)
            return await native.shareOriginal(
              encodedHandle,
              typeof params.name === "string" ? params.name : "collage-export.jpg",
            );
          return await service.savePhotoEdit({
            ...original,
            ...metadata,
            baseRevision:
              typeof params.baseRevision === "string"
                ? params.baseRevision
                : undefined,
            width: Number(encoded.width),
            height: Number(encoded.height),
            mime: format === "png" ? "image/png" : "image/jpeg",
            name: typeof params.name === "string" ? params.name : "photo",
            uid: typeof params.uid === "string" ? params.uid : undefined,
            albumUid:
              typeof params.albumUid === "string" ? params.albumUid : undefined,
            camera: typeof params.camera === "string" ? params.camera : null,
            small: bytes(encoded.small),
            preview: bytes(encoded.preview),
            strip: params.strip === true,
            mode: params.mode === "replace" ? "replace" : "copy",
          }, signal);
        } finally {
          await native.media.discard(canvas).catch(() => {});
          if (encodedHandle)
            await native.media.discard(encodedHandle).catch(() => {});
        }
      }
      case "getDownloadProgress":
        if (typeof params.uid !== "string") throw new Error("Invalid photo");
        return service.downloadProgress(params.uid);
      case "getOriginal": {
        if (typeof params.uid !== "string") throw new Error("Invalid photo");
        const uid = params.uid;
        const operation = originals
          .catch(() => {})
          .then(async () => {
            if (signal?.aborted) throw signal.reason;
            await service.releaseOriginals();
            return service.download(
              uid,
              signal,
              params.source === "drive" ? "drive" : undefined,
              params.fullDownload !== true,
              params.sequential !== true,
            );
          });
        originals = operation;
        return operation;
      }
      case "releaseOriginal": {
        originals = originals
          .catch(() => {})
          .then(() => service.releaseOriginals());
        await originals;
        return { ok: true };
      }
      default: {
        if (
          (["getHiddenState", "getHiddenPhotos", "getHiddenAlbums"].includes(
            method,
          ) ||
            ((method === "getAlbumPhotos" || method === "getOfflinePhotos" || method === "renamePhoto") && params.hiddenAccess === true) ||
            (method === "setHidden" && params.hidden === false)) &&
          !hiddenAuthorized
        )
          throw new Error("Unlock Hidden first");
        if (COLLECTION_METHODS.has(method))
          return service.collectionAction(method, params);
        if (ORGANISATION_METHODS.has(method))
          return service.organisation(method, params);
        throw new Error("This action is not available in the iOS version yet");
      }
    }
  };
  return {
    call,
    releaseThumbnails: service.releaseThumbnails,
    async openSignIn(url: string) {
      foreground = false;
      signIn.setActive(false);
      try {
        const result = await native.openSignIn(url);
        if (result.presentation === "sheet") {
          foreground = true;
          signIn.setActive(true);
        }
      } catch (error) {
        foreground = true;
        signIn.setActive(true);
        throw error;
      }
    },
    close: () => call("lock"),
    onLocked(handler: () => void) {
      lockedListeners.add(handler);
      return () => {
        lockedListeners.delete(handler);
      };
    },
  };
}
export type MobileRuntime = ReturnType<typeof createMobileRuntime>;
