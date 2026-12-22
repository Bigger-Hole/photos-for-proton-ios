import { invoke } from "@tauri-apps/api/core";
import type { MobileCall } from "../mobile/contracts";
export type RpcEnvelope = { ok: boolean; result?: unknown; error?: string };
type Invoke = (command: string, args?: Record<string, unknown>) => Promise<unknown>;
export interface ServiceTransport {
  retryConnectionErrors: boolean;
  call(method: string, params: Record<string, unknown>, callId: number | null, signal?: AbortSignal): Promise<RpcEnvelope>;
  cancel(callId: number): Promise<void>;
}
export function createDesktopTransport(send: Invoke = invoke): ServiceTransport {
  return { retryConnectionErrors: true, call: async (method, params, callId) => await send("rpc", { method, params, callId }) as RpcEnvelope,
    cancel: async (callId) => { await send("cancel_rpc", { callId }); } };
}
export function createMobileTransport(call: MobileCall): ServiceTransport {
  return { retryConnectionErrors: false, call: async (method, params, _id, signal) => {
    try { return { ok: true, result: await call(method, params, signal) }; }
    catch { return { ok: false, error: "Mobile request failed" }; }
  }, cancel: async () => {} };
}
let transport = createDesktopTransport();
export const getServiceTransport = () => transport;
export function useMobileService(call: MobileCall) { transport = createMobileTransport(call); }
