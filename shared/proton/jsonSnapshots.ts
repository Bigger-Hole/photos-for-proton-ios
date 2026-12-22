/*
 * Photos for Proton
 * Copyright (C) 2026 Akoos <https://akoos.eu>
 *
 * Source:  https://github.com/gitakoos/photos-desktop
 * Website: https://www.photosforproton.eu
 *
 * This file is part of Photos for Proton.
 *
 * Photos for Proton is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 3 as
 * published by the Free Software Foundation.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program. If not, see <https://www.gnu.org/licenses/>.
 */

// Shared byte codecs; the JSON schemas remain those read by Android and desktop.
// ---- The label snapshot ----

export type LabelsSnapshot = {
  deviceLabel: string;
  createdAt: number;
  labels: Map<string, Set<string>>;
};

const LABEL_SNAPSHOT_VERSION = 1;

/**
 * A device's labels as saved, with when each part last changed there, so two devices' edits can
 * be put together: the later change to a photo's labels wins, and a label deleted on one device
 * leaves the photos the other labelled before that. A part saved without a change time (by an app
 * that did not write them) reads as changed at 0, older than any edit, so it only fills a gap.
 */
export type LabelCopy = {
  deviceId: string;
  deviceLabel: string;
  createdAt: number;
  /** Each photo's labels by its Drive link id; an empty list is a photo whose labels were taken off. */
  photos: { key: string; labels: string[]; changedAt: number }[];
  /** Labels made with no photo yet. */
  names: { name: string; changedAt: number }[];
  /** Labels deleted, and when. */
  deleted: { name: string; at: number }[];
};

const finite = (v: unknown, fallback: number) =>
  typeof v === "number" && Number.isFinite(v) ? v : fallback;

/** A label snapshot read whole. Throws on anything that is not one. */
export function readLabelCopy(plain: Uint8Array): LabelCopy {
  const json = JSON.parse(new TextDecoder().decode(plain));
  if (json?.v !== LABEL_SNAPSHOT_VERSION || !Array.isArray(json.p))
    throw new Error("not a label snapshot");
  const createdAt = finite(json.c, 0);
  const photos: LabelCopy["photos"] = [];
  for (const photo of json.p) {
    const key = typeof photo?.k === "string" ? photo.k : "";
    // A device key (`content://...`) names a photo on that one phone only.
    if (!key || key.includes("://") || !Array.isArray(photo.l)) continue;
    const labels = photo.l
      .filter((l: unknown): l is string => typeof l === "string" && !!l.trim())
      .map((l: string) => l.trim());
    photos.push({ key, labels, changedAt: finite(photo.t, 0) });
  }
  const times = json.mt && typeof json.mt === "object" ? json.mt : {};
  const names = (Array.isArray(json.m) ? json.m : [])
    .filter((n: unknown): n is string => typeof n === "string" && !!n.trim())
    .map((n: string) => ({ name: n.trim(), changedAt: finite(times[n], 0) }));
  const deleted = (Array.isArray(json.x) ? json.x : [])
    .filter((x: any) => typeof x?.n === "string" && x.n.trim())
    .map((x: any) => ({ name: x.n.trim(), at: finite(x.t, createdAt) }));
  return {
    deviceId: String(json.d ?? ""),
    deviceLabel: String(json.n ?? ""),
    createdAt,
    photos,
    names,
    deleted,
  };
}

/**
 * This install's labels in the snapshot the Android app reads: the fields it knows (`v`, `d`, `n`,
 * `c`, `p` with `k` and `l`, `m`) as it writes them, and the change times beside them (`t` on a
 * photo, `mt` for the labels with no photo, `x` for the deleted ones), which an app that does not
 * know them passes over.
 */
export function writeLabelCopy(copy: LabelCopy): Uint8Array {
  const mt: Record<string, number> = {};
  for (const n of copy.names) mt[n.name] = n.changedAt;
  const json = {
    v: LABEL_SNAPSHOT_VERSION,
    d: copy.deviceId,
    n: copy.deviceLabel,
    c: copy.createdAt,
    p: copy.photos.map((p) => ({ k: p.key, l: p.labels, t: p.changedAt })),
    m: copy.names.map((n) => n.name),
    mt,
    x: copy.deleted.map((d) => ({ n: d.name, t: d.at })),
  };
  return new TextEncoder().encode(JSON.stringify(json));
}

export const HIDDEN_SNAPSHOT_VERSION = 1;

/**
 * One device's hidden photos and albums, as JSON v1 sealed like the labels:
 * `{ v, d, n, c, p: [{ k, h, t }], a: [{ k, h, t }] }`, each entry a Drive link id (`k`),
 * whether it is hidden (`h`; false is one shown again, kept so the change carries), and when
 * that last changed (`t`, ms). Put together, the later change to an entry wins; an entry with
 * no time reads as 0, older than any change.
 */
