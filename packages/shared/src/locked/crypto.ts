import { argon2id } from 'hash-wasm';
import type { LockedKeyBundle } from '../api/locked';

/**
 * Locked folders: end-to-end encryption, done where the files are (the browser, or the CLI
 * for `vault decrypt`). The server and S3 only ever hold what this produces.
 *
 *   passphrase ──Argon2id──▶ KEK ─┐
 *                                 ├─ AES-GCM wraps ─▶ folder key (32 random bytes)
 *   recovery key ──HKDF────▶ KEK ─┘                     │
 *                                     HKDF "files" ─────┤──▶ wraps each file's key
 *                                     HKDF "dedup" ─────┘──▶ HMAC of each file's SHA-256
 *
 * Every file has its own random key, so changing the passphrase or the recovery key only
 * re-wraps the folder key. Everything wrapped is bound (AES-GCM additional data) to the
 * folder or file it belongs to, so nothing can be swapped between them unnoticed.
 */

const subtle = globalThis.crypto.subtle;
export type Key = Awaited<ReturnType<typeof subtle.importKey>>;
type Bytes = Uint8Array<ArrayBuffer>;

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export const KDF_DEFAULTS = { memoryKiB: 64 * 1024, iterations: 3, parallelism: 1 } as const;
const RECOVERY_INFO = 'memory-vault locked recovery v1';

/** The passphrase was wrong, the recovery key was wrong, or the data was changed. */
export class LockedKeyError extends Error {
  constructor(message = 'That passphrase or recovery key doesn’t open this folder.') {
    super(message);
    this.name = 'LockedKeyError';
  }
}

/** An unlocked folder: kept in memory only, never stored. */
export interface FolderKeys {
  folderId: string;
  /** The folder key itself, needed only to re-wrap it (new passphrase or recovery key). */
  raw: Bytes;
  files: Key;
  dedup: Key;
  /**
   * Sent with changes only the key holder should make (adding files, a new passphrase).
   * The server keeps its SHA-256, which says nothing about the key.
   */
  proof: string;
}

// ─── bytes ────────────────────────────────────────────────────────────────────

export function randomBytes(length: number): Bytes {
  const bytes = new Uint8Array(length);
  // getRandomValues fills at most 64 KiB at a time.
  for (let offset = 0; offset < length; offset += 65_536)
    globalThis.crypto.getRandomValues(bytes.subarray(offset, offset + 65_536));
  return bytes;
}

export function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let index = 0; index < bytes.length; index += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  return btoa(binary);
}

export function fromBase64(value: string): Bytes {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

export const toHex = (bytes: Uint8Array) =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');

export function concat(...parts: Uint8Array[]): Bytes {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

export const utf8 = (text: string): Bytes => encoder.encode(text);

export async function sha256(bytes: Uint8Array<ArrayBuffer>): Promise<Bytes> {
  return new Uint8Array(await subtle.digest('SHA-256', bytes));
}

// ─── AES-GCM with a random nonce, for small things (keys, metadata, thumbnails) ──────────

async function aesKey(raw: Bytes, usages: ('encrypt' | 'decrypt')[] = ['encrypt', 'decrypt']): Promise<Key> {
  return subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, usages);
}

export async function seal(key: Key, plaintext: Bytes, context: string): Promise<Bytes> {
  const nonce = randomBytes(12);
  const sealed = await subtle.encrypt(
    { name: 'AES-GCM', iv: nonce, additionalData: utf8(context) },
    key,
    plaintext,
  );
  return concat(nonce, new Uint8Array(sealed));
}

export async function open(key: Key, sealed: Bytes, context: string): Promise<Bytes> {
  if (sealed.length < 12 + 16) throw new LockedKeyError('This encrypted data is too short.');
  try {
    return new Uint8Array(
      await subtle.decrypt(
        { name: 'AES-GCM', iv: sealed.subarray(0, 12), additionalData: utf8(context) },
        key,
        sealed.subarray(12),
      ),
    );
  } catch {
    throw new LockedKeyError();
  }
}

async function hkdf(ikm: Bytes, salt: Bytes, info: string, algorithm: 'AES-GCM' | 'HMAC'): Promise<Key> {
  const base = await subtle.importKey('raw', ikm, 'HKDF', false, ['deriveKey']);
  return subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt, info: utf8(info) },
    base,
    algorithm === 'AES-GCM'
      ? { name: 'AES-GCM', length: 256 }
      : { name: 'HMAC', hash: 'SHA-256', length: 256 },
    false,
    algorithm === 'AES-GCM' ? ['encrypt', 'decrypt'] : ['sign'],
  );
}

// ─── the folder key ───────────────────────────────────────────────────────────

