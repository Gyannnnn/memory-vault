import { describe, expect, it } from 'vitest';
import { lockedKeyBundleSchema } from '../api/locked';
import {
  changePassphrase,
  concat,
  createFolderKeys,
  dedupTag,
  formatRecoveryKey,
  LockedKeyError,
  newRecoveryKey,
  openFile,
  openThumb,
  parseRecoveryKey,
  randomBytes,
  sealFile,
  sealThumb,
  sha256,
  toHex,
  unlockWithPassphrase,
  unlockWithRecoveryKey,
  type FolderKeys,
} from './crypto';
import {
  decryptLockedObject,
  LOCKED_CHUNK_BYTES,
  lockedLayout,
  lockedPart,
  LockedObjectReader,
  LockedObjectWriter,
  readLockedHeader,
} from './object';

// The smallest work factor the schema allows, so the tests stay quick.
const FAST = { memoryKiB: 19_456, iterations: 2, parallelism: 1 };
const SMALL_CHUNK = 64 * 1024;

const randomUUID = () => globalThis.crypto.randomUUID();
const sha256Hex = async (bytes: Uint8Array) => toHex(await sha256(Uint8Array.from(bytes)));

async function newFolder(passphrase = 'correct horse battery staple') {
  const folderId = randomUUID();
  return { folderId, passphrase, ...(await createFolderKeys(folderId, passphrase, FAST)) };
}

async function encrypt(
  keys: FolderKeys,
  plain: Uint8Array,
  options: { chunkSize?: number; fileId?: string; sha256?: string } = {},
) {
  const fileId = options.fileId ?? randomUUID();
  const sha256 = options.sha256 ?? (await sha256Hex(plain));
  const sealed = await sealFile(keys, fileId, {
    name: 'IMG_0001.jpg',
    type: 'image/jpeg',
    size: plain.length,
    sha256,
  });
  const writer = await LockedObjectWriter.create(sealed.fileKey, {
    folderId: keys.folderId,
    fileId,
    tag: await dedupTag(keys, sha256),
    size: plain.length,
    wrappedKey: sealed.wrappedKey,
    meta: sealed.meta,
    ...(options.chunkSize ? { chunkSize: options.chunkSize } : {}),
  });
  const parts: Uint8Array[] = [];
  for (let part = 1; part <= writer.layout.partCount; part += 1)
    parts.push(await writer.part(part, (start, end) => plain.subarray(start, end)));
  const object = concat(...parts);
  return { fileId, sealed, writer, parts, object: new Uint8Array(object) };
}