export type HiddenEntry = { key: string; hidden: boolean; changedAt: number };
export type HiddenCopy = {
  deviceId: string;
  deviceLabel: string;
  createdAt: number;
  photos: HiddenEntry[];
  albums: HiddenEntry[];
};

/** A hidden-list snapshot read whole. Throws on anything that is not one. */
export function readHiddenCopy(plain: Uint8Array): HiddenCopy {
  const json = JSON.parse(new TextDecoder().decode(plain));
  if (
    json?.v !== HIDDEN_SNAPSHOT_VERSION ||
    !Array.isArray(json.p) ||
    !Array.isArray(json.a)
  ) {
    throw new Error("not a hidden-list snapshot");
  }
  const entries = (list: unknown[]): HiddenEntry[] =>
    list
      .filter(
        (e: any) =>
          typeof e?.k === "string" &&
          e.k &&
          !e.k.includes("://") &&
          typeof e.h === "boolean",
      )
      .map((e: any) => ({ key: e.k, hidden: e.h, changedAt: finite(e.t, 0) }));
  return {
    deviceId: String(json.d ?? ""),
    deviceLabel: String(json.n ?? ""),
    createdAt: finite(json.c, 0),
    photos: entries(json.p),
    albums: entries(json.a),
  };
}

export function writeHiddenCopy(copy: HiddenCopy): Uint8Array {
  const entries = (list: HiddenEntry[]) =>
    list.map((e) => ({ k: e.key, h: e.hidden, t: e.changedAt }));
  const json = {
    v: HIDDEN_SNAPSHOT_VERSION,
    d: copy.deviceId,
    n: copy.deviceLabel,
    c: copy.createdAt,
    p: entries(copy.photos),
    a: entries(copy.albums),
  };
  return new TextEncoder().encode(JSON.stringify(json));
}

export const SETTINGS_SNAPSHOT_VERSION = 1;

/** A settings value as the file carries it: a switch, a number, a word, a list of words, or null for "back to the default". */
export type SettingsValue = boolean | number | string | string[] | null;

/** One setting by its sync id, with the value and when it was chosen (ms; 0 only fills a gap). */
export type SettingsScalar = {
  key: string;
  value: SettingsValue;
  changedAt: number;
};

/** One member of a set-shaped setting: present or removed, with when. */
export type SettingsElement = {
  key: string;
  element: string;
  present: boolean;
  changedAt: number;
};

/**
 * One device's settings, as JSON v1 sealed like the hidden list:
 * `{ v, d, p, n, c, s: [{ k, t, x }], l: [{ k, e, h, t }] }`. `p` is the platform that wrote it
 * ("android" or "desktop"), `s` the settings with a single value, `l` the members of the
 * set-shaped ones. Put together, the later change to each setting or member wins.
 */
export type SettingsCopy = {
  deviceId: string;
  platform: string;
  deviceLabel: string;
  createdAt: number;
  scalars: SettingsScalar[];
  elements: SettingsElement[];
};

const isSettingsValue = (x: unknown): x is SettingsValue =>
  x === null ||
  typeof x === "boolean" ||
  (typeof x === "number" && Number.isFinite(x)) ||
  typeof x === "string" ||
  (Array.isArray(x) && x.every((e) => typeof e === "string"));

/** A settings file read whole. Throws on anything that is not a version 1 one. */
export function readSettingsCopy(plain: Uint8Array): SettingsCopy {
  const json = JSON.parse(new TextDecoder().decode(plain));
  if (json?.v !== SETTINGS_SNAPSHOT_VERSION)
    throw new Error("not a settings snapshot");
  const scalars: SettingsScalar[] = (Array.isArray(json.s) ? json.s : [])
    .filter(
      (e: any) =>
        typeof e?.k === "string" &&
        e.k &&
        e.x !== undefined &&
        isSettingsValue(e.x),
    )
    .map((e: any) => ({ key: e.k, value: e.x, changedAt: finite(e.t, 0) }));
  const elements: SettingsElement[] = (Array.isArray(json.l) ? json.l : [])
    .filter(
      (e: any) =>
        typeof e?.k === "string" &&
        e.k &&
        typeof e.e === "string" &&
        e.e &&
        typeof e.h === "boolean",
    )
    .map((e: any) => ({
      key: e.k,
      element: e.e,
      present: e.h,
      changedAt: finite(e.t, 0),
    }));
  return {
    deviceId: String(json.d ?? ""),
    platform: String(json.p ?? ""),
    deviceLabel: String(json.n ?? ""),
    createdAt: finite(json.c, 0),
    scalars,
    elements,
  };
}

