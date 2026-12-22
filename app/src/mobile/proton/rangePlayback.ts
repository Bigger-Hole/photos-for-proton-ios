import type { MobileMedia } from "../contracts";
import { checkableInRanges, checkBlocksAgainst, signedBlockList } from "../../../../shared/proton/verifiedDownload";

const chunkSize = 256 * 1024;
type ReadRange = (offset: number, length: number) => Promise<Uint8Array>;

export function verifiedRangeReader(
  downloader: unknown,
  revision: string,
  size: number,
  signal: AbortSignal,
  onMismatch: () => void,
): ReadRange | null {
  if (!checkableInRanges(downloader)) return null;
  const file = downloader as {
    revision: { uid: string; claimedBlockSizes: number[] };
    getSeekableStream(): {
      seek(offset: number): Promise<void>;
      read(length: number): Promise<{ value: Uint8Array }>;
    };
  };
  const sizes = file.revision.claimedBlockSizes;
  if (file.revision.uid !== revision ||
      sizes.some(length => !Number.isSafeInteger(length) || length <= 0) ||
      sizes.reduce((sum, length) => sum + length, 0) !== size) return null;
  // Set up the player while the manifest is fetched. The first read still waits
  // for verification, and all reads use the same checked stream.
  const ready = (async () => {
    const signed = await signedBlockList(file, signal);
    signal.throwIfAborted();
    if (signed.size !== sizes.length || sizes.some((_, index) => !signed.has(index + 1)))
      throw new Error("Incomplete video block list");
    checkBlocksAgainst(file, signed, onMismatch);
    return file.getSeekableStream();
  })();
  void ready.catch(() => {});
  let position = 0;
  return async (offset, length) => {
    signal.throwIfAborted();
    const stream = await ready;
    signal.throwIfAborted();
    if (position !== offset) await stream.seek(offset);
    const { value } = await stream.read(length);
    signal.throwIfAborted();
    if (value.byteLength !== length) throw new Error("Incomplete video range");
    position = offset + length;
    return value;
  };
}

export async function startRangePlayback(
  sink: MobileMedia,
  mime: string,
  size: number,
  read: ReadRange,
  signal: AbortSignal,
) {
  const { beginRangedPlayback, nextPlaybackRange, writePlaybackRange } = sink;
  if (!beginRangedPlayback || !nextPlaybackRange || !writePlaybackRange)
    throw new Error("Ranged playback is unavailable");
  signal.throwIfAborted();
  const location = await beginRangedPlayback(mime, size);
  const close = () => sink.discard(location.handle).catch(() => {});
  if (signal.aborted) {
    await close();
    signal.throwIfAborted();
  }
  signal.addEventListener("abort", close, { once: true });
  // The SDK stream has one cursor. Serialize reads, but overlap the next
  // verified block with bridge writes and playback. Keep at most 4 MiB ahead.
  const ahead = new Map<number, {length: number; bytes: Promise<Uint8Array>}>();
  let cursor = Promise.resolve();
  let generation = 0;
  function enqueue(offset: number, length: number) {
    const current = generation;
    const bytes = cursor.then(async () => {
      signal.throwIfAborted();
      if (generation !== current) throw new Error("Superseded video range");
      const data = await read(offset, length);
      if (data.byteLength !== length) throw new Error("Incomplete video range");
      return data;
    });
    // Always observe speculative rejections. A requested range still throws
    // the original error, and stale queued reads do no I/O after a seek.
    cursor = bytes.then(() => {}, () => {});
    ahead.set(offset, {length, bytes});
    return bytes;
  }
  const completion = (async () => {
    while (!signal.aborted) {
      const request = await nextPlaybackRange(location.handle);
      signal.throwIfAborted();
      if (!request) continue;
      const { id, offset, length } = request;
      if (!Number.isSafeInteger(id) || id <= 0 ||
          !Number.isSafeInteger(offset) || offset < 0 ||
          !Number.isSafeInteger(length) || length <= 0 || length > chunkSize ||
          offset > size - length) throw new Error("Invalid video range");
      const cached = ahead.get(offset);
      let bytes: Uint8Array;
      if (cached?.length === length && ahead.keys().next().value === offset) {
        bytes = await cached.bytes;
      } else {
        generation++;
        ahead.clear();
        bytes = await enqueue(offset, length);
      }
      ahead.delete(offset);
      for (let next = offset + length + ahead.size * chunkSize; next < size; next += chunkSize) {
        if (ahead.size >= 16) break;
        enqueue(next, Math.min(chunkSize, size - next));
      }
      signal.throwIfAborted();
      if (bytes.byteLength !== length) throw new Error("Incomplete video range");
      await writePlaybackRange(location.handle, id, bytes);
    }
  })().finally(async () => {
    generation++;
    ahead.clear();
    signal.removeEventListener("abort", close);
    await close();
  });
  return { ...location, ranged: true as const, completion };
}
