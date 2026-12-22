const decodeHash = (base64: string) => Uint8Array.from(atob(base64), (byte) => byte.charCodeAt(0));

/** A revision's block hashes, by block index, from a listing whose manifest signature checked out. */
export type SignedBlocks = Map<number, string>;

export const isIntegrityError = (error: unknown) => {
  const name = (error as { name?: unknown } | null)?.name;
  return name === "IntegrityError" || name === "SignatureVerificationError";
};

/** An error by the name the SDK gives a block that does not match its file's signed list. */
function blockMismatch(index: number): Error {
  const error = new Error(`block ${index} does not match the file's signed block list`);
  error.name = "IntegrityError";
  return error;
}

/**
 * True for a downloader with what a checked ranged read uses. These are not the SDK's public
 * interface: a release that moves them reads the file the whole way instead.
 */
export function checkableInRanges(d: any): boolean {
  const sizes = d?.revision?.claimedBlockSizes;
  return (
    typeof d?.getSeekableStream === "function" &&
    typeof d.downloadBlockData === "function" &&
    typeof d.apiService?.iterateRevisionBlocks === "function" &&
    typeof d.apiService?.getRevisionBlockToken === "function" &&
    typeof d.cryptoService?.verifyManifest === "function" &&
    typeof d.revision?.uid === "string" &&
    !!d.nodeKey?.key &&
    Array.isArray(sizes) &&
    sizes.length > 0
  );
}

/** The revision's block list with its manifest signature checked, as the SDK checks it after a whole download. */
/** Pages of the block list read side by side: Drive gives 20 blocks a page, so a 5 GB file is some 65 pages. */
export const BLOCK_LIST_LANES = 8;
const BLOCKS_PAGE = 20;

/** The first block index of each lane over `count` blocks, the last entry one past the end; whole pages each. */
export function blockListLanes(count: number, lanes = BLOCK_LIST_LANES): number[] {
  const pages = Math.max(1, Math.ceil(count / BLOCKS_PAGE));
  const perLane = Math.ceil(pages / Math.min(lanes, pages)) * BLOCKS_PAGE;
  const starts: number[] = [];
  for (let from = 1; from <= count; from += perLane) starts.push(from);
  return [...(starts.length ? starts : [1]), count + 1];
}

export async function signedBlockList(d: any, signal: AbortSignal): Promise<SignedBlocks> {
  const starts = blockListLanes(d.revision.claimedBlockSizes.length);
  let signature: string | undefined;
  const thumbnails: Uint8Array[] = [];
  const lane = async (from: number, to: number) => {
    const found: [number, string][] = [];
    for await (const block of d.apiService.iterateRevisionBlocks(d.revision.uid, signal, from)) {
      if (block.type === "manifestSignature") {
        if (from === 1) signature = block.armoredManifestSignature;
      } else if (block.type !== "block") {
        if (from === 1) thumbnails.push(decodeHash(block.base64sha256Hash));
      } else if (block.index >= to) {
        break;
      } else if (block.index >= from) {
        found.push([block.index, block.base64sha256Hash]);
      }
    }
    return found;
  };
  const lanes = await Promise.all(starts.slice(0, -1).map((from, i) => lane(from, i === starts.length - 2 ? Infinity : starts[i + 1])));
  // The listing stops quietly when aborted: a short list is no verdict on the file.
  if (signal.aborted) throw new Error("AbortError");
  const blocks: SignedBlocks = new Map(lanes.flat());
  const manifest = [...thumbnails, ...lanes.flat().map(([, hash]) => decodeHash(hash))];
  await d.cryptoService.verifyManifest(d.revision, d.nodeKey.key, manifest, signature);
  return blocks;
}

/**
 * Makes the downloader's ranged reads check each encrypted block against `signed` before it is
 * decrypted, rather than against the hash its own block lookup brings (or nothing, as the SDK's
 * ranged read does), and calls `onMismatch` on the first block that does not match.
 */
export function checkBlocksAgainst(d: any, signed: SignedBlocks, onMismatch: () => void): void {
  const api = d.apiService;
  d.apiService = Object.create(api, {
    getRevisionBlockToken: {
      value: async (revisionUid: string, index: number, signal?: AbortSignal) => {
        const block = await api.getRevisionBlockToken(revisionUid, index, signal);
        const hash = signed.get(index);
        if (!hash) {
          onMismatch();
          throw blockMismatch(index);
        }
        return { ...block, base64sha256Hash: hash };
      },
    },
  });
  const download = d.downloadBlockData.bind(d);
  d.downloadBlockData = async (block: unknown, _ignoreIntegrity: boolean, keys: unknown, onProgress?: unknown) => {
    try {
      return await download(block, false, keys, onProgress);
    } catch (error) {
      if (isIntegrityError(error)) onMismatch();
      throw error;
    }
  };
}