export function writeSettingsCopy(copy: SettingsCopy): Uint8Array {
  const json = {
    v: SETTINGS_SNAPSHOT_VERSION,
    d: copy.deviceId,
    p: copy.platform,
    n: copy.deviceLabel,
    c: copy.createdAt,
    s: copy.scalars.map((e) => ({ k: e.key, t: e.changedAt, x: e.value })),
    l: copy.elements.map((e) => ({
      k: e.key,
      e: e.element,
      h: e.present,
      t: e.changedAt,
    })),
  };
  return new TextEncoder().encode(JSON.stringify(json));
}

export const ALBUM_ORDER_SNAPSHOT_VERSION = 1;

/** How an album lists its photos: by capture time either way, or in the order arranged by hand. */
export type AlbumPhotoMode = "newest" | "oldest" | "custom";
export const ALBUM_PHOTO_MODES: readonly AlbumPhotoMode[] = [
  "newest",
  "oldest",
  "custom",
];

/**
 * One album of an album-order copy, by its Drive link id: its mode with when it was picked, and
 * its hand-made order (photo link ids, as shown) with when it was saved. Either half may be absent.
 */
export type AlbumOrderEntry = {
  key: string;
  mode?: AlbumPhotoMode;
  modeAt?: number;
  order?: string[];
  orderAt?: number;
};

/**
 * One device's album photo orders, as JSON v1 sealed like the hidden list:
 * `{ v, d, p, n, c, a: [{ k, m, mt, o, ot }] }`, a field without a value left out, `a` by `k`.
 */
export type AlbumOrderCopy = {
  deviceId: string;
  platform: string;
  deviceLabel: string;
  createdAt: number;
  albums: AlbumOrderEntry[];
};

const blank = (x: string) => x.trim() === "";
const wholeMs = (x: unknown): x is number =>
  typeof x === "number" && Number.isInteger(x);

/**
 * An album-order file read whole; null for one written by a newer version, which is passed over.
 * Throws on anything that is not one. A half with an unknown mode or no time is dropped, so are
 * blank and repeated photo ids, and an entry left with neither half.
 */
export function readAlbumOrderCopy(plain: Uint8Array): AlbumOrderCopy | null {
  const json = JSON.parse(new TextDecoder().decode(plain));
  if (json === null || typeof json !== "object")
    throw new Error("not an album-order snapshot");
  // A copy without a version reads as the first one, as the phone reads it.
  const v = json.v ?? ALBUM_ORDER_SNAPSHOT_VERSION;
  if (!wholeMs(v)) throw new Error("not an album-order snapshot");
  if (v > ALBUM_ORDER_SNAPSHOT_VERSION) return null;
  if (
    v !== ALBUM_ORDER_SNAPSHOT_VERSION ||
    typeof json.d !== "string" ||
    typeof json.n !== "string" ||
    !wholeMs(json.c)
  ) {
    throw new Error("not an album-order snapshot");
  }
  if (json.a !== undefined && !Array.isArray(json.a))
    throw new Error("not an album-order snapshot");
  const albums: AlbumOrderEntry[] = [];
  for (const e of (json.a ?? []) as any[]) {
    if (typeof e?.k !== "string" || blank(e.k)) continue;
    const modeOk = ALBUM_PHOTO_MODES.includes(e.m) && wholeMs(e.mt);
    const order = Array.isArray(e.o)
      ? [
          ...new Set(
            (e.o as unknown[]).filter(
              (x): x is string => typeof x === "string" && !blank(x),
            ),
          ),
        ]
      : null;
    const orderOk = order !== null && wholeMs(e.ot);
    if (!modeOk && !orderOk) continue;
    const entry: AlbumOrderEntry = { key: e.k };
    if (modeOk) {
      entry.mode = e.m;
      entry.modeAt = Math.max(0, e.mt);
    }
    if (orderOk) {
      entry.order = order!;
      entry.orderAt = Math.max(0, e.ot);
    }
    albums.push(entry);
  }
  return {
    deviceId: json.d,
    platform: typeof json.p === "string" ? json.p : "",
    deviceLabel: json.n,
    createdAt: json.c,
    albums,
  };
}

export function writeAlbumOrderCopy(copy: AlbumOrderCopy): Uint8Array {
  const json = {
    v: ALBUM_ORDER_SNAPSHOT_VERSION,
    d: copy.deviceId,
    p: copy.platform,
    n: copy.deviceLabel,
    c: copy.createdAt,
    a: copy.albums.map((e) => {
      const out: Record<string, unknown> = { k: e.key };
      if (e.mode !== undefined && e.modeAt !== undefined) {
        out.m = e.mode;
        out.mt = e.modeAt;
      }
      if (e.order !== undefined && e.orderAt !== undefined) {
        out.o = e.order;
        out.ot = e.orderAt;
      }
      return out;
    }),
  };
  return new TextEncoder().encode(JSON.stringify(json));
}
