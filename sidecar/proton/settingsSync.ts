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

// The settings that ride the shared backup on Drive. Each has a stable sync id (not the window's
// key, not the phone's) and a scope: a `shared` one is taken from any device's copy, a `platform`
// one only from this install's own earlier copy (same device id, same kind of app), so it is
// restored after a reinstall and never copied from another PC or a phone. The list is an allow list: a setting that is not named here is never saved,
// whatever it is. This keeps when each was last chosen here, so two devices' copies can be put
// together, the later choice winning; a choice made here that nothing has stamped yet does not
// exist as far as Drive is concerned.

import { mkdirSync } from "node:fs";
import { join } from "node:path";

import {
  SETTINGS_SYNC_FILE,
  readSealedOrSetAside,
  storeDir,
  writeSealedAtomic,
} from "./store.ts";

import {
  SettingsSyncStore as PortableSettingsSyncStore,
  DESKTOP_REGISTRY,
  PLATFORM,
  type Registry,
} from "../../shared/proton/settingsSync.ts";
export {
  DESKTOP_REGISTRY,
  PLATFORM,
} from "../../shared/proton/settingsSync.ts";
export type {
  Registry,
  SettingScope,
} from "../../shared/proton/settingsSync.ts";
export class SettingsSyncStore extends PortableSettingsSyncStore {
  constructor(
    persist = true,
    registry: Registry = DESKTOP_REGISTRY,
    platform: string = PLATFORM,
  ) {
    super(
      persist
        ? {
            read: () =>
              readSealedOrSetAside(
                join(storeDir(), SETTINGS_SYNC_FILE),
              )?.toString("utf8") ?? null,
            write: (value) => {
              mkdirSync(storeDir(), { recursive: true });
              writeSealedAtomic(
                join(storeDir(), SETTINGS_SYNC_FILE),
                Buffer.from(value, "utf8"),
              );
            },
          }
        : undefined,
      registry,
      platform,
    );
  }
}
export const settingsSyncStore = new SettingsSyncStore();
