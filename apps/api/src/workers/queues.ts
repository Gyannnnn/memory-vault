import { Queue } from 'bullmq';
import type { Redis } from 'ioredis';
import type { AnalyzeJob } from '../people/analyze';

export interface IngestJob {
  userId: string;
  assetId: string;
  localPath?: string;
}

export interface TranscodeJob {
  userId: string;
  assetId: string;
  localPath?: string;
}

export interface Jobs {
  ingest(job: IngestJob): Promise<void>;
  /** Streaming versions of a video. `priority`: lower runs first: 1 is kept for short motion clips, 2 is a video with a local copy, 3 one that must be downloaded. */
  transcode(job: TranscodeJob, options?: { priority?: number }): Promise<void>;
  /** The playable clip of a motion photo (same queue as videos; short). */
  motion(job: TranscodeJob): Promise<void>;
  /** Deletes for good what is due in this user's Trash ("Delete now"); idempotent. */
  purge(userId: string): Promise<void>;
  /** Faces and text in a photo, with the local ML service. */
  analyze(job: AnalyzeJob): Promise<void>;
  /** The automatic checks of a restore drill the owner started. */
  drill(userId: string, drillId: string): Promise<void>;
  close(): Promise<void>;
}

export const QUEUE = {
  ingest: 'ingest',
  transcode: 'transcode',
  maintenance: 'maintenance',
  analyze: 'analyze',
} as const;

export function createJobs(connection: Redis): Jobs {
  const ingest = new Queue<IngestJob>(QUEUE.ingest, { connection });
  const transcode = new Queue<TranscodeJob>(QUEUE.transcode, { connection });
  const maintenance = new Queue(QUEUE.maintenance, { connection });
  const analyze = new Queue<AnalyzeJob>(QUEUE.analyze, { connection });
  return {
    async ingest(job) {
      await ingest.add('ingest', job, {
        jobId: `ingest-${job.assetId}`,
        attempts: 5,
        backoff: { type: 'exponential', delay: 30_000 },
        removeOnComplete: 1000,
        removeOnFail: false,
      });
    },
    async transcode(job, options = {}) {
      await transcode.add('transcode', job, {
        jobId: `transcode-${job.assetId}`,
        attempts: 3,
        backoff: { type: 'exponential', delay: 60_000 },
        removeOnComplete: 1000,
        removeOnFail: false,
        ...(options.priority ? { priority: options.priority } : {}),
      });
    },
    async motion(job) {
      await transcode.add('motion', job, {
        jobId: `motion-${job.assetId}`,
        attempts: 3,
        backoff: { type: 'exponential', delay: 60_000 },
        removeOnComplete: 1000,
        removeOnFail: false,
        // Clips are seconds long: ahead of the video backlog.
        priority: 1,
      });
    },
    async purge(userId) {
      await maintenance.add(
        'trash-purge',
        { userId },
        {
          attempts: 3,
          backoff: { type: 'exponential', delay: 60_000 },
          removeOnComplete: 100,
          removeOnFail: 100,
        },
      );
    },
    async analyze(job) {
      const jobId = `analyze-${job.assetId}${job.force ? `-${Date.now()}` : ''}`;
      // A job that ran out of attempts keeps its id, so adding it again would do nothing: retry it.
      const previous = await analyze.getJob(jobId);
      if (previous && (await previous.isFailed())) return previous.retry();
      await analyze.add('analyze', job, {
        jobId,
        attempts: 5,
        backoff: { type: 'exponential', delay: 60_000 },
        removeOnComplete: 1000,
        removeOnFail: false,
      });
    },
    async drill(userId, drillId) {
      await maintenance.add(
        'restore-drill',
        { userId, drillId },
        { jobId: `restore-drill-${drillId}`, attempts: 1, removeOnComplete: 100, removeOnFail: 100 },
      );
    },
    async close() {
      await Promise.all([ingest.close(), transcode.close(), maintenance.close(), analyze.close()]);
    },
  };
}
