import {
  SettingsSyncStore,
  DESKTOP_REGISTRY,
  type Registry,
} from "../../../../shared/proton/settingsSync";
import {
  HiddenStore,
  type HiddenKind,
  type HiddenState,
} from "../../../../shared/proton/hidden";
import * as labels from "../../../../shared/proton/labels";
import {
  albumOrderForDrive,
  takeInAlbumOrder,
  type AlbumOrderState,
} from "../../../../shared/proton/albumOrder";
import type {
  AlbumOrderCopy,
  AlbumPhotoMode,
  HiddenCopy,
  LabelCopy,
  SettingsCopy,
} from "../../../../shared/proton/jsonSnapshots";
export interface MobileRecords {
  read(name: string): Promise<string | null>;
  write(name: string, value: string): Promise<void>;
}
export type CollectionKind =
  | "labels"
  | "hidden"
  | "album-order"
  | "settings-sync";
type Saved<T> = { v: 1; state: T; dirty: boolean; revision: number };
const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const number = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);
const strings = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((v) => typeof v === "string");
function map(value: unknown, entry: (value: any) => boolean) {
  return object(value) && Object.values(value).every(entry);
}
function parsed(raw: string | null): Record<string, unknown> | null {
  if (raw === null) return null;
  const value: unknown = JSON.parse(raw);
  if (!object(value) || value.v !== 1)
    throw new Error("Unsupported account metadata");
  return value;
}
function saved<T>(
  raw: string | null,
  empty: () => T,
  valid: (value: unknown) => boolean,
): Saved<T> {
  const value = parsed(raw);
  if (!value) return { v: 1, state: empty(), dirty: false, revision: 0 };
  if (!valid(value.state)) throw new Error("Invalid account metadata");
  return {
    v: 1,
    state: value.state as T,
    dirty: value.dirty === true,
    revision: number(value.revision) ? value.revision : 0,
  };
}
const validLabels = (v: unknown) =>
  object(v) &&
  map(v.photos, (p) => object(p) && strings(p.l) && number(p.t)) &&
  map(v.names, (p) => object(p) && typeof p.n === "string" && number(p.t)) &&
  map(v.deleted, (p) => object(p) && typeof p.n === "string" && number(p.t)) &&
  map(v.applied, number);
const validOrders = (v: unknown) =>
  object(v) &&
  map(
    v.modes,
    (p) =>
      object(p) &&
      ["newest", "oldest", "custom"].includes(p.m as string) &&
      number(p.t),
  ) &&
  map(v.orders, (p) => object(p) && strings(p.o) && number(p.t));
function validHidden(raw: string | null) {
  const value = parsed(raw);
  if (!value) return;
  if (
    !map(value.photos, number) ||
    !map(value.albums, number) ||
    !object(value.shown) ||
    !map(value.shown.photos, number) ||
    !map(value.shown.albums, number) ||
    !map(value.members, strings)
  )
    throw new Error("Invalid hidden metadata");
}
const checkIds = (uids: string[]) => {
  if (
    !uids.length ||
    uids.length > 1000 ||
    uids.some((uid) => typeof uid !== "string" || !uid || uid.length > 1024)
  )
    throw new Error("Invalid photo selection");
};
const link = (uid: string) => uid.slice(uid.lastIndexOf("~") + 1);
const settingsRegistry: Registry = {
  scalars: DESKTOP_REGISTRY.scalars.filter((spec) =>
    [
      "appearance.theme",
      "appearance.palette",
      "appearance.amoled",
      "appearance.language",
    ].includes(spec.id),
  ),
  sets: [],
};
const emptySettings = () =>
  JSON.stringify({ v: 1, seeded: false, scalars: {}, sets: {} });
