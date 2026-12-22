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

// The labels kept on this computer: up to five free-text labels a photo, by the photo's Drive
// link id, the same labels the Android app keeps. Each change carries when it was made, so this
// computer's labels and another device's copy on Drive can be put together without losing an
// edit made on either side.

import { mkdirSync } from "node:fs";
import { join } from "node:path";

import type { LabelCopy } from "./driveData.ts";
import { LABELS_DIR, readSealedOrSetAside, storeDir, writeSealedAtomic } from "./store.ts";

import { MAX_LABELS, MAX_LENGTH, foldLabel, cleanLabel, type LabelState, emptyLabels, setLabels, rekeyLabels, copyLabels, addLabels, removeLabels, createLabel, deleteLabel, renameLabel, takeInLabels, labelList, labelsForDrive } from "../../shared/proton/labels.ts";
export { MAX_LABELS, MAX_LENGTH, foldLabel, cleanLabel, type LabelState, emptyLabels, setLabels, rekeyLabels, copyLabels, addLabels, removeLabels, createLabel, deleteLabel, renameLabel, takeInLabels, labelList, labelsForDrive } from "../../shared/proton/labels.ts";

/** The labels, sealed in the store, loaded on first use and written back after each change. */
const FILE = "labels.enc";

export class LabelStore {
  private state: LabelState | null = null;
  /** Bumped by every change, so the window and the save know when to look again. */
  version = 0;

  private path(): string {
    return join(storeDir(), LABELS_DIR, FILE);
  }

  get(): LabelState {
    if (!this.state) {
      const raw = readSealedOrSetAside(this.path());
      let parsed = emptyLabels();
      if (raw) {
        try {
          parsed = { ...emptyLabels(), ...(JSON.parse(raw.toString("utf8")) as Partial<LabelState>) };
        } catch {
          /* a file that will not parse starts the labels over */
        }
      }
      this.state = parsed;
    }
    return this.state;
  }

  /** Runs `change` on the labels and writes them back when `changed` says it changed something. */
  change<T>(change: (state: LabelState) => T, changed: (result: T) => boolean): T {
    const result = change(this.get());
    if (changed(result)) {
      this.write();
      this.version++;
    }
    return result;
  }

  /** Writes the labels as they stand. */
  write(): void {
    if (!this.state) return;
    mkdirSync(join(storeDir(), LABELS_DIR), { recursive: true });
    writeSealedAtomic(this.path(), Buffer.from(JSON.stringify(this.state), "utf8"));
  }

  /** Forgets what is held in memory, after a sign-out wiped the file. */
  unload(): void {
    this.state = null;
    this.version++;
  }
}

export const labelStore = new LabelStore();
