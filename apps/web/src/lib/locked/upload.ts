import type { UploadedPart } from '@memory-vault/shared';
import {
  dedupTag,
  LockedObjectWriter,
  openFile,
  sealFile,
  sealThumb,
  toBase64,
  type FolderKeys,
} from '@memory-vault/shared/locked';
import { browserTransport } from '@/lib/upload/browser-transport';
import { lockedApi } from './api';
import { describeFile } from './thumbnail';

/**
 * Uploads into a locked folder: each file is hashed, given its dedup tag, encrypted here one
 * 16 MiB part at a time and sent straight to S3. The server's record of an unfinished upload
 * (its file id and sealed key) decides how it is encrypted, so the same bytes come out when
 * an interrupted upload is carried on.
 */

export type LockedUploadState =
  | { phase: 'waiting' }
  | { phase: 'reading'; fraction: number }
  | { phase: 'uploading'; fraction: number }
  | { phase: 'done' }
  /** The same content is already in this folder (or its Recently deleted): reported, not stored twice. */
  | { phase: 'exists'; deleted: boolean }
  | { phase: 'failed'; message: string };

const ATTEMPTS = 3;

const sha256Base64 = async (bytes: Uint8Array<ArrayBuffer>) =>
  toBase64(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)));

async function retry<T>(signal: AbortSignal, task: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await task();
    } catch (error) {
      if (signal.aborted || attempt >= ATTEMPTS) throw error;
      await new Promise((resolve) => setTimeout(resolve, 1500 * attempt));
    }
  }
}

export async function uploadLockedFile(
  keys: FolderKeys,
  file: File,
  onState: (state: LockedUploadState) => void,
  signal: AbortSignal,
): Promise<LockedUploadState> {
  onState({ phase: 'reading', fraction: 0 });
  const sha256 = await browserTransport.hash(
    file,
    (bytes) => onState({ phase: 'reading', fraction: file.size ? bytes / file.size : 1 }),
    signal,
  );
  const tag = await dedupTag(keys, sha256);
  const info = await describeFile(file);
  const fileId = crypto.randomUUID();
  const sealed = await sealFile(keys, fileId, {
    name: file.name,
    type: file.type || 'application/octet-stream',
    size: file.size,
    sha256,
    modifiedAt: new Date(file.lastModified).toISOString(),
    ...(info.width ? { width: info.width } : {}),
    ...(info.height ? { height: info.height } : {}),
    ...(info.durationMs !== undefined ? { durationMs: info.durationMs } : {}),
  });
  const upload = await lockedApi.createUpload(keys.folderId, {
    fileId,
    tag,
    size: file.size,
    wrappedKey: sealed.wrappedKey,
    meta: sealed.meta,
    proof: keys.proof,
  });
  if (upload.mode === 'exists') return { phase: 'exists', deleted: upload.deleted };

  const { fileKey } = await openFile(keys, upload.fileId, upload.wrappedKey, upload.meta);
  const writer = await LockedObjectWriter.create(fileKey, {
    folderId: keys.folderId,
    fileId: upload.fileId,
    tag,
    size: file.size,
    wrappedKey: upload.wrappedKey,
    meta: upload.meta,
  });
  if (writer.layout.objectSize !== upload.objectSize || writer.layout.partCount !== upload.partCount)
    throw new Error('This upload was started differently; remove it and try again');

  if (info.thumb) {
    const thumb = await sealThumb(fileKey, upload.fileId, info.thumb);
    await retry(signal, async () => {
      const target = await lockedApi.presignThumb(upload.fileId, {
        size: thumb.length,
        sha256: await sha256Base64(thumb),
      });
      await browserTransport.put(target, new Blob([thumb]), () => undefined, signal);
    });
  }

  // Parts S3 already has, from an earlier attempt: not encrypted or sent again.
  const listed = await lockedApi.listParts(upload.fileId);
  const done = new Map<number, UploadedPart>(
    listed.map((part) => [
      part.partNumber,
      { partNumber: part.partNumber, etag: part.etag, sha256: part.sha256 },
    ]),
  );
  let sentBefore = listed.reduce((sum, part) => sum + part.size, 0);
  const report = (current: number) =>
    onState({ phase: 'uploading', fraction: Math.min(1, (sentBefore + current) / upload.objectSize) });
  for (let partNumber = 1; partNumber <= upload.partCount; partNumber += 1) {
    if (done.has(partNumber)) continue;
    if (signal.aborted) throw new DOMException('The upload was stopped', 'AbortError');
    const bytes = await writer.part(
      partNumber,
      async (start, end) => new Uint8Array(await file.slice(start, end).arrayBuffer()),
    );
    const sha256Part = await sha256Base64(bytes);
    const sent = await retry(signal, async () => {
      const [target] = await lockedApi.presignParts(upload.fileId, [{ partNumber, sha256: sha256Part }]);
      return browserTransport.put(target!, new Blob([bytes]), report, signal);
    });
    if (!sent.etag) throw new Error('Storage didn’t confirm a part (is ETag exposed in the bucket’s CORS?)');
    done.set(partNumber, { partNumber, etag: sent.etag, sha256: sha256Part });
    sentBefore += bytes.length;
    report(0);
  }
  await retry(signal, () => lockedApi.complete(upload.fileId, [...done.values()]));
  return { phase: 'done' };
}
