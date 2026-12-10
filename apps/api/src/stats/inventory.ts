import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { GetObjectCommand, ListObjectsV2Command } from '@aws-sdk/client-s3';
import {
  STORAGE_CATEGORIES,
  type AccessTier,
  type StorageCategory,
  type StorageTotals,
  type TierBreakdown,
} from '@memory-vault/shared';
import type { AppContext } from '../context';
import { isUuid, newId, withUser } from '../db';
import type { Prisma } from '../generated/prisma/client';

type InventoryContext = Pick<AppContext, 'db' | 's3' | 'env' | 'logger'>;

const MONITORED_FROM_BYTES = 128 * 1024;

/**
 * Where S3 delivers the daily inventory: the configuration "vault-daily", destination this
 * bucket with the prefix system/inventory (docs/setup/phase-2-aws-m6.md). Both can be moved
 * with S3_INVENTORY_BUCKET and S3_INVENTORY_PREFIX.
 */
export function inventoryLocation(env: AppContext['env']): { bucket: string; prefix: string } {
  const prefix = env.S3_INVENTORY_PREFIX ?? `system/inventory/${env.S3_BUCKET}/vault-daily/`;
  return {
    bucket: env.S3_INVENTORY_BUCKET ?? env.S3_BUCKET,
    prefix: prefix.endsWith('/') ? prefix : `${prefix}/`,
  };
}

export const emptyTotals = (): StorageTotals => ({
  current: Object.fromEntries(STORAGE_CATEGORIES.map((category) => [category, {}])) as Record<
    StorageCategory,
    TierBreakdown
  >,
  system: {},
  kept: {},
});

export function addTo(breakdown: TierBreakdown, tier: AccessTier, bytes: number, monitored: boolean): void {
  const amount = (breakdown[tier] ??= { objects: 0, bytes: 0, monitored: 0, monitoredBytes: 0 });
  amount.objects += 1;
  amount.bytes += bytes;
  if (monitored) {
    amount.monitored += 1;
    amount.monitoredBytes += bytes;
  }
}

export function tierOf(storageClass: string, accessTier: string): AccessTier {
  if (storageClass === 'STANDARD') return 'standard';
  if (storageClass !== 'INTELLIGENT_TIERING') return 'other';
  switch (accessTier) {
    case 'INFREQUENT':
      return 'infrequent';
    case 'ARCHIVE_INSTANT_ACCESS':
      return 'archiveInstant';
    case 'ARCHIVE':
      return 'archive';
    case 'DEEP_ARCHIVE':
      return 'deepArchive';
    default:
      return 'frequent';
  }
}

/** Whose an object is and what kind; null for objects of the app itself (system/…, test/…). */
export function categoryOf(key: string): { userId: string; category: StorageCategory } | null {
  const match = /^users\/([0-9a-f-]{36})\/([^/]+)\//.exec(key);
  if (!match || !isUuid(match[1]!)) return null;
  const area = match[2]!;
  const category: StorageCategory =
    area === 'originals'
      ? 'originals'
      : area === 'thumbs' || area === 'streams'
        ? 'previews'
        : area === 'locked'
          ? 'locked'
          : 'other';
  return { userId: match[1], category };
}

/** One CSV line of an inventory file: every field in double quotes, quotes doubled inside. */
export function parseCsvLine(line: string): string[] {
  const fields: string[] = [];
  let index = 0;
  while (index <= line.length) {
    if (line[index] === '"') {
      let value = '';
      index += 1;
      while (index < line.length) {
        if (line[index] === '"') {
          if (line[index + 1] === '"') {
            value += '"';
            index += 2;
            continue;
          }
          index += 1;
          break;
        }
        value += line[index];
        index += 1;
      }
      fields.push(value);
      index += 1; // the comma
    } else {
      const end = line.indexOf(',', index);
      fields.push(line.slice(index, end === -1 ? line.length : end));
      index = end === -1 ? line.length + 1 : end + 1;
    }
  }
  return fields;
}

interface Manifest {
  sourceBucket: string;
  fileFormat: string;
  fileSchema: string;
  creationTimestamp?: string;
  files: { key: string; size: number; MD5checksum: string }[];
}

export interface InventoryImport {
  imported: boolean;
  reason?: string;
  takenAt?: string;
  manifestKey?: string;
  objects?: number;
  users?: number;
}

async function read(ctx: InventoryContext, Bucket: string, Key: string): Promise<Buffer | null> {
  try {
    const response = await ctx.s3.send(new GetObjectCommand({ Bucket, Key }));
    return Buffer.from(await response.Body!.transformToByteArray());
  } catch (error) {
    const value = error as { name?: string; $metadata?: { httpStatusCode?: number } };
    if (value.name === 'NoSuchKey' || value.$metadata?.httpStatusCode === 404) return null;
    throw error;
  }
}

/** The newest report's folders first (they are named after when S3 began listing: 2026-12-10T01-00Z). */
async function reportFolders(ctx: InventoryContext, bucket: string, prefix: string): Promise<string[]> {
  const folders: string[] = [];
  let ContinuationToken: string | undefined;
  do {
    const page = await ctx.s3.send(
      new ListObjectsV2Command({
        Bucket: bucket,
        Prefix: prefix,
        Delimiter: '/',
        ...(ContinuationToken ? { ContinuationToken } : {}),
      }),
    );
    for (const common of page.CommonPrefixes ?? [])
      if (common.Prefix && /\/\d{4}-\d{2}-\d{2}T\d{2}-\d{2}Z\/$/.test(common.Prefix))
        folders.push(common.Prefix);
    ContinuationToken = page.IsTruncated ? page.NextContinuationToken : undefined;
  } while (ContinuationToken);
  return folders.sort().reverse();
}

