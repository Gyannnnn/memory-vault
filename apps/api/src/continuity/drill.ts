import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { createWriteStream, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { gunzipSync } from 'node:zlib';
import { GetObjectCommand, ListObjectsV2Command, PutObjectCommand, type _Object } from '@aws-sdk/client-s3';
import pg from 'pg';
import {
  DRILL_SAMPLE_SIZE,
  drillCheckIds,
  formatBytes,
  type DrillCheck,
  type DrillCheckId,
  type DrillStatus,
} from '@memory-vault/shared';
import type { AppContext } from '../context';
import { Prisma, withUser } from '../db';

type DrillContext = Pick<AppContext, 'db' | 's3' | 'env' | 'logger'>;

const HOUR = 60 * 60 * 1000;
/** Backups and catalogues are made nightly; older than this means the nightly job stopped. */
const NIGHTLY_MAX_AGE_HOURS = 48;
/** The integrity check is weekly. */
const WEEKLY_MAX_AGE_HOURS = 8 * 24;
/** Keep the sample small enough for a slow line: photos up to 10 MB, one video up to 50 MB. */
const SAMPLE_PHOTO_MAX_BYTES = 10_000_000;
const SAMPLE_VIDEO_MAX_BYTES = 50_000_000;

/** What a restored backup holds for this user. */
export interface RestoredBackup {
  assetIds: Set<string>;
  /** The newest file the backup knows: everything recorded before it must be there. */
  newestAssetAt: Date | null;
  counts: { assets: number; locations: number; namedPeople: number; albums: number };
  /** Problems pg_restore reported but carried on past. */
  warnings: number;
}

/** Restores a pg_dump file somewhere temporary and reads it back (pg_restore in production). */
export type RestoreBackup = (dumpFile: string, userId: string) => Promise<RestoredBackup>;

export interface DrillDeps {
  restore?: RestoreBackup;
  now?: () => Date;
}

const hoursOld = (date: Date | undefined, now: Date) =>
  date ? Math.round(((now.getTime() - date.getTime()) / HOUR) * 10) / 10 : null;

async function listAll(ctx: DrillContext, Prefix: string): Promise<_Object[]> {
  const objects: _Object[] = [];
  let ContinuationToken: string | undefined;
  do {
    const page = await ctx.s3.send(
      new ListObjectsV2Command({
        Bucket: ctx.env.S3_BUCKET,
        Prefix,
        ...(ContinuationToken ? { ContinuationToken } : {}),
      }),
    );
    objects.push(...(page.Contents ?? []));
    ContinuationToken = page.IsTruncated ? page.NextContinuationToken : undefined;
  } while (ContinuationToken);
  return objects;
}

const newest = (objects: _Object[]) =>
  objects.reduce<_Object | undefined>(
    (best, object) =>
      !best || (object.LastModified?.getTime() ?? 0) > (best.LastModified?.getTime() ?? 0) ? object : best,
    undefined,
  );

async function getBytes(ctx: DrillContext, Key: string): Promise<Buffer> {
  const response = await ctx.s3.send(new GetObjectCommand({ Bucket: ctx.env.S3_BUCKET, Key }));
  return Buffer.from(await response.Body!.transformToByteArray());
}

function run(command: string, args: string[]): Promise<{ code: number; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => (stderr = (stderr + chunk.toString()).slice(-4000)));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code: code ?? 1, stderr }));
  });
}

/**
 * Restores the dump into a throwaway database next to the real one (tables and rows only:
 * indexes are skipped, they aren't needed to read it back), reads this user's rows, and
 * drops it again.
 */
