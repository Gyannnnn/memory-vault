import type { ExportItem } from './api/export';
import { formatBytes } from './format';

/**
 * Where an export puts each file, shared by `vault export` and the web app's "Export to a
 * drive", so both make the same folder tree and either can carry on from the other.
 */

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i;

/** One path segment that works on Linux, macOS and Windows drives; null for "", "." and "..". */
export function safeSegment(segment: string): string | null {
  if (segment === '' || segment === '.' || segment === '..') return null;
  const cleaned = [...segment]
    .map((char) => (char.charCodeAt(0) < 32 || '<>:"\\|?*'.includes(char) ? '_' : char))
    .join('')
    .replace(/[. ]+$/, '');
  if (!cleaned) return '_';
  return WINDOWS_RESERVED.test(cleaned) ? `_${cleaned}` : cleaned;
}

/** Where a file goes: once per place it was found (source/path), or unsorted/ if it has none. */
export function exportPaths(item: Pick<ExportItem, 'origins' | 'originalName' | 'sha256'>): string[] {
  const paths = item.origins
    .map((origin) => {
      const segments = origin.path
        .split('/')
        .map(safeSegment)
        .filter((part): part is string => part !== null);
      const source = safeSegment(origin.sourceId.replace(':', '-'));
      return segments.length && source ? [source, ...segments].join('/') : null;
    })
    .filter((path): path is string => path !== null);
  const unique = [...new Set(paths)];
  return unique.length ? unique : [`unsorted/${safeSegment(item.originalName) ?? item.sha256}`];
}

/** The date a file should carry: when it was last changed where it was found. */
export function fileTime(
  item: Pick<ExportItem, 'modifiedAt' | 'takenAt' | 'localAt'>,
  originModifiedAt?: string | null,
): Date {
  const value = originModifiedAt ?? item.modifiedAt ?? item.takenAt ?? item.localAt;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? new Date() : date;
}

/** catalogue.json: every file with its SHA-256, dates, place and every path it was found at. */
export function exportCatalogue(items: Omit<ExportItem, 'url'>[], exportedAt = new Date()): string {
  const files = [...items].sort((a, b) => a.localAt.localeCompare(b.localAt) || a.id.localeCompare(b.id));
  return `${JSON.stringify({ exportedAt: exportedAt.toISOString(), files }, null, 1)}\n`;
}

/** README.txt at the top of an export. */
export function exportReadme(input: {
  files: number;
  bytes: number;
  when: Date;
  method: 'cli' | 'browser';
}): string {
  const where =
    input.method === 'cli'
      ? `A file that was in several places appears in each (as hard links, so it
takes the space of one). Each file carries its original modification date.`
      : `Made from the web app, which writes each file once: in the first place it
was found. catalogue.json lists every other place, and the original dates
(a browser can't set a file's date). Running \`vault export <this folder>\`
adds the other places as hard links and sets every file's original date,
without downloading anything already here.`;
  return `Memory Vault export
===================

Made ${input.when.toUTCString()}: ${input.files.toLocaleString('en')} files, ${formatBytes(input.bytes)}.

Every original is here exactly as it was uploaded, byte for byte, in the folders it came
from: one top-level folder per source (laptop-…, phone-…, web-…), then the same path the
file had there. Files with no recorded place are in unsorted/.

${where}

catalogue.json lists every file with its SHA-256, size, capture time, place, camera and
every path it was found at. To check a file by hand:

  sha256sum "phone-s21fe/DCIM/Camera/IMG_1.jpg"

and compare with its "sha256" in the catalogue.

Exporting into this folder again resumes an interrupted export and adds anything new.
Nothing here is changed or deleted by doing so.
`;
}

/** Where exports put locked folders: as stored, encrypted, with what's needed to decrypt them. */
export const LOCKED_EXPORT_DIR = 'Locked folders (encrypted)';

/** One locked folder's directory in an export: its name, and the start of its id so renames don't split it. */
export function lockedExportFolder(folder: { id: string; name: string }): string {
  return `${safeSegment(folder.name.replaceAll('/', '_')) ?? 'Locked folder'} (${folder.id.slice(0, 8)})`;
}

export function lockedExportReadme(): string {
  return `Locked folders (encrypted)
==========================

These are your locked folders' files exactly as they are stored: encrypted. Nobody can
open them without the folder's passphrase or its printed recovery key, and neither can
Memory Vault.

To decrypt them, with the passphrase or the recovery key:

  vault decrypt "<this folder>"

That writes each folder's files, under their own names and dates, into a "Decrypted"
folder inside it. Each file is checked against its SHA-256 as it is decrypted.

Each folder here has:
  folder.json   its name, and its key locked by the passphrase and by the recovery key
  *.mvlk        one encrypted file each

How it works, so the files can be decrypted even if this software is gone
(all AES is AES-256-GCM; "sealed" means base64(12-byte nonce ‖ ciphertext ‖ 16-byte tag)):

  Folder key (32 bytes), from folder.json:
    "byPassphrase" is the folder key sealed with Argon2id(passphrase in Unicode NFKC,
      salt, memoryKiB, iterations, parallelism from "kdf"; 32 bytes), additional data
      "memory-vault locked folder key v1:<folderId>".
    "byRecoveryKey" is the same, sealed with HKDF-SHA256(recovery key, salt "recoverySalt",
      info "memory-vault locked recovery v1"). The recovery key is MVRK- then 52 Crockford
      base32 characters (0-9, A-Z without I, L, O, U): 32 bytes.

  From the folder key, HKDF-SHA256 with salt = the folder id (UTF-8) and info
  "memory-vault locked files v1" gives the key that seals each file's own key.

  A .mvlk file is "MVLK", the version (1 byte, 1), the header's length (4 bytes,
  big-endian) and the header (JSON), then the file in chunks of "chunkSize" bytes, each
  encrypted with the file's key, nonce = 4 zero bytes + the chunk number (8 bytes,
  big-endian), additional data = SHA-256(all bytes before the first chunk) ‖ the chunk
  number (4 bytes, big-endian) ‖ 1 for the last chunk, otherwise 0.
    "wrappedKey" is the file key, sealed with the files key above, additional data
      "memory-vault locked file key v1:<fileId>".
    "meta" is JSON with the file's name, type, size, SHA-256 and date, sealed with the file
      key, additional data "memory-vault locked meta v1:<fileId>".
`;
}
