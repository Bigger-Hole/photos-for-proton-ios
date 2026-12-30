import * as albums from "../../../../sidecar/proton/albums";
import {
  activeRevisionOf,
  collectResults,
  nodeName,
  toMillis,
  nodeLocation,
} from "../../../../sidecar/proton/nodes";
import {
  withStallGuard,
  SDK_STALL_MS,
} from "../../../../sidecar/proton/stallGuard";
import * as sharing from "../../../../sidecar/proton/sharing";

export const ORGANISATION_METHODS = new Set([
  "getAlbums",
  "getAlbumPhotos",
  "createAlbum",
  "renameAlbum",
  "renamePhoto",
  "setAlbumCover",
  "deleteAlbum",
  "addPhotosToAlbum",
  "removePhotosFromAlbum",
  "setFavorite",
  "trashPhotos",
  "listTrashed",
  "restorePhotos",
  "deletePhotosForever",
  "emptyTrash",
  "getPhotoDetails",
  "getMetadata",
  "getShared",
  "getSharingInfo",
  "setPublicLink",
  "removePublicLink",
  "invitePeople",
  "setPersonRole",
  "resendInvitation",
  "setEditorsCanShare",
  "removePerson",
  "stopSharing",
  "listInvitations",
  "acceptInvitation",
  "declineInvitation",
]);
const uid = (value: unknown): string => {
  if (typeof value !== "string" || !value.trim() || value.length > 1024)
    throw new Error("Invalid item");
  return value;
};
const ids = (value: unknown): string[] => {
  if (!Array.isArray(value) || !value.length || value.length > 1000)
    throw new Error("Select between 1 and 1000 items");
  return [...new Set(value.map(uid))];
};
const name = (value: unknown): string => {
  const result = uid(value).trim();
  if (result.length > 255) throw new Error("Name is too long");
  return result;
};
export type MobileNodeDetails = {
  uid: string;
  name: string;
  type: string;
  captureTime: number;
  tags: number[];
  mediaType: string;
  originalSize?: number;
  size: number;
  albums: string[];
  geo: [number, number] | null;
  camera: string | null;
};
// The SDK's node shape is intentionally normalised by the same desktop readers.
export function details(node: any): MobileNodeDetails {
  const revision = activeRevisionOf(node);
  return {
    uid: node.uid,
    name: nodeName(node),
    type: node.type,
    captureTime:
      toMillis(node.photo?.captureTime) || toMillis(node.creationTime),
    tags: node.photo?.tags ?? [],
    mediaType: node.mediaType ?? "",
    originalSize: revision?.claimedSize,
    size: revision?.storageSize ?? revision?.size ?? 0,
    albums: albums.photoAlbumUids(node),
    geo: nodeLocation(node),
    camera: revision?.claimedAdditionalMetadata?.Camera?.Device ?? null,
  };
}
export function createMobileOrganisation(
  active: () => { client: any; signal: AbortSignal },
) {
  return {
    async call(method: string, params: Record<string, unknown> = {}) {
      const { client, signal } = active();
      signal.throwIfAborted();
      let result: unknown;
      switch (method) {
        case "getAlbums":
          result = await albums.listAlbums(client);
          break;
        case "getAlbumPhotos":
          result = await albums.listAlbumPhotos(client, uid(params.uid));
          break;
        case "createAlbum":
          result = await albums.createAlbum(client, name(params.name));
          break;
        case "renamePhoto": {
          const wanted = name(params.name), id = uid(params.uid);
          if (/[/\\\x00-\x1f\x7f]/.test(wanted) || wanted === "." || wanted === "..") throw new Error("Invalid picture name");
          signal.throwIfAborted();
          const node = await client.renameNode(id,wanted);
          signal.throwIfAborted();
          if (!node?.name?.ok || typeof node.name.value !== "string") throw new Error("Could not read renamed picture");
          result = {uid:id,name:node.name.value};
          break;
        }
        case "renameAlbum":
          result = await albums.renameAlbum(
            client,
            uid(params.uid),
            name(params.name),
          );
          break;
        case "setAlbumCover":
          result = await albums.setAlbumCover(
            client,
            uid(params.uid),
            uid(params.coverUid),
          );
          break;
        case "deleteAlbum":
          result = await albums.deleteAlbum(client, uid(params.uid), {
            ...(params.saveToTimeline === true ? { saveToTimeline: true } : {}),
            ...(params.force === true ? { force: true } : {}),
          });
          break;
        case "addPhotosToAlbum":
          result = await albums.addPhotosToAlbum(
            client,
            uid(params.albumUid),
            ids(params.uids),
          );
          break;
        case "removePhotosFromAlbum":
          result = await albums.removePhotosFromAlbum(
            client,
            uid(params.albumUid),
            ids(params.uids),
          );
          break;
        case "setFavorite": {
          if (typeof params.favorite !== "boolean")
            throw new Error("Choose favourite state");
          result = await collectResults(
            client.updatePhotos(
              ids(params.uids).map((nodeUid) => ({
                nodeUid,
                tagsToAdd: params.favorite ? [0] : [],
                tagsToRemove: params.favorite ? [] : [0],
              })),
              signal,
            ),
          );
          break;
        }
        case "trashPhotos":
          result = await collectResults(
            client.trashNodes(ids(params.uids), signal),
          );
          break;
        case "restorePhotos":
          result = await collectResults(
            client.restoreNodes(ids(params.uids), signal),
          );
          break;
        case "deletePhotosForever":
        case "emptyTrash": {
          const requested = ids(params.uids),
            needed = new Set(requested), present = new Set<string>();
          for await (const nodeUid of withStallGuard<string>(
            client.iterateTrashedNodeUids(signal),
            SDK_STALL_MS,
            "trash before deletion",
          )) {
            signal.throwIfAborted();
            if (needed.has(nodeUid)) present.add(nodeUid);
            if (present.size === needed.size) break;
          }
          const remaining = requested.filter((nodeUid) => present.has(nodeUid));
          const deleted = remaining.length
            ? await collectResults(client.deleteNodes(remaining, signal))
            : [];
          result = [
            ...deleted,
            ...requested
              .filter((nodeUid) => !present.has(nodeUid))
              .map((uid) => ({
                uid,
                ok: false,
                error: "Item is no longer in trash",
              })),
          ];
          break;
        }
        case "getMetadata": {
          const found: MobileNodeDetails[] = [];
          for await (const node of withStallGuard<any>(
            client.iterateNodes(ids(params.uids), signal),
            SDK_STALL_MS,
            "photo metadata",
          )) {
            signal.throwIfAborted();
            if (node.uid && !node.missingUid) found.push(details(node));
          }
          result = found;
          break;
        }
        case "getPhotoDetails":
          result = details(await client.getNode(uid(params.uid)));
          break;
        case "listTrashed":
        case "getShared": {
          const wanted: string[] = [];
          const iterator =
            method === "listTrashed"
              ? client.iterateTrashedNodeUids(signal)
              : params.withMe === true
                ? client.iterateSharedWithMeNodeUids(signal)
                : client.iterateSharedNodeUids(signal);
          for await (const nodeUid of withStallGuard<string>(
            iterator,
            SDK_STALL_MS,
            method,
          )) {
            signal.throwIfAborted();
            wanted.push(nodeUid);
          }
          const nodes: MobileNodeDetails[] = [];
          for (let offset = 0; offset < wanted.length; offset += 50) {
            for await (const node of withStallGuard<any>(
              client.iterateNodes(wanted.slice(offset, offset + 50), signal),
              SDK_STALL_MS,
              "nodes",
            )) {
              signal.throwIfAborted();
              if (node?.uid && !node.missingUid) nodes.push(details(node));
            }
          }
          result = nodes.sort((a, b) => b.captureTime - a.captureTime);
          break;
        }
        case "getSharingInfo":
          result = await sharing.getSharingInfo(client, uid(params.uid));
          break;
        case "setPublicLink":
          result = await sharing.setPublicLink(
            client,
            uid(params.uid),
            params.options as sharing.PublicLinkOptions,
          );
          break;
        case "removePublicLink":
          result = await sharing.removePublicLink(client, uid(params.uid));
          break;
        case "invitePeople":
          result = await sharing.invitePeople(
            client,
            uid(params.uid),
            params.emails,
            params.role,
            params.message,
          );
          break;
        case "resendInvitation":
          result = await sharing.resendInvitation(
            client,
            uid(params.uid),
            params.invitationUid,
          );
          break;
        case "setEditorsCanShare":
          result = await sharing.setEditorsCanShare(
            client,
            uid(params.uid),
            params.on,
          );
          break;
        case "setPersonRole":
          result = await sharing.setPersonRole(
            client,
            uid(params.uid),
            params.email,
            params.role,
          );
          break;
        case "removePerson":
          result = await sharing.removePerson(
            client,
            uid(params.uid),
            params.email,
          );
          break;
        case "stopSharing":
          result = await sharing.stopSharing(client, uid(params.uid));
          break;
        case "listInvitations":
          result = await sharing.listInvitations(client);
          break;
        case "acceptInvitation":
          await sharing.acceptInvitation(client, uid(params.uid));
          result = { ok: true };
          break;
        case "declineInvitation":
          await sharing.declineInvitation(client, uid(params.uid));
          result = { ok: true };
          break;
        default:
          throw new Error("Unknown organisation action");
      }
      signal.throwIfAborted();
      return result;
    },
  };
}
