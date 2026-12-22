import { expect, it, vi } from "vitest";
import { loadCollectionCopies } from "./collectionSync";
const device = "12345678-1234-1234-1234-123456789abc";
function fixture(plain: string) {
  const bytes = new TextEncoder().encode(plain);
  return {
    getMyFilesRootFolder: async () => ({ uid: "root" }),
    iterateFolderChildren: async function* (uid: string) {
      if (uid === "root")
        yield {
          uid: "app",
          type: "folder",
          name: { ok: true, value: "Photos for Proton" },
        };
      if (uid === "app")
        yield {
          uid: "hidden",
          type: "folder",
          name: { ok: true, value: "Hidden" },
        };
      if (uid === "hidden") {
        yield {
          uid: "copy",
          type: "file",
          name: { ok: true, value: `hidden-${device}.pfphd` },
        };
        yield {
          uid: "unrelated",
          type: "file",
          name: { ok: true, value: "private-notes.txt" },
        };
      }
    },
    getFileDownloader: vi.fn(async () => ({
      downloadToStream(stream: WritableStream<Uint8Array>) {
        return {
          completion: async () => {
            const writer = stream.getWriter();
            await writer.write(bytes);
            await writer.close();
          },
        };
      },
    })),
  };
}
it("only opens recognised signed collection copies and preserves hidden tombstones", async () => {
  const client = fixture(
    JSON.stringify({
      v: 1,
      d: device,
      n: "Desktop",
      c: 10,
      p: [{ k: "photo", h: false, t: 9 }],
      a: [],
    }),
  );
  const copies = await loadCollectionCopies(
    client,
    {
      open: async (bytes: Uint8Array) => ({ ok: true as const, plain: bytes }),
    },
    [],
    new AbortController().signal,
  );
  expect(copies.hidden[0].photos).toEqual([
    { key: "photo", hidden: false, changedAt: 9 },
  ]);
  expect(client.getFileDownloader).toHaveBeenCalledTimes(1);
});
it("refuses unknown or unverifiable Hidden data before any state can be published", async () => {
  const client = fixture('{"v":2,"p":[],"a":[]}');
  await expect(
    loadCollectionCopies(
      client,
      {
        open: async (bytes: Uint8Array) => ({
          ok: true as const,
          plain: bytes,
        }),
      },
      [],
      new AbortController().signal,
    ),
  ).rejects.toThrow();
  await expect(
    loadCollectionCopies(
      client,
      {
        open: async () => ({ ok: false as const, reason: "damaged" as const }),
      },
      [],
      new AbortController().signal,
    ),
  ).rejects.toThrow();
});
