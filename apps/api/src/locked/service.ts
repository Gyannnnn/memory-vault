import { createHash, timingSafeEqual } from 'node:crypto';
import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListPartsCommand,
  PutObjectCommand,
  type HeadObjectCommandOutput,
} from '@aws-sdk/client-s3';
import {
  LOCKED_FOLDER_FILE,
  type ChangeLockedBundleRequest,
  type CheckLockedTagsResponse,
  type CreateLockedFolderRequest,
  type CreateLockedUploadRequest,
  type CreateLockedUploadResponse,
  type ListPartsResponse,
  type LockedFileSummary,
  type LockedFolderFile,
  type LockedFolderSummary,
  type LockedKeyBundle,
  type UploadedPart,
} from '@memory-vault/shared';
import { lockedLayout, lockedPrefix } from '@memory-vault/shared/locked';
import { audit, type RequestMeta } from '../auth/audit';
import { AuthService } from '../auth/service';
import type { AppContext } from '../context';
import { withUser, type Tx } from '../db';
import type { LockedFile, LockedFolder } from '../generated/prisma/client';
import { badRequest, conflict, forbidden, HttpError, notFound } from '../http/errors';
import { MediaUrlSigner } from '../library/media-urls';
import { lockedFolderPrefix, lockedObjectKey } from '../storage/keys';
import { Presigner } from '../storage/presign';
import { compositeChecksum } from '../uploads/service';

const UPLOAD_TTL_MS = 6 * 24 * 60 * 60 * 1000;
const URL_TTL_SECONDS = 30 * 60;
const CONTENT_TYPE = 'application/octet-stream';

type LockedContext = Pick<AppContext, 'db' | 's3' | 'env' | 'redis' | 'keys' | 'limits'>;

