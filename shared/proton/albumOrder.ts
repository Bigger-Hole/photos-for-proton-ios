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

import {
  ALBUM_PHOTO_MODES,
  type AlbumOrderCopy,
  type AlbumOrderEntry,
  type AlbumPhotoMode,
} from "./jsonSnapshots";

export const PLATFORM = "desktop";

export type AlbumOrderState = {
  modes: Record<string, { m: AlbumPhotoMode; t: number }>;
  orders: Record<string, { o: string[]; t: number }>;
};

/** One album's order as the window reads it: its mode (null follows the default) and its arrangement. */
export type AlbumOrderView = {
  mode: AlbumPhotoMode | null;
  order: string[];
  version: number;
};

/** The Drive link id of a uid, `volume~link`; a bare link id stays as it is. */
export const linkOf = (uid: string): string =>
  uid.slice(uid.lastIndexOf("~") + 1);

const sameList = (a: string[], b: string[]) =>
  a.length === b.length && a.every((x, i) => x === b[i]);
const isMode = (x: unknown): x is AlbumPhotoMode =>
  ALBUM_PHOTO_MODES.includes(x as AlbumPhotoMode);

/**
 * Takes `copy` into `state`, the phone's rule: per album, the mode and the order each on their own,
 * the later time wins; on an equal time a differing value from the larger device id wins; a value
 * absent here counts as time -1, so time 0 only fills a gap. A copy written as `readsAs` is passed
 * over: that is this install's own, except on a read-back. Answers the albums that changed.
 */
export function takeInAlbumOrder(
  state: AlbumOrderState,
  copy: AlbumOrderCopy,
  readsAs: string,
  own: string,
): string[] {
  if (!copy.deviceId || copy.deviceId === readsAs) return [];
  const wins = (at: number, held: number, differs: boolean) =>
    at > held || (at === held && differs && copy.deviceId > own);
  const changed = new Set<string>();
  for (const e of copy.albums) {
    if (isMode(e.mode) && e.modeAt !== undefined) {
      const held = state.modes[e.key];
      if (wins(e.modeAt, held?.t ?? -1, held?.m !== e.mode)) {
        state.modes[e.key] = { m: e.mode, t: e.modeAt };
        changed.add(e.key);
      }
    }
    if (e.order && e.orderAt !== undefined) {
      const held = state.orders[e.key];
      if (wins(e.orderAt, held?.t ?? -1, !held || !sameList(held.o, e.order))) {
        state.orders[e.key] = { o: [...e.order], t: e.orderAt };
        changed.add(e.key);
      }
    }
  }
  return [...changed];
}

/**
 * `state` as this install's copy, ordered by album link id. With `albums` given (the albums of a
 * complete listing), an album outside it is left out, which is how a deleted album ages out.
 */
export function albumOrderForDrive(
  state: AlbumOrderState,
  deviceId: string,
  deviceLabel: string,
  createdAt: number,
  albums?: ReadonlySet<string>,
  platform = PLATFORM,
): AlbumOrderCopy {
  const keys = [
    ...new Set([...Object.keys(state.modes), ...Object.keys(state.orders)]),
  ]
    .filter((k) => !albums || albums.has(k))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return {
    deviceId,
    platform,
    deviceLabel,
    createdAt,
    albums: keys.map((key) => {
      const entry: AlbumOrderEntry = { key };
      const mode = state.modes[key];
      const order = state.orders[key];
      if (mode) {
        entry.mode = mode.m;
        entry.modeAt = mode.t;
      }
      if (order) {
        entry.order = order.o;
        entry.orderAt = order.t;
      }
      return entry;
    }),
  };
}
