import { createSHA256 } from 'hash-wasm';
import { z } from 'zod';
import { lockedTagSchema } from '../api/locked';
import {
  concat,
  LockedKeyError,
  openFile,
  sha256,
  utf8,
  type FolderKeys,
  type Key,
  type LockedFileMeta,
} from './crypto';

/**
 * One locked file in S3 (`<fileId>.mvlk`):
 *
 *   "MVLK" · version (1 byte) · header length (4 bytes, big-endian) · header JSON
 *   chunk 0 · chunk 1 · … · chunk n-1     each AES-GCM(4 MiB of the file) + 16-byte tag
 *
 * Chunk i is encrypted with the file's own key, nonce = i, and additional data =
 * SHA-256(everything before chunk 0) ‖ i ‖ (1 if it is the last chunk). So a chunk can't be
 * moved, dropped, repeated or taken from another file, the end can't be cut off, and the
 * header can't be changed, without decryption failing. The same file key and header always
 * give the same bytes, which is what lets an interrupted upload carry on where it stopped.
 *
 * A file key is used for only one content (its dedup tag names the content), and a browser
 * `File` can't be read once the file on disk changes, so a nonce never covers two plaintexts.
 */

type Bytes = Uint8Array<ArrayBuffer>;

/** WebCrypto wants bytes backed by a plain ArrayBuffer; Node's Buffers and browser reads already are. */
const owned = (bytes: Uint8Array): Bytes =>
  bytes.buffer instanceof ArrayBuffer ? (bytes as Bytes) : Uint8Array.from(bytes);

const MAGIC = utf8('MVLK');
const VERSION = 1;
const FIXED_BYTES = MAGIC.length + 1 + 4;
const TAG_BYTES = 16;
const MAX_HEADER_BYTES = 64 * 1024;

export const LOCKED_CHUNK_BYTES = 4 * 1024 * 1024;
/** 16 MiB of file per upload part; more when a file would need over 9,000 parts. */
const CHUNKS_PER_PART = 4;
const MAX_PARTS = 9000;

export const lockedHeaderSchema = z
  .object({
    v: z.literal(1),
    folderId: z.uuid(),
    fileId: z.uuid(),
    tag: lockedTagSchema,
    chunkSize: z
      .number()
      .int()
      .min(64 * 1024)
      .max(64 * 1024 * 1024),
    size: z.number().int().nonnegative(),
    wrappedKey: z.string().min(1).max(200),
    meta: z.string().min(1).max(16_384),
  })
  .strict();
export type LockedHeader = z.infer<typeof lockedHeaderSchema>;

/** Everything before the first chunk. The key order is fixed, so client and server agree on the bytes. */
export function lockedPrefix(header: Omit<LockedHeader, 'v' | 'chunkSize'> & { chunkSize?: number }): Bytes {
  const ordered: LockedHeader = {
    v: 1,
    folderId: header.folderId,
    fileId: header.fileId,
    tag: header.tag,
    chunkSize: header.chunkSize ?? LOCKED_CHUNK_BYTES,
    size: header.size,
    wrappedKey: header.wrappedKey,
    meta: header.meta,
  };
  const json = utf8(JSON.stringify(ordered));
  const fixed = new Uint8Array(FIXED_BYTES);
  fixed.set(MAGIC, 0);
  fixed[MAGIC.length] = VERSION;
  new DataView(fixed.buffer).setUint32(MAGIC.length + 1, json.length);
  return concat(fixed, json);
}

export interface LockedLayout {
  prefixBytes: number;
  chunkSize: number;
  chunkCount: number;
  /** The whole encrypted object. */
  objectSize: number;
  chunksPerPart: number;
  /** 1 means a single PUT. */
  partCount: number;
}

/** How big the encrypted object is and how it is split into upload parts. Client and server both use this. */
export function lockedLayout(
  prefixBytes: number,
  size: number,
  chunkSize = LOCKED_CHUNK_BYTES,
): LockedLayout {
  const chunkCount = Math.max(1, Math.ceil(size / chunkSize));
  const chunksPerPart = Math.max(CHUNKS_PER_PART, Math.ceil(chunkCount / MAX_PARTS));
  return {
    prefixBytes,
    chunkSize,
    chunkCount,
    objectSize: prefixBytes + size + TAG_BYTES * chunkCount,
    chunksPerPart,
    partCount: Math.ceil(chunkCount / chunksPerPart),
  };
}

