import { ListObjectsV2Command } from '@aws-sdk/client-s3';
import {
  estimateMonthlyCost,
  s3Pricing,
  type AccessTier,
  type MediaKind,
  type StatsResponse,
  type StorageTiers,
  type StorageTotals,
  type TierBreakdown,
} from '@memory-vault/shared';
import type { AppContext } from '../context';
import { withUser, type Tx } from '../db';
import { addTo, emptyTotals } from './inventory';
import { storedBytes } from './usage';

type StatsContext = Pick<AppContext, 'db' | 's3' | 'env' | 'logger'>;

const DAY = 24 * 60 * 60 * 1000;
const MONITORED_FROM_BYTES = 128 * 1024;
const SYSTEM_CACHE_MS = 10 * 60 * 1000;

/**
 * Intelligent-Tiering's own rule, from upload dates: an object not read for 30 days moves to
 * Infrequent, after 90 to Archive Instant; under 128 KB it always stays in Frequent. Reads
 * move an object back, so this is the cheapest case, used until S3's first report arrives.
 */
export function estimatedTier(bytes: number, ageMs: number): AccessTier {
  if (bytes < MONITORED_FROM_BYTES || ageMs < 30 * DAY) return 'frequent';
  return ageMs < 90 * DAY ? 'infrequent' : 'archiveInstant';
}

const n = (value: bigint | number | null | undefined) => Number(value ?? 0);

let systemCache: { at: number; bucket: string; breakdown: TierBreakdown } | null = null;

/** Statistics for the Storage page: what is in the vault, where S3 keeps it, and what that costs. */
export class StatsService {
  constructor(private readonly ctx: StatsContext) {}

  async get(userId: string, now = new Date()): Promise<StatsResponse> {
    const stats = await withUser(this.ctx.db, userId, (tx) => this.fromDatabase(tx, userId, now));
    const tiers = stats.report ?? (await this.estimate(userId, now));
    return {
      ...stats.body,
      tiers,
      cost: estimateMonthlyCost(tiers.totals),
      prices: { region: s3Pricing.region, fetchedOn: s3Pricing.fetchedOn },
    };
  }

