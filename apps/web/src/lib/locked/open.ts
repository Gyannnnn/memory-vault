import type { LockedFileSummary } from '@memory-vault/shared';
import {
  LockedObjectReader,
  openFile,
  openThumb,
  type FolderKeys,
  type Key,
  type LockedFileMeta,
} from '@memory-vault/shared/locked';
import { lockedApi } from './api';

/** What is shown for a file once its folder is unlocked: its own name, type and date, and its thumbnail. */
export interface OpenedFile {
  fileKey: Key;
  meta: LockedFileMeta;
}

export function openEntry(keys: FolderKeys, file: LockedFileSummary): Promise<OpenedFile> {
  return openFile(keys, file.id, file.wrappedKey, file.meta);
}

/** The decrypted thumbnail as an object URL (revoke it when done), or null if there is none. */
export async function thumbnailUrl(file: LockedFileSummary, opened: OpenedFile, signal?: AbortSignal) {
  if (!file.thumbUrl) return null;
  const response = await fetch(file.thumbUrl, signal ? { signal } : {});
  if (!response.ok) throw new Error(`storage answered ${response.status}`);
  const image = await openThumb(opened.fileKey, file.id, new Uint8Array(await response.arrayBuffer()));
  return URL.createObjectURL(new Blob([image], { type: 'image/webp' }));
}

/**
 * The whole file, decrypted as it streams in and checked against its SHA-256 at the end.
 * `onProgress` gets the fraction of the encrypted bytes received.
 */
export async function decryptFile(
  keys: FolderKeys,
  file: LockedFileSummary,
  onProgress: (fraction: number) => void,
  signal: AbortSignal,
): Promise<{ blob: Blob; meta: LockedFileMeta }> {
  const { url, objectSize } = await lockedApi.content(file.id);
  const response = await fetch(url, { signal });
  if (!response.ok || !response.body) throw new Error(`storage answered ${response.status}`);
  const reader = new LockedObjectReader(keys, { fileId: file.id });
  const parts: Uint8Array<ArrayBuffer>[] = [];
  let received = 0;
  const stream = response.body.getReader();
  for (let next = await stream.read(); !next.done; next = await stream.read()) {
    received += next.value.byteLength;
    parts.push(...(await reader.push(next.value)));
    onProgress(objectSize ? received / objectSize : 1);
  }
  const { meta } = reader.finish();
  return { blob: new Blob(parts, { type: meta.type || 'application/octet-stream' }), meta };
}

/** Saves a decrypted file under its own name. */
export function saveBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
