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

import {mkdirSync} from "node:fs";
import {join} from "node:path";
import {HIDDEN_FILE,readSealedOrSetAside,storeDir,writeSealedAtomic} from "./store.ts";
import {HiddenStore as SharedHiddenStore} from "../../shared/proton/hidden.ts";
export {linkOf,isGoneOnDrive,type HiddenKind,type HiddenState} from "../../shared/proton/hidden.ts";
export class HiddenStore extends SharedHiddenStore {
  constructor(persist=true) { super(persist ? {
    read:()=>readSealedOrSetAside(join(storeDir(),HIDDEN_FILE))?.toString("utf8")??null,
    write:(value)=>{mkdirSync(storeDir(),{recursive:true});writeSealedAtomic(join(storeDir(),HIDDEN_FILE),Buffer.from(value,"utf8"));},
  } : undefined); }
}
export const hiddenStore=new HiddenStore();
