import type { AppContext } from '../context';
import { newId, withUser, type Tx } from '../db';

type UsageContext = Pick<AppContext, 'db' | 'logger'>;

export interface UsageResult {
  userId: string;
  /** The running total before it was recounted. */
  before: number;
  after: number;
  snapshotsAdded: number;
}

const dateOnly = (date: Date) => new Date(`${date.toISOString().slice(0, 10)}T00:00:00.000Z`);

/**
 * Files kept for this account: originals in the library and in Trash (still in S3), and
 * locked-folder files (encrypted size), Recently deleted included.
 */
export async function storedBytes(tx: Tx, userId: string): Promise<{ files: number; bytes: bigint }> {
  const [row] = await tx.$queryRaw<{ files: number; bytes: bigint }[]>`
    SELECT count(*)::int AS files, coalesce(sum(size_bytes), 0)::bigint AS bytes
    FROM (
      SELECT size_bytes FROM assets WHERE user_id = ${userId}::uuid AND status IN ('verified', 'missing')
      UNION ALL
      SELECT object_bytes FROM locked_files WHERE user_id = ${userId}::uuid AND status = 'stored'
    ) kept`;
  return row ?? { files: 0, bytes: 0n };
}

/**
 * Once a day: recounts what each account stores (the running total is added to on every
 * upload and taken from on every purge, so it can drift), and records the day's size for the
 * Storage page's growth chart. The first time, the months before are filled in from when each
 * file was uploaded.
 */
export async function runUsage(ctx: UsageContext, now = new Date()): Promise<UsageResult[]> {
  const users = await ctx.db.user.findMany({ where: { status: { not: 'deleted' } }, select: { id: true } });
  const results: UsageResult[] = [];
  for (const { id: userId } of users) {
    results.push(
      await withUser(ctx.db, userId, async (tx) => {
        const user = await tx.user.findUniqueOrThrow({ where: { id: userId } });
        const total = await storedBytes(tx, userId);
        await tx.user.update({ where: { id: userId }, data: { storageUsedBytes: total.bytes } });
        const today = dateOnly(now);
        await tx.usageSnapshot.upsert({
          where: { userId_takenOn: { userId, takenOn: today } },
          create: {
            id: newId(),
            userId,
            takenOn: today,
            storageBytes: total.bytes,
            objectCount: total.files,
          },
          update: { storageBytes: total.bytes, objectCount: total.files },
        });
        const snapshotsAdded = (await backfill(tx, userId, today)) + 1;
        return { userId, before: Number(user.storageUsedBytes), after: Number(total.bytes), snapshotsAdded };
      }),
    );
  }
  const drifted = results.filter((result) => result.before !== result.after);
  ctx.logger.info({ users: results.length, drifted: drifted.length }, 'usage recounted');
  return results;
}

/**
 * The size at the end of each earlier month, from when each file still kept was uploaded.
 * Only when there is no history yet; files purged since are not in it.
 */
async function backfill(tx: Tx, userId: string, today: Date): Promise<number> {
  const earlier = await tx.usageSnapshot.count({ where: { userId, takenOn: { lt: today } } });
  if (earlier) return 0;
  const inserted = await tx.$executeRaw`
    INSERT INTO usage_snapshots (id, user_id, taken_on, storage_bytes, object_count)
    SELECT gen_random_uuid(), ${userId}::uuid, month_end, bytes, files
    FROM (
      SELECT (date_trunc('month', month) + interval '1 month - 1 day')::date AS month_end,
             sum(bytes) OVER (ORDER BY month)::bigint AS bytes,
             (sum(files) OVER (ORDER BY month))::int AS files
      FROM (
        SELECT date_trunc('month', created_at) AS month, sum(size_bytes) AS bytes, count(*) AS files
        FROM (
          SELECT created_at, size_bytes FROM assets
          WHERE user_id = ${userId}::uuid AND status IN ('verified', 'missing')
          UNION ALL
          SELECT created_at, object_bytes FROM locked_files
          WHERE user_id = ${userId}::uuid AND status = 'stored'
        ) kept
        GROUP BY 1
      ) monthly
    ) cumulative
    WHERE month_end < ${today}::date
    ON CONFLICT (user_id, taken_on) DO NOTHING`;
  return inserted;
}
