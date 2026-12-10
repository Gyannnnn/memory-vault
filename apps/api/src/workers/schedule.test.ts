import { randomBytes } from 'node:crypto';
import { Queue } from 'bullmq';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createRedis } from '../context';
import { env, resetEnvForTests } from '../env';
import { MAINTENANCE_SCHEDULE, overdue, scheduleMaintenance } from './schedule';

const HOUR = 60 * 60 * 1000;
const now = Date.parse('2026-12-10T06:00:00Z'); // 11:30 in India: the laptop was off overnight

describe('overdue maintenance', () => {
  it('is everything, the first time', () => {
    expect(overdue(new Map(), now)).toEqual(MAINTENANCE_SCHEDULE.map((job) => job.name));
  });

  it('is what last ran more than its period (and an hour) ago', () => {
    const finished = new Map([
      ['db-backup', now - 30 * HOUR], // missed last night
      ['catalog-export', now - 20 * HOUR],
      ['integrity', now - 6 * 24 * HOUR], // weekly: not yet
      ['trash-purge', now - 24.5 * HOUR], // within the hour's slack
      ['people-cluster', now - 11 * 24 * HOUR],
      ['trips', now - 2 * HOUR],
      ['usage', now - 7 * HOUR],
      ['inventory-import', now - 26 * HOUR], // yesterday's noon run was missed
    ]);
    expect(overdue(finished, now)).toEqual(['db-backup', 'people-cluster', 'inventory-import']);
  });
});

describe('scheduling maintenance', () => {
  let connection: ReturnType<typeof createRedis>;
  let queue: Queue;

  beforeAll(() => {
    resetEnvForTests();
    connection = createRedis(env().REDIS_URL);
    queue = new Queue(`test-maintenance-${randomBytes(4).toString('hex')}`, { connection });
  });
  afterAll(async () => {
    await queue.obliterate({ force: true });
    await queue.close();
    connection.disconnect();
  });

  it('sets every schedule, catches up on what was missed, and never queues a job twice', async () => {
    const first = await scheduleMaintenance(queue, now);
    expect(first).toEqual(MAINTENANCE_SCHEDULE.map((job) => job.name));
    const schedulers = await queue.getJobSchedulers();
    expect(schedulers.map((scheduler) => scheduler.key).sort()).toEqual(
      MAINTENANCE_SCHEDULE.map((job) => job.id).sort(),
    );
    const waiting = await queue.getJobs(['waiting']);
    expect(waiting.map((job) => job.name).sort()).toEqual(MAINTENANCE_SCHEDULE.map((job) => job.name).sort());

    // The worker restarts before they have run: nothing is added again.
    expect(await scheduleMaintenance(queue, now)).toEqual([]);
    expect(await queue.getJobs(['waiting'])).toHaveLength(MAINTENANCE_SCHEDULE.length);
  });
});
