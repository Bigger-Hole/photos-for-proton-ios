import type { MobileMedia } from "../contracts";
import { checkableInRanges, checkBlocksAgainst, signedBlockList } from "../../../../shared/proton/verifiedDownload";

const budget = 12 * 1024 * 1024;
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
      sizes.some(length => !Number.isSafeInteger(length) || length <= 0 || length > budget) ||
      sizes.reduce((sum, length) => sum + length, 0) !== size) return null;
  // Set up the player while the manifest is fetched. The first read still waits
  // for verification, and both cursors share the same checks.
  const ready = (async () => {
    const signed = await signedBlockList(file, signal);
    signal.throwIfAborted();
    if (signed.size !== sizes.length || sizes.some((_, index) => !signed.has(index + 1)))
      throw new Error("Incomplete video block list");
    checkBlocksAgainst(file, signed, onMismatch);
  })();
  void ready.catch(() => {});
  // The SDK downloads and verifies an entire Proton block even for a tiny
  // seek. Keep recent blocks per playback, never on disk or across accounts.
  const starts: number[] = [];
  let end = 0;
  for (const length of sizes) {
    starts.push(end);
    end += length;
  }
  const cache = new Map<number, Uint8Array>();
  const pending = new Map<number, Promise<Uint8Array>>();
  let retained = 0;
  signal.addEventListener("abort", () => cache.clear(), { once: true });

  // One serial cursor per lane so a seek can bypass unrelated read-ahead.
  // Both streams use the same verified manifest and block checks.
  function lane() {
    let stream: ReturnType<typeof file.getSeekableStream> | undefined;
    let position = 0;
    return async (index: number) => {
      await ready;
      signal.throwIfAborted();
      stream ??= file.getSeekableStream();
      if (position !== starts[index]) await stream.seek(starts[index]);
      const { value } = await stream.read(sizes[index]);
      signal.throwIfAborted();
      if (value.byteLength !== sizes[index]) throw new Error("Incomplete video block");
      position = starts[index] + value.byteLength;
      return value;
    };
  }
  const foreground = lane();
  const background = lane();
  function block(index: number, load: ReturnType<typeof lane>) {
    const hit = cache.get(index);
    if (hit) {
      cache.delete(index);
      cache.set(index, hit);
      return Promise.resolve(hit);
    }
    const active = pending.get(index);
    if (active) return active;
    const request = load(index).then(bytes => {
      signal.throwIfAborted();
      while (retained + bytes.length > budget && cache.size) {
        const oldest = cache.keys().next().value!;
        retained -= cache.get(oldest)!.length;
        cache.delete(oldest);
      }
      cache.set(index, bytes);
      retained += bytes.length;
      return bytes;
    }).finally(() => pending.delete(index));
    pending.set(index, request);
    return request;
  }

  let warming = false;
  return async (offset, length) => {
    signal.throwIfAborted();
    let low = 0, high = starts.length;
    while (low + 1 < high) {
      const mid = Math.floor((low + high) / 2);
      if (starts[mid] <= offset) low = mid;
      else high = mid;
    }
    const result = new Uint8Array(length);
    let copied = 0;
    let index = low;
    while (copied < length) {
      signal.throwIfAborted();
      const bytes = await block(index, foreground);
      signal.throwIfAborted();
      const from = offset + copied - starts[index];
      const part = bytes.subarray(from, from + length - copied);
      result.set(part, copied);
      copied += part.length;
      index++;
    }
    // Avoid starting another download for tiny metadata probes.
    if (!warming && length === chunkSize && index < sizes.length && sizes[index] <= budget / 3 &&
        !cache.has(index) && !pending.has(index)) {
      warming = true;
      void block(index, background).catch(() => {
        // A real request retries on the foreground cursor.
      }).finally(() => { warming = false; });
    }
    return result;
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
      const bytes = await read(offset, length);
      signal.throwIfAborted();
      if (bytes.byteLength !== length) throw new Error("Incomplete video range");
      await writePlaybackRange(location.handle, id, bytes);
    }
  })().finally(async () => {
    signal.removeEventListener("abort", close);
    await close();
  });
  return { ...location, ranged: true as const, completion };
}
