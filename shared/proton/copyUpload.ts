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

import { nodeName } from "../../sidecar/proton/nodes";
const APP_FOLDER = "Photos for Proton";
async function sha1(bytes: Uint8Array) {
  return [
    ...new Uint8Array(
      await crypto.subtle.digest("SHA-1", Uint8Array.from(bytes).buffer),
    ),
  ]
    .map((value) => value.toString(16).padStart(2, "0"))
    .join("");
}
async function childNamed(
  client: any,
  parentUid: string,
  name: string,
): Promise<any | null> {
  for await (const node of client.iterateFolderChildren(parentUid)) {
    if (node?.type === "folder" && !node.trashTime && nodeName(node) === name)
      return node;
  }
  return null;
}
export async function saveSnapshotCopy(
  client: any,
  folder: string,
  name: string,
  sealed: Uint8Array,
  at: Date,
  options: {
    sha1?: (bytes: Uint8Array) => Promise<string>;
    onDraftRemoved?: () => void;
  } = {},
): Promise<string> {
  const root = await client.getMyFilesRootFolder();
  const app =
    (await childNamed(client, root.uid, APP_FOLDER)) ??
    (await client.createFolder(root.uid, APP_FOLDER));
  const ml =
    (await childNamed(client, app.uid, folder)) ??
    (await client.createFolder(app.uid, folder));
  let existing: any = null;
  for await (const node of client.iterateFolderChildren(ml.uid)) {
    if (node?.type === "file" && !node.trashTime && nodeName(node) === name)
      existing = node;
  }
  const metadata = {
    mediaType: "application/octet-stream",
    expectedSize: sealed.length,
    expectedSha1: await (options.sha1 ?? sha1)(sealed),
    modificationTime: at,
    // The name is this install's own, so a draft left under it is one of its own saves, cut
    // short (the app closed mid-upload): it is replaced rather than left blocking every save.
    overrideExistingDraftByOtherClient: true,
  };
  const send = async (uploader: any) => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(sealed));
        controller.close();
      },
    });
    const controller = await uploader.uploadFromStream(stream, []);
    const { nodeUid } = await controller.completion();
    return nodeUid as string;
  };
  const sendRevision = async (fileUid: string) => {
    try {
      return await send(
        await client.getFileRevisionUploader(fileUid, metadata),
      );
    } catch (e) {
      // A save cut short (a quit, a lost connection) leaves a draft that blocks every new revision for hours.
      const draft = leftoverDraftRevision(e);
      if (!draft) throw e;
      await client.deleteRevision(`${fileUid}~${draft}`);
      options.onDraftRemoved?.();
      return send(await client.getFileRevisionUploader(fileUid, metadata));
    }
  };
  if (existing) return sendRevision(existing.uid);
  try {
    return await send(await client.getFileUploader(ml.uid, name, metadata));
  } catch (e) {
    // A finished file of that name the listing did not show: saved as its next revision. One that
    // another device moved to the trash comes back out first, so the new copy is not saved into it.
    const conflict = e as {
      name?: string;
      existingNodeUid?: string;
      isUnfinishedUpload?: boolean;
    };
    if (
      conflict?.name !== "NodeWithSameNameExistsValidationError" ||
      !conflict.existingNodeUid ||
      conflict.isUnfinishedUpload
    )
      throw e;
    const node = await Promise.resolve()
      .then(() => client.getNode(conflict.existingNodeUid))
      .catch(() => null);
    if (node?.trashTime) {
      for await (const result of client.restoreNodes([
        conflict.existingNodeUid,
      ])) {
        if (!(result as { ok?: boolean })?.ok)
          throw new Error("the copy in the trash could not be restored");
      }
    }
    return sendRevision(conflict.existingNodeUid);
  }
}

/** The draft revision a refused new revision names, when Drive refused it for that draft ("already exists"). */
export function leftoverDraftRevision(e: unknown): string | null {
  const error = e as {
    code?: number;
    details?: { ConflictDraftRevisionID?: unknown };
  } | null;
  const draft =
    error?.code === 2500 ? error.details?.ConflictDraftRevisionID : null;
  return typeof draft === "string" && draft.length > 0 ? draft : null;
}
