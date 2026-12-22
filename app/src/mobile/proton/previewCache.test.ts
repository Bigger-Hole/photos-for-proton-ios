import { afterEach, describe, it, expect, vi } from "vitest";
import { previewShard, PREVIEW_SHARD_LIMIT, PREVIEW_SHARDS, PreviewCache } from "./previewCache";

// Simple in‑memory MobileRecords implementation
class InMemoryRecords {
  private store = new Map<string, string>();
  async read(key: string) { return this.store.get(key) ?? null; }
  async write(key: string, value: string) { this.store.set(key, value); }
}

afterEach(() => vi.useRealTimers());
describe("PreviewCache", () => {
  it("reload hits only matching revision", async () => {
    const rec = new InMemoryRecords();
    const data = new Uint8Array([1,2,3]);
    const cache = new PreviewCache(rec, new AbortController().signal);
    await cache.put("uid1", "rev1", data);
    const cache2 = new PreviewCache(rec, new AbortController().signal);
    expect(await cache2.get("uid1", "other-revision")).toBeNull();
    const got = await cache2.get("uid1", "rev1");
    expect(got).toEqual(data);
  });

  it("aborted signal rejects", async () => {
    const rec = new InMemoryRecords();
    const controller = new AbortController();
    const cache = new PreviewCache(rec, controller.signal);
    controller.abort();
    await expect(cache.get("x", "y")).rejects.toThrow();
  });

  it("retains unchanged revisions beyond a day across reopening", async () => {
    const rec = new InMemoryRecords();
    const data = new Uint8Array([4,5,6]);
    const cache = new PreviewCache(rec, new AbortController().signal);
    await cache.put("uid2", "rev2", data);
    vi.useFakeTimers();
    vi.advanceTimersByTime(40 * 24 * 60 * 60 * 1000); // No time-only expiry for a still-matching revision
    const cache2 = new PreviewCache(rec, new AbortController().signal);
    const got = await cache2.get("uid2", "rev2");
    expect(got).toEqual(data);
    vi.useRealTimers();
  });
});
it("bounds persistent previews, evicts older entries, clears mutations and isolates account stores", async () => {
  const account = new InMemoryRecords(), signal = new AbortController().signal;
  const cache = new PreviewCache(account, signal), bytes = new Uint8Array(210000);
  const uids: string[]=[];
  for(let i=0;uids.length<18;i++)if(previewShard(String(i))===0)uids.push(String(i));
  for (const uid of uids) await cache.put(uid, "v1", bytes);
  expect((await account.read("preview-cache-0"))!.length).toBeLessThanOrEqual(PREVIEW_SHARD_LIMIT);
  let total=0;for(let i=0;i<PREVIEW_SHARDS;i++)total+=(await account.read(`preview-cache-${i}`))?.length??0;
  expect(total).toBeLessThanOrEqual(128*1024*1024);
  expect(await cache.get(uids[0],"v1")).toBeNull();
  expect(await cache.get(uids[17],"v1")).toEqual(bytes);
  expect(await new PreviewCache(new InMemoryRecords(),signal).get(uids[17],"v1")).toBeNull();
  await cache.remove([uids[17]]);
  expect(await new PreviewCache(account,signal).get(uids[17],"v1")).toBeNull();
  await cache.clear();
  expect(await new PreviewCache(account,signal).get(uids[16],"v1")).toBeNull();
});

it("reads older encrypted cache entries without downloading and keeps revision checks",async()=>{
 const records=new InMemoryRecords();
 await records.write("preview-cache",JSON.stringify([{uid:"legacy",revision:"v1",time:Date.now()-86400000*40,data:btoa("cached")} ]));
 const cache=new PreviewCache(records,new AbortController().signal);
 expect(await cache.get("legacy")).toEqual(new TextEncoder().encode("cached"));
 expect(await cache.get("legacy","v2")).toBeNull();
 await cache.remove(["legacy"]);
 expect(await new PreviewCache(records,new AbortController().signal).get("legacy")).toBeNull();
});