const sha256Hex = (bytes: Buffer | Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const sha256Base64 = (bytes: Buffer | Uint8Array) => createHash('sha256').update(bytes).digest('base64');

/** The server never sees the folder key; it keeps the SHA-256 of a value derived from it. */
export const keyVerifier = (proof: string) => sha256Hex(Buffer.from(proof, 'base64'));

function proofMatches(folder: Pick<LockedFolder, 'keyVerifier'>, proof: string): boolean {
  const given = Buffer.from(keyVerifier(proof), 'hex');
  const stored = Buffer.from(folder.keyVerifier, 'hex');
  return given.length === stored.length && timingSafeEqual(given, stored);
}

const isNamed = (error: unknown, ...names: string[]) =>
  names.includes((error as { name?: string }).name ?? '');

/**
 * Locked folders. Files arrive already encrypted; this keeps the rows, presigns the uploads
 * and checks what lands in S3 (size, SHA-256, and that the header is the one recorded).
 */
export class LockedService {
  private readonly presigner: Presigner;
  private readonly urls: MediaUrlSigner;
  private readonly auth: AuthService;

  constructor(private readonly ctx: LockedContext) {
    this.presigner = new Presigner(ctx.s3, ctx.env);
    this.urls = new MediaUrlSigner(ctx);
    this.auth = new AuthService(ctx);
  }

  private get bucket(): string {
    return this.ctx.env.S3_BUCKET;
  }

  // ─── folders ───────────────────────────────────────────────────────────────

  async folders(userId: string, options: { owner: boolean }): Promise<LockedFolderSummary[]> {
    const rows = await withUser(
      this.ctx.db,
      userId,
      (tx) => tx.$queryRaw<
        {
          id: string;
          name: string;
          bundle: LockedKeyBundle;
          created_at: Date;
          bundle_changed_at: Date;
          deleted_at: Date | null;
          files: number;
          deleted_files: number;
          bytes: bigint;
        }[]
      >`
        SELECT f.id, f.name, f.bundle, f.created_at, f.bundle_changed_at, f.deleted_at,
          count(l.id) FILTER (WHERE l.status = 'stored' AND l.deleted_at IS NULL)::int AS files,
          count(l.id) FILTER (WHERE l.status = 'stored' AND l.deleted_at IS NOT NULL)::int AS deleted_files,
          coalesce(sum(l.object_bytes) FILTER (WHERE l.status = 'stored'), 0)::bigint AS bytes
        FROM locked_folders f
        LEFT JOIN locked_files l ON l.folder_id = f.id
        WHERE f.user_id = ${userId}::uuid
        GROUP BY f.id
        ORDER BY lower(f.name), f.created_at`,
    );
    return rows
      .filter((row) => options.owner || !row.deleted_at)
      .map((row) => ({
        id: row.id,
        name: row.name,
        files: row.files,
        deletedFiles: row.deleted_files,
        bytes: Number(row.bytes),
        createdAt: row.created_at.toISOString(),
        bundleChangedAt: row.bundle_changed_at.toISOString(),
        deletedAt: row.deleted_at?.toISOString() ?? null,
        // Emergency access sees that the folders exist, never anything that could open them.
        ...(options.owner ? { bundle: row.bundle } : {}),
      }));
  }

  async folder(userId: string, folderId: string): Promise<LockedFolderSummary> {
    const found = (await this.folders(userId, { owner: true })).find((folder) => folder.id === folderId);
    if (!found) throw notFound('Locked folder not found');
    return found;
  }

  private async row(tx: Tx, folderId: string, options: { live?: boolean } = {}): Promise<LockedFolder> {
    const folder = await tx.lockedFolder.findUnique({ where: { id: folderId } });
    if (!folder) throw notFound('Locked folder not found');
    if (options.live && folder.deletedAt) throw conflict('This locked folder is deleted; restore it first');
    return folder;
  }

  private folderFile(folder: LockedFolder): LockedFolderFile {
    return {
      format: 'memory-vault locked folder',
      v: 1,
      folderId: folder.id,
      name: folder.name,
      createdAt: folder.createdAt.toISOString(),
      bundle: folder.bundle as unknown as LockedKeyBundle,
      keyVerifier: folder.keyVerifier,
    };
  }

  /** `folder.json` next to the files: with the recovery key, S3 alone is enough to decrypt them. */
  private async writeFolderFile(userId: string, folder: LockedFolder): Promise<void> {
    const body = Buffer.from(`${JSON.stringify(this.folderFile(folder), null, 2)}\n`);
    await this.ctx.s3.send(
      new PutObjectCommand({
        Bucket: this.bucket,
        Key: `${lockedFolderPrefix(userId, folder.id)}${LOCKED_FOLDER_FILE}`,
        Body: body,
        ContentType: 'application/json',
        StorageClass: 'INTELLIGENT_TIERING',
        ChecksumSHA256: sha256Base64(body),
      }),
    );
  }

  /** The same `folder.json` as in S3, for exports. */
  async keyFile(userId: string, folderId: string): Promise<LockedFolderFile> {
    return this.folderFile(await withUser(this.ctx.db, userId, (tx) => this.row(tx, folderId)));
  }

  async createFolder(userId: string, input: CreateLockedFolderRequest, meta: RequestMeta) {
    const verifier = keyVerifier(input.proof);
    const existing = await withUser(this.ctx.db, userId, (tx) =>
      tx.lockedFolder.findUnique({ where: { id: input.id } }),
    );
    // A retry after a lost response: the same folder, nothing more to do but make sure of folder.json.
    if (existing) {
      if (existing.keyVerifier !== verifier) throw conflict('A locked folder with this id already exists');
      await this.writeFolderFile(userId, existing);
      return this.folder(userId, existing.id);
    }
    const now = new Date();
    const folder: LockedFolder = {
      id: input.id,
      userId,
      name: input.name,
      bundle: input.bundle,
      keyVerifier: verifier,
      bundleChangedAt: now,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    };
    // folder.json first: no file is ever stored without the bundle that opens it beside it.
    await this.writeFolderFile(userId, folder);
    await withUser(this.ctx.db, userId, async (tx) => {
      await tx.lockedFolder.create({
        data: {
          id: folder.id,
          userId,
          name: folder.name,
          bundle: input.bundle,
          keyVerifier: verifier,
          bundleChangedAt: now,
          createdAt: now,
        },
      });
      await audit(tx, {
        userId,
        type: 'locked.folder_created',
        meta,
        metadata: { folderId: folder.id, name: folder.name },
      });
    });
    return this.folder(userId, folder.id);
  }

  async renameFolder(userId: string, folderId: string, name: string, meta: RequestMeta) {
    const { folder, before } = await withUser(this.ctx.db, userId, async (tx) => {
      const current = await this.row(tx, folderId);
      const updated = await tx.lockedFolder.update({ where: { id: folderId }, data: { name } });
      await audit(tx, {
        userId,
        type: 'locked.folder_renamed',
        meta,
        metadata: { folderId, name, previousName: current.name },
      });
      return { folder: updated, before: current };
    });
    if (before.name !== name) await this.writeFolderFile(userId, folder);
    return this.folder(userId, folderId);
  }

  /** A new passphrase or recovery key: the same folder key, wrapped again by the owner's browser. */
  async changeBundle(userId: string, folderId: string, input: ChangeLockedBundleRequest, meta: RequestMeta) {
    const current = await withUser(this.ctx.db, userId, (tx) => this.row(tx, folderId));
    if (!proofMatches(current, input.proof)) throw forbidden('That isn’t this folder’s key');
    await this.auth.verifyStepUp(userId, input.stepUp, meta);
    const folder = await withUser(this.ctx.db, userId, async (tx) => {
      const updated = await tx.lockedFolder.update({
        where: { id: folderId },
        data: { bundle: input.bundle, bundleChangedAt: new Date() },
      });
      await audit(tx, {
        userId,
        type: input.change === 'passphrase' ? 'locked.passphrase_changed' : 'locked.recovery_key_changed',
        meta,
        metadata: { folderId, name: updated.name },
      });
      return updated;
    });
    await this.writeFolderFile(userId, folder);
    return this.folder(userId, folderId);
  }

  /** Only an empty folder (Recently deleted aside) can be deleted; it can be restored for 30 days. */
  async deleteFolder(userId: string, folderId: string, meta: RequestMeta): Promise<void> {
    const { name, unfinished } = await withUser(this.ctx.db, userId, async (tx) => {
      const folder = await this.row(tx, folderId);
      if (folder.deletedAt) return { name: folder.name, unfinished: [] };
      const stored = await tx.lockedFile.count({ where: { folderId, status: 'stored', deletedAt: null } });
      if (stored > 0) throw conflict('Delete the files in this folder first');
      const uploads = await tx.lockedFile.findMany({ where: { folderId, status: 'uploading' } });
      return { name: folder.name, unfinished: uploads };
    });
    for (const upload of unfinished) await this.dropUpload(userId, upload);
    await withUser(this.ctx.db, userId, async (tx) => {
      const { count } = await tx.lockedFolder.updateMany({
        where: { id: folderId, deletedAt: null },
        data: { deletedAt: new Date() },
      });
      if (count > 0)
        await audit(tx, { userId, type: 'locked.folder_deleted', meta, metadata: { folderId, name } });
    });
  }

  async restoreFolder(userId: string, folderId: string, meta: RequestMeta) {
    await withUser(this.ctx.db, userId, async (tx) => {
      const { name } = await this.row(tx, folderId);
      const { count } = await tx.lockedFolder.updateMany({
        where: { id: folderId, deletedAt: { not: null } },
        data: { deletedAt: null },
      });
      if (count > 0)
        await audit(tx, { userId, type: 'locked.folder_restored', meta, metadata: { folderId, name } });
    });
    return this.folder(userId, folderId);
  }

  // ─── uploads ───────────────────────────────────────────────────────────────

  async checkTags(userId: string, folderId: string, tags: string[]): Promise<CheckLockedTagsResponse> {
    return withUser(this.ctx.db, userId, async (tx) => {
      await this.row(tx, folderId);
      const rows = await tx.lockedFile.findMany({
        where: { folderId, tag: { in: tags }, status: 'stored' },
        select: { tag: true, deletedAt: true },
      });
      return {
        existing: rows.map((row) => row.tag),
        deleted: rows.filter((row) => row.deletedAt).map((row) => row.tag),
      };
    });
  }

  private layoutOf(file: Pick<LockedFile, 'folderId' | 'id' | 'tag' | 'sizeBytes' | 'wrappedKey' | 'meta'>) {
    const prefix = lockedPrefix({
      folderId: file.folderId,
      fileId: file.id,
      tag: file.tag,
      size: Number(file.sizeBytes),
      wrappedKey: file.wrappedKey,
      meta: file.meta,
    });
    return { prefix, layout: lockedLayout(prefix.length, Number(file.sizeBytes)) };
  }

  private async assertQuota(tx: Tx, userId: string, bytes: bigint): Promise<void> {
    const user = await tx.user.findUniqueOrThrow({ where: { id: userId } });
    const [{ reserved }] = await tx.$queryRaw<[{ reserved: bigint }]>`
      SELECT
        coalesce((SELECT sum(size_bytes) FROM upload_sessions
          WHERE user_id = ${userId}::uuid AND status = 'uploading' AND expires_at > now()), 0)::bigint
        + coalesce((SELECT sum(object_bytes) FROM locked_files
          WHERE user_id = ${userId}::uuid AND status = 'uploading' AND expires_at > now()), 0)::bigint
        AS reserved`;
    if (user.storageUsedBytes + reserved + bytes > user.storageQuotaBytes) {
      throw new HttpError(413, 'quota_exceeded', 'This upload would exceed your storage quota');
    }
  }

  async createUpload(
    userId: string,
    folderId: string,
    input: CreateLockedUploadRequest,
  ): Promise<CreateLockedUploadResponse> {
    const prepared = await withUser(this.ctx.db, userId, async (tx) => {
      const folder = await this.row(tx, folderId, { live: true });
      if (!proofMatches(folder, input.proof)) throw forbidden('That isn’t this folder’s key');
      const existing = await tx.lockedFile.findUnique({
        where: { folderId_tag: { folderId, tag: input.tag } },
      });
      if (existing?.status === 'stored') return { kind: 'exists' as const, file: existing };
      if (existing) {
        // Carry on with the first attempt: same file key and header, so the same bytes.
        const expired = existing.expiresAt <= new Date();
        const file = await tx.lockedFile.update({
          where: { id: existing.id },
          data: { expiresAt: new Date(Date.now() + UPLOAD_TTL_MS), ...(expired ? { s3UploadId: null } : {}) },
        });
        return { kind: 'resume' as const, file, staleUploadId: expired ? existing.s3UploadId : null };
      }
      if (await tx.lockedFile.findUnique({ where: { id: input.fileId } }))
        throw conflict('A locked file with this id already exists');
      const draft = {
        id: input.fileId,
        folderId,
        tag: input.tag,
        sizeBytes: BigInt(input.size),
        wrappedKey: input.wrappedKey,
        meta: input.meta,
      };
      const { layout } = this.layoutOf(draft);
      await this.assertQuota(tx, userId, BigInt(layout.objectSize));
      const file = await tx.lockedFile.create({
        data: {
          ...draft,
          userId,
          objectBytes: BigInt(layout.objectSize),
          s3Key: lockedObjectKey(userId, folderId, input.fileId, 'mvlk'),
          partCount: layout.partCount,
          expiresAt: new Date(Date.now() + UPLOAD_TTL_MS),
        },
      });
      return { kind: 'new' as const, file, staleUploadId: null };
    });

    if (prepared.kind === 'exists')
      return { mode: 'exists', fileId: prepared.file.id, deleted: Boolean(prepared.file.deletedAt) };
    let file = prepared.file;
    if (prepared.staleUploadId) await this.abortMultipart(file.s3Key, prepared.staleUploadId);
    if (file.partCount > 1 && !file.s3UploadId) {
      const created = await this.ctx.s3.send(
        new CreateMultipartUploadCommand({
          Bucket: this.bucket,
          Key: file.s3Key,
          ContentType: CONTENT_TYPE,
          StorageClass: 'INTELLIGENT_TIERING',
          ChecksumAlgorithm: 'SHA256',
          Metadata: { 'locked-folder': folderId, 'locked-file': file.id },
        }),
      );
      file = await withUser(this.ctx.db, userId, (tx) =>
        tx.lockedFile.update({ where: { id: file.id }, data: { s3UploadId: created.UploadId ?? null } }),
      );
    }
    return {
      mode: 'upload',
      fileId: file.id,
      wrappedKey: file.wrappedKey,
      meta: file.meta,
      resumed: prepared.kind === 'resume',
      objectSize: Number(file.objectBytes),
      partCount: file.partCount,
      expiresAt: file.expiresAt.toISOString(),
    };
  }

  private async upload(userId: string, fileId: string): Promise<LockedFile> {
    const file = await withUser(this.ctx.db, userId, (tx) =>
      tx.lockedFile.findUnique({ where: { id: fileId } }),
    );
    if (!file) throw notFound('Upload not found');
    if (file.status !== 'uploading') throw conflict('This file is already stored');
    return file;
  }

  async presignParts(userId: string, fileId: string, parts: { partNumber: number; sha256: string }[]) {
    const file = await this.upload(userId, fileId);
    for (const part of parts)
      if (part.partNumber > file.partCount)
        throw badRequest(`Part ${part.partNumber} is beyond the last part`);
    if (file.partCount > 1 && !file.s3UploadId) throw conflict('Start the upload again to carry on');
    return Promise.all(
      parts.map(async (part) => ({
        partNumber: part.partNumber,
        ...(await this.presigner.put(
          file.partCount === 1
            ? {
                key: file.s3Key,
                headers: {
                  'content-type': CONTENT_TYPE,
                  'x-amz-checksum-sha256': part.sha256,
                  'x-amz-storage-class': 'INTELLIGENT_TIERING',
                  'x-amz-meta-locked-folder': file.folderId,
                  'x-amz-meta-locked-file': file.id,
                },
                expiresInSeconds: URL_TTL_SECONDS,
              }
            : {
                key: file.s3Key,
                query: { partNumber: String(part.partNumber), uploadId: file.s3UploadId! },
                headers: { 'x-amz-checksum-sha256': part.sha256 },
                expiresInSeconds: URL_TTL_SECONDS,
              },
        )),
      })),
    );
  }

  async listParts(userId: string, fileId: string): Promise<ListPartsResponse['parts']> {
    const file = await this.upload(userId, fileId);
    if (!file.s3UploadId) return [];
    const parts: ListPartsResponse['parts'] = [];
    let marker: string | undefined;
    for (;;) {
      let page;
      try {
        page = await this.ctx.s3.send(
          new ListPartsCommand({
            Bucket: this.bucket,
            Key: file.s3Key,
            UploadId: file.s3UploadId,
            MaxParts: 1000,
            ...(marker ? { PartNumberMarker: marker } : {}),
          }),
        );
      } catch (error) {
        if (isNamed(error, 'NoSuchUpload')) return [];
        throw error;
      }
      for (const part of page.Parts ?? []) {
        if (!part.PartNumber || !part.ETag || !part.ChecksumSHA256) continue;
        parts.push({
          partNumber: part.PartNumber,
          etag: part.ETag,
          sha256: part.ChecksumSHA256,
          size: part.Size ?? 0,
        });
      }
      if (!page.IsTruncated) return parts;
      marker = page.NextPartNumberMarker;
    }
  }

  /** The encrypted thumbnail: a small object of its own, checked at completion. */
  async presignThumb(userId: string, fileId: string, thumb: { size: number; sha256: string }) {
    const file = await this.upload(userId, fileId);
    const key = lockedObjectKey(userId, file.folderId, file.id, 'thumb');
    await withUser(this.ctx.db, userId, (tx) =>
      tx.lockedFile.update({
        where: { id: fileId },
        data: { thumbKey: key, thumbBytes: thumb.size, thumbSha256: thumb.sha256 },
      }),
    );
    return this.presigner.put({
      key,
      headers: {
        'content-type': CONTENT_TYPE,
        'x-amz-checksum-sha256': thumb.sha256,
        'x-amz-storage-class': 'INTELLIGENT_TIERING',
      },
      expiresInSeconds: URL_TTL_SECONDS,
    });
  }

  private async head(key: string): Promise<HeadObjectCommandOutput | null> {
    try {
      return await this.ctx.s3.send(
        new HeadObjectCommand({ Bucket: this.bucket, Key: key, ChecksumMode: 'ENABLED' }),
      );
    } catch (error) {
      if (isNamed(error, 'NotFound', 'NoSuchKey')) return null;
      throw error;
    }
  }

  private async storedPrefix(key: string, length: number): Promise<Buffer> {
    const object = await this.ctx.s3.send(
      new GetObjectCommand({ Bucket: this.bucket, Key: key, Range: `bytes=0-${length - 1}` }),
    );
    return Buffer.from(await object.Body!.transformToByteArray());
  }

  async complete(userId: string, fileId: string, parts: UploadedPart[]): Promise<LockedFileSummary> {
    const file = await this.upload(userId, fileId);
    const ordered = [...parts].sort((a, b) => a.partNumber - b.partNumber);
    if (ordered.length !== file.partCount || ordered.some((part, index) => part.partNumber !== index + 1))
      throw badRequest(`Expected parts 1 to ${file.partCount}`);

    let expectedChecksum = ordered[0]!.sha256;
    if (file.partCount > 1) {
      if (!file.s3UploadId) throw conflict('Start the upload again to carry on');
      expectedChecksum = compositeChecksum(ordered.map((part) => part.sha256));
      try {
        await this.ctx.s3.send(
          new CompleteMultipartUploadCommand({
            Bucket: this.bucket,
            Key: file.s3Key,
            UploadId: file.s3UploadId,
            MultipartUpload: {
              Parts: ordered.map((part) => ({
                PartNumber: part.partNumber,
                ETag: part.etag,
                ChecksumSHA256: part.sha256,
              })),
            },
          }),
        );
      } catch (error) {
        // A retry after a lost response finds the upload already completed.
        if (!isNamed(error, 'NoSuchUpload')) throw error;
      }
    }

    const { prefix } = this.layoutOf(file);
    const head = await this.head(file.s3Key);
    const problems: string[] = [];
    if (!head) problems.push('the file isn’t in S3');
    else {
      if (BigInt(head.ContentLength ?? -1) !== file.objectBytes)
        problems.push(`its size is ${head.ContentLength}`);
      if (head.ChecksumSHA256 !== expectedChecksum)
        problems.push(`its checksum is ${head.ChecksumSHA256 ?? 'missing'}`);
      else if (!(await this.storedPrefix(file.s3Key, prefix.length)).equals(prefix))
        problems.push('its header isn’t the one recorded');
    }
    if (file.thumbKey) {
      const thumb = await this.head(file.thumbKey);
      if (!thumb || thumb.ContentLength !== file.thumbBytes || thumb.ChecksumSHA256 !== file.thumbSha256)
        problems.push('its thumbnail didn’t arrive intact');
    }
    if (problems.length > 0) {
      // The parts are used up either way; the next attempt starts a fresh upload with the same bytes.
      if (file.partCount > 1)
        await withUser(this.ctx.db, userId, (tx) =>
          tx.lockedFile.update({ where: { id: fileId }, data: { s3UploadId: null } }),
        );
      throw new HttpError(422, 'verification_failed', `The upload didn’t verify: ${problems.join('; ')}`);
    }

    const now = new Date();
    const stored = await withUser(this.ctx.db, userId, async (tx) => {
      const { count } = await tx.lockedFile.updateMany({
        where: { id: fileId, status: 'uploading' },
        data: {
          status: 'stored',
          storedAt: now,
          lastSeenInS3At: now,
          s3UploadId: null,
          s3ChecksumSha256: head!.ChecksumSHA256 ?? null,
          s3VersionId: head!.VersionId ?? null,
        },
      });
      if (count > 0)
        await tx.user.update({
          where: { id: userId },
          data: { storageUsedBytes: { increment: file.objectBytes } },
        });
      return tx.lockedFile.findUniqueOrThrow({ where: { id: fileId } });
    });
    return this.summary(stored);
  }

  private async abortMultipart(key: string, uploadId: string): Promise<void> {
    await this.ctx.s3
      .send(new AbortMultipartUploadCommand({ Bucket: this.bucket, Key: key, UploadId: uploadId }))
      .catch((error: unknown) => {
        if (!isNamed(error, 'NoSuchUpload')) throw error;
      });
  }

  /** An unfinished upload: nothing of it was stored, so it can go. */
  private async dropUpload(userId: string, file: LockedFile): Promise<void> {
    if (file.s3UploadId) await this.abortMultipart(file.s3Key, file.s3UploadId);
    await withUser(this.ctx.db, userId, (tx) =>
      tx.lockedFile.deleteMany({ where: { id: file.id, status: 'uploading' } }),
    );
  }

  async abort(userId: string, fileId: string): Promise<void> {
    await this.dropUpload(userId, await this.upload(userId, fileId));
  }

  // ─── files ─────────────────────────────────────────────────────────────────

  private async summary(file: LockedFile): Promise<LockedFileSummary> {
    return {
      id: file.id,
      folderId: file.folderId,
      size: Number(file.sizeBytes),
      objectSize: Number(file.objectBytes),
      wrappedKey: file.wrappedKey,
      meta: file.meta,
      thumbUrl: file.thumbKey ? await this.urls.raw(file.thumbKey) : null,
      storedAt: (file.storedAt ?? file.createdAt).toISOString(),
      deletedAt: file.deletedAt?.toISOString() ?? null,
    };
  }

  async files(userId: string, folderId: string, view: 'stored' | 'deleted'): Promise<LockedFileSummary[]> {
    const files = await withUser(this.ctx.db, userId, async (tx) => {
      await this.row(tx, folderId);
      return tx.lockedFile.findMany({
        where: { folderId, status: 'stored', deletedAt: view === 'deleted' ? { not: null } : null },
        orderBy: [{ storedAt: 'desc' }, { id: 'asc' }],
      });
    });
    return Promise.all(files.map((file) => this.summary(file)));
  }

  async content(userId: string, fileId: string): Promise<{ url: string; objectSize: number }> {
    const file = await withUser(this.ctx.db, userId, (tx) =>
      tx.lockedFile.findUnique({ where: { id: fileId } }),
    );
    if (!file || file.status !== 'stored') throw notFound('Locked file not found');
    return { url: await this.urls.raw(file.s3Key), objectSize: Number(file.objectBytes) };
  }

  async deleteFiles(userId: string, ids: string[], meta: RequestMeta): Promise<{ deleted: number }> {
    return withUser(this.ctx.db, userId, async (tx) => {
      const files = await tx.lockedFile.findMany({
        where: { id: { in: ids }, status: 'stored', deletedAt: null },
        select: { id: true, folderId: true },
      });
      if (files.length === 0) return { deleted: 0 };
      await tx.lockedFile.updateMany({
        where: { id: { in: files.map((file) => file.id) } },
        data: { deletedAt: new Date() },
      });
      await audit(tx, {
        userId,
        type: 'locked.files_deleted',
        meta,
        metadata: { count: files.length, folderIds: [...new Set(files.map((file) => file.folderId))] },
      });
      return { deleted: files.length };
    });
  }

  async restoreFiles(userId: string, ids: string[], meta: RequestMeta): Promise<{ restored: number }> {
    return withUser(this.ctx.db, userId, async (tx) => {
      const files = await tx.lockedFile.findMany({
        where: { id: { in: ids }, status: 'stored', deletedAt: { not: null } },
        select: { id: true, folderId: true },
      });
      if (files.length === 0) return { restored: 0 };
      const folderIds = [...new Set(files.map((file) => file.folderId))];
      await tx.lockedFile.updateMany({
        where: { id: { in: files.map((file) => file.id) } },
        data: { deletedAt: null },
      });
      // A file can't be back in a deleted folder: the folder comes back with it.
      await tx.lockedFolder.updateMany({
        where: { id: { in: folderIds }, deletedAt: { not: null } },
        data: { deletedAt: null },
      });
      await audit(tx, {
        userId,
        type: 'locked.files_restored',
        meta,
        metadata: { count: files.length, folderIds },
      });
      return { restored: files.length };
    });
  }
}
