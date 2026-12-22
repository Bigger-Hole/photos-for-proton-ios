// The Android/Desktop PPMLSEAL envelope, expressed in standard byte arrays.
// The caller supplies Proton's official crypto implementation for its platform.
export interface EnvelopeCrypto {
  generateSessionKey(args: any): Promise<any>;
  encryptSessionKey(args: any): Promise<any>;
  decryptSessionKey(args: any): Promise<any>;
  encryptMessage(args: any): Promise<any>;
  decryptMessage(args: any): Promise<any>;
  signMessage(args: any): Promise<any>;
  verifyMessage(args: any): Promise<any>;
}
export type EnvelopeOpened =
  | { ok: true; plain: Uint8Array }
  | { ok: false; reason: "not-envelope" | "too-new" | "wrong-key" | "damaged" };
export const ENVELOPE_CHUNK_SIZE = 4 * 1024 * 1024;
const encoder = new TextEncoder(),
  decoder = new TextDecoder();
const magic = encoder.encode("PPMLSEAL"),
  context = encoder.encode("eu.akoos.photos.mlsync.envelope");
const maxChunk = 16 * 1024 * 1024,
  maxPacket = 64 * 1024,
  maxSignature = 64 * 1024;
const equal = (a: Uint8Array, b: Uint8Array) =>
  a.length === b.length && a.every((value, index) => value === b[index]);
