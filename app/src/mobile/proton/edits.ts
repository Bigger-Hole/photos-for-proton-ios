import { PhotoTag, ThumbnailType } from "@protontech/drive-sdk";
import {
  addPhotosToAlbum,
  photoAlbumUids,
} from "../../../../sidecar/proton/albums";
import { collectResults } from "../../../../sidecar/proton/nodes";
import type { MobileCollections } from "./collections";
export type MobileEditUpload = {
  uid?: string;
  albumUid?: string;
  name: string;
  url: string;
  size: number;
  baseRevision?: string;
  mime: "image/jpeg" | "image/png" | "image/heic" | "video/mp4";
  width: number;
  height: number;
  captureTime: number | null;
  latitude: number | null;
  longitude: number | null;
  camera: string | null;
  small: Uint8Array;
  preview: Uint8Array;
  strip: boolean;
  mode: "copy" | "replace";
};
/** The SDK encrypts the file stream and verifies its exact byte count before committing. */
export async function saveMobileEdit(
  client: any,
  state: MobileCollections,
  input: MobileEditUpload,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const original = input.uid ? await client.getNode(input.uid) : null;
  if (
    input.baseRevision &&
    original?.activeRevision?.uid !== input.baseRevision
  )
    throw new Error("The original changed. Reopen it before saving.");
  if (original?.trashTime) throw new Error("The original is in the trash");
  if (input.mode !== "copy")
    throw new Error("Replacement saves are not available yet");
  const tags: number[] = (original?.photo?.tags ?? []).filter((tag: number) =>
    [
      PhotoTag.Favorites,
      PhotoTag.Screenshots,
      PhotoTag.Selfies,
      PhotoTag.Portraits,
      PhotoTag.Panoramas,
    ].includes(tag),
  );
  if (input.mime === "video/mp4") tags.push(PhotoTag.Videos);
  const albums = [
    ...new Set<string>([
      ...photoAlbumUids(original),
      ...(input.albumUid ? [input.albumUid] : []),
    ]),
  ];
  const metadata: Record<string, unknown> = {
    Media: { Width: input.width, Height: input.height },
  };
  if (
    !input.strip &&
    input.latitude !== null &&
    input.longitude !== null &&
    Math.abs(input.latitude) <= 90 &&
    Math.abs(input.longitude) <= 180
  )
    metadata.Location = {
      Latitude: input.latitude,
      Longitude: input.longitude,
    };
  if (!input.strip && input.camera)
    metadata.Camera = { Device: input.camera.slice(0, 128) };
  const captureTime =
    input.captureTime && Number.isFinite(input.captureTime)
      ? new Date(input.captureTime)
      : new Date();
  const safeName =
    input.name
      .replace(/[\\/\u0000-\u001f]/g, "_")
      .slice(0, 150)
      .replace(/\.[^.]*$/, "") || "photo";
  const suffix = `${new Date().toISOString().replace(/[:.]/g, "-")}_${crypto.randomUUID().slice(0, 8)}`;
  const extensions = { "image/jpeg": "jpg", "image/png": "png", "image/heic": "heic", "video/mp4": "mp4" };
  const name = `${safeName}_edited_${suffix}.${extensions[input.mime]}`;
  const response = await fetch(input.url, { signal, cache: "no-store" });
  if (!response.ok || !response.body)
    throw new Error("Edited image unavailable");
  const uploader = await client.getFileUploader(
    name,
    {
      mediaType: input.mime,
      expectedSize: input.size,
      modificationTime: new Date(),
      captureTime,
      tags,
      additionalMetadata: metadata,
    },
    signal,
  );
  const controller = await uploader.uploadFromStream(response.body, [
    { type: ThumbnailType.Type1, thumbnail: input.small },
    { type: ThumbnailType.Type2, thumbnail: input.preview },
  ]);
  const saved = await controller.completion();
  signal.throwIfAborted();
  const newUid = saved.nodeUid as string;
  // Seal privacy before any normal timeline can publish the new node. Failed protection rolls back the new copy.
  try {
    if (input.uid && state.isHiddenPhoto(input.uid))
      await state.hide("photos", [newUid], true);
    if (input.uid)
      await state.setPhotoLabels([newUid], state.photoLabels(input.uid));
  } catch (error) {
    await collectResults(client.trashNodes([newUid], signal)).catch(() => {});
    throw error;
  }
  let albumFailed = false;
  for (const albumUid of albums) {
    try {
      const result = await addPhotosToAlbum(client, albumUid, [newUid]);
      if (result.some((row) => !row.ok && !row.already)) albumFailed = true;
    } catch {
      albumFailed = true;
    }
  }

  return {
    uid: newUid,
    mode: "copy" as const,
    ...(albumFailed ? { albumFailed: true as const } : {}),
  };
}