  private async fromDatabase(tx: Tx, userId: string, now: Date) {
    const byKind = await tx.$queryRaw<{ kind: MediaKind; files: number; bytes: bigint }[]>`
      SELECT kind, count(*)::int AS files, coalesce(sum(size_bytes), 0)::bigint AS bytes
      FROM assets WHERE user_id = ${userId}::uuid AND status IN ('verified', 'missing') AND deleted_at IS NULL
      GROUP BY kind ORDER BY bytes DESC`;
    const byYear = await tx.$queryRaw<{ year: number; files: number; bytes: bigint }[]>`
      SELECT extract(year FROM local_at)::int AS year, count(*)::int AS files,
             coalesce(sum(size_bytes), 0)::bigint AS bytes
      FROM assets WHERE user_id = ${userId}::uuid AND status IN ('verified', 'missing') AND deleted_at IS NULL
      GROUP BY 1 ORDER BY 1`;
    const bySource = await tx.$queryRaw<{ source: string; files: number; bytes: bigint }[]>`
      SELECT source, count(*)::int AS files, coalesce(sum(size_bytes), 0)::bigint AS bytes
      FROM (
        SELECT DISTINCT o.source_id AS source, a.id, a.size_bytes
        FROM asset_origins o JOIN assets a ON a.id = o.asset_id
        WHERE a.user_id = ${userId}::uuid AND a.status IN ('verified', 'missing') AND a.deleted_at IS NULL
      ) found
      GROUP BY source ORDER BY files DESC`;
    const [duplicates] = await tx.$queryRaw<{ copies: bigint; bytes: bigint }[]>`
      SELECT coalesce(sum(found - 1), 0)::bigint AS copies,
             coalesce(sum((found - 1) * size_bytes), 0)::bigint AS bytes
      FROM (
        SELECT a.size_bytes, count(*) AS found
        FROM asset_origins o JOIN assets a ON a.id = o.asset_id
        WHERE a.user_id = ${userId}::uuid AND a.status IN ('verified', 'missing') AND a.deleted_at IS NULL
        GROUP BY a.id
      ) places`;
    const [counts] = await tx.$queryRaw<
      {
        folders: number;
        albums: number;
        people: number;
        favorites: number;
        trash_files: number;
        trash_bytes: bigint;
        preview_objects: number;
        preview_bytes: bigint;
        locked_folders: number;
        locked_files: number;
        locked_bytes: bigint;
      }[]
    >`
      SELECT
        (SELECT count(*)::int FROM folders WHERE user_id = ${userId}::uuid AND deleted_at IS NULL) AS folders,
        (SELECT count(*)::int FROM albums WHERE user_id = ${userId}::uuid AND kind = 'album') AS albums,
        (SELECT count(*)::int FROM people WHERE user_id = ${userId}::uuid AND name IS NOT NULL) AS people,
        (SELECT count(*)::int FROM assets WHERE user_id = ${userId}::uuid AND favorite_at IS NOT NULL
           AND status IN ('verified', 'missing') AND deleted_at IS NULL) AS favorites,
        (SELECT count(*)::int FROM assets WHERE user_id = ${userId}::uuid AND deleted_at IS NOT NULL
           AND status IN ('verified', 'missing')) AS trash_files,
        (SELECT coalesce(sum(size_bytes), 0)::bigint FROM assets WHERE user_id = ${userId}::uuid
           AND deleted_at IS NOT NULL AND status IN ('verified', 'missing')) AS trash_bytes,
        (SELECT count(*)::int FROM derivatives WHERE user_id = ${userId}::uuid) AS preview_objects,
        (SELECT coalesce(sum(size_bytes), 0)::bigint FROM derivatives WHERE user_id = ${userId}::uuid)
          AS preview_bytes,
        (SELECT count(*)::int FROM locked_folders WHERE user_id = ${userId}::uuid AND deleted_at IS NULL)
          AS locked_folders,
        (SELECT count(*)::int FROM locked_files WHERE user_id = ${userId}::uuid AND status = 'stored'
           AND deleted_at IS NULL) AS locked_files,
        (SELECT coalesce(sum(object_bytes), 0)::bigint FROM locked_files WHERE user_id = ${userId}::uuid
           AND status = 'stored') AS locked_bytes`;
    const user = await tx.user.findUniqueOrThrow({ where: { id: userId } });
    const stored = await storedBytes(tx, userId);
    const months = await tx.$queryRaw<{ month: string; files: number; bytes: bigint }[]>`
      SELECT DISTINCT ON (date_trunc('month', taken_on))
             to_char(taken_on, 'YYYY-MM') AS month, object_count AS files, storage_bytes AS bytes
      FROM usage_snapshots WHERE user_id = ${userId}::uuid
      ORDER BY date_trunc('month', taken_on), taken_on DESC`;
    const thisMonth = now.toISOString().slice(0, 7);
    const growth = months
      .filter((month) => month.month < thisMonth)
      .map((month) => ({ month: month.month, files: month.files, bytes: n(month.bytes) }));
    growth.push({ month: thisMonth, files: stored.files, bytes: n(stored.bytes) });

    const report = await tx.storageReport.findFirst({ where: { userId }, orderBy: { takenAt: 'desc' } });
    const files = byKind.reduce((sum, kind) => sum + kind.files, 0);
    const bytes = byKind.reduce((sum, kind) => sum + n(kind.bytes), 0);
    return {
      report: report
        ? ({
            source: 'inventory',
            asOf: report.takenAt.toISOString(),
            totals: report.totals as unknown as StorageTotals,
          } satisfies StorageTiers)
        : null,
      body: {
        library: {
          files,
          bytes,
          byKind: byKind.map((kind) => ({ kind: kind.kind, files: kind.files, bytes: n(kind.bytes) })),
          byYear: byYear.map((year) => ({ year: year.year, files: year.files, bytes: n(year.bytes) })),
          bySource: bySource.map((source) => ({
            source: source.source,
            files: source.files,
            bytes: n(source.bytes),
          })),
          folders: counts!.folders,
          albums: counts!.albums,
          people: counts!.people,
          favorites: counts!.favorites,
          duplicates: { copies: n(duplicates?.copies), bytes: n(duplicates?.bytes) },
        },
        trash: { files: counts!.trash_files, bytes: n(counts!.trash_bytes) },
        locked: {
          folders: counts!.locked_folders,
          files: counts!.locked_files,
          bytes: n(counts!.locked_bytes),
        },
        previews: { objects: counts!.preview_objects, bytes: n(counts!.preview_bytes) },
        quota: { usedBytes: n(user.storageUsedBytes), quotaBytes: n(user.storageQuotaBytes) },
        growth,
      },
    };
  }

