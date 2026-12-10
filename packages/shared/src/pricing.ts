import type { AccessTier, MonthlyCost, StorageTotals, TierBreakdown } from './api/stats';

/**
 * S3 prices for ap-south-1 from the AWS public price list (offer AmazonS3, published
 * 2026-12-10, fetched 2026-12-10). Storage is the first-50-TB rate.
 */
export const s3Pricing = {
  region: 'ap-south-1',
  fetchedOn: '2026-12-10',
  standardPerGbMonth: 0.025,
  intelligentTiering: {
    frequentPerGbMonth: 0.025,
    infrequentPerGbMonth: 0.0138,
    archiveInstantPerGbMonth: 0.005,
    archivePerGbMonth: 0.0045,
    deepArchivePerGbMonth: 0.002,
    monitoringPerThousandObjects: 0.0025,
    putPerThousand: 0.005,
    getPerThousand: 0.0004,
    minMonitoredObjectBytes: 128 * 1024,
  },
  inventoryPerMillionObjects: 0.0028,
} as const;

/** Storage price per GB-month of each tier. "other" (a class this app doesn't use) at the Standard rate. */
export const tierPricePerGbMonth: Record<AccessTier, number> = {
  frequent: s3Pricing.intelligentTiering.frequentPerGbMonth,
  infrequent: s3Pricing.intelligentTiering.infrequentPerGbMonth,
  archiveInstant: s3Pricing.intelligentTiering.archiveInstantPerGbMonth,
  archive: s3Pricing.intelligentTiering.archivePerGbMonth,
  deepArchive: s3Pricing.intelligentTiering.deepArchivePerGbMonth,
  standard: s3Pricing.standardPerGbMonth,
  other: s3Pricing.standardPerGbMonth,
};

/**
 * Downloading from S3 to the internet, ap-south-1, from the AWS public price list (offer
 * AWSDataTransfer, published 2026-11-19, fetched 2026-12-05). The first 100 GB a month,
 * across the account, are free.
 */
export const dataTransferPricing = {
  region: 'ap-south-1',
  fetchedOn: '2026-12-05',
  freeGbPerMonth: 100,
  outPerGb: 0.1093,
} as const;

const GB = 1024 ** 3;

/** What downloading this much costs, if nothing else was downloaded this month. */
export function estimateDownloadCost(bytes: number): number {
  const gb = bytes / GB;
  return Math.max(0, gb - dataTransferPricing.freeGbPerMonth) * dataTransferPricing.outPerGb;
}

export interface StorageCostEstimate {
  firstMonth: number;
  idleAfterThirtyDays: number;
  idleAfterNinetyDays: number;
  uploadRequests: number;
}

export function estimateStorageCost(input: {
  bytes: number;
  objects: number;
  monitoredObjects?: number;
  multipartParts?: number;
}): StorageCostEstimate {
  const it = s3Pricing.intelligentTiering;
  const gb = input.bytes / GB;
  const monitoring = ((input.monitoredObjects ?? input.objects) / 1000) * it.monitoringPerThousandObjects;
  const putRequests = input.objects * 2 + (input.multipartParts ?? 0);
  return {
    firstMonth: gb * it.frequentPerGbMonth + monitoring,
    idleAfterThirtyDays: gb * it.infrequentPerGbMonth + monitoring,
    idleAfterNinetyDays: gb * it.archiveInstantPerGbMonth + monitoring,
    uploadRequests: (putRequests / 1000) * it.putPerThousand,
  };
}

/** Rough wall-clock upload time: payload at ~90% of line rate plus a small per-file overhead. */
export function estimateUploadSeconds(bytes: number, files: number, megabitsPerSecond: number): number {
  const payload = (bytes * 8) / (megabitsPerSecond * 1_000_000 * 0.9);
  return payload + files * 0.05;
}

/** A month of storage and monitoring for these objects, and the same once they have settled. */
export function breakdownCost(breakdown: TierBreakdown, byTier: Partial<Record<AccessTier, number>> = {}) {
  let storage = 0;
  let monitoring = 0;
  let settled = 0;
  const archiveInstant = tierPricePerGbMonth.archiveInstant;
  for (const [tier, amount] of Object.entries(breakdown) as [AccessTier, TierBreakdown[AccessTier]][]) {
    if (!amount) continue;
    const price = (amount.bytes / GB) * tierPricePerGbMonth[tier];
    byTier[tier] = (byTier[tier] ?? 0) + price;
    storage += price;
    monitoring += (amount.monitored / 1000) * s3Pricing.intelligentTiering.monitoringPerThousandObjects;
    // Objects under 128 KB (and other classes) stay where they are; the rest end up no dearer than Archive Instant.
    settled +=
      ((amount.bytes - amount.monitoredBytes) / GB) * tierPricePerGbMonth[tier] +
      (amount.monitoredBytes / GB) * Math.min(tierPricePerGbMonth[tier], archiveInstant);
  }
  return { storage, monitoring, settled };
}

const objectsIn = (breakdown: TierBreakdown) =>
  Object.values(breakdown).reduce((sum, amount) => sum + (amount?.objects ?? 0), 0);

/**
 * What a month of keeping these objects costs at today's tiers: storage plus the monitoring
 * fee, and the daily inventory report (about 30 listings of every version a month). Requests
 * and downloads are extra and depend on use; uploading is free of transfer charges.
 */
export function estimateMonthlyCost(totals: StorageTotals): MonthlyCost {
  const byTier: Partial<Record<AccessTier, number>> = {};
  const library = Object.values(totals.current).reduce(
    (sum, breakdown) => {
      const cost = breakdownCost(breakdown, byTier);
      return {
        storage: sum.storage + cost.storage,
        monitoring: sum.monitoring + cost.monitoring,
        settled: sum.settled + cost.settled,
      };
    },
    { storage: 0, monitoring: 0, settled: 0 },
  );
  const kept = breakdownCost(totals.kept, byTier);
  const system = breakdownCost(totals.system, byTier);
  const listed =
    Object.values(totals.current).reduce((sum, breakdown) => sum + objectsIn(breakdown), 0) +
    objectsIn(totals.kept) +
    objectsIn(totals.system);
  const inventory = ((listed * 30) / 1_000_000) * s3Pricing.inventoryPerMillionObjects;
  const libraryCost = library.storage + library.monitoring;
  const keptCost = kept.storage + kept.monitoring;
  const systemCost = system.storage + system.monitoring;
  const monitoring = library.monitoring + kept.monitoring + system.monitoring;
  return {
    library: libraryCost,
    kept: keptCost,
    system: systemCost,
    monitoring,
    inventory,
    total: libraryCost + keptCost + systemCost + inventory,
    settled: library.settled + kept.settled + system.settled + monitoring + inventory,
    byTier,
  };
}
