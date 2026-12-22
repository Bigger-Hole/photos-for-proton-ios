import type { ProtonDriveAccount } from "@protontech/drive-sdk";
import { nodeName, activeRevisionOf } from "../../../../sidecar/proton/nodes";
import {
  SDK_STALL_MS,
  withStallGuard,
} from "../../../../sidecar/proton/stallGuard";
import {
  createSnapshotEnvelope,
  type EnvelopeOpened,
} from "../../../../shared/proton/envelope";
import { saveSnapshotCopy } from "../../../../shared/proton/copyUpload";
import {
  readHiddenCopy,
  readLabelCopy,
  readAlbumOrderCopy,
  readSettingsCopy,
  writeSettingsCopy,
  type SettingsCopy,
  writeHiddenCopy,
  writeLabelCopy,
  writeAlbumOrderCopy,
  type HiddenCopy,
  type LabelCopy,
  type AlbumOrderCopy,
} from "../../../../shared/proton/jsonSnapshots";
import type { CollectionKind, MobileCollections } from "./collections";
export class CollectionPrivacyError extends Error {
  constructor() {
    super("Saved privacy data could not be verified");
    this.name = "CollectionPrivacyError";
  }
}
const folders = {
  labels: "Labels",
  hidden: "Hidden",
  "album-order": "Album order",
  "settings-sync": "Settings",
} as const;
const prefixes = {
  labels: ["labels", "pfplb"],
  hidden: ["hidden", "pfphd"],
  "album-order": ["album-order", "pfpao"],
  "settings-sync": ["settings", "pfpst"],
} as const;
const copyLimit = 32 * 1024 * 1024;
async function childFolder(
  client: any,
  parent: string,
  name: string,
  signal: AbortSignal,
): Promise<any | null> {
  for await (const node of withStallGuard<any>(
    client.iterateFolderChildren(parent, signal),
    SDK_STALL_MS,
    "collection folder",
  )) {
    signal.throwIfAborted();
    if (node?.type === "folder" && !node.trashTime && nodeName(node) === name)
      return node;
  }
  return null;
}
async function download(
  client: any,
  node: any,
  signal: AbortSignal,
): Promise<Uint8Array> {
  signal.throwIfAborted();
  const revision = activeRevisionOf(node);
  if ((revision?.storageSize ?? revision?.size ?? 0) > copyLimit)
    throw new CollectionPrivacyError();
  const abort = new AbortController(),
    cancel = () => abort.abort(signal.reason);
  signal.addEventListener("abort", cancel, { once: true });
  let size = 0;
  const chunks: Uint8Array[] = [];
  try {
    signal.throwIfAborted();
    const downloader = await client.getFileDownloader(node.uid, abort.signal);
    await downloader
      .downloadToStream(
        new WritableStream<Uint8Array>({
          write(bytes) {
            signal.throwIfAborted();
            size += bytes.byteLength;
            if (size > copyLimit) throw new CollectionPrivacyError();
            chunks.push(bytes.slice());
          },
        }),
      )
      .completion();
    signal.throwIfAborted();
    const data = new Uint8Array(size);
    let at = 0;
    for (const bytes of chunks) {
      data.set(bytes, at);
      at += bytes.length;
    }
    return data;
  } catch (error) {
    abort.abort();
    throw error;
  } finally {
    signal.removeEventListener("abort", cancel);
  }
}
export async function loadCollectionCopies(
  client: any,
  envelope: {
    open(
      file: Uint8Array,
      decryptionKeys: any[],
      verificationKeys: any[],
    ): Promise<EnvelopeOpened>;
  },
  keys: any[],
  signal: AbortSignal,
  onHiddenReady?: (copies: HiddenCopy[]) => Promise<void>,
) {
  const result: {
    labels: LabelCopy[];
    hidden: HiddenCopy[];
    albumOrders: AlbumOrderCopy[];
    settings: SettingsCopy[];
  } = { labels: [], hidden: [], albumOrders: [], settings: [] };
  signal.throwIfAborted();
  const root = await client.getMyFilesRootFolder();
  const app = await childFolder(client, root.uid, "Photos for Proton", signal);
  if (!app) {
    await onHiddenReady?.(result.hidden);
    return result;
  }
  for (const kind of [
    "hidden",
    "labels",
    "album-order",
    "settings-sync",
  ] as const) {
    const folder = await childFolder(client, app.uid, folders[kind], signal);
    if (!folder) {
      if (kind === "hidden") await onHiddenReady?.(result.hidden);
      continue;
    }
    const [prefix, suffix] = prefixes[kind];
    const pattern = new RegExp(
      `^${prefix}-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\\.${suffix}$`,
    );
    for await (const node of withStallGuard<any>(
      client.iterateFolderChildren(folder.uid, signal),
      SDK_STALL_MS,
      "collection copies",
    )) {
      signal.throwIfAborted();
      if (
        node?.type !== "file" ||
        node.trashTime ||
        !pattern.test(nodeName(node))
      )
        continue;
      const opened = await envelope.open(
        await download(client, node, signal),
        keys,
        keys,
      );
      signal.throwIfAborted();
      if (!opened.ok) throw new CollectionPrivacyError();
      try {
        if (kind === "hidden") result.hidden.push(readHiddenCopy(opened.plain));
        else if (kind === "labels")
          result.labels.push(readLabelCopy(opened.plain));
        else if (kind === "settings-sync")
          result.settings.push(readSettingsCopy(opened.plain));
        else {
          const copy = readAlbumOrderCopy(opened.plain);
          if (!copy) throw new CollectionPrivacyError();
          result.albumOrders.push(copy);
        }
      } catch {
        throw new CollectionPrivacyError();
      }
    }
    if (kind === "hidden") await onHiddenReady?.(result.hidden);
  }
  return result;
}
export async function collectionKeys(account: ProtonDriveAccount) {
  const keys: any[] = [];
  for (const address of await account.getOwnAddresses()) {
    const own = [...address.keys],
      primary = own.splice(address.primaryKeyIndex ?? 0, 1);
    keys.push(
      ...primary.map((value) => value.key),
      ...own.map((value) => value.key),
    );
  }
  return keys;
}
export async function uploadPendingCollections(
  state: MobileCollections,
  client: any,
  account: ProtonDriveAccount,
  envelope: ReturnType<typeof createSnapshotEnvelope>,
  signal: AbortSignal,
) {
  const address = await account.getOwnPrimaryAddress(),
    key = address.keys[address.primaryKeyIndex ?? 0]?.key;
  if (!key) throw new Error("Account signing key unavailable");
  const saved: CollectionKind[] = [];
  for (const kind of state.pending()) {
    signal.throwIfAborted();
    const value = state.forUpload(kind);
    const plain =
      kind === "hidden"
        ? writeHiddenCopy(value.copy as HiddenCopy)
        : kind === "labels"
          ? writeLabelCopy(value.copy as LabelCopy)
          : kind === "settings-sync"
            ? writeSettingsCopy(value.copy as SettingsCopy)
            : writeAlbumOrderCopy(value.copy as AlbumOrderCopy);
    const sealed = await envelope.seal(plain, key, key);
    signal.throwIfAborted();
    const [prefix, suffix] = prefixes[kind];
    await saveSnapshotCopy(
      client,
      folders[kind],
      `${prefix}-${state.deviceId}.${suffix}`,
      sealed,
      new Date(),
    );
    signal.throwIfAborted();
    await state.markSynced(kind, value.revision);
    saved.push(kind);
  }
  return saved;
}
