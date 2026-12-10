import {
  AbortMultipartUploadCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  ListObjectsV2Command,
} from '@aws-sdk/client-s3';
import { LOCKED_FOLDER_FILE, lockedFolderFileSchema, TRASH_DAYS } from '@memory-vault/shared';
import { lockedLayout, lockedPrefixLength, readLockedHeader } from '@memory-vault/shared/locked';
import { audit } from '../auth/audit';
import type { AppContext } from '../context';
import { withUser } from '../db';
import { lockedFolderPrefix, parseKey } from '../storage/keys';

type LockedMaintenanceContext = Pick<AppContext, 'db' | 's3' | 'env' | 'logger'>;

const DAY_MS = 24 * 60 * 60 * 1000;
const isNamed = (error: unknown, ...names: string[]) =>
  names.includes((error as { name?: string }).name ?? '');

export interface LockedPurgeSummary {
  purged: number;
  failed: number;
  /** Deleted folders past 30 days with nothing left in them. */
  foldersRemoved: number;
  /** Uploads given up (past their expiry): nothing of them was stored. */
  uploadsDropped: number;
}

async function usersOf(ctx: LockedMaintenanceContext, userId?: string): Promise<string[]> {
  if (userId) return [userId];
  const users = await ctx.db.user.findMany({ where: { status: { not: 'deleted' } }, select: { id: true } });
  return users.map((user) => user.id);
}

/**
 * Like Trash: locked files in Recently deleted for 30 days get an S3 delete marker (the
 * versions stay until the expire-old-versions rule removes them 30 days later), then their
 * rows go. If S3 refuses, the file stays where it is and the next run tries again.
 */
export async function purgeLocked(
  ctx: LockedMaintenanceContext,
  options: { userId?: string; now?: Date } = {},
): Promise<LockedPurgeSummary> {
  const now = options.now ?? new Date();
  const due = new Date(now.getTime() - TRASH_DAYS * DAY_MS);
  const summary: LockedPurgeSummary = { purged: 0, failed: 0, foldersRemoved: 0, uploadsDropped: 0 };
  const bucket = ctx.env.S3_BUCKET;

  for (const userId of await usersOf(ctx, options.userId)) {
    const files = await withUser(ctx.db, userId, (tx) =>
      tx.lockedFile.findMany({ where: { status: 'stored', deletedAt: { lte: due } }, take: 5000 }),
    );
    const purged: { folderId: string; bytes: bigint }[] = [];
    for (const file of files) {
      try {
        for (const Key of [file.s3Key, file.thumbKey].filter((key): key is string => Boolean(key)))
          await ctx.s3.send(new DeleteObjectCommand({ Bucket: bucket, Key }));
      } catch (error) {
        summary.failed += 1;
        ctx.logger.warn({ fileId: file.id, err: error }, 'locked purge: S3 refused a delete');
        break;
      }
      await withUser(ctx.db, userId, async (tx) => {
        await tx.lockedFile.delete({ where: { id: file.id } });
        await tx.$executeRaw`
          UPDATE users SET storage_used_bytes = greatest(storage_used_bytes - ${file.objectBytes}, 0)
          WHERE id = ${userId}::uuid`;
      });
      purged.push({ folderId: file.folderId, bytes: file.objectBytes });
      summary.purged += 1;
    }
    if (purged.length > 0) {
      await audit(ctx.db, {
        userId,
        type: 'locked.files_purged',
        metadata: {
          count: purged.length,
          bytes: Number(purged.reduce((sum, file) => sum + file.bytes, 0n)),
          folderIds: [...new Set(purged.map((file) => file.folderId))],
        },
      });
    }

    // Uploads that were never finished: abort what S3 holds of them and forget them.
    const stale = await withUser(ctx.db, userId, (tx) =>
      tx.lockedFile.findMany({ where: { status: 'uploading', expiresAt: { lte: now } } }),
    );
    for (const upload of stale) {
      if (upload.s3UploadId) {
        await ctx.s3
          .send(
            new AbortMultipartUploadCommand({
              Bucket: bucket,
              Key: upload.s3Key,
              UploadId: upload.s3UploadId,
            }),
          )
          .catch((error: unknown) => {
            if (!isNamed(error, 'NoSuchUpload')) throw error;
          });
      }
      if (upload.thumbKey)
        await ctx.s3.send(new DeleteObjectCommand({ Bucket: bucket, Key: upload.thumbKey }));
      await withUser(ctx.db, userId, (tx) =>
        tx.lockedFile.deleteMany({ where: { id: upload.id, status: 'uploading' } }),
      );
      summary.uploadsDropped += 1;
    }

    // Deleted folders past 30 days, once nothing is left in them.
    const folders = await withUser(ctx.db, userId, (tx) =>
      tx.lockedFolder.findMany({ where: { deletedAt: { lte: due }, files: { none: {} } } }),
    );
    for (const folder of folders) {
      await ctx.s3.send(
        new DeleteObjectCommand({
          Bucket: bucket,
          Key: `${lockedFolderPrefix(userId, folder.id)}${LOCKED_FOLDER_FILE}`,
        }),
      );
      await withUser(ctx.db, userId, (tx) => tx.lockedFolder.delete({ where: { id: folder.id } }));
      summary.foldersRemoved += 1;
    }
  }
  if (summary.purged || summary.failed || summary.foldersRemoved || summary.uploadsDropped)
    ctx.logger.info(summary, 'locked purge');
  return summary;
}

