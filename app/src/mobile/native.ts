import type { OfflineOriginal } from "./contracts";
import { addPluginListener, invoke } from "@tauri-apps/api/core";
import type {
  LockMode,
  MobileAccountProfiles,
  ProtectionStatus,
  MobileHttp,
  MobileMedia,
  MobileSessionStore,
} from "./contracts";
import { validateSavedSession } from "./auth/session";

type NativePayload = Record<string, unknown> & { action: string };
type Bridge = (payload: NativePayload) => Promise<unknown>;
const object = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Invalid native response");
  return value as Record<string, unknown>;
};
function base64(bytes: Uint8Array): string {
  let text = "";
  for (let i = 0; i < bytes.length; i += 8192)
    text += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(text);
}

export function createNativeMobileAdapters(
  overrides: { request?: Bridge; media?: Bridge } = {},
) {
  const request: Bridge =
    overrides.request ??
    ((payload) => invoke("plugin:photos-mobile|request", { payload }));
  const mediaRequest: Bridge =
    overrides.media ?? ((payload) => invoke("mobile_media", { payload }));
  const http: MobileHttp = {
    async fetch(url, init) {
      const signal = init.signal;
      if (signal?.aborted)
        throw signal.reason ?? new DOMException("Cancelled", "AbortError");

      const id = crypto.randomUUID();
      let ended = false;
      let cancelled = false;
      let rejectAbort!: (reason: unknown) => void;
      const aborted = new Promise<never>((_resolve, reject) => {
        rejectAbort = reject;
      });
      const cancelNative = () => {
        if (!cancelled) {
          cancelled = true;
          void request({ action: "http_cancel", id }).catch(() => {});
        }
      };
      const abort = () => {
        cancelNative();
        rejectAbort(
          signal?.reason ?? new DOMException("Cancelled", "AbortError"),
        );
      };
      const clean = () => {
        ended = true;
        signal?.removeEventListener("abort", abort);
      };
      signal?.addEventListener("abort", abort, { once: true });
      try {
        const outgoingHeaders = new Headers(init.headers);
        let outgoingBody: string | null =
          typeof init.body === "string" ? init.body : null;
        let bodyId: string | undefined;
        if (
          init.body != null &&
          (typeof init.body !== "string" ||
            new TextEncoder().encode(init.body).byteLength > 1024 * 1024)
        ) {
          // Response serialises SDK FormData and supplies its exact boundary. Its
          // stream is cut into bounded bridge chunks, never whole-file base64.
          const encoded = new Response(init.body);
          if (
            !outgoingHeaders.has("content-type") &&
            encoded.headers.has("content-type")
          )
            outgoingHeaders.set(
              "content-type",
              encoded.headers.get("content-type")!,
            );
          await Promise.race([
            request({ action: "http_body_begin", id }),
            aborted,
          ]);
          const reader = encoded.body!.getReader();
          let size = 0;
          try {
            for (;;) {
              const next = await Promise.race([reader.read(), aborted]);
              if (next.done) break;
              size += next.value.byteLength;
              if (size > 16 * 1024 * 1024)
                throw new Error("Request body too large");
              for (
                let offset = 0;
                offset < next.value.byteLength;
                offset += 262144
              ) {
                await Promise.race([
                  request({
                    action: "http_body_write",
                    id,
                    data: base64(next.value.subarray(offset, offset + 262144)),
                  }),
                  aborted,
                ]);
              }
            }
          } finally {
            void reader.cancel().catch(() => {});
          }
          outgoingBody = null;
          bodyId = id;
        }
        const meta = object(
          await Promise.race([
            request({
              action: "http_start",
              id,
              url,
              method: init.method ?? "GET",
              headers: Object.fromEntries(outgoingHeaders.entries()),
              body: outgoingBody,
              bodyId,
              timeoutMs: 900000,
            }),
            aborted,
          ]),
        );
        if (signal?.aborted) throw signal.reason;
        if (
          typeof meta.status !== "number" ||
          meta.status < 200 ||
          meta.status > 599 ||
          !Number.isInteger(meta.status)
        )
          throw new Error("Invalid native status");
        const nativeHeaders = object(meta.headers);
        if (!Object.values(nativeHeaders).every((v) => typeof v === "string"))
          throw new Error("Invalid native headers");
        const headers = new Headers(nativeHeaders as Record<string, string>);
        if ([204, 205, 304].includes(meta.status) || init.method === "HEAD") {
          clean();
          cancelNative();
          return new Response(null, { status: meta.status, headers });
        }
        const body = new ReadableStream<Uint8Array>({
          async pull(out) {
            try {
              const chunk = object(
                await Promise.race([
                  request({ action: "http_read", id }),
                  aborted,
                ]),
              );
              if (
                typeof chunk.data !== "string" ||
                chunk.data.length > 349528 ||
                typeof chunk.done !== "boolean"
              )
                throw new Error("Invalid native chunk");
              if (chunk.done) {
                if (chunk.data) throw new Error("Invalid final chunk");
                clean();
                out.close();
                return;
              }
              const bytes = Uint8Array.from(atob(chunk.data), (c) =>
                c.charCodeAt(0),
              );
              if (!bytes.length || bytes.length > 262144)
                throw new Error("Invalid native chunk");
              out.enqueue(bytes);
            } catch (error) {
              clean();
              cancelNative();
              out.error(error);
            }
          },
          cancel() {
            clean();
            cancelNative();
          },
        });
        return new Response(body, { status: meta.status, headers });
      } catch (error) {
        if (!ended) clean();
        cancelNative();
        throw error;
      }
    },
  };
  const store: MobileSessionStore = {
    async read(password?: string, authenticateDevice = false) {
      const result = object(
        await request({
          action: "session_read",
          password,
          flag: authenticateDevice,
        }),
      );
      if (result.value === null) return null;
      if (typeof result.value !== "string")
        throw new Error("Invalid saved session");
      return validateSavedSession(JSON.parse(result.value));
    },
    async write(value) {
      await request({
        action: "session_write",
        value: JSON.stringify(validateSavedSession(value)),
      });
    },
    async clear() {
      await request({ action: "session_clear" });
    },
  };
  function mediaLocation(value: unknown) {
    const result = object(value);
    if (
      typeof result.url !== "string" ||
      typeof result.size !== "number" ||
      !Number.isSafeInteger(result.size) ||
      result.size < 0
    )
      throw new Error("Invalid media result");
    const url = new URL(result.url);
    if (
      url.protocol !== "http:" ||
      url.hostname !== "127.0.0.1" ||
      url.username ||
      url.password
    )
      throw new Error("Invalid media URL");
    return { url: result.url, size: result.size };
  }
  const media: MobileMedia = {
    async beginRangedPlayback(mime, size) {
      const result = object(await mediaRequest({ action: "range_begin", mime, size }));
      if (typeof result.handle !== "string") throw new Error("Invalid media handle");
      return { ...mediaLocation(result), handle: result.handle };
    },
    async nextPlaybackRange(handle) {
      const value = await mediaRequest({ action: "range_next", handle });
      if (value == null) return null;
      const { id, offset, length } = object(value);
      if (typeof id !== "number" || typeof offset !== "number" || typeof length !== "number")
        throw new Error("Invalid video range");
      return { id, offset, length };
    },
    async writePlaybackRange(handle, id, bytes) {
      if (bytes.length > 262144) throw new Error("Media chunk too large");
      await mediaRequest({ action: "range_reply", handle, id, data: base64(bytes) });
    },
    async beginPlayback(handle, size) {
      return mediaLocation(await mediaRequest({ action: "begin_playback", handle, size }));
    },
    async begin(uid, revision, mime) {
      const result = object(
        await mediaRequest({ action: "begin", uid, revision, mime }),
      );
      if (typeof result.handle !== "string")
        throw new Error("Invalid media handle");
      return result.handle;
    },
    async write(handle, bytes) {
      if (bytes.length > 262144) throw new Error("Media chunk too large");
      await mediaRequest({ action: "write", handle, data: base64(bytes) });
    },
    async finish(handle) {
      return mediaLocation(await mediaRequest({ action: "finish", handle }));
    },
    async pin(handle, metadata) {
      const { thumbnail, ...info } = metadata;
      return mediaRequest({
        action: "offline_pin",
        handle,
        metadata: info,
        thumbnail: thumbnail ? base64(thumbnail) : null,
      });
    },
    async cancelOfflineWrites() {
      await mediaRequest({ action: "offline_cancel" });
    },
    async offlineThumbnails(uids) {
      const result = await mediaRequest({
        action: "offline_thumbnails",
        uids: uids.slice(0, 8),
      });
      if (!Array.isArray(result)) throw new Error("Invalid offline thumbnails");
      return result.map((value) => {
        const row = object(value);
        if (
          typeof row.uid !== "string" ||
          typeof row.data !== "string" ||
          row.data.length > 349528
        )
          throw new Error("Invalid offline thumbnail");
        return {
          uid: row.uid,
          thumbnail: Uint8Array.from(atob(row.data), (character) =>
            character.charCodeAt(0),
          ),
        };
      });
    },
    async listOffline() {
      const result = await mediaRequest({ action: "offline_list" });
      if (!Array.isArray(result)) throw new Error("Invalid offline list");
      return result as OfflineOriginal[];
    },
    async openOffline(uid) {
      const result = object(
        await mediaRequest({ action: "offline_open", uid }),
      );
      if (
        typeof result.url !== "string" ||
        typeof result.mime !== "string" ||
        typeof result.handle !== "string" ||
        typeof result.size !== "number"
      )
        throw new Error("Invalid offline original");
      const url = new URL(result.url);
      if (url.protocol !== "http:" || url.hostname !== "127.0.0.1")
        throw new Error("Invalid offline original");
      return {
        url: result.url,
        size: result.size,
        mime: result.mime,
        handle: result.handle as string,
        revision:
          typeof result.revision === "string" ? result.revision : undefined,
        name:
          typeof result.name === "string" ? result.name : "Downloaded original",
      };
    },
    async removeOffline(uid) {
      await mediaRequest({ action: "offline_remove", uid });
    },
    async discard(handle) {
      await mediaRequest({ action: "discard", handle });
    },
    async clear() {
      await mediaRequest({ action: "clear" });
    },
  };
  return {
    http,
    store,
    media,
    async pickLocation(latitude: unknown, longitude: unknown) {
      return object(await request({ action: "pick_location", latitude, longitude }));
    },
    async loadVisualIndex(id: string) {
      return object(await request({ action: "vision_load", id })).value;
    },
    async saveVisualIndex(id: string, value: string) {
      await request({ action: "vision_save", id, value });
    },
    async analysePreview(data: string, id: string) {
      return object(await request({ action: "vision_preview", data, id }));
    },
    async digestOriginal(id: string) {
      return object(await request({ action: "original_digest", id }));
    },
    async editImageMetadata(id: string, captureTime: number | null, latitude: number | null, longitude: number | null, clearLocation: boolean) {
      return object(await request({ action: "image_metadata", id, captureTime, latitude, longitude, flag: clearLocation }));
    },
    async cameraBackup(mode: string, id?: string) {
      return object(await request({ action: "camera_backup", mode, id }));
    },
    async wifiConnected() {
      return object(await request({ action: "wifi_connected" })).wifi === true;
    },
    async trimVideo(id: string, start: number, end: number, flag = false, videoEffects?: unknown) {
      return object(await request({ action: "video_trim", id, start, end, flag, videoEffects }));
    },
    async recognizeText(handle: string) {
      return request({ action: "vision_text", id: handle });
    },
    async copyText(value: string) {
      return request({ action: "copy_text", value });
    },
    async inspectImage(handle: string) {
      return object(await request({ action: "image_inspect", id: handle }));
    },
    async decodeImage(handle: string, maxEdge?: number) {
      return object(
        await request({ action: "image_decode", id: handle, maxEdge }),
      );
    },
    async encodeImage(
      handle: string,
      original: string | undefined,
      metadata: {
        captureTime: number | null;
        latitude: number | null;
        longitude: number | null;
      },
      format: "jpeg" | "png",
      strip = false,
    ) {
      return object(
        await request({
          action: "image_encode",
          id: handle,
          value: original,
          mode: format,
          flag: strip,
          ...metadata,
        }),
      );
    },
    async shareOriginal(handle: string, name: string, flag = false) {
      return request({ action: "share_original", id: handle, name, flag });
    },
    async bootstrapAccount(
      accountId: string,
      sessionUid: string,
    ): Promise<string | null> {
      const result = object(
        await request({ action: "bootstrap_read", accountId, sessionUid }),
      );
      if (result.value !== null && typeof result.value !== "string")
        throw new Error("Invalid cached account");
      return result.value as string | null;
    },
    async accountRecords(accountId: string, sessionUid: string) {
      const scope = { accountId, sessionUid };
      await request({ action: "record_bind", ...scope });
      return {
        async read(name: string): Promise<string | null> {
          const result = object(
            await request({ action: "record_read", name, ...scope }),
          );
          if (result.value !== null && typeof result.value !== "string")
            throw new Error("Invalid account data");
          return result.value as string | null;
        },
        async write(name: string, value: string) {
          if (new TextEncoder().encode(value).byteLength > 8 * 1024 * 1024)
            throw new Error("Account data is too large");
          await request({ action: "record_write", name, value, ...scope });
        },
      };
    },
    async accountProfiles(): Promise<MobileAccountProfiles> {
      const result = object(await request({ action: "session_profiles" }));
      if (typeof result.active !== "string" || !Array.isArray(result.profiles))
        throw new Error("Invalid account profiles");
      const profiles = result.profiles.map((entry: unknown) => {
        const { id, label } = object(entry);
        if (typeof id !== "string" || (label !== undefined && typeof label !== "string"))
          throw new Error("Invalid account profile");
        return { id, label };
      });
      return { active: result.active, profiles };
    },
    async selectAccount(id?: string) {
      await request({ action: "session_select", ...(id === undefined ? {} : { id }) });
    },
    async setAccountLabel(label: string) {
      await request({ action: "session_label", value: label });
    },
    async protectionStatus(): Promise<ProtectionStatus> {
      const result = object(await request({ action: "session_status" }));
      if (
        ![
          result.hasSession,
          result.needsSetup,
          result.unlocked,
          result.biometricAvailable,
        ].every((value) => typeof value === "boolean") ||
        ![null, "biometric", "password", "device"].includes(
          result.mode as LockMode | null,
        )
      )
        throw new Error("Invalid protection status");
      return result as ProtectionStatus;
    },
    async configureProtection(mode: LockMode, password?: string) {
      await request({ action: "session_configure", mode, password });
    },
    async hiddenStatus() { return object(await request({ action: "hidden_status" })); },
    async configureHidden(mode: "password" | "biometric", password?: string) { await request({ action: "hidden_configure", mode, password }); },
    async authenticateHidden(password?: string) { await request({ action: "hidden_authenticate", password }); },
    async lockSessionKey() {
      await request({ action: "session_lock" });
    },
    async openingStage(stage: string) {
      await request({ action: "opening_stage", value: stage });
    },
    async openSignIn(
      url: string,
    ): Promise<{ presentation: "sheet" | "external" }> {
      const result = object(await request({ action: "open_sign_in", url }));
      if (result.presentation !== "sheet" && result.presentation !== "external")
        throw new Error("Invalid sign-in presentation");
      return { presentation: result.presentation };
    },
    async closeSignIn() {
      await request({ action: "close_sign_in" });
    },
    async setPrivate(flag: boolean) {
      await request({ action: "set_private", flag });
    },
    async clearCover() {
      await request({ action: "clear_cover" });
    },
    onLifecycle: (
      handler: (event: { active: boolean; locked: boolean }) => void,
    ) =>
      addPluginListener<{ active: boolean; locked: boolean }>(
        "photos-mobile",
        "lifecycle",
        handler,
      ),
    onSignInClosed: (handler: () => void) =>
      addPluginListener<Record<string, never>>(
        "photos-mobile",
        "sign_in_closed",
        handler,
      ),
  };
}
