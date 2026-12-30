import { expect, it, vi } from "vitest";
import type { MobileMedia } from "../contracts";
import { startRangePlayback, verifiedRangeReader } from "./rangePlayback";

const chunk = 256 * 1024;

function fixture(sizes: number[], beforeRead = async (_index: number) => {}) {
  const abort = new AbortController();
  const fetched: number[] = [];
  const starts = sizes.map((_, i) => sizes.slice(0, i).reduce((a, b) => a + b, 0));
  const size = sizes.reduce((a, b) => a + b, 0);
  const downloader = {
    revision: { uid: "video", claimedBlockSizes: sizes },
    nodeKey: { key: {} },
    cryptoService: { verifyManifest: vi.fn() },
    apiService: {
      getRevisionBlockToken: vi.fn(),
      async *iterateRevisionBlocks() {
        for (let index = 1; index <= sizes.length; index++)
          yield { type: "block", index, base64sha256Hash: "AA==" };
      },
    },
    downloadBlockData: vi.fn(),
    getSeekableStream() {
      let position = 0;
      return {
        async seek(offset: number) { position = offset; },
        async read(length: number) {
          const index = starts.indexOf(position);
          expect(length).toBe(sizes[index]);
          fetched.push(index);
          await beforeRead(index);
          position += length;
          return { value: new Uint8Array(length).fill(index) };
        },
      };
    },
  };
  const read = verifiedRangeReader(downloader, "video", size, abort.signal, vi.fn())!;
  return { read, fetched, abort, size };
}

it("seeks to EOF while read-ahead is stalled during a player write", async () => {
  let resume!: () => void;
  const paused = new Promise<void>(resolve => { resume = resolve; });
  const { read, size, fetched, abort } = fixture([chunk, chunk, chunk, 3], async i => {
    if (i === 1) await paused;
  });
  const requests = [{ id: 1, offset: 0, length: chunk }, { id: 2, offset: size - 3, length: 3 }];
  const written: number[] = [];
  const sink = {
    beginRangedPlayback: async () => ({ handle: "fixture" }),
    nextPlaybackRange: async () => requests.shift(),
    writePlaybackRange: async (_: string, id: number, bytes: Uint8Array) => {
      written.push(bytes[0]);
      if (id === 1) await vi.waitFor(() => expect(fetched).toEqual([0, 1]));
      else abort.abort();
    },
    discard: async () => {},
  } as unknown as MobileMedia;
  const { completion } = await startRangePlayback(sink, "video/mp4", size, read, abort.signal);
  try {
    await completion;
    expect(written).toEqual([0, 3]);
    expect(fetched).toEqual([0, 1, 3]);
  } finally {
    resume();
  }
});

it("reuses verified blocks across unaligned backward and cross-block seeks", async () => {
  const { read, fetched, abort } = fixture([7, 5, 3]);
  expect([...await read(6, 8)]).toEqual([0, 1, 1, 1, 1, 1, 2, 2]);
  expect([...await read(4, 4)]).toEqual([0, 0, 0, 1]);
  expect([...await read(13, 2)]).toEqual([2, 2]);
  expect(fetched).toEqual([0, 1, 2]);
  abort.abort();
  await expect(read(4, 4)).rejects.toMatchObject({ name: "AbortError" });
});

it("evicts the least recently used block when the memory budget fills", async () => {
  const n = 4 * 1024 * 1024;
  const { read, fetched } = fixture([n, n, n, n]);
  for (const i of [0, 1, 2, 0, 3, 0, 1]) await read(i * n, 1);
  expect(fetched).toEqual([0, 1, 2, 3, 1]);
});

it("shares an in-flight download when scrubbing into the next block", async () => {
  const { read, fetched } = fixture([chunk, chunk]);
  await read(0, chunk);
  expect([...await read(chunk + 10, 2)]).toEqual([1, 1]);
  expect(fetched).toEqual([0, 1]);
});