async function listLocked(ctx: LockedMaintenanceContext, userId: string) {
  const objects = new Map<string, { size: number; lastModified: Date | undefined }>();
  let ContinuationToken: string | undefined;
  do {
    const page = await ctx.s3.send(
      new ListObjectsV2Command({
        Bucket: ctx.env.S3_BUCKET,
        Prefix: `users/${userId}/locked/`,
        ...(ContinuationToken ? { ContinuationToken } : {}),
      }),
    );
    for (const object of page.Contents ?? [])
      if (object.Key) objects.set(object.Key, { size: object.Size ?? 0, lastModified: object.LastModified });
    ContinuationToken = page.IsTruncated ? page.NextContinuationToken : undefined;
  } while (ContinuationToken);
  return objects;
}

export interface LockedIntegrity {
  filesInDatabase: number;
  objectsInS3: number;
  missingInS3: { fileId: string; key: string }[];
  sizeMismatches: { fileId: string; key: string; database: string; s3: number }[];
  /** Encrypted files in S3 with no record: `rebuild-index` brings them back. */
  unrecordedInS3: { key: string; size: number }[];
  /** Folders without their folder.json (the key bundle) next to the files. */
  foldersWithoutKeyFile: string[];
}

/** Every stored locked file has its object in S3 at the recorded size, and every folder its key bundle. */
export async function checkLockedIntegrity(
  ctx: LockedMaintenanceContext,
  userId: string,
): Promise<LockedIntegrity> {
  const objects = await listLocked(ctx, userId);
  const { files, folders } = await withUser(ctx.db, userId, async (tx) => ({
    files: await tx.lockedFile.findMany({
      where: { status: 'stored' },
      select: { id: true, s3Key: true, objectBytes: true },
    }),
    folders: await tx.lockedFolder.findMany({ select: { id: true } }),
  }));
  const result: LockedIntegrity = {
    filesInDatabase: files.length,
    objectsInS3: [...objects.keys()].filter((key) => key.endsWith('.mvlk')).length,
    missingInS3: [],
    sizeMismatches: [],
    unrecordedInS3: [],
    foldersWithoutKeyFile: [],
  };
  const recorded = new Set<string>();
  const seen: string[] = [];
  for (const file of files) {
    recorded.add(file.s3Key);
    const object = objects.get(file.s3Key);
    if (!object) result.missingInS3.push({ fileId: file.id, key: file.s3Key });
    else {
      seen.push(file.id);
      if (BigInt(object.size) !== file.objectBytes)
        result.sizeMismatches.push({
          fileId: file.id,
          key: file.s3Key,
          database: file.objectBytes.toString(),
          s3: object.size,
        });
    }
  }
  for (const [key, object] of objects) {
    const parsed = parseKey(key);
    if (parsed?.kind === 'locked' && parsed.part === 'mvlk' && !recorded.has(key))
      result.unrecordedInS3.push({ key, size: object.size });
  }
  for (const folder of folders)
    if (!objects.has(`${lockedFolderPrefix(userId, folder.id)}${LOCKED_FOLDER_FILE}`))
      result.foldersWithoutKeyFile.push(folder.id);
  if (seen.length > 0)
    await withUser(ctx.db, userId, (tx) =>
      tx.lockedFile.updateMany({ where: { id: { in: seen } }, data: { lastSeenInS3At: new Date() } }),
    );
  return result;
}

