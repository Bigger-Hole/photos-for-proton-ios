import { ThumbnailType } from "@protontech/drive-sdk";
import { addPhotosToAlbum } from "../../../../sidecar/proton/albums";
export type SelectedPhoto = {
  name: string;
  url: string;
  size: number;
  mime: string;
  sha1: string;
  width: number;
  height: number;
  captureTime: number;
  latitude: number | null;
  longitude: number | null;
  camera: string;
  small: Uint8Array;
  preview: Uint8Array;
  skipDuplicates: boolean;
  albumUid?: string;
};
/** Shared upload path for selected media and opted-in camera backup. */
export async function uploadSelectedPhoto(
  client: any,
  input: SelectedPhoto,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  const existing = input.skipDuplicates
    ? ((await client.findPhotoDuplicates(
        input.name,
        async () => input.sha1,
        signal,
      )) as string[])
    : [];
  let uid = existing[0],
    status: "uploaded" | "skipped" = uid ? "skipped" : "uploaded";
  if (!uid) {
    const metadata: Record<string, unknown> = {
      Media: { Width: input.width, Height: input.height },
    };
    if (
      input.latitude !== null &&
      input.longitude !== null &&
      Number.isFinite(input.latitude) &&
      Number.isFinite(input.longitude) &&
      Math.abs(input.latitude) <= 90 &&
      Math.abs(input.longitude) <= 180
    )
      metadata.Location = {
        Latitude: input.latitude,
        Longitude: input.longitude,
      };
    if (input.camera) metadata.Camera = { Device: input.camera.slice(0, 128) };
    const response = await fetch(input.url, { signal, cache: "no-store" });
    if (!response.ok || !response.body)
      throw new Error("Selected photo unavailable");
    const uploader = await client.getFileUploader(
      input.name,
      {
        mediaType: input.mime,
        expectedSize: input.size,
        expectedSha1: input.sha1,
        modificationTime: new Date(),
        captureTime: new Date(input.captureTime),
        additionalMetadata: metadata,
      },
      signal,
    );
    const upload = await uploader.uploadFromStream(response.body, [
      { type: ThumbnailType.Type1, thumbnail: input.small },
      { type: ThumbnailType.Type2, thumbnail: input.preview },
    ]);
    uid = (await upload.completion()).nodeUid;
  }
  signal.throwIfAborted();
  let albumFailed = false;
  if (input.albumUid) {
    try {
      albumFailed = (
        await addPhotosToAlbum(client, input.albumUid, [uid])
      ).some((row) => !row.ok && !row.already);
    } catch {
      albumFailed = true;
    }
  }
  return { uid, status, albumFailed };
}
