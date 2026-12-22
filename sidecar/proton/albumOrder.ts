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

// The photo order inside each album, kept by the album's Drive link id: how the album lists its
// photos (newest, oldest or custom) and its hand-made order, each half with when it last changed,
// so this computer's orders can be put together with the phone's, the later change winning. The
// same rule and format as the phone's, so either app draws the same order from either copy.

import { mkdirSync } from "node:fs";
import { join } from "node:path";

import { ALBUM_PHOTO_MODES, type AlbumOrderCopy, type AlbumOrderEntry, type AlbumPhotoMode } from "./driveData.ts";
import { ALBUM_ORDER_FILE, readSealedOrSetAside, storeDir, writeSealedAtomic } from "./store.ts";

import {PLATFORM,linkOf,takeInAlbumOrder,albumOrderForDrive,type AlbumOrderState,type AlbumOrderView} from "../../shared/proton/albumOrder.ts";
export {PLATFORM,linkOf,takeInAlbumOrder,albumOrderForDrive,type AlbumOrderState,type AlbumOrderView} from "../../shared/proton/albumOrder.ts";
const sameList = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);
const isMode = (x: unknown): x is AlbumPhotoMode => ALBUM_PHOTO_MODES.includes(x as AlbumPhotoMode);
type Saved = AlbumOrderState & {
  v: 1;
  /** The per-album choices kept in the settings before this file existed were taken over. */
  seeded: boolean;
};

const empty = (): Saved => ({ v: 1, seeded: false, modes: {}, orders: {} });

export class AlbumOrderStore {
  private state: Saved | null = null;
  /** Moves on every change that a copy on Drive would show. */
  version = 0;

  constructor(private readonly persist = true) {}

  private path(): string {
    return join(storeDir(), ALBUM_ORDER_FILE);
  }

  private get(): Saved {
    if (this.state) return this.state;
    let state = empty();
    const raw = this.persist ? readSealedOrSetAside(this.path()) : null;
    if (raw) {
      try {
        const parsed = JSON.parse(raw.toString("utf8")) as Partial<Saved>;
        state = { v: 1, seeded: parsed.seeded === true, modes: parsed.modes ?? {}, orders: parsed.orders ?? {} };
      } catch {
        /* a file that will not parse starts over */
      }
    }
    this.state = state;
    return state;
  }

  private write(): void {
    this.version++;
    if (!this.persist || !this.state) return;
    mkdirSync(storeDir(), { recursive: true });
    writeSealedAtomic(this.path(), Buffer.from(JSON.stringify(this.state), "utf8"));
  }

  /** One album's order, by its uid or link id. */
  view(album: string): AlbumOrderView {
    const s = this.get();
    const link = linkOf(album);
    return { mode: s.modes[link]?.m ?? null, order: s.orders[link]?.o ?? [], version: this.version };
  }

  /** Picks how an album lists its photos. */
  setMode(album: string, mode: AlbumPhotoMode, at = Date.now()): void {
    if (!isMode(mode)) return;
    this.get().modes[linkOf(album)] = { m: mode, t: at };
    this.write();
  }

  /** A Done in arrange mode: `order` (photo link ids) becomes the album's order, and the album follows it. */
  saveCustom(album: string, order: string[], at = Date.now()): void {
    const s = this.get();
    const link = linkOf(album);
    s.orders[link] = { o: [...new Set(order.map(linkOf).filter((k) => k.trim() !== ""))], t: at };
    s.modes[link] = { m: "custom", t: at };
    this.write();
  }

  /**
   * Takes over the per-album choices the settings held before this file existed, once, at time 0,
   * so a choice from another device wins. An album with a mode of its own keeps it. Answers
   * whether anything was added.
   */
  seed(modes: Record<string, unknown>): boolean {
    const s = this.get();
    if (s.seeded) return false;
    let added = false;
    for (const [album, mode] of Object.entries(modes)) {
      const link = linkOf(album);
      if (!isMode(mode) || !link || s.modes[link]) continue;
      s.modes[link] = { m: mode, t: 0 };
      added = true;
    }
    s.seeded = true;
    this.write();
    return added;
  }

  /** Puts another device's copy together with this computer's. Answers whether anything changed. */
  takeIn(copy: AlbumOrderCopy, readsAs: string, own: string): boolean {
    const changed = takeInAlbumOrder(this.get(), copy, readsAs, own);
    if (changed.length === 0) return false;
    this.write();
    return true;
  }

  forDrive(deviceId: string, deviceLabel: string, createdAt: number, albums?: ReadonlySet<string>): AlbumOrderCopy {
    return albumOrderForDrive(this.get(), deviceId, deviceLabel, createdAt, albums);
  }

  isEmpty(): boolean {
    const s = this.get();
    return Object.keys(s.modes).length + Object.keys(s.orders).length === 0;
  }

  /** Forgets what is held in memory, after a sign-out wiped the file. */
  unload(): void {
    this.state = null;
    this.version++;
  }
}

export const albumOrderStore = new AlbumOrderStore();