/** Unicode-normalised, so the same passphrase typed on another device opens the folder. */
const normalise = (passphrase: string) => passphrase.normalize('NFKC');

async function passphraseKey(passphrase: string, kdf: LockedKeyBundle['kdf']): Promise<Key> {
  const derived = await argon2id({
    password: normalise(passphrase),
    salt: fromBase64(kdf.salt),
    parallelism: kdf.parallelism,
    iterations: kdf.iterations,
    memorySize: kdf.memoryKiB,
    hashLength: 32,
    outputType: 'binary',
  });
  return aesKey(new Uint8Array(derived));
}

const recoveryWrapKey = (recovery: Bytes, salt: Bytes) => hkdf(recovery, salt, RECOVERY_INFO, 'AES-GCM');
const bundleContext = (folderId: string) => `memory-vault locked folder key v1:${folderId}`;

/** The keys used day to day, from the folder key (e.g. one unlocked in a Web Worker). */
export async function keysFrom(folderId: string, raw: Bytes): Promise<FolderKeys> {
  const salt = utf8(folderId);
  const base = await subtle.importKey('raw', raw, 'HKDF', false, ['deriveBits']);
  const proof = await subtle.deriveBits(
    { name: 'HKDF', hash: 'SHA-256', salt, info: utf8('memory-vault locked proof v1') },
    base,
    256,
  );
  return {
    folderId,
    raw,
    files: await hkdf(raw, salt, 'memory-vault locked files v1', 'AES-GCM'),
    dedup: await hkdf(raw, salt, 'memory-vault locked dedup v1', 'HMAC'),
    proof: toBase64(new Uint8Array(proof)),
  };
}

/**
 * A new folder: a random folder key, wrapped by the passphrase and by a new recovery key.
 * The recovery key is returned once, to be printed; it is not kept anywhere.
 */
export async function createFolderKeys(
  folderId: string,
  passphrase: string,
  kdf: Partial<Pick<LockedKeyBundle['kdf'], 'memoryKiB' | 'iterations' | 'parallelism'>> = {},
): Promise<{ bundle: LockedKeyBundle; recoveryKey: string; keys: FolderKeys }> {
  const raw = randomBytes(32);
  const recovery = randomBytes(32);
  const params = { alg: 'argon2id' as const, ...KDF_DEFAULTS, ...kdf, salt: toBase64(randomBytes(16)) };
  const recoverySalt = randomBytes(16);
  const bundle: LockedKeyBundle = {
    v: 1,
    kdf: params,
    byPassphrase: toBase64(await seal(await passphraseKey(passphrase, params), raw, bundleContext(folderId))),
    byRecoveryKey: toBase64(
      await seal(await recoveryWrapKey(recovery, recoverySalt), raw, bundleContext(folderId)),
    ),
    recoverySalt: toBase64(recoverySalt),
  };
  return { bundle, recoveryKey: formatRecoveryKey(recovery), keys: await keysFrom(folderId, raw) };
}

export async function unlockWithPassphrase(
  folderId: string,
  bundle: LockedKeyBundle,
  passphrase: string,
): Promise<FolderKeys> {
  const raw = await open(
    await passphraseKey(passphrase, bundle.kdf),
    fromBase64(bundle.byPassphrase),
    bundleContext(folderId),
  );
  return keysFrom(folderId, raw);
}

export async function unlockWithRecoveryKey(
  folderId: string,
  bundle: LockedKeyBundle,
  recoveryKey: string,
): Promise<FolderKeys> {
  const recovery = parseRecoveryKey(recoveryKey);
  const raw = await open(
    await recoveryWrapKey(recovery, fromBase64(bundle.recoverySalt)),
    fromBase64(bundle.byRecoveryKey),
    bundleContext(folderId),
  );
  return keysFrom(folderId, raw);
}

/** Either a passphrase or a recovery key (anything starting "MVRK"). */
export const isRecoveryKey = (secret: string) => /^\s*mvrk/i.test(secret);

export function unlockWith(folderId: string, bundle: LockedKeyBundle, secret: string): Promise<FolderKeys> {
  return isRecoveryKey(secret)
    ? unlockWithRecoveryKey(folderId, bundle, secret)
    : unlockWithPassphrase(folderId, bundle, secret);
}

/** The same folder key under a new passphrase (the recovery key still works). */
export async function changePassphrase(
  keys: FolderKeys,
  bundle: LockedKeyBundle,
  passphrase: string,
  kdf: Partial<Pick<LockedKeyBundle['kdf'], 'memoryKiB' | 'iterations' | 'parallelism'>> = {},
): Promise<LockedKeyBundle> {
  const params = { alg: 'argon2id' as const, ...KDF_DEFAULTS, ...kdf, salt: toBase64(randomBytes(16)) };
  return {
    ...bundle,
    kdf: params,
    byPassphrase: toBase64(
      await seal(await passphraseKey(passphrase, params), keys.raw, bundleContext(keys.folderId)),
    ),
  };
}