function validSettings(raw: unknown): boolean {
  if (typeof raw !== "string") return false;
  try {
    const value = JSON.parse(raw);
    return (
      value?.v === 1 &&
      typeof value.seeded === "boolean" &&
      map(
        value.scalars,
        (e) =>
          object(e) &&
          number(e.t) &&
          typeof e.d === "string" &&
          (e.x === null ||
            typeof e.x === "string" ||
            typeof e.x === "boolean" ||
            number(e.x) ||
            strings(e.x)),
      ) &&
      map(value.sets, (m) =>
        map(
          m,
          (e) =>
            object(e) &&
            typeof e.h === "boolean" &&
            number(e.t) &&
            typeof e.d === "string",
        ),
      )
    );
  } catch {
    return false;
  }
}
export async function openMobileCollections(records: MobileRecords) {
  const [identityRaw, labelRaw, hiddenSaved, orderRaw, settingsRaw] =
    await Promise.all([
      records.read("sync-state"),
      records.read("labels"),
      records.read("hidden"),
      records.read("album-order"),
      records.read("settings-sync"),
    ]);
  const identity = parsed(identityRaw);
  if (
    identity &&
    (typeof identity.deviceId !== "string" ||
      !/^[0-9a-f-]{36}$/i.test(identity.deviceId))
  )
    throw new Error("Invalid installation identity");
  const deviceId =
    (identity?.deviceId as string | undefined) ?? crypto.randomUUID();
  let labelState = saved(labelRaw, labels.emptyLabels, validLabels),
    orderState = saved<AlbumOrderState>(
      orderRaw,
      () => ({ modes: {}, orders: {} }),
      validOrders,
    );
  let settingsState = saved<string>(settingsRaw, emptySettings, validSettings);
  validHidden(hiddenSaved);
  let hiddenRaw = hiddenSaved;
  let hidden = new HiddenStore(
    hiddenRaw ? { read: () => hiddenRaw, write: () => {} } : undefined,
  );
  let closed = false,
    queue: Promise<unknown> = Promise.resolve();
  const live = () => {
    if (closed) throw new Error("Session closed");
  };
  live();
  if (!identity)
    await records.write("sync-state", JSON.stringify({ v: 1, deviceId }));
  function serial<T>(work: () => Promise<T>): Promise<T> {
    const pending = queue
      .catch(() => {})
      .then(() => {
        live();
        return work();
      });
    queue = pending;
    return pending;
  }
  async function commitLabels(next: labels.LabelState, dirty = true) {
    const value = {
      v: 1 as const,
      state: next,
      dirty,
      revision: labelState.revision + 1,
    };
    await records.write("labels", JSON.stringify(value));
    live();
    labelState = value;
  }
  async function changeHidden(
    work: (store: HiddenStore) => void,
    dirty: boolean,
  ) {
    const emitted = { value: null as string | null };
    const next = new HiddenStore({
      read: () => hiddenRaw,
      write: (value) => {
        emitted.value = value;
      },
    });
    work(next);
    if (emitted.value === null) return next.snapshot();
    const old = hiddenRaw ? JSON.parse(hiddenRaw) : {};
    const value = JSON.stringify({
      ...JSON.parse(emitted.value),
      dirty: dirty || old.dirty === true,
      revision: (old.revision ?? 0) + 1,
    });
    await records.write("hidden", value);
    live();
    hiddenRaw = value;
    hidden = next;
    return next.snapshot();
  }
  function settingsStore(
    raw = settingsState.state,
    write?: (value: string) => void,
  ) {
    return new SettingsSyncStore(
      { read: () => raw, write: (value) => write?.(value) },
      settingsRegistry,
      "ios",
    );
  }
  async function changeSettings(work: (store: SettingsSyncStore) => void) {
    let emitted: string | null = null;
    work(
      settingsStore(settingsState.state, (value) => {
        emitted = value;
      }),
    );
    if (emitted === null) return;
    const next = {
      v: 1 as const,
      state: emitted as string,
      dirty: true,
      revision: settingsState.revision + 1,
    };
    await records.write("settings-sync", JSON.stringify(next));
    live();
    settingsState = next;
  }
  return {
    hasPrivacyBaseline() {
      live();
      return hiddenRaw !== null;
    },
    ensurePrivacyBaseline() {
      return serial(async () => {
        if (hiddenRaw !== null) return;
        const value = JSON.stringify({
          v: 1,
          photos: {},
          albums: {},
          shown: { photos: {}, albums: {} },
          members: {},
          albumUids: {},
          dirty: false,
          revision: 0,
        });
        await records.write("hidden", value);
        live();
        hiddenRaw = value;
        hidden = new HiddenStore({ read: () => hiddenRaw, write: () => {} });
      });
    },
    settingsValues() {
      live();
      return settingsStore().forDrive(deviceId, "iPhone", Date.now()).scalars;
    },
    seedSettings(values: { id: string; x: unknown }[]) {
      return serial(() =>
        changeSettings((store) => {
          store.seed(values, deviceId);
        }),
      );
    },
    setSettings(values: { id: string; x: unknown }[]) {
      return serial(() =>
        changeSettings((store) => {
          store.stamp(values, deviceId);
        }),
      );
    },
    takeInSettings(copies: SettingsCopy[]) {
      return serial(() =>
        changeSettings((store) => {
          for (const copy of copies) store.takeIn(copy, deviceId);
        }),
      );
    },
    deviceId,
    close() {
      closed = true;
      labelState = {
        v: 1,
        state: labels.emptyLabels(),
        dirty: false,
        revision: 0,
      };
      orderState = {
        v: 1,
        state: { modes: {}, orders: {} },
        dirty: false,
        revision: 0,
      };
      settingsState = {
        v: 1,
        state: emptySettings(),
        dirty: false,
        revision: 0,
      };
      hiddenRaw = null;
      hidden = new HiddenStore();
    },
    isHiddenPhoto(uid: string) {
      live();
      return hidden.hiddenPhotoTest()(uid);
    },
    isHiddenAlbum(uid: string) {
      live();
      return hidden.isHiddenAlbum(uid);
    },
    hiddenPhotoTest() {
      live();
      return hidden.hiddenPhotoTest();
    },
    albumGone(uid: string) {
      return serial(() =>
        changeHidden((store) => {
          store.albumGone(uid);
        }, true),
      );
    },
    hidden(): HiddenState {
      live();
      return hidden.snapshot();
    },
    labels() {
      live();
      return labels.labelList(labelState.state);
    },
    photoLabels(uid: string) {
      live();
      return [...(labelState.state.photos[link(uid)]?.l ?? [])];
    },
    pending(): CollectionKind[] {
      live();
      return [
        ...(labelState.dirty ? ["labels" as const] : []),
        ...(hiddenRaw && JSON.parse(hiddenRaw).dirty
          ? ["hidden" as const]
          : []),
        ...(orderState.dirty ? ["album-order" as const] : []),
        ...(settingsState.dirty ? ["settings-sync" as const] : []),
      ];
    },
    setPhotoLabels(uids: string[], names: string[]) {
      checkIds(uids);
      return serial(async () => {
        const next = structuredClone(labelState.state);
        for (const uid of uids)
          labels.setLabels(next, link(uid), names, Date.now());
        await commitLabels(next);
      });
    },
    createLabel(name: string) {
      return serial(async () => {
        const next = structuredClone(labelState.state);
        if (!labels.createLabel(next, name, Date.now()))
          throw new Error("Invalid label");
        await commitLabels(next);
      });
    },
    renameLabel(from: string, to: string) {
      return serial(async () => {
        const next = structuredClone(labelState.state);
        if (!labels.renameLabel(next, from, to, Date.now()))
          throw new Error("Invalid label");
        await commitLabels(next);
      });
    },
    deleteLabel(name: string) {
      return serial(async () => {
        const next = structuredClone(labelState.state);
        labels.deleteLabel(next, name, Date.now());
        await commitLabels(next);
      });
    },
    hide(
      kind: HiddenKind,
      uids: string[],
      value: boolean,
      members?: Map<string, string[]>,
    ) {
      checkIds(uids);
      return serial(() =>
        changeHidden(
          (store) => store.set(kind, uids, value, Date.now(), members),
          true,
        ),
      );
    },
    takeInHidden(copies: HiddenCopy[]) {
      return serial(() =>
        changeHidden((store) => {
          for (const copy of copies) store.takeIn(copy);
        }, false),
      );
    },
    updateHiddenMembers(members: Map<string, string[]>) {
      return serial(() =>
        changeHidden((store) => {
          for (const [uid, photos] of members) {
            store.setAlbumUid(uid);
            store.setMembers(uid, photos);
          }
        }, false),
      );
    },
    takeInLabels(copies: LabelCopy[]) {
      return serial(async () => {
        const next = structuredClone(labelState.state);
        for (const copy of copies) labels.takeInLabels(next, copy, "");
        if (JSON.stringify(next) !== JSON.stringify(labelState.state))
          await commitLabels(next, labelState.dirty);
      });
    },
    takeInAlbumOrders(copies: AlbumOrderCopy[]) {
      return serial(async () => {
        const next = structuredClone(orderState.state);
        for (const copy of copies) takeInAlbumOrder(next, copy, "", deviceId);
        if (JSON.stringify(next) === JSON.stringify(orderState.state)) return;
        const value = {
          v: 1 as const,
          state: next,
          dirty: orderState.dirty,
          revision: orderState.revision + 1,
        };
        await records.write("album-order", JSON.stringify(value));
        live();
        orderState = value;
      });
    },
    albumOrder(uid: string) {
      live();
      return {
        mode: orderState.state.modes[link(uid)]?.m ?? null,
        order: [...(orderState.state.orders[link(uid)]?.o ?? [])],
      };
    },
    setAlbumOrder(uid: string, mode: AlbumPhotoMode, order?: string[]) {
      return serial(async () => {
        if (!["newest", "oldest", "custom"].includes(mode))
          throw new Error("Invalid album order");
        const next = structuredClone(orderState.state),
          at = Date.now();
        next.modes[link(uid)] = { m: mode, t: at };
        if (order)
          next.orders[link(uid)] = { o: [...new Set(order.map(link))], t: at };
        const value = {
          v: 1 as const,
          state: next,
          dirty: true,
          revision: orderState.revision + 1,
        };
        await records.write("album-order", JSON.stringify(value));
        live();
        orderState = value;
      });
    },
    forUpload(kind: CollectionKind) {
      live();
      const at = Date.now();
      if (kind === "settings-sync")
        return {
          revision: settingsState.revision,
          copy: settingsStore().forDrive(deviceId, "iPhone", at),
        };
      if (kind === "labels")
        return {
          revision: labelState.revision,
          copy: labels.labelsForDrive(labelState.state, deviceId, "iPhone", at),
        };
      if (kind === "hidden")
        return {
          revision: hiddenRaw ? (JSON.parse(hiddenRaw).revision ?? 0) : 0,
          copy: hidden.forDrive(deviceId, "iPhone", at),
        };
      return {
        revision: orderState.revision,
        copy: albumOrderForDrive(
          orderState.state,
          deviceId,
          "iPhone",
          at,
          undefined,
          "ios",
        ),
      };
    },
    markSynced(kind: CollectionKind, revision: number) {
      return serial(async () => {
        if (kind === "hidden") {
          if (!hiddenRaw) return;
          const value = JSON.parse(hiddenRaw);
          if (value.revision !== revision) return;
          value.dirty = false;
          const raw = JSON.stringify(value);
          await records.write("hidden", raw);
          live();
          hiddenRaw = raw;
          return;
        }
        if (kind === "settings-sync") {
          if (settingsState.revision !== revision) return;
          const value = { ...settingsState, dirty: false };
          await records.write(kind, JSON.stringify(value));
          live();
          settingsState = value;
          return;
        }
        const state = kind === "labels" ? labelState : orderState;
        if (state.revision !== revision) return;
        const value = { ...state, dirty: false };
        await records.write(kind, JSON.stringify(value));
        live();
        if (kind === "labels") labelState = value as Saved<labels.LabelState>;
        else orderState = value as Saved<AlbumOrderState>;
      });
    },
  };
}
export type MobileCollections = Awaited<
  ReturnType<typeof openMobileCollections>
>;