const takenAtOf = (folder: string, manifest: Manifest): Date => {
  const fromManifest = Number(manifest.creationTimestamp);
  if (Number.isFinite(fromManifest) && fromManifest > 0) return new Date(fromManifest);
  const [, date, hours, minutes] = /(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})Z\/$/.exec(folder)!;
  return new Date(`${date}T${hours}:${minutes}:00.000Z`);
};

/**
 * Reads the newest S3 Inventory report and records, per account, how many objects and bytes
 * are in each access tier: what the Storage page's tiers and cost come from. A report is
 * checked against its MD5s before anything is counted, and imported once.
 */
export async function runInventoryImport(ctx: InventoryContext): Promise<InventoryImport> {
  const { bucket, prefix } = inventoryLocation(ctx.env);
  let found: { folder: string; manifestKey: string; manifest: Manifest; body: Buffer } | null = null;
  for (const folder of await reportFolders(ctx, bucket, prefix)) {
    const manifestKey = `${folder}manifest.json`;
    const body = await read(ctx, bucket, manifestKey);
    // A report still being written has no manifest yet: the one before it is the newest.
    if (!body) continue;
    found = { folder, manifestKey, manifest: JSON.parse(body.toString('utf8')) as Manifest, body };
    break;
  }
  if (!found) return { imported: false, reason: 'No inventory report has arrived yet.' };
  const { folder, manifestKey, manifest, body } = found;
  const takenAt = takenAtOf(folder, manifest);

  const users = await ctx.db.user.findMany({ where: { status: { not: 'deleted' } }, select: { id: true } });
  const done = await Promise.all(
    users.map((user) =>
      withUser(ctx.db, user.id, (tx) => tx.storageReport.count({ where: { userId: user.id, takenAt } })),
    ),
  );
  if (done.every(Boolean))
    return { imported: false, reason: 'Already imported.', takenAt: takenAt.toISOString(), manifestKey };

  const checksum = (await read(ctx, bucket, `${folder}manifest.checksum`))?.toString('utf8').trim();
  if (checksum !== createHash('md5').update(body).digest('hex'))
    throw new Error(`inventory manifest ${manifestKey} does not match its checksum`);
  if (manifest.fileFormat !== 'CSV') throw new Error(`inventory format ${manifest.fileFormat} is not CSV`);
  const columns = manifest.fileSchema.split(',').map((name) => name.trim());
  const column = (name: string) => columns.indexOf(name);
  const at = {
    key: column('Key'),
    size: column('Size'),
    isLatest: column('IsLatest'),
    isDeleteMarker: column('IsDeleteMarker'),
    storageClass: column('StorageClass'),
    accessTier: column('IntelligentTieringAccessTier'),
  };
  if (at.key < 0 || at.size < 0 || at.storageClass < 0)
    throw new Error(`inventory report lacks Size or StorageClass: ${manifest.fileSchema}`);

  const perUser = new Map<string, StorageTotals>(users.map((user) => [user.id, emptyTotals()]));
  const system: TierBreakdown = {};
  let objects = 0;
  for (const file of manifest.files) {
    const gz = await read(ctx, bucket, file.key);
    if (!gz) throw new Error(`inventory file ${file.key} is missing`);
    if (createHash('md5').update(gz).digest('hex') !== file.MD5checksum)
      throw new Error(`inventory file ${file.key} does not match its checksum`);
    for (const line of gunzipSync(gz).toString('utf8').split('\n')) {
      if (!line) continue;
      const fields = parseCsvLine(line);
      if (at.isDeleteMarker >= 0 && fields[at.isDeleteMarker] === 'true') continue;
      const key = decodeURIComponent(fields[at.key]!.replace(/\+/g, ' '));
      const bytes = Number(fields[at.size] || 0);
      const storageClass = fields[at.storageClass] ?? '';
      const tier = tierOf(storageClass, at.accessTier >= 0 ? (fields[at.accessTier] ?? '') : '');
      const monitored = storageClass === 'INTELLIGENT_TIERING' && bytes >= MONITORED_FROM_BYTES;
      const current = at.isLatest < 0 || fields[at.isLatest] === 'true';
      objects += 1;
      const owner = categoryOf(key);
      const totals = owner ? perUser.get(owner.userId) : undefined;
      if (!owner || !totals) addTo(system, tier, bytes, monitored);
      else if (current) addTo(totals.current[owner.category], tier, bytes, monitored);
      else addTo(totals.kept, tier, bytes, monitored);
    }
  }

  for (const [userId, totals] of perUser) {
    totals.system = system;
    await withUser(ctx.db, userId, (tx) =>
      tx.storageReport.upsert({
        where: { userId_takenAt: { userId, takenAt } },
        create: {
          id: newId(),
          userId,
          takenAt,
          manifestKey,
          totals: totals as unknown as Prisma.InputJsonObject,
        },
        update: { manifestKey, totals: totals as unknown as Prisma.InputJsonObject, importedAt: new Date() },
      }),
    );
  }
  ctx.logger.info({ takenAt, objects, users: perUser.size }, 'S3 inventory imported');
  return { imported: true, takenAt: takenAt.toISOString(), manifestKey, objects, users: perUser.size };
}