  /** Until S3's first inventory report: tiers from upload dates, and the backups as listed now. */
  private async estimate(userId: string, now: Date): Promise<StorageTiers> {
    const totals = emptyTotals();
    const rows = await withUser(
      this.ctx.db,
      userId,
      (tx) =>
        tx.$queryRaw<
          { category: 'originals' | 'previews' | 'locked'; size_bytes: bigint; created_at: Date }[]
        >`
        SELECT 'originals' AS category, size_bytes, created_at FROM assets
        WHERE user_id = ${userId}::uuid AND status IN ('verified', 'missing')
        UNION ALL
        SELECT 'previews', size_bytes::bigint, created_at FROM derivatives WHERE user_id = ${userId}::uuid
        UNION ALL
        SELECT 'locked', object_bytes, created_at FROM locked_files
        WHERE user_id = ${userId}::uuid AND status = 'stored'
        UNION ALL
        SELECT 'locked', thumb_bytes::bigint, created_at FROM locked_files
        WHERE user_id = ${userId}::uuid AND status = 'stored' AND thumb_bytes IS NOT NULL`,
    );
    for (const row of rows) {
      const bytes = n(row.size_bytes);
      const tier = estimatedTier(bytes, now.getTime() - row.created_at.getTime());
      addTo(totals.current[row.category], tier, bytes, bytes >= MONITORED_FROM_BYTES);
    }
    totals.system = await this.systemObjects(now);
    return { source: 'estimate', asOf: now.toISOString(), totals };
  }

  /** Backups, catalogues and reports, listed at most every ten minutes. */
  private async systemObjects(now: Date): Promise<TierBreakdown> {
    const bucket = this.ctx.env.S3_BUCKET;
    if (systemCache && systemCache.bucket === bucket && now.getTime() - systemCache.at < SYSTEM_CACHE_MS)
      return systemCache.breakdown;
    const breakdown: TierBreakdown = {};
    try {
      let ContinuationToken: string | undefined;
      do {
        const page = await this.ctx.s3.send(
          new ListObjectsV2Command({
            Bucket: bucket,
            Prefix: 'system/',
            ...(ContinuationToken ? { ContinuationToken } : {}),
          }),
        );
        for (const object of page.Contents ?? []) {
          const bytes = object.Size ?? 0;
          const age = now.getTime() - (object.LastModified?.getTime() ?? now.getTime());
          addTo(breakdown, estimatedTier(bytes, age), bytes, bytes >= MONITORED_FROM_BYTES);
        }
        ContinuationToken = page.IsTruncated ? page.NextContinuationToken : undefined;
      } while (ContinuationToken);
    } catch (error) {
      // Without S3 (offline), the page still shows everything else.
      this.ctx.logger.warn({ err: error }, 'stats: could not list system objects');
      return breakdown;
    }
    systemCache = { at: now.getTime(), bucket, breakdown };
    return breakdown;
  }
}
