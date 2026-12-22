import type { MobileRecords } from "./collections";
// 32 encrypted shards retain up to 128 MiB of encoded previews without one huge record.
export const PREVIEW_SHARDS = 32;
export const PREVIEW_SHARD_LIMIT = 4 * 1024 * 1024;
type Entry = { uid: string; revision: string; time: number; data: string };
type Put = {uid: string; revision: string; bytes: Uint8Array};
export function previewShard(uid: string) {
  let bucket = 0;
  for (let i=0;i<uid.length;i++) bucket = (bucket * 31 + uid.charCodeAt(i)) >>> 0;
  return bucket % PREVIEW_SHARDS;
}
export class PreviewCache {
  private buckets = new Map<number, Map<string,Entry>>();
  private legacy: Promise<Entry[]> | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  constructor(private records: MobileRecords, private signal: AbortSignal) {}
  private parse(raw: string | null): Entry[] {
    if (!raw || raw.length > PREVIEW_SHARD_LIMIT) return [];
    try {
      const rows: unknown = JSON.parse(raw);
      if (!Array.isArray(rows)) return [];
      return rows.filter((row): row is Entry => !!row && typeof row.uid === "string" && row.uid.length<=1024 && typeof row.revision === "string" && row.revision.length<=1024 && typeof row.data === "string" && row.data.length<=349528 && Number.isFinite(row.time) && row.time<=Date.now());
    } catch { return []; }
  }
  private async bucket(id: number) {
    if (this.buckets.has(id)) return this.buckets.get(id)!;
    const raw = await this.records.read(`preview-cache-${id}`).catch(()=>null);
    this.signal.throwIfAborted();
    let entries = this.parse(raw);
    if (raw === null) {
      if (!this.legacy) this.legacy = this.records.read("preview-cache").then(raw=>this.parse(raw)).catch(()=>[]);
      entries = (await this.legacy).filter(row=>previewShard(row.uid)===id);
    }
    this.signal.throwIfAborted();
    const rows = new Map(entries.map(row=>[row.uid,row])); this.buckets.set(id,rows); return rows;
  }
  private run<T>(work: () => Promise<T>): Promise<T> {
    const result = this.queue.catch(()=>{}).then(async()=>{this.signal.throwIfAborted();return work();});
    this.queue = result; return result;
  }
  private async save(id: number, rows: Map<string,Entry>) {
    let encoded = JSON.stringify([...rows.values()]);
    while (encoded.length > PREVIEW_SHARD_LIMIT && rows.size) {
      rows.delete(rows.keys().next().value!); encoded = JSON.stringify([...rows.values()]);
    }
    this.signal.throwIfAborted(); await this.records.write(`preview-cache-${id}`,encoded); this.signal.throwIfAborted();
  }
  // Omitted revision is only for immediate cached display; the caller then verifies online.
  get(uid: string, revision?: string) { return this.run(async()=>{
    const rows = await this.bucket(previewShard(uid)), row = rows.get(uid);
    if (!row || (revision !== undefined && row.revision !== revision)) return null;
    const bytes = Uint8Array.from(atob(row.data),c=>c.charCodeAt(0));
    rows.delete(uid); rows.set(uid,row); return bytes;
  }); }
  put(uid: string, revision: string, bytes: Uint8Array) { return this.putMany([{uid,revision,bytes}]); }
  putMany(items: Put[]) { return this.run(async()=>{
    const dirty = new Set<number>();
    for (const {uid,revision,bytes} of items) {
      if (bytes.length>262144 || !uid || uid.length>1024 || revision.length>1024) continue;
      const id = previewShard(uid), rows = await this.bucket(id);
      let binary=""; for (const byte of bytes) binary+=String.fromCharCode(byte);
      rows.delete(uid); rows.set(uid,{uid,revision,time:Date.now(),data:btoa(binary)}); dirty.add(id);
    }
    for (const id of dirty) await this.save(id,this.buckets.get(id)!);
  }); }
  remove(uids: string[]) { return this.run(async()=>{
    const dirty = new Set<number>();
    for (const uid of uids) { const id=previewShard(uid),rows=await this.bucket(id); if(rows.delete(uid))dirty.add(id); }
    for(const id of dirty)await this.save(id,this.buckets.get(id)!);
  }); }
  clear() { return this.run(async()=>{
    for(let id=0;id<PREVIEW_SHARDS;id++){const rows=new Map<string,Entry>();this.buckets.set(id,rows);await this.save(id,rows);}
    await this.records.write("preview-cache","[]"); this.legacy=Promise.resolve([]);
  }); }
}