/** Which chunks, and which bytes of the file, go into upload part `partNumber` (from 1). */
export function lockedPart(layout: LockedLayout, size: number, partNumber: number) {
  if (!Number.isInteger(partNumber) || partNumber < 1 || partNumber > layout.partCount)
    throw new RangeError(`There is no part ${partNumber}`);
  const firstChunk = (partNumber - 1) * layout.chunksPerPart;
  const endChunk = Math.min(layout.chunkCount, firstChunk + layout.chunksPerPart);
  return {
    firstChunk,
    endChunk,
    plainStart: Math.min(size, firstChunk * layout.chunkSize),
    plainEnd: Math.min(size, endChunk * layout.chunkSize),
  };
}

function chunkNonce(index: number): Bytes {
  const nonce = new Uint8Array(12);
  new DataView(nonce.buffer).setBigUint64(4, BigInt(index));
  return nonce;
}

function chunkContext(prefixHash: Uint8Array, index: number, last: boolean): Bytes {
  const context = new Uint8Array(prefixHash.length + 5);
  context.set(prefixHash, 0);
  const view = new DataView(context.buffer);
  view.setUint32(prefixHash.length, index);
  view.setUint8(prefixHash.length + 4, last ? 1 : 0);
  return context;
}

/** Encrypts a file, one upload part at a time; `read(start, end)` gives those bytes of the file. */
export class LockedObjectWriter {
  private constructor(
    private readonly fileKey: Key,
    readonly header: LockedHeader,
    readonly prefix: Bytes,
    private readonly prefixHash: Bytes,
    readonly layout: LockedLayout,
  ) {}

  static async create(fileKey: Key, header: Parameters<typeof lockedPrefix>[0]): Promise<LockedObjectWriter> {
    const prefix = lockedPrefix(header);
    const parsed = parseHeader(prefix);
    return new LockedObjectWriter(
      fileKey,
      parsed,
      prefix,
      await sha256(prefix),
      lockedLayout(prefix.length, parsed.size, parsed.chunkSize),
    );
  }

  async part(
    partNumber: number,
    read: (start: number, end: number) => Uint8Array | Promise<Uint8Array>,
  ): Promise<Bytes> {
    const { size } = this.header;
    const { firstChunk, endChunk, plainStart, plainEnd } = lockedPart(this.layout, size, partNumber);
    const plain = owned(await read(plainStart, plainEnd));
    if (plain.length !== plainEnd - plainStart)
      throw new Error('The file changed or could not be read while it was being encrypted.');
    const pieces: Uint8Array[] = partNumber === 1 ? [this.prefix] : [];
    for (let index = firstChunk; index < endChunk; index += 1) {
      const start = index * this.layout.chunkSize - plainStart;
      const chunk = plain.subarray(start, Math.min(plain.length, start + this.layout.chunkSize));
      const sealed = await globalThis.crypto.subtle.encrypt(
        {
          name: 'AES-GCM',
          iv: chunkNonce(index),
          additionalData: chunkContext(this.prefixHash, index, index === this.layout.chunkCount - 1),
        },
        this.fileKey,
        chunk,
      );
      pieces.push(new Uint8Array(sealed));
    }
    return concat(...pieces);
  }
}

function parseHeader(prefix: Uint8Array): LockedHeader {
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(prefix.subarray(FIXED_BYTES)));
  } catch {
    throw new LockedKeyError('This isn’t a locked-folder file, or it is damaged.');
  }
  const parsed = lockedHeaderSchema.safeParse(json);
  if (!parsed.success) throw new LockedKeyError('This locked-folder file has a header this app can’t read.');
  return parsed.data;
}

/** How long the prefix is, once its first 9 bytes are known; null if this isn't a locked-folder file. */
export function lockedPrefixLength(start: Uint8Array): number | null {
  if (start.length < FIXED_BYTES || MAGIC.some((byte, index) => start[index] !== byte)) return null;
  if (start[MAGIC.length] !== VERSION) return null;
  const length = new DataView(start.buffer, start.byteOffset, start.byteLength).getUint32(MAGIC.length + 1);
  return length > 0 && length <= MAX_HEADER_BYTES ? FIXED_BYTES + length : null;
}

/** Reads a locked file's header without any key: what `rebuild` and the integrity check use. */
export function readLockedHeader(prefix: Uint8Array): LockedHeader {
  const length = lockedPrefixLength(prefix);
  if (length === null || prefix.length < length)
    throw new LockedKeyError('This isn’t a locked-folder file, or it is damaged.');
  return parseHeader(prefix.subarray(0, length));
}

/** A queue of byte arrays that can give back exactly n bytes, without copying everything each time. */
class ByteQueue {
  private parts: Bytes[] = [];
  length = 0;

  push(bytes: Uint8Array): void {
    if (bytes.length === 0) return;
    this.parts.push(owned(bytes));
    this.length += bytes.length;
  }

  peek(count: number): Bytes {
    return this.read(count, false);
  }

  take(count: number): Bytes {
    return this.read(count, true);
  }

