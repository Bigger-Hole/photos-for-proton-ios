import { nodeName, toMillis } from "../../../../sidecar/proton/nodes";
export type DriveImportNode = { uid: string; name: string; folder: boolean; mime: string; captureTime?: number };
export const supportedDriveMedia = (mime: string) => /^(image\/(jpeg|png|heic|heif|webp|gif|tiff)|video\/(mp4|quicktime))$/.test(mime);
/** SDK iterator retains its server cursor; each UI page is bounded. */
export async function drivePage(iterator: AsyncIterator<any>, signal: AbortSignal, browse = false) {
  const items: DriveImportNode[] = [];
  for (let index = 0; index < 60; index++) {
    signal.throwIfAborted();
    const next = await iterator.next();
    signal.throwIfAborted();
    if (next.done) return { items, done: true };
    const node = next.value;
    const mime = node.mediaType ?? "";
    if (browse && (node.type === "folder" || /^(image|video)\//.test(mime))) {
      const captureTime = toMillis(node.photo?.captureTime)
        || toMillis(node.activeRevision?.claimedModificationTime)
        || toMillis(node.folder?.claimedModificationTime)
        || toMillis(node.creationTime) || toMillis(node.modificationTime) || 0;
      items.push({ uid: node.uid, name: nodeName(node), folder: node.type === "folder", mime, captureTime });
      continue;
    }
    if (node.type === "folder" || supportedDriveMedia(node.mediaType ?? "")) items.push({ uid: node.uid, name: nodeName(node), folder: node.type === "folder", mime: node.mediaType ?? "" });
  }
  return { items, done: false };
}
