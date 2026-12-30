import { describe, expect, it } from "vitest";
import type { MobileMedia } from "../contracts";
import { fetchGridPreviews, downloadPhoto, readTimeline, type MobilePhotosClient } from "./photos";

function fixture(
  overrides: Partial<MobilePhotosClient> = {},
): MobilePhotosClient {
  return {
    getMyPhotosRootFolder: async () => ({}),
    async *iterateTimeline() {
      yield {
        nodeUid: "photo",
        captureTime: new Date("2026-12-01T12:00:00Z"),
        tags: [0],
      };
    },
    async *iterateThumbnails() {
      yield {
        nodeUid: "photo",
        ok: true,
        thumbnail: new Uint8Array([255, 216, 255]),
      };
    },
    getNode: async () => ({
      uid: "photo",
      name: { ok: true, value: "fixture.jpg" },
      mediaType: "image/jpeg",
      activeRevision: { uid: "revision" },
    }),
    getFileDownloader: async () => ({
      getClaimedSizeInBytes: () => 700000,
      downloadToStream(stream) {
        const done = (async () => {
          const writer = stream.getWriter();
          await writer.write(new Uint8Array(700_000).fill(7));
          await writer.close();
        })();
        return {
          pause() {},
          resume() {},
          completion: () => done,
          isDownloadCompleteWithSignatureIssues: () => false,
        };
      },
    }),
    ...overrides,
  };
}
function sink() {
  const chunks: Uint8Array[] = [];
  let committed = false;
  let discarded = false;
  const media: MobileMedia = {
    begin: async () => "handle",
    write: async (_id, chunk) => {
      chunks.push(chunk.slice());
    },
    finish: async () => {
      committed = true;
      return {
        url: "pfpmedia://private/token",
        size: chunks.reduce((n, c) => n + c.length, 0),
      };
    },
    discard: async () => {
      discarded = true;
    },
    clear: async () => {},
  };
  return {
    media,
    chunks,
    committed: () => committed,
    discarded: () => discarded,
  };
}
describe("mobile library SDK boundary", () => {
  it("streams SDK timeline dates as millisecond values and preserves tags", async () => {
    const result = [];
    for await (const item of readTimeline(
      fixture(),
      new AbortController().signal,
    ))
      result.push(item);
    expect(result).toEqual([
      { uid: "photo", captureTime: 1796126400000, tags: [0] },
    ]);
  });
  it("surfaces a missing photo root instead of displaying an empty library", async () => {
    const client = fixture({
      getMyPhotosRootFolder: async () => {
        throw new Error("no volume");
      },
    });
    await expect(
      (async () => {
        for await (const _item of readTimeline(
          client,
          new AbortController().signal,
        )) {
          /* consume */
        }
      })(),
    ).rejects.toThrow("no volume");
  });
  it("writes at most 256 KiB per native call and commits only after verified completion", async () => {
    const output = sink();
    const result = await downloadPhoto(
      fixture(),
      "photo",
      output.media,
      new AbortController().signal,
    );
    expect(output.chunks.map((c) => c.length)).toEqual([
      262144, 262144, 175712,
    ]);
    expect(output.chunks.every((chunk) => chunk.every((b) => b === 7))).toBe(
      true,
    );
    expect(output.committed()).toBe(true);
    expect(result).toEqual({
      handle: "handle",
      revision: "revision",
      url: "pfpmedia://private/token",
      size: 700000,
      mime: "image/jpeg",
      name: "fixture.jpg",
    });
  });
  it("discards partial media on cancellation without committing it", async () => {
    const abort = new AbortController();
    const output = sink();
    const write = output.media.write;
    output.media.write = async (...args) => {
      await write(...args);
      abort.abort();
    };
    await expect(
      downloadPhoto(fixture(), "photo", output.media, abort.signal),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(output.chunks.length).toBe(1);
    expect(output.discarded()).toBe(true);
    expect(output.committed()).toBe(false);
  });
  it("discards a download whose final signature check fails", async () => {
    const output = sink();
    const client = fixture({
      getFileDownloader: async () => ({
        downloadToStream: () => ({
          pause() {},
          resume() {},
          completion: async () => {
            throw new Error("invalid signature");
          },
          isDownloadCompleteWithSignatureIssues: () => true,
        }),
      }),
    });
    await expect(
      downloadPhoto(
        client,
        "photo",
        output.media,
        new AbortController().signal,
      ),
    ).rejects.toThrow("invalid signature");
    expect(output.discarded()).toBe(true);
    expect(output.committed()).toBe(false);
  });
});
it("excludes hidden photos before publishing timeline items", async () => {
  const result = [];
  for await (const item of readTimeline(
    fixture(),
    new AbortController().signal,
    () => true,
  ))
    result.push(item);
  expect(result).toEqual([]);
});

it("reports actual accepted byte counts and only marks a verified commit complete",async()=>{
 const events:{downloaded:number;total:number|null;verified:boolean}[]=[],output=sink();
 await downloadPhoto(fixture(),"photo",output.media,new AbortController().signal,value=>events.push(value));
 expect(events.map(value=>value.downloaded)).toEqual([0,262144,524288,700000,700000]);
 expect(events.slice(0,-1).every(value=>!value.verified)).toBe(true);
 expect(events.at(-1)).toEqual({downloaded:700000,total:700000,verified:true});
 const failing=fixture(),make=failing.getFileDownloader;
 failing.getFileDownloader=async(...args)=>{const base=await make(...args);return {...base,downloadToStream(stream){const job=base.downloadToStream(stream);return {...job,completion:async()=>{await job.completion();throw Error("Verification failed");}};}};};
 const failed:{verified:boolean}[]=[],partial=sink();
 await expect(downloadPhoto(failing,"photo",partial.media,new AbortController().signal,value=>failed.push(value))).rejects.toThrow("Verification");
 expect(failed.some(value=>value.verified)).toBe(false);expect(partial.committed()).toBe(false);
});

describe("album grid previews", () => {
  it("retries only missing or empty thumbnails with the larger preview", async () => {
    const requests: [string[], number][] = [];
    const client = fixture({
      async *iterateThumbnails(uids, type) {
        requests.push([uids, type]);
        if (type === 1) {
          yield {nodeUid: "photo", ok: true, thumbnail: new Uint8Array([1])};
          yield {nodeUid: "movie", ok: false, error: "no small preview"};
          yield {nodeUid: "empty", ok: true, thumbnail: new Uint8Array()};
        } else {
          for (const nodeUid of uids) yield {nodeUid, ok: true, thumbnail: new Uint8Array([2])};
        }
      },
    });
    const ids = ["photo", "movie", "empty"];
    const previews = await fetchGridPreviews(client, ids, new AbortController().signal);
    expect(requests).toEqual([[ids, 1], [["movie", "empty"], 2]]);
    expect([...previews.values()].map(bytes => bytes[0])).toEqual([1, 2, 2]);
  });

  it("stops before requesting a larger preview after scrolling away", async () => {
    const controller = new AbortController();
    const types: number[] = [];
    const client = fixture({
      async *iterateThumbnails(_, type) {
        types.push(type);
        controller.abort();
        yield {nodeUid: "movie", ok: false, error: "cancelled"};
      },
    });
    await expect(fetchGridPreviews(client, ["movie"], controller.signal)).rejects.toThrow();
    expect(types).toEqual([1]);
  });
});