export function pgRestoreBackup(migrateUrl: string | undefined): RestoreBackup {
  return async (dumpFile, userId) => {
    if (!migrateUrl) throw new Error('DATABASE_MIGRATE_URL is needed to restore a backup');
    const name = `vault_drill_${randomBytes(4).toString('hex')}`;
    const admin = new pg.Client({ connectionString: migrateUrl });
    await admin.connect();
    try {
      await admin.query(`CREATE DATABASE ${name}`);
      try {
        const target = new URL(migrateUrl);
        target.pathname = `/${name}`;
        const restored = await run('pg_restore', [
          '--no-owner',
          '--no-acl',
          '--section=pre-data',
          '--section=data',
          `--dbname=${target.toString()}`,
          dumpFile,
        ]);
        const warnings = Number(/errors ignored on restore: (\d+)/.exec(restored.stderr)?.[1] ?? 0);
        if (restored.code !== 0 && !warnings)
          throw new Error(`pg_restore failed: ${restored.stderr.trim().split('\n').at(-1) ?? ''}`);
        const db = new pg.Client({ connectionString: target.toString() });
        await db.connect();
        try {
          const ids = await db.query<{ id: string }>('SELECT id FROM assets WHERE user_id = $1', [userId]);
          const facts = await db.query<{
            newest: Date | null;
            locations: number;
            people: number;
            albums: number;
          }>(
            `SELECT (SELECT max(created_at) FROM assets WHERE user_id = $1) AS newest,
                    (SELECT count(*) FROM asset_origins WHERE user_id = $1)::int AS locations,
                    (SELECT count(*) FROM people WHERE user_id = $1 AND name IS NOT NULL)::int AS people,
                    (SELECT count(*) FROM albums WHERE user_id = $1)::int AS albums`,
            [userId],
          );
          const row = facts.rows[0]!;
          return {
            assetIds: new Set(ids.rows.map((item) => item.id)),
            newestAssetAt: row.newest,
            counts: {
              assets: ids.rows.length,
              locations: row.locations,
              namedPeople: row.people,
              albums: row.albums,
            },
            warnings,
          };
        } finally {
          await db.end();
        }
      } finally {
        await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      }
    } finally {
      await admin.end();
    }
  };
}