describe('folder keys', () => {
  it('opens with the passphrase and with the recovery key, to the same key', async () => {
    const folder = await newFolder();
    expect(lockedKeyBundleSchema.parse(folder.bundle)).toEqual(folder.bundle);
    const byPassphrase = await unlockWithPassphrase(folder.folderId, folder.bundle, folder.passphrase);
    const byRecovery = await unlockWithRecoveryKey(folder.folderId, folder.bundle, folder.recoveryKey);
    expect(toHex(byPassphrase.raw)).toBe(toHex(folder.keys.raw));
    expect(toHex(byRecovery.raw)).toBe(toHex(folder.keys.raw));
    expect(byPassphrase.proof).toBe(folder.keys.proof);
    const sha = 'a'.repeat(64);
    expect(await dedupTag(byRecovery, sha)).toBe(await dedupTag(folder.keys, sha));
  });

  it('refuses a wrong passphrase, a wrong recovery key, and a bundle moved to another folder', async () => {
    const folder = await newFolder();
    await expect(
      unlockWithPassphrase(folder.folderId, folder.bundle, 'correct horse battery stapler'),
    ).rejects.toThrow(LockedKeyError);
    await expect(
      unlockWithRecoveryKey(folder.folderId, folder.bundle, formatRecoveryKey(randomBytes(32))),
    ).rejects.toThrow(LockedKeyError);
    await expect(unlockWithPassphrase(randomUUID(), folder.bundle, folder.passphrase)).rejects.toThrow(
      LockedKeyError,
    );
  });

  it('treats the same passphrase typed differently (Unicode forms) as the same', async () => {
    const folder = await newFolder('café au lait');
    const keys = await unlockWithPassphrase(folder.folderId, folder.bundle, 'café au lait');
    expect(keys.proof).toBe(folder.keys.proof);
  });

  it('changes the passphrase without touching the recovery key or the folder key', async () => {
    const folder = await newFolder();
    const bundle = await changePassphrase(folder.keys, folder.bundle, 'a new passphrase', FAST);
    await expect(unlockWithPassphrase(folder.folderId, bundle, folder.passphrase)).rejects.toThrow(
      LockedKeyError,
    );
    expect((await unlockWithPassphrase(folder.folderId, bundle, 'a new passphrase')).proof).toBe(
      folder.keys.proof,
    );
    expect((await unlockWithRecoveryKey(folder.folderId, bundle, folder.recoveryKey)).proof).toBe(
      folder.keys.proof,
    );
  });

  it('replaces the recovery key: the old one stops working', async () => {
    const folder = await newFolder();
    const next = await newRecoveryKey(folder.keys, folder.bundle);
    expect(next.recoveryKey).not.toBe(folder.recoveryKey);
    await expect(unlockWithRecoveryKey(folder.folderId, next.bundle, folder.recoveryKey)).rejects.toThrow(
      LockedKeyError,
    );
    expect((await unlockWithRecoveryKey(folder.folderId, next.bundle, next.recoveryKey)).proof).toBe(
      folder.keys.proof,
    );
    expect((await unlockWithPassphrase(folder.folderId, next.bundle, folder.passphrase)).proof).toBe(
      folder.keys.proof,
    );
  });

  it('gives different folders different keys, tags and proofs', async () => {
    const [one, two] = [await newFolder(), await newFolder()];
    expect(one.keys.proof).not.toBe(two.keys.proof);
    const sha = 'b'.repeat(64);
    expect(await dedupTag(one.keys, sha)).not.toBe(await dedupTag(two.keys, sha));
    expect(await dedupTag(one.keys, sha)).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('recovery key text', () => {
  it('round-trips and reads forgivingly', () => {
    const bytes = randomBytes(32);
    const text = formatRecoveryKey(bytes);
    expect(text).toMatch(/^MVRK(-[0-9A-HJKMNP-TV-Z]{4}){13}$/);
    expect(toHex(parseRecoveryKey(text))).toBe(toHex(bytes));
    const sloppy = ` ${text.toLowerCase().replaceAll('-', ' ').replaceAll('0', 'o').replaceAll('1', 'l')} `;
    expect(toHex(parseRecoveryKey(sloppy))).toBe(toHex(bytes));
    expect(toHex(parseRecoveryKey(text.slice(5).replaceAll('-', '')))).toBe(toHex(bytes));
  });

  it('rejects anything that is not a recovery key', () => {
    expect(() => parseRecoveryKey('MVRK-1234')).toThrow(LockedKeyError);
    expect(() => parseRecoveryKey(`MVRK-${'U'.repeat(52)}`)).toThrow(LockedKeyError);
  });
});

describe('file keys, metadata and thumbnails', () => {
  it('seals and opens, bound to the file', async () => {
    const { keys } = await newFolder();
    const fileId = randomUUID();
    const meta = {
      name: 'Beach.mov',
      type: 'video/quicktime',
      size: 10,
      sha256: 'c'.repeat(64),
      durationMs: 4200,
    };
    const sealed = await sealFile(keys, fileId, meta);
    const opened = await openFile(keys, fileId, sealed.wrappedKey, sealed.meta);
    expect(opened.meta).toEqual(meta);
    await expect(openFile(keys, randomUUID(), sealed.wrappedKey, sealed.meta)).rejects.toThrow(
      LockedKeyError,
    );

    const thumb = new Uint8Array([1, 2, 3, 4]);
    const sealedThumb = await sealThumb(opened.fileKey, fileId, thumb);
    expect(Array.from(await openThumb(opened.fileKey, fileId, sealedThumb))).toEqual([1, 2, 3, 4]);
    await expect(openThumb(opened.fileKey, randomUUID(), sealedThumb)).rejects.toThrow(LockedKeyError);
  });
});

describe('the MVLK object', () => {
  it.each([0, 1, SMALL_CHUNK - 1, SMALL_CHUNK, SMALL_CHUNK + 1, 17 * SMALL_CHUNK + 5])(
    'round-trips %i bytes, part by part',
    async (size) => {
      const { keys } = await newFolder();
      const plain = randomBytes(size);
      const { object, writer, fileId } = await encrypt(keys, plain, { chunkSize: SMALL_CHUNK });
      expect(object.length).toBe(writer.layout.objectSize);
      const result = await decryptLockedObject(keys, object, { fileId });
      expect(await sha256Hex(result.plain)).toBe(await sha256Hex(plain));
      expect(result.meta.size).toBe(size);
      expect(readLockedHeader(object.subarray(0, 200 + writer.layout.prefixBytes)).fileId).toBe(fileId);
    },
  );

  it('is the same bytes every time for the same file key and header (so uploads can resume)', async () => {
    const { keys } = await newFolder();
    const plain = randomBytes(5 * SMALL_CHUNK + 3);
    const first = await encrypt(keys, plain, { chunkSize: SMALL_CHUNK });
    const opened = await openFile(keys, first.fileId, first.sealed.wrappedKey, first.sealed.meta);
    const again = await LockedObjectWriter.create(opened.fileKey, first.writer.header);
    const part2 = await again.part(2, (start, end) => plain.subarray(start, end));
    expect(await sha256Hex(part2)).toBe(await sha256Hex(first.parts[1]!));
  });

  it('decrypts as it streams in, whatever the pieces', async () => {
    const { keys } = await newFolder();
    const plain = randomBytes(9 * SMALL_CHUNK + 77);
    const { object } = await encrypt(keys, plain, { chunkSize: SMALL_CHUNK });
    const reader = new LockedObjectReader(keys);
    const out: Uint8Array[] = [];
    let offset = 0;
    let step = 1;
    while (offset < object.length) {
      out.push(...(await reader.push(object.subarray(offset, offset + step))));
      offset += step;
      step = (step * 7 + 13) % 50_000;
    }
    reader.finish();
    expect(await sha256Hex(concat(...out))).toBe(await sha256Hex(plain));
  });

  it('notices a changed byte, a cut-off end, swapped or repeated chunks, extra bytes and the wrong folder', async () => {
    const { keys } = await newFolder();
    const plain = randomBytes(3 * SMALL_CHUNK + 10);
    const { object, writer } = await encrypt(keys, plain, { chunkSize: SMALL_CHUNK });
    const prefix = writer.layout.prefixBytes;
    const sealedChunk = SMALL_CHUNK + 16;

    const flipped = object.slice();
    flipped[prefix + 100]! ^= 1;
    await expect(decryptLockedObject(keys, flipped)).rejects.toThrow(/Part 1/);

    const cut = object.slice(0, prefix + 3 * sealedChunk);
    await expect(decryptLockedObject(keys, cut)).rejects.toThrow(/ends early/);

    const swapped = object.slice();
    swapped.set(object.subarray(prefix + sealedChunk, prefix + 2 * sealedChunk), prefix);
    swapped.set(object.subarray(prefix, prefix + sealedChunk), prefix + sealedChunk);
    await expect(decryptLockedObject(keys, swapped)).rejects.toThrow(LockedKeyError);

    const repeated = object.slice();
    repeated.set(object.subarray(prefix, prefix + sealedChunk), prefix + sealedChunk);
    await expect(decryptLockedObject(keys, repeated)).rejects.toThrow(LockedKeyError);

    await expect(decryptLockedObject(keys, concat(object, new Uint8Array([0])))).rejects.toThrow(
      /extra bytes/,
    );

    const other = await newFolder();
    await expect(decryptLockedObject(other.keys, object)).rejects.toThrow(/different locked folder/);
  });

  it('notices a changed header, even one that still parses', async () => {
    const { keys } = await newFolder();
    const { object, writer } = await encrypt(keys, randomBytes(1000), { chunkSize: SMALL_CHUNK });
    // 65536 → 65537: the same length, still a valid header, but not the one the chunks were sealed with.
    const prefix = new TextDecoder().decode(object.subarray(0, writer.layout.prefixBytes));
    const at = prefix.indexOf(`"chunkSize":${SMALL_CHUNK}`) + `"chunkSize":${SMALL_CHUNK}`.length - 1;
    expect(prefix[at]).toBe('6');
    const tampered = object.slice();
    tampered[at] = '7'.charCodeAt(0);
    expect(readLockedHeader(tampered).chunkSize).toBe(SMALL_CHUNK + 1);
    await expect(decryptLockedObject(keys, tampered)).rejects.toThrow(/Part 1/);
  });

  it('checks the SHA-256 after decrypting', async () => {
    const { keys } = await newFolder();
    const { object } = await encrypt(keys, randomBytes(500), { sha256: 'd'.repeat(64) });
    await expect(decryptLockedObject(keys, object)).rejects.toThrow(/checksum/);
  });

  it('splits into upload parts S3 accepts', () => {
    expect(lockedLayout(300, 16 * 1024 * 1024).partCount).toBe(1);
    const size = 1024 ** 3 + 12_345;
    const layout = lockedLayout(300, size);
    expect(layout.chunkSize).toBe(LOCKED_CHUNK_BYTES);
    let total = 0;
    for (let part = 1; part <= layout.partCount; part += 1) {
      const range = lockedPart(layout, size, part);
      const bytes =
        (part === 1 ? 300 : 0) + range.plainEnd - range.plainStart + 16 * (range.endChunk - range.firstChunk);
      if (part < layout.partCount) expect(bytes).toBeGreaterThanOrEqual(5 * 1024 * 1024);
      total += bytes;
    }
    expect(total).toBe(layout.objectSize);
    expect(lockedLayout(300, 5 * 1024 ** 4).partCount).toBeLessThanOrEqual(9000);
    expect(() => lockedPart(layout, size, layout.partCount + 1)).toThrow(RangeError);
  });
});
