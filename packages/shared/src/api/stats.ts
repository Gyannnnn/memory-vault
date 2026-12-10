import type { MediaKind } from '../media-kinds';

/**
 * Where S3 keeps an object, and so what it costs a month. Intelligent-Tiering moves each
 * object between the first three by itself (30 and 90 days without a read); the archive
 * tiers are opt-in and not used here. "standard" is the S3 Standard class.
 */
export const ACCESS_TIERS = [
  'frequent',
  'infrequent',
  'archiveInstant',
  'archive',
  'deepArchive',
  'standard',
  'other',
] as const;
export type AccessTier = (typeof ACCESS_TIERS)[number];

/** The kinds of object an account has in S3. */
export const STORAGE_CATEGORIES = ['originals', 'previews', 'locked', 'other'] as const;
export type StorageCategory = (typeof STORAGE_CATEGORIES)[number];

export interface TierAmount {
  objects: number;
  bytes: number;
  /** Intelligent-Tiering objects of 128 KB or more: the ones with a monitoring fee, and that move down. */
  monitored: number;
  monitoredBytes: number;
}
export type TierBreakdown = Partial<Record<AccessTier, TierAmount>>;

export interface StorageTotals {
  /** The current version of each object, per kind of object. */
  current: Record<StorageCategory, TierBreakdown>;
  /** Database backups, catalogues and reports: shared by every account on this bucket. */
  system: TierBreakdown;
  /** Older versions (deleted or replaced objects) that Object Lock keeps until they expire. */
  kept: TierBreakdown;
}

export interface StorageTiers {
  /** "inventory": S3's own daily report. "estimate": from upload dates, until the first report arrives. */
  source: 'inventory' | 'estimate';
  /** When S3 listed the bucket; for an estimate, now. */
  asOf: string;
  totals: StorageTotals;
}

export interface MonthlyCost {
  /** Current objects of this account (originals, previews, locked, other). */
  library: number;
  /** Older versions kept by Object Lock. */
  kept: number;
  /** Backups and catalogues. */
  system: number;
  /** Intelligent-Tiering's per-object monitoring fee, included in the three above. */
  monitoring: number;
  /** The daily S3 Inventory report itself. */
  inventory: number;
  total: number;
  /**
   * The same objects once Intelligent-Tiering has moved everything not opened for 90 days to
   * Archive Instant Access: what a quiet month costs in the long run.
   */
  settled: number;
  /** Storage (without monitoring) per tier, all objects together. */
  byTier: Partial<Record<AccessTier, number>>;
}

export interface CountAndBytes {
  files: number;
  bytes: number;
}

export interface StatsResponse {
  library: CountAndBytes & {
    byKind: { kind: MediaKind; files: number; bytes: number }[];
    /** By the year each was taken (or, without a date, last changed). */
    byYear: { year: number; files: number; bytes: number }[];
    /** Files found on each device; a file found on two is counted on both. */
    bySource: { source: string; files: number; bytes: number }[];
    folders: number;
    albums: number;
    people: number;
    favorites: number;
    /** Copies found in more than one place, stored once: what storing each again would have taken. */
    duplicates: { copies: number; bytes: number };
  };
  trash: CountAndBytes;
  locked: { folders: number } & CountAndBytes;
  /** Thumbnails, previews and streaming copies the app made. */
  previews: { objects: number; bytes: number };
  quota: { usedBytes: number; quotaBytes: number };
  /** Size at the end of each month (the current month: today). */
  growth: { month: string; files: number; bytes: number }[];
  tiers: StorageTiers;
  cost: MonthlyCost;
  prices: { region: string; fetchedOn: string };
}