async function checkBackup(
  ctx: DrillContext,
  userId: string,
  restore: RestoreBackup,
  now: Date,
): Promise<Omit<DrillCheck, 'id'>> {
  const latest = newest(await listAll(ctx, 'system/db-backups/daily/'));
  if (!latest?.Key) return { status: 'failed', detail: 'No database backup was found in S3.' };
  const age = hoursOld(latest.LastModified, now);
  const directory = mkdtempSync(join(tmpdir(), 'vault-drill-'));
  try {
    const file = join(directory, 'vault.dump');
    const response = await ctx.s3.send(new GetObjectCommand({ Bucket: ctx.env.S3_BUCKET, Key: latest.Key }));
    await pipeline(response.Body as Readable, createWriteStream(file));
    const restored = await restore(file, userId);
    // Everything recorded up to the backup's newest file must be in it (an empty backup:
    // everything recorded a couple of hours before it was uploaded).
    const upTo = restored.newestAssetAt ?? new Date((latest.LastModified ?? now).getTime() - 2 * HOUR);
    const live = await withUser(ctx.db, userId, (tx) =>
      tx.asset.findMany({ where: { createdAt: { lte: upTo } }, select: { id: true } }),
    );
    const missing = live.filter((asset) => !restored.assetIds.has(asset.id)).length;
    const facts = {
      key: latest.Key,
      ageHours: age,
      sizeBytes: latest.Size ?? null,
      restoredFiles: restored.counts.assets,
      restoredLocations: restored.counts.locations,
      restoredNamedPeople: restored.counts.namedPeople,
      restoredAlbums: restored.counts.albums,
      filesRecordedBefore: live.length,
      missing,
      restoreWarnings: restored.warnings,
    };
    if (missing > 0)
      return {
        status: 'failed',
        detail: `The backup restored, but ${missing.toLocaleString('en')} files recorded before it are missing from it.`,
        facts,
      };
    const restoredLine = `Restored ${restored.counts.assets.toLocaleString('en')} files, ${restored.counts.locations.toLocaleString('en')} locations and ${restored.counts.albums.toLocaleString('en')} albums from it into a scratch database: nothing missing.`;
    if (age !== null && age > NIGHTLY_MAX_AGE_HOURS)
      return {
        status: 'warning',
        detail: `The newest backup is ${Math.round(age / 24)} days old; the nightly backup may have stopped. ${restoredLine}`,
        facts,
      };
    if (restored.warnings > 0)
      return {
        status: 'warning',
        detail: `${restoredLine} pg_restore reported ${restored.warnings} problem(s) it carried on past.`,
        facts,
      };
    return {
      status: 'ok',
      detail: `Last night's backup (${formatBytes(latest.Size ?? 0)}, ${age ?? '?'} h old). ${restoredLine}`,
      facts,
    };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

async function checkCatalogue(ctx: DrillContext, userId: string, now: Date): Promise<Omit<DrillCheck, 'id'>> {
  const Key = `system/catalog/${userId}/latest.jsonl.gz`;
  let body: Buffer;
  try {
    body = await getBytes(ctx, Key);
  } catch {
    return { status: 'failed', detail: 'No catalogue export was found in S3.' };
  }
  const lines = gunzipSync(body).toString('utf8').split('\n').filter(Boolean);
  const header = JSON.parse(lines[0] ?? '{}') as { format?: string; exportedAt?: string };
  if (header.format !== 'memory-vault-catalog/1' || !header.exportedAt)
    return { status: 'failed', detail: 'The catalogue export could not be read.' };
  const exportedAt = new Date(header.exportedAt);
  const shas = new Set(lines.slice(1).map((line) => (JSON.parse(line) as { sha256: string }).sha256));
  const live = await withUser(ctx.db, userId, (tx) =>
    tx.asset.findMany({
      where: { status: 'verified', verifiedAt: { lte: exportedAt } },
      select: { sha256: true },
    }),
  );
  const missing = live.filter((asset) => !shas.has(asset.sha256)).length;
  const age = hoursOld(exportedAt, now);
  const facts = { files: shas.size, filesRecordedBefore: live.length, missing, ageHours: age };
  if (missing > 0)
    return {
      status: 'failed',
      detail: `The catalogue is missing ${missing.toLocaleString('en')} files recorded before it was made.`,
      facts,
    };
  if (age !== null && age > NIGHTLY_MAX_AGE_HOURS)
    return {
      status: 'warning',
      detail: `The catalogue is ${Math.round(age / 24)} days old; the nightly export may have stopped. It lists all ${shas.size.toLocaleString('en')} files it should.`,
      facts,
    };
  return {
    status: 'ok',
    detail: `Lists every file's name, folders and dates (${shas.size.toLocaleString('en')} files, ${age ?? '?'} h old): enough to rebuild the library without the database.`,
    facts,
  };
}

interface SampleRow {
  id: string;
  s3_key: string;
  sha256: string;
  size_bytes: bigint;
  kind: string;
  source: string | null;
}

/** One file from each source, one video, then random photos, up to the sample size. */
async function pickSample(ctx: DrillContext, userId: string): Promise<SampleRow[]> {
  return withUser(ctx.db, userId, async (tx) => {
    const pool = (where: Prisma.Sql, limit: number, exclude: string[]) => tx.$queryRaw<SampleRow[]>`
      SELECT a.id, a.s3_key, a.sha256, a.size_bytes, a.kind::text AS kind,
             (SELECT o.source_id FROM asset_origins o WHERE o.asset_id = a.id ORDER BY o.created_at LIMIT 1) AS source
      FROM assets a
      WHERE a.status = 'verified' AND a.deleted_at IS NULL AND ${where}
        AND NOT (a.id = ANY(${exclude}::uuid[]))
      ORDER BY random() LIMIT ${limit}`;
    const chosen: SampleRow[] = [];
    const ids = () => chosen.map((row) => row.id);
    const sources = await tx.$queryRaw<{ source_id: string }[]>`
      SELECT DISTINCT source_id FROM asset_origins ORDER BY source_id`;
    for (const { source_id } of sources) {
      chosen.push(
        ...(await pool(
          Prisma.sql`a.size_bytes <= ${SAMPLE_PHOTO_MAX_BYTES} AND EXISTS (SELECT 1 FROM asset_origins o WHERE o.asset_id = a.id AND o.source_id = ${source_id})`,
          1,
          ids(),
        )),
      );
    }
    chosen.push(
      ...(await pool(Prisma.sql`a.kind = 'video' AND a.size_bytes <= ${SAMPLE_VIDEO_MAX_BYTES}`, 1, ids())),
    );
    const left = DRILL_SAMPLE_SIZE - chosen.length;
    if (left > 0)
      chosen.push(...(await pool(Prisma.sql`a.size_bytes <= ${SAMPLE_PHOTO_MAX_BYTES}`, left, ids())));
    return chosen.slice(0, DRILL_SAMPLE_SIZE);
  });
}

async function checkOriginals(
  ctx: DrillContext,
  userId: string,
  progress: (facts: Record<string, number>) => Promise<void>,
): Promise<Omit<DrillCheck, 'id'>> {
  const sample = await pickSample(ctx, userId);
  if (sample.length === 0) return { status: 'warning', detail: 'There are no files to check yet.' };
  const problems: string[] = [];
  let checked = 0;
  let bytes = 0;
  const queue = [...sample];
  const worker = async () => {
    for (let item = queue.shift(); item; item = queue.shift()) {
      try {
        const response = await ctx.s3.send(
          new GetObjectCommand({ Bucket: ctx.env.S3_BUCKET, Key: item.s3_key }),
        );
        const hash = createHash('sha256');
        let size = 0;
        for await (const chunk of response.Body as Readable) {
          hash.update(chunk as Buffer);
          size += (chunk as Buffer).length;
        }
        if (hash.digest('hex') !== item.sha256) problems.push(`${item.s3_key}: does not match its SHA-256`);
        else if (BigInt(size) !== item.size_bytes) problems.push(`${item.s3_key}: wrong size`);
        bytes += size;
      } catch (error) {
        problems.push(`${item.s3_key}: ${error instanceof Error ? error.message : String(error)}`);
      }
      checked += 1;
      await progress({ checked, of: sample.length });
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  const sources = new Set(sample.map((item) => item.source).filter(Boolean)).size;
  const videos = sample.filter((item) => item.kind === 'video').length;
  const facts = { checked, of: sample.length, bytes, sources, videos, problems: problems.length };
  if (problems.length)
    return {
      status: 'failed',
      detail: `${problems.length} of ${sample.length} originals could not be read back intact: ${problems.slice(0, 3).join('; ')}`,
      facts,
    };
  return {
    status: 'ok',
    detail: `Downloaded ${sample.length} random originals (${formatBytes(bytes)}, from ${sources} source${sources === 1 ? '' : 's'}${videos ? ', including a video' : ''}); each matches its SHA-256 byte for byte.`,
    facts,
  };
}

async function checkIntegrity(ctx: DrillContext, userId: string, now: Date): Promise<Omit<DrillCheck, 'id'>> {
  const latest = newest(await listAll(ctx, 'system/integrity/'));
  if (!latest?.Key)
    return {
      status: 'warning',
      detail: 'No integrity report yet. The weekly check runs on Sunday mornings.',
    };
  const report = JSON.parse((await getBytes(ctx, latest.Key)).toString('utf8')) as {
    checkedAt: string;
    users: {
      userId: string;
      assetsInDatabase: number;
      objectsInS3: number;
      missingInS3: unknown[];
      sizeMismatches: unknown[];
      unrecordedInS3: unknown[];
    }[];
  };
  const mine = report.users.find((user) => user.userId === userId);
  const age = hoursOld(new Date(report.checkedAt), now);
  if (!mine)
    return { status: 'warning', detail: 'The last integrity report has nothing for this account yet.' };
  const facts = {
    checkedAt: report.checkedAt,
    ageHours: age,
    inDatabase: mine.assetsInDatabase,
    inS3: mine.objectsInS3,
    missingInS3: mine.missingInS3.length,
    sizeMismatches: mine.sizeMismatches.length,
    unrecordedInS3: mine.unrecordedInS3.length,
  };
  if (mine.missingInS3.length || mine.sizeMismatches.length)
    return {
      status: 'failed',
      detail: `The last weekly check found ${mine.missingInS3.length} missing and ${mine.sizeMismatches.length} wrong-sized originals.`,
      facts,
    };
  const days = age === null ? '?' : Math.max(0, Math.round(age / 24));
  if (age !== null && age > WEEKLY_MAX_AGE_HOURS)
    return {
      status: 'warning',
      detail: `The last weekly check is ${days} days old; the weekly job may have stopped.`,
      facts,
    };
  if (mine.unrecordedInS3.length)
    return {
      status: 'warning',
      detail: `The last weekly check (${days} days ago) found ${mine.unrecordedInS3.length} originals in S3 not yet in the library; they are added on the next rebuild.`,
      facts,
    };
  return {
    status: 'ok',
    detail: `The last weekly check (${days} days ago): all ${mine.assetsInDatabase.toLocaleString('en')} files are in S3 with the right size.`,
    facts,
  };
}

const overall = (checks: DrillCheck[]): DrillStatus =>
  checks.some((check) => check.status === 'failed')
    ? 'failed'
    : checks.some((check) => check.status === 'warning')
      ? 'warnings'
      : 'passed';

export const pendingChecks = (): DrillCheck[] =>
  drillCheckIds.map((id) => ({ id, status: 'pending', detail: null }));

/**
 * The automatic half of a restore drill: can last night's backup be restored, does the
 * catalogue list everything, do originals come back byte for byte, and is the weekly
 * integrity check clean? Progress is saved as it goes; the report also goes to S3.
 */
export async function runRestoreDrill(
  ctx: DrillContext,
  userId: string,
  drillId: string,
  deps: DrillDeps = {},
): Promise<DrillStatus> {
  const restore = deps.restore ?? pgRestoreBackup(ctx.env.DATABASE_MIGRATE_URL);
  const now = deps.now?.() ?? new Date();
  const checks = pendingChecks();
  const save = (data: Prisma.RestoreDrillUpdateInput = {}) =>
    withUser(ctx.db, userId, (tx) =>
      tx.restoreDrill.update({
        where: { id: drillId },
        data: { checks: checks as unknown as Prisma.InputJsonArray, ...data },
      }),
    );
  const step = async (id: DrillCheckId, work: () => Promise<Omit<DrillCheck, 'id'>>) => {
    const check = checks.find((item) => item.id === id)!;
    check.status = 'running';
    await save();
    try {
      Object.assign(check, await work());
    } catch (error) {
      ctx.logger.error({ err: error, check: id }, 'restore drill check failed');
      check.status = 'failed';
      check.detail = `The check could not run: ${error instanceof Error ? error.message : String(error)}`;
    }
    await save();
  };

  await step('backup', () => checkBackup(ctx, userId, restore, now));
  await step('catalogue', () => checkCatalogue(ctx, userId, now));
  await step('originals', () =>
    checkOriginals(ctx, userId, async (facts) => {
      const check = checks.find((item) => item.id === 'originals')!;
      check.facts = facts;
      await save();
    }),
  );
  await step('integrity', () => checkIntegrity(ctx, userId, now));

  const status = overall(checks);
  const finishedAt = new Date();
  await save({ status, finishedAt });
  const report = Buffer.from(
    JSON.stringify({ drillId, userId, startedAt: now, finishedAt, status, checks }, null, 2),
  );
  await ctx.s3
    .send(
      new PutObjectCommand({
        Bucket: ctx.env.S3_BUCKET,
        Key: `system/drills/${userId}/${finishedAt.toISOString().slice(0, 10)}-${drillId}.json`,
        Body: report,
        ContentType: 'application/json',
        StorageClass: 'INTELLIGENT_TIERING',
        // Object Lock refuses a write without a checksum.
        ChecksumSHA256: createHash('sha256').update(report).digest('base64'),
      }),
    )
    .catch((error: unknown) => ctx.logger.error({ err: error }, 'could not save the drill report'));
  ctx.logger[status === 'failed' ? 'error' : 'info']({ drillId, status }, 'restore drill finished');
  return status;
}