function join(parts: Uint8Array[]) {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}
function integer(value: number) {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setInt32(0, value, false);
  return out;
}
function header(size: number, key: Uint8Array) {
  return join([magic, integer(1), integer(size), integer(key.length), key]);
}
function manifest(head: Uint8Array, hashes: Uint8Array[]) {
  return join([context, head, integer(hashes.length), ...hashes]);
}
async function hash(bytes: Uint8Array) {
  return new Uint8Array(
    await crypto.subtle.digest("SHA-256", Uint8Array.from(bytes).buffer),
  );
}
class Reader {
  private offset = 0;
  constructor(private bytes: Uint8Array) {}
  take(count: number) {
    if (count < 0 || this.offset + count > this.bytes.length)
      throw new RangeError("short envelope");
    const result = this.bytes.subarray(this.offset, this.offset + count);
    this.offset += count;
    return result;
  }
  int() {
    const bytes = this.take(4);
    return new DataView(
      bytes.buffer,
      bytes.byteOffset,
      bytes.byteLength,
    ).getInt32(0, false);
  }
  byte() {
    return this.take(1)[0];
  }
  get done() {
    return this.offset === this.bytes.length;
  }
}
export function createSnapshotEnvelope(proxy: EnvelopeCrypto) {
  async function unwrap(bytes: Uint8Array, key: any) {
    try {
      const result = await proxy.decryptSessionKey({
        binaryMessage: bytes,
        decryptionKeys: [key],
      });
      return result?.data?.length ? result : null;
    } catch {
      return null;
    }
  }
  async function decrypt(
    bytes: Uint8Array,
    key: any,
  ): Promise<Uint8Array | null> {
    try {
      const { data } = await proxy.decryptMessage({
        binaryMessage: bytes,
        sessionKeys: key,
        format: "binary",
      });
      return Uint8Array.from(data as Uint8Array);
    } catch {
      return null;
    }
  }
  return {
    async seal(
      plain: Uint8Array,
      encryptionKey: any,
      signingKey: any,
      chunkSize = ENVELOPE_CHUNK_SIZE,
    ): Promise<Uint8Array> {
      if (!Number.isInteger(chunkSize) || chunkSize < 1 || chunkSize > maxChunk)
        throw new Error("Invalid envelope chunk size");
      const sessionKey = await proxy.generateSessionKey({
        recipientKeys: [encryptionKey],
      });
      const wrapped = Uint8Array.from(
        await proxy.encryptSessionKey({
          ...sessionKey,
          encryptionKeys: [encryptionKey],
          format: "binary",
        }),
      );
      if (!wrapped.length || wrapped.length > maxPacket)
        throw new Error("Invalid envelope key packet");
      const head = header(chunkSize, wrapped),
        parts: Uint8Array[] = [head],
        hashes: Uint8Array[] = [];
      for (let at = 0; at < plain.length; at += chunkSize) {
        const { message } = await proxy.encryptMessage({
          binaryData: plain.subarray(at, at + chunkSize),
          sessionKey,
          format: "binary",
        });
        const cipher = Uint8Array.from(message as Uint8Array);
        parts.push(new Uint8Array([1]), integer(cipher.length), cipher);
        hashes.push(await hash(cipher));
      }
      const signature = encoder.encode(
        await proxy.signMessage({
          binaryData: manifest(head, hashes),
          signingKeys: [signingKey],
          detached: true,
        }),
      );
      if (!signature.length || signature.length > maxSignature)
        throw new Error("Invalid envelope signature");
      parts.push(
        new Uint8Array([2]),
        integer(hashes.length),
        ...hashes,
        integer(signature.length),
        signature,
      );
      return join(parts);
    },
    async open(
      file: Uint8Array,
      decryptionKeys: any[],
      verificationKeys: any[],
    ): Promise<EnvelopeOpened> {
      if (
        file.length < magic.length ||
        !equal(file.subarray(0, magic.length), magic)
      )
        return { ok: false, reason: "not-envelope" };
      const reader = new Reader(file.subarray(magic.length));
      try {
        if (reader.int() !== 1) return { ok: false, reason: "too-new" };
        const chunkSize = reader.int(),
          length = reader.int();
        if (
          chunkSize < 1 ||
          chunkSize > maxChunk ||
          length < 1 ||
          length > maxPacket
        )
          return { ok: false, reason: "damaged" };
        const wrapped = reader.take(length),
          maxCipher = chunkSize + Math.floor(chunkSize / 4) + 64 * 1024;
        const candidates = decryptionKeys[Symbol.iterator]();
        async function nextKey() {
          for (
            let next = candidates.next();
            !next.done;
            next = candidates.next()
          ) {
            const key = await unwrap(wrapped, next.value);
            if (key) return key;
          }
          return null;
        }
        let key = await nextKey();
        if (!key) return { ok: false, reason: "wrong-key" };
        const hashes: Uint8Array[] = [],
          plain: Uint8Array[] = [];
        let short = false,
          tag = reader.byte();
        while (tag === 1) {
          const size = reader.int();
          if (short || size < 1 || size > maxCipher)
            return { ok: false, reason: "damaged" };
          const cipher = reader.take(size);
          let chunk = await decrypt(cipher, key);
          while (!chunk && hashes.length === 0) {
            const next = await nextKey();
            if (!next) break;
            key = next;
            chunk = await decrypt(cipher, key);
          }
          if (!chunk || !chunk.length || chunk.length > chunkSize)
            return { ok: false, reason: "damaged" };
          hashes.push(await hash(cipher));
          plain.push(chunk);
          short = chunk.length < chunkSize;
          tag = reader.byte();
        }
        if (tag !== 2 || reader.int() !== hashes.length)
          return { ok: false, reason: "damaged" };
        for (const digest of hashes)
          if (!equal(reader.take(32), digest))
            return { ok: false, reason: "damaged" };
        const signatureLength = reader.int();
        if (signatureLength < 1 || signatureLength > maxSignature)
          return { ok: false, reason: "damaged" };
        const signature = decoder.decode(reader.take(signatureLength));
        if (!reader.done) return { ok: false, reason: "damaged" };
        let verified = false;
        try {
          verified =
            (
              await proxy.verifyMessage({
                binaryData: manifest(header(chunkSize, wrapped), hashes),
                armoredSignature: signature,
                verificationKeys,
              })
            ).verificationStatus === 1;
        } catch {}
        return verified
          ? { ok: true, plain: join(plain) }
          : { ok: false, reason: "damaged" };
      } catch (error) {
        if (error instanceof RangeError)
          return { ok: false, reason: "damaged" };
        throw error;
      }
    },
  };
}