/** The same folder key under a new recovery key; the old one stops working. */
export async function newRecoveryKey(
  keys: FolderKeys,
  bundle: LockedKeyBundle,
): Promise<{ bundle: LockedKeyBundle; recoveryKey: string }> {
  const recovery = randomBytes(32);
  const recoverySalt = randomBytes(16);
  return {
    bundle: {
      ...bundle,
      byRecoveryKey: toBase64(
        await seal(await recoveryWrapKey(recovery, recoverySalt), keys.raw, bundleContext(keys.folderId)),
      ),
      recoverySalt: toBase64(recoverySalt),
    },
    recoveryKey: formatRecoveryKey(recovery),
  };
}

// ─── the recovery key: 32 bytes as Crockford base32, in groups ───────────────────────

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** "MVRK-" and 52 characters in 13 groups of four; easy to read aloud and type. */
export function formatRecoveryKey(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += CROCKFORD[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += CROCKFORD[(value << (5 - bits)) & 31];
  return `MVRK-${out.match(/.{1,4}/g)!.join('-')}`;
}

/** Forgiving: any case, spaces or dashes, and O/I/L read as 0/1/1. */
export function parseRecoveryKey(text: string): Bytes {
  const cleaned = text
    .toUpperCase()
    .replace(/^\s*MVRK/, '')
    .replace(/[\s-]/g, '')
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1');
  if (cleaned.length !== 52 || [...cleaned].some((char) => !CROCKFORD.includes(char)))
    throw new LockedKeyError('A recovery key is MVRK- and 52 letters and digits.');
  const bytes = new Uint8Array(32);
  let bits = 0;
  let value = 0;
  let index = 0;
  for (const char of cleaned) {
    value = ((value << 5) | CROCKFORD.indexOf(char)) & 0xffff;
    bits += 5;
    if (bits >= 8) {
      bytes[index++] = (value >>> (bits - 8)) & 0xff;
      bits -= 8;
    }
  }
  return bytes;
}

// ─── files ───────────────────────────────────────────────────────────────────

/** What only the owner sees about a file: kept encrypted with the file's own key. */
export interface LockedFileMeta {
  name: string;
  type: string;
  /** Plaintext bytes. */
  size: number;
  /** SHA-256 (hex) of the plaintext, checked after decrypting. */
  sha256: string;
  modifiedAt?: string;
  width?: number;
  height?: number;
  durationMs?: number;
}

/** The same content twice in a folder has the same tag; nobody without the folder key can tell what it is. */
export async function dedupTag(keys: FolderKeys, sha256Hex: string): Promise<string> {
  return toHex(new Uint8Array(await subtle.sign('HMAC', keys.dedup, utf8(sha256Hex))));
}

export interface SealedFile {
  fileKey: Key;
  /** base64(nonce ‖ AES-GCM(file key)), bound to the file's id. */
  wrappedKey: string;
  /** base64(nonce ‖ AES-GCM(metadata JSON)). */
  meta: string;
}

const fileKeyContext = (fileId: string) => `memory-vault locked file key v1:${fileId}`;
const metaContext = (fileId: string) => `memory-vault locked meta v1:${fileId}`;
const thumbContext = (fileId: string) => `memory-vault locked thumb v1:${fileId}`;

export async function sealFile(keys: FolderKeys, fileId: string, meta: LockedFileMeta): Promise<SealedFile> {
  const raw = randomBytes(32);
  const fileKey = await aesKey(raw);
  return {
    fileKey,
    wrappedKey: toBase64(await seal(keys.files, raw, fileKeyContext(fileId))),
    meta: toBase64(await seal(fileKey, utf8(JSON.stringify(meta)), metaContext(fileId))),
  };
}

export async function openFile(
  keys: FolderKeys,
  fileId: string,
  wrappedKey: string,
  meta: string,
): Promise<{ fileKey: Key; meta: LockedFileMeta }> {
  const fileKey = await aesKey(await open(keys.files, fromBase64(wrappedKey), fileKeyContext(fileId)));
  const plain = await open(fileKey, fromBase64(meta), metaContext(fileId));
  return { fileKey, meta: JSON.parse(decoder.decode(plain)) as LockedFileMeta };
}

export const sealThumb = (fileKey: Key, fileId: string, image: Bytes) =>
  seal(fileKey, image, thumbContext(fileId));
export const openThumb = (fileKey: Key, fileId: string, sealed: Bytes) =>
  open(fileKey, sealed, thumbContext(fileId));
