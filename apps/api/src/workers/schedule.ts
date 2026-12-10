import type { Queue } from 'bullmq';

const HOUR = 60 * 60 * 1000;

/**
 * The maintenance jobs and when they run (cron in UTC; India is UTC+5:30). In catch-up order:
 * the backup first, Trash only after the catalogue has recorded it.
 */
export const MAINTENANCE_SCHEDULE = [
  // 01:30 in India: pg_dump to S3.
  { id: 'db-backup-daily', name: 'db-backup', pattern: '0 0 20 * * *', everyHours: 24 },
  // 03:00: every file, its locations and dates, to S3.
  { id: 'catalog-daily', name: 'catalog-export', pattern: '0 30 21 * * *', everyHours: 24 },
  // 02:00 on Sundays: database ↔ S3.
  { id: 'integrity-weekly', name: 'integrity', pattern: '0 30 20 * * 6', everyHours: 7 * 24 },
  // 03:30: items 30 days in Trash are deleted for good.
  { id: 'trash-purge-daily', name: 'trash-purge', pattern: '0 0 22 * * *', everyHours: 24 },
  // 04:00: faces found during the day are grouped into people.
  { id: 'people-cluster-daily', name: 'people-cluster', pattern: '0 30 22 * * *', everyHours: 24 },
  // 04:15: trips are found again from the day's photos.
  { id: 'trips-daily', name: 'trips', pattern: '0 45 22 * * *', everyHours: 24 },
  // 04:30: what each account stores is recounted, and the day's size recorded.
  { id: 'usage-daily', name: 'usage', pattern: '0 0 23 * * *', everyHours: 24 },
  // 12:00: S3's daily inventory (delivered some hours after midnight UTC) is read for the
  // storage tiers and cost.
  { id: 'inventory-daily', name: 'inventory-import', pattern: '0 30 6 * * *', everyHours: 24 },
] as const;

export type MaintenanceJobName = (typeof MAINTENANCE_SCHEDULE)[number]['name'];

/** Jobs whose last run is more than a period (and an hour) ago: the computer was off when they were due. */
export function overdue(lastFinished: ReadonlyMap<string, number>, now: number): MaintenanceJobName[] {
  return MAINTENANCE_SCHEDULE.filter(
    (job) => now - (lastFinished.get(job.name) ?? 0) > (job.everyHours + 1) * HOUR,
  ).map((job) => job.name);
}

/**
 * Sets the schedule, then queues now whatever it missed. A scheduler only keeps its next run,
 * and setting it again on start replaces one that is overdue, so on a laptop that's off at
 * night the nightly jobs would otherwise never run. Returns the jobs queued to catch up.
 */
export async function scheduleMaintenance(queue: Queue, now = Date.now()): Promise<MaintenanceJobName[]> {
  for (const job of MAINTENANCE_SCHEDULE)
    await queue.upsertJobScheduler(job.id, { pattern: job.pattern }, { name: job.name });

  const lastFinished = new Map<string, number>();
  for (const job of await queue.getJobs(['completed'], 0, 999))
    if (job.finishedOn && job.finishedOn > (lastFinished.get(job.name) ?? 0))
      lastFinished.set(job.name, job.finishedOn);
  const queued = new Set((await queue.getJobs(['active', 'waiting', 'prioritized'])).map((job) => job.name));
  const due = overdue(lastFinished, now).filter((name) => !queued.has(name));
  for (const name of due) await queue.add(name, {}, { removeOnComplete: 1000, removeOnFail: 100 });
  return due;
}