  private read(count: number, remove: boolean): Bytes {
    if (count > this.length) throw new RangeError('not enough bytes');
    const first = this.parts[0];
    let out: Bytes;
    if (first && first.length >= count) out = first.subarray(0, count);
    else {
      out = new Uint8Array(count);
      let offset = 0;
      for (const part of this.parts) {
        const piece = part.subarray(0, Math.min(part.length, count - offset));
        out.set(piece, offset);
        offset += piece.length;
        if (offset === count) break;
      }
    }
    if (remove) {
      let left = count;
      while (left > 0) {
        const head = this.parts[0]!;
        if (head.length <= left) {
          this.parts.shift();
          left -= head.length;
        } else {
          this.parts[0] = head.subarray(left);
          left = 0;
        }
      }
      this.length -= count;
    }
    return out;
  }
}

/**
 * Decrypts a locked file as it streams in. `push` returns the file's bytes as each chunk
 * checks out; `finish` fails unless every chunk came, in order, and the SHA-256 matches.
 */
export class LockedObjectReader {
  private readonly queue = new ByteQueue();
  private hasher: Awaited<ReturnType<typeof createSHA256>> | null = null;
  private prefixHash: Bytes | null = null;
  private fileKey: Key | null = null;
  private next = 0;
  private chunkCount = 0;
  header: LockedHeader | null = null;
  meta: LockedFileMeta | null = null;

  constructor(
    private readonly keys: FolderKeys,
    private readonly expected: { fileId?: string } = {},
  ) {}

  async push(bytes: Uint8Array): Promise<Bytes[]> {
    this.queue.push(bytes);
    const out: Bytes[] = [];
    if (!this.header && !(await this.readPrefix())) return out;
    const header = this.header!;
    while (this.next < this.chunkCount) {
      const plainLength = Math.min(header.chunkSize, header.size - this.next * header.chunkSize);
      if (this.queue.length < plainLength + TAG_BYTES) break;
      const sealed = this.queue.take(plainLength + TAG_BYTES);
      let plain: Bytes;
      try {
        plain = new Uint8Array(
          await globalThis.crypto.subtle.decrypt(
            {
              name: 'AES-GCM',
              iv: chunkNonce(this.next),
              additionalData: chunkContext(this.prefixHash!, this.next, this.next === this.chunkCount - 1),
            },
            this.fileKey!,
            sealed,
          ),
        );
      } catch {
        throw new LockedKeyError(`Part ${this.next + 1} of this file has been changed or damaged.`);
      }
      this.hasher!.update(plain);
      out.push(plain);
      this.next += 1;
    }
    if (this.next === this.chunkCount && this.queue.length > 0)
      throw new LockedKeyError('This file has extra bytes after its end.');
    return out;
  }

  private async readPrefix(): Promise<boolean> {
    if (this.queue.length < FIXED_BYTES) return false;
    const length = lockedPrefixLength(this.queue.peek(FIXED_BYTES));
    if (length === null) throw new LockedKeyError('This isn’t a locked-folder file, or it is damaged.');
    if (this.queue.length < length) return false;
    const prefix = Uint8Array.from(this.queue.take(length));
    const header = parseHeader(prefix);
    if (header.folderId !== this.keys.folderId)
      throw new LockedKeyError('This file belongs to a different locked folder.');
    if (this.expected.fileId && header.fileId !== this.expected.fileId)
      throw new LockedKeyError('This isn’t the file that was asked for.');
    const opened = await openFile(this.keys, header.fileId, header.wrappedKey, header.meta);
    if (opened.meta.size !== header.size)
      throw new LockedKeyError('This file’s size doesn’t match its header.');
    this.fileKey = opened.fileKey;
    this.meta = opened.meta;
    this.prefixHash = await sha256(prefix);
    this.chunkCount = lockedLayout(length, header.size, header.chunkSize).chunkCount;
    this.hasher = await createSHA256();
    this.header = header;
    return true;
  }

  finish(): { header: LockedHeader; meta: LockedFileMeta } {
    if (!this.header || this.next < this.chunkCount)
      throw new LockedKeyError('This file is incomplete: it ends early.');
    if (this.hasher!.digest('hex') !== this.meta!.sha256)
      throw new LockedKeyError('This file decrypted, but its checksum doesn’t match.');
    return { header: this.header, meta: this.meta! };
  }
}

/** The whole object at once: for small files and tests. */
export async function decryptLockedObject(
  keys: FolderKeys,
  object: Uint8Array,
  expected: { fileId?: string } = {},
): Promise<{ header: LockedHeader; meta: LockedFileMeta; plain: Bytes }> {
  const reader = new LockedObjectReader(keys, expected);
  const plain = concat(...(await reader.push(object)));
  return { ...reader.finish(), plain };
}
