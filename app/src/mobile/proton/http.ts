import type {
  ProtonDriveHTTPClient,
  ProtonDriveHTTPClientJsonRequest,
  ProtonDriveHTTPClientBlobRequest,
} from "@protontech/drive-sdk";
import type { MobileSessionController } from "../auth/session";
import type { MobileHttp, SavedMobileSession } from "../contracts";

export const API_ORIGIN = "https://drive-api.proton.me";
// Same independent-client version as the existing desktop and Android clients.
const APP_VERSION = "external-drive-akoos_proton_photos@2.3.10-stable";
const USER_AGENT = "AkoosProtonPhotos/2.3.10 (iOS; Mobile)";
export const isApiUrl = (url: string) => new URL(url).origin === API_ORIGIN;

function headersFor(
  url: string,
  input?: HeadersInit,
  session?: SavedMobileSession,
): Headers {
  const parsed = new URL(url);
  if (parsed.protocol !== "https:" || parsed.username || parsed.password)
    throw new Error("Unsafe Proton request URL");
  const headers = new Headers(input);
  headers.delete("Authorization");
  headers.delete("x-pm-uid");
  headers.set("x-pm-appversion", APP_VERSION);
  headers.set("User-Agent", USER_AGENT);
  if (parsed.origin === API_ORIGIN && session) {
    headers.set("Authorization", `Bearer ${session.accessToken}`);
    headers.set("x-pm-uid", session.uid);
  }
  return headers;
}

/** A timer covers the body, not just response headers. Works before AbortSignal.any. */
async function fetchBounded(
  http: MobileHttp,
  url: string,
  init: RequestInit,
  timeoutMs: number,
  lifetime?: AbortSignal,
): Promise<Response> {
  const signals = [init.signal, lifetime].filter((s): s is AbortSignal => !!s);
  for (const signal of signals)
    if (signal.aborted)
      throw signal.reason ?? new DOMException("Cancelled", "AbortError");
  const controller = new AbortController();
  const abort = () =>
    controller.abort(
      signals.find((s) => s.aborted)?.reason ??
        new DOMException("Cancelled", "AbortError"),
    );
  for (const signal of signals)
    signal.addEventListener("abort", abort, { once: true });
  const timer =
    Number.isFinite(timeoutMs) && timeoutMs > 0
      ? setTimeout(
          () =>
            controller.abort(
              new DOMException("Proton request timed out", "TimeoutError"),
            ),
          timeoutMs,
        )
      : undefined;
  const clean = () => {
    clearTimeout(timer);
    for (const signal of signals) signal.removeEventListener("abort", abort);
  };
  try {
    const response = await http.fetch(url, {
      ...init,
      redirect: "error",
      signal: controller.signal,
    });
    if (controller.signal.aborted) {
      await response.body?.cancel();
      throw controller.signal.reason;
    }
    if (!response.body) {
      clean();
      return response;
    }
    const reader = response.body.getReader();
    const body = new ReadableStream<Uint8Array>({
      async pull(out) {
        try {
          const chunk = await reader.read();
          if (chunk.done) {
            clean();
            out.close();
          } else out.enqueue(chunk.value);
        } catch (error) {
          clean();
          out.error(error);
        }
      },
      async cancel(reason) {
        clean();
        controller.abort(reason);
        await reader.cancel(reason);
      },
    });
    return new Response(body, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    });
  } catch (error) {
    clean();
    throw controller.signal.aborted ? controller.signal.reason : error;
  }
}

type ServerClock = (date: Date, started: Date) => void;
function noteClock(response: Response, started: Date, note: ServerClock) {
  for (const name of ["x-pm-date", "date"]) {
    const value = response.headers.get(name);
    const date = value ? new Date(value) : null;
    if (date && Number.isFinite(date.getTime())) {
      note(date, started);
      break;
    }
  }
}

export function createSdkHttpClient(
  http: MobileHttp,
  session: MobileSessionController,
  note: ServerClock = () => {},
): ProtonDriveHTTPClient {
  async function send(
    request:
      | ProtonDriveHTTPClientJsonRequest
      | ProtonDriveHTTPClientBlobRequest,
  ): Promise<Response> {
    const firstParty = isApiUrl(request.url);
    for (let attempt = 0; ; attempt++) {
      const live = session.snapshot();
      const headers = headersFor(request.url, request.headers, live);
      const json = "json" in request ? request.json : undefined;
      if (json !== undefined) headers.set("Content-Type", "application/json");
      const started = new Date();
      const response = await fetchBounded(
        http,
        request.url,
        {
          method: request.method,
          headers,
          body: json === undefined ? request.body : JSON.stringify(json),
          signal: request.signal,
        },
        request.timeoutMs,
        session.signal,
      );
      // A lock while a request was in flight must not deliver content into the next session.
      if (session.snapshot().uid !== live.uid) {
        await response.body?.cancel();
        throw new Error("Session closed");
      }
      if (firstParty) noteClock(response, started, note);
      if (response.status !== 401 || !firstParty || attempt > 0)
        return response;
      await response.body?.cancel();
      if (session.snapshot().accessToken === live.accessToken)
        await session.refresh();
    }
  }
  return { fetchJson: send, fetchBlob: send };
}

export class MobileApiError extends Error {
  constructor(
    readonly status: number,
    readonly code?: number,
  ) {
    super(`Proton request failed (${status})`);
  }
}

export async function protonJson(
  http: MobileHttp,
  path: string,
  options: {
    method?: string;
    body?: object;
    session?: SavedMobileSession;
    uid?: string;
    signal?: AbortSignal;
    timeoutMs?: number;
  } = {},
): Promise<Record<string, unknown>> {
  if (!/^\/(?!\/)/.test(path)) throw new Error("Invalid API path");
  const url = API_ORIGIN + path;
  const headers = headersFor(url, undefined, options.session);
  headers.set("Accept", "application/vnd.protonmail.v1+json");
  if (options.uid) headers.set("x-pm-uid", options.uid);
  if (options.body) headers.set("Content-Type", "application/json");
  const response = await fetchBounded(
    http,
    url,
    {
      method: options.method ?? "GET",
      headers,
      body: options.body ? JSON.stringify(options.body) : undefined,
      signal: options.signal,
    },
    options.timeoutMs ?? 30_000,
  );
  const json: unknown = await response.json();
  if (!json || typeof json !== "object" || Array.isArray(json))
    throw new Error("Malformed Proton response");
  const data = json as Record<string, unknown>;
  if (
    !response.ok ||
    (data.Code !== undefined && data.Code !== 1000 && data.Code !== 1001)
  )
    throw new MobileApiError(
      response.status,
      typeof data.Code === "number" ? data.Code : undefined,
    );
  return data;
}

export async function refreshMobileSession(
  http: MobileHttp,
  record: SavedMobileSession,
): Promise<SavedMobileSession> {
  const data = await protonJson(http, "/auth/v4/refresh", {
    method: "POST",
    uid: record.uid,
    timeoutMs: 60_000,
    body: {
      UID: record.uid,
      RefreshToken: record.refreshToken,
      ResponseType: "token",
      GrantType: "refresh_token",
      RedirectURI: "https://protonmail.ch",
      State: "resume",
    },
  });
  return {
    ...record,
    uid: typeof data.UID === "string" ? data.UID : record.uid,
    accessToken: data.AccessToken as string,
    refreshToken: data.RefreshToken as string,
  };
}
