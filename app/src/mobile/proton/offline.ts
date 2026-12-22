import type { MobileRecords } from "./collections";
import type { OfflineOriginal } from "../contracts";
import { linkedSignals } from "../signals";
export type OfflineAlbum = { uid: string; name: string; uids: string[] };
type Queue = {
  v: 1;
  pending: string[];
  paused: boolean;
  albums: Record<string, OfflineAlbum>;
  names?: Record<string,string>;
};
export function createOfflineManager(deps: {
  records: () => Promise<MobileRecords>;
  lifetime: () => AbortSignal;
  download: (uid: string, signal: AbortSignal) => Promise<void>;
  list: () => Promise<OfflineOriginal[]>;
  remove: (uid: string) => Promise<void>;
  cancelWrites: () => Promise<void>;
}) {
  let queue: Queue | null = null,
    loading: Promise<Queue> | null = null,
    writes: Promise<unknown> = Promise.resolve(),
    generation = 0;
  let job: {
    running: boolean;
    done: number;
    total: number;
    failed: number;
    abort: AbortController;
    promise: Promise<void>;
  } | null = null;
  const validate = (uids: unknown, limit = 1000): string[] => {
    if (
      !Array.isArray(uids) ||
      uids.length > limit ||
      !uids.every(
        (uid) =>
          typeof uid === "string" && uid.length > 0 && uid.length <= 1024,
      )
    )
      throw new Error("Invalid download selection");
    return [...new Set(uids as string[])];
  };
  async function load(): Promise<Queue> {
    if (queue) return queue;
    if (loading) return loading;
    const expected = generation;
    const pending = (async () => {
      const records = await deps.records(),
        raw = await records.read("offline-index");
      const value = raw
        ? JSON.parse(raw)
        : { v: 1, pending: [], paused: false, albums: {} };
      if (
        value.v !== 1 ||
        !Array.isArray(value.pending) ||
        typeof value.paused !== "boolean" ||
        !value.albums ||
        typeof value.albums !== "object" ||
        Array.isArray(value.albums)
      )
        throw new Error("Unsupported offline queue");
      validate(value.pending, 100000);
      if(value.names !== undefined && (!value.names || typeof value.names !== "object" || Array.isArray(value.names) || Object.keys(value.names).length>100000 || Object.entries(value.names).some(([uid,name])=>!uid || uid.length>1024 || typeof name!=="string" || !name || name.length>255))) throw new Error("Invalid offline names");
      for (const [uid, album] of Object.entries(value.albums) as [
        string,
        OfflineAlbum,
      ][]) {
        if (!album || album.uid !== uid || typeof album.name !== "string")
          throw new Error("Invalid offline album");
        validate(album.uids, 100000);
      }
      if (expected !== generation) throw new Error("Session closed");
      queue = value;
      return value as Queue;
    })();
    loading = pending;
    void pending
      .finally(() => {
        if (loading === pending) loading = null;
      })
      .catch(() => {});
    return pending;
  }
  async function save(next: Queue) {
    const expected = generation;
    const records = await deps.records();
    await records.write("offline-index", JSON.stringify(next));
    if (expected !== generation) throw new Error("Session closed");
    queue = next;
  }
  function serial<T>(work: () => Promise<T>) {
    const expected = generation;
    const result = writes
      .catch(() => {})
      .then(() => {
        if (expected !== generation) throw new Error("Session closed");
        return work();
      });
    writes = result;
    return result;
  }
  async function status() {
    const current = await load();
    return {
      running: job?.running ?? false,
      done: job?.done ?? 0,
      total: job?.total ?? current.pending.length,
      failed: job?.failed ?? 0,
      pending: current.pending.length,
      paused: current.paused,
    };
  }
  async function start(uids: string[] = []) {
    validate(uids);
    await serial(async () => {
      const current = await load();
      const pending = validate(
        [...new Set([...current.pending, ...uids])],
        100000,
      );
      await save({ ...current, paused: false, pending });
    });
    if (job?.running) return status();
    const expected = generation,
      abort = new AbortController(),
      lifetime = deps.lifetime(),
      linked = linkedSignals(lifetime, abort.signal),
      pending = [...(await load()).pending];
    const running = {
      running: true,
      done: 0,
      total: pending.length,
      failed: 0,
      abort,
      promise: Promise.resolve(),
    };
    job = running;
    running.promise = (async () => {
      const attempted = new Set<string>();
      while (true) {
        const remaining = (await load()).pending.filter(
          (uid) => !attempted.has(uid),
        );
        const uid = remaining[0];
        if (!uid) break;
        running.total = attempted.size + remaining.length;
        attempted.add(uid);
        if (linked.signal.aborted || expected !== generation) break;
        try {
          await deps.download(uid, linked.signal);
          if (linked.signal.aborted || expected !== generation) break;
          await serial(async () => {
            const current = await load();
            await save({
              ...current,
              pending: current.pending.filter((id) => id !== uid),
            });
          });
          running.done++;
        } catch {
          if (linked.signal.aborted || expected !== generation) break;
          running.failed++;
        }
      }
    })().finally(() => {
      linked.dispose();
      running.running = false;
    });
    void running.promise.catch(() => {});
    return status();
  }
  async function pause() {
    await serial(async () => {
      const current = await load();
      await save({ ...current, paused: true });
    });
    job?.abort.abort();
    await deps.cancelWrites();
    await job?.promise.catch(() => {});
    return status();
  }
  return {
    status,
    start,
    pause,
    async remove(uids: string[]) {
      validate(uids);
      const resume = job?.running === true;
      if (resume) await pause();
      for (const uid of uids) await deps.remove(uid);
      await serial(async () => {
        const current = await load();
        const removed = new Set(uids);
        await save({
          ...current,
          pending: current.pending.filter((uid) => !removed.has(uid)),
          names: Object.fromEntries(Object.entries(current.names??{}).filter(([uid])=>!removed.has(uid))),
        });
      });
      return resume ? start() : status();
    },
    async keepAlbum(album: OfflineAlbum) {
      validate(album.uids, 100000);
      await serial(async () => {
        const current = await load();
        await save({
          ...current,
          albums: { ...current.albums, [album.uid]: album },
        });
      });
      for (let offset = 0; offset < album.uids.length; offset += 1000)
        await start(album.uids.slice(offset, offset + 1000));
      return status();
    },
    async albums() {
      return Object.values((await load()).albums);
    },
    async rename(uid: string,name: string) {
      validate([uid]);
      if(!name || name.length>255)throw new Error("Invalid offline name");
      if(!(await deps.list()).some(item=>item.uid===uid))return;
      await serial(async()=>{const current=await load();await save({...current,names:{...current.names,[uid]:name}});});
    },
    async list() {
      const current=await load();
      return (await deps.list()).map(item=>({...item,name:current.names && Object.hasOwn(current.names,item.uid) ? current.names[item.uid] : item.name}));
    },
    async close() {
      ++generation;
      job?.abort.abort();
      await deps.cancelWrites().catch(() => {});
      await job?.promise.catch(() => {});
      await writes.catch(() => {});
      job = null;
      queue = null;
      loading = null;
    },
  };
}