export const lockedHealthy = (result: LockedIntegrity) =>
  !result.missingInS3.length &&
  !result.sizeMismatches.length &&
  !result.unrecordedInS3.length &&
  !result.foldersWithoutKeyFile.length;

async function readObject(ctx: LockedMaintenanceContext, key: string, range?: string): Promise<Buffer> {
  const object = await ctx.s3.send(
    new GetObjectCommand({ Bucket: ctx.env.S3_BUCKET, Key: key, ...(range ? { Range: range } : {}) }),
  );
  return Buffer.from(await object.Body!.transformToByteArray());
}

/**
 * Rebuilds a user's locked folders from the bucket alone: each `folder.json` gives a folder
 * (its name and key bundle), each `.mvlk` header a file. Recently deleted isn't kept in S3,
 * so files come back as not deleted; nothing is lost that way.
 */
export async function rebuildLocked(
  ctx: LockedMaintenanceContext,
  userId: string,
): Promise<{ folders: number; files: number; skipped: string[] }> {
  const objects = await listLocked(ctx, userId);
  const skipped: string[] = [];
  let folders = 0;
  let files = 0;
  const known = new Set<string>();

  for (const [key, object] of objects) {
    const parsed = parseKey(key);
    if (parsed?.kind !== 'locked' || parsed.part !== 'folder') continue;
    const file = lockedFolderFileSchema.safeParse(JSON.parse((await readObject(ctx, key)).toString('utf8')));
    if (!file.success || file.data.folderId !== parsed.folderId) {
      skipped.push(key);
      continue;
    }
    await withUser(ctx.db, userId, (tx) =>
      tx.lockedFolder.upsert({
        where: { id: parsed.folderId },
        create: {
          id: parsed.folderId,
          userId,
          name: file.data.name,
          bundle: file.data.bundle,
          keyVerifier: file.data.keyVerifier,
          createdAt: new Date(file.data.createdAt),
          bundleChangedAt: object.lastModified ?? new Date(),
        },
        update: {},
      }),
    );
    known.add(parsed.folderId);
    folders += 1;
  }

  for (const [key, object] of objects) {
    const parsed = parseKey(key);
    if (parsed?.kind !== 'locked' || parsed.part !== 'mvlk') continue;
    if (!known.has(parsed.folderId)) {
      skipped.push(key);
      continue;
    }
    const start = await readObject(ctx, key, 'bytes=0-8');
    const length = lockedPrefixLength(start);
    const header = length ? readLockedHeader(await readObject(ctx, key, `bytes=0-${length - 1}`)) : null;
    if (!header || header.fileId !== parsed.fileId || header.folderId !== parsed.folderId) {
      skipped.push(key);
      continue;
    }
    if (lockedLayout(length!, header.size, header.chunkSize).objectSize !== object.size) {
      skipped.push(key);
      continue;
    }
    const thumbKey = key.replace(/\.mvlk$/, '.thumb');
    const thumb = objects.get(thumbKey);
    const storedAt = object.lastModified ?? new Date();
    const created = await withUser(ctx.db, userId, async (tx) => {
      if (await tx.lockedFile.findUnique({ where: { id: header.fileId } })) return false;
      // The same content stored twice (an earlier upload that lost its record): keep the first.
      if (
        await tx.lockedFile.findUnique({
          where: { folderId_tag: { folderId: header.folderId, tag: header.tag } },
        })
      ) {
        skipped.push(`${key} (the same content as another file in the folder)`);
        return false;
      }
      await tx.lockedFile.create({
        data: {
          id: header.fileId,
          userId,
          folderId: header.folderId,
          tag: header.tag,
          sizeBytes: BigInt(header.size),
          objectBytes: BigInt(object.size),
          wrappedKey: header.wrappedKey,
          meta: header.meta,
          s3Key: key,
          partCount: lockedLayout(length!, header.size, header.chunkSize).partCount,
          status: 'stored',
          expiresAt: storedAt,
          createdAt: storedAt,
          storedAt,
          lastSeenInS3At: new Date(),
          ...(thumb ? { thumbKey, thumbBytes: thumb.size } : {}),
        },
      });
      return true;
    });
    if (created) files += 1;
  }
  if (skipped.length) ctx.logger.warn({ skipped }, 'rebuild: locked objects that could not be read');
  return { folders, files, skipped };
}
