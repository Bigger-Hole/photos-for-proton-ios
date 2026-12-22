export type MobileAccountProfiles = {
  active: string;
  profiles: { id: string; label?: string }[];
};

/** Secret DTO for native protected storage; never return this through UI status. */
export type SavedMobileSession = {
  version: 1;
  uid: string;
  accessToken: string;
  refreshToken: string;
  keyPassword: string;
  accountId?: string;
};

export type TimelineItem = { uid: string; captureTime: number; tags: number[] };
export interface MobileHttp {
  fetch(url: string, init: RequestInit): Promise<Response>;
}
export interface MobileSessionStore {
  read(
    password?: string,
    authenticateDevice?: boolean,
  ): Promise<SavedMobileSession | null>;
  write(value: SavedMobileSession): Promise<void>;
  clear(): Promise<void>;
}
export type LockMode = "biometric" | "password" | "device";
export type ProtectionStatus = {
  hasSession: boolean;
  needsSetup: boolean;
  mode: LockMode | null;
  unlocked: boolean;
  biometricAvailable: boolean;
};
export interface MobileMedia {
  begin(uid: string, revision: string, mime: string): Promise<string>;
  write(handle: string, chunk: Uint8Array): Promise<void>;
  beginPlayback?(handle: string, size: number): Promise<{ url: string; size: number }>;
  beginRangedPlayback?(mime: string, size: number): Promise<{ handle: string; url: string; size: number }>;
  nextPlaybackRange?(handle: string): Promise<{ id: number; offset: number; length: number } | null>;
  writePlaybackRange?(handle: string, id: number, bytes: Uint8Array): Promise<void>;
  finish(handle: string): Promise<{ url: string; size: number }>;
  discard(handle: string): Promise<void>;
  clear(): Promise<void>;
  pin?(
    handle: string,
    metadata: {
      name: string;
      captureTime: number;
      tags: number[];
      thumbnail?: Uint8Array;
    },
  ): Promise<unknown>;
  cancelOfflineWrites?(): Promise<void>;
  offlineThumbnails?(
    uids: string[],
  ): Promise<{ uid: string; thumbnail: Uint8Array }[]>;
  listOffline?(): Promise<OfflineOriginal[]>;
  openOffline?(uid: string): Promise<{
    url: string;
    size: number;
    mime: string;
    name: string;
    handle: string;
  }>;
  removeOffline?(uid: string): Promise<void>;
}
export type OfflineOriginal = TimelineItem & {
  name: string;
  revision: string;
  mime: string;
  size: number;
};
export type MobileCall = (
  method: string,
  params: Record<string, unknown>,
  signal?: AbortSignal,
) => Promise<unknown>;
