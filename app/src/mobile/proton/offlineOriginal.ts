import type { MobileMedia, OfflineOriginal } from "../contracts";

// The type of the object returned by openOffline
// (the SDK returns an object with url, size, mime, name, handle)
type SavedMedia = Awaited<ReturnType<NonNullable<MobileMedia["openOffline"]>>>;

export async function trySavedOriginal(options: {
  uid: string;
  offline: boolean;
  signal: AbortSignal;
  list: () => Promise<OfflineOriginal[]>;
  open: (uid: string) => Promise<SavedMedia>;
  discard: (handle: string) => Promise<void>;
  currentRevision: (uid: string) => Promise<string | undefined>;
}): Promise<SavedMedia | null> {
  const { uid, offline, signal, list, open, discard, currentRevision } = options;

  // 1. Abort check and list
  signal.throwIfAborted();
  let originals: OfflineOriginal[];
  try {
    originals = await list();
  } catch (error) {
    signal.throwIfAborted();
    const msg = typeof error === "string" ? error : error instanceof Error ? error.message : undefined;
    if (!offline && msg === "Could not read offline files") {
      return null;
    }
    throw error;
  }
  signal.throwIfAborted();

  // 2. Find matching UID
  const original = originals.find((o) => o.uid === uid);
  if (!original) {
    if (offline) {
      throw new Error("Original is not available offline");
    }
    return null;
  }

  // 3. If online, check revision
  if (!offline) {
    const rev = await currentRevision(uid);
    signal.throwIfAborted();
    if (rev !== original.revision) {
      return null;
    }
  }

  // 4. Open the original
  let opened: SavedMedia;
  try {
    opened = await open(uid);
  } catch (error) {
    signal.throwIfAborted();
    const msg = typeof error === "string" ? error : error instanceof Error ? error.message : undefined;
    if (!offline && (msg === "Original is not available offline" || msg === "Could not open offline original")) {
      return null;
    }
    throw error;
  }

  // 5. Handle cancellation after open
  if (signal.aborted) {
    try {
      await discard(opened.handle);
    } catch {
      /* ignore */
    }
    signal.throwIfAborted();
  }

  // 6. Return with preserved name
  return { ...opened, name: original.name };
}
