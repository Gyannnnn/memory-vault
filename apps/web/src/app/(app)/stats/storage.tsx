'use client';

import {
  ACCESS_TIERS,
  breakdownCost,
  dataTransferPricing,
  formatBytes,
  formatCount,
  formatUsd,
  STORAGE_CATEGORIES,
  type AccessTier,
  type MediaKind,
  type StatsResponse,
  type StorageCategory,
  type TierBreakdown,
} from '@memory-vault/shared';
import { useQuery } from '@tanstack/react-query';
import { LoadError, Section } from '@/app/(app)/settings/security/section';
import { ExportCard } from '@/components/export/export-card';
import { PageHeader } from '@/components/page-header';
import { BarList, ColumnChart, SegmentedBar, StatTile, TableView } from '@/components/stats/charts';
import { Skeleton } from '@/components/ui/skeleton';
import { formatDate, formatShortMonth } from '@/lib/format';
import { sourceLabel } from '@/lib/sources';
import { statsQueries } from '@/lib/stats';

const KIND_NAMES: Record<MediaKind, string> = {
  photo: 'Photos',
  video: 'Videos',
  raw: 'RAW photos',
  audio: 'Audio',
  document: 'Documents',
  other: 'Other files',
};

const TIER_NAMES: Record<AccessTier, string> = {
  frequent: 'Frequent',
  infrequent: 'Infrequent',
  archiveInstant: 'Archive Instant',
  archive: 'Archive',
  deepArchive: 'Deep Archive',
  standard: 'Standard',
  other: 'Other class',
};

/** Dearest first; the ramp is validated in packages/tokens. */
const TIER_CLASS: Record<AccessTier, string> = {
  frequent: 'bg-chart-tier1',
  infrequent: 'bg-chart-tier2',
  archiveInstant: 'bg-chart-tier3',
  archive: 'bg-chart-tier4',
  deepArchive: 'bg-chart-tier4',
  standard: 'bg-chart-neutral',
  other: 'bg-chart-neutral',
};

const CATEGORY_NAMES: Record<StorageCategory | 'kept' | 'system', { name: string; detail: string }> = {
  originals: { name: 'Your files', detail: 'Originals, including Trash' },
  previews: { name: 'Previews', detail: 'Thumbnails and streaming copies the app made' },
  locked: { name: 'Locked folders', detail: 'Encrypted in your browser' },
  other: { name: 'Other', detail: 'Files waiting in the inbox' },
  kept: { name: 'Older versions', detail: 'Deleted or replaced, kept 30 days by Object Lock' },
  system: { name: 'Backups', detail: 'Database backups, catalogues and reports' },
};

const monthName = new Intl.DateTimeFormat(undefined, { month: 'short', timeZone: 'UTC' });

const sizeAndFiles = (files: number, bytes: number) =>
  `${formatCount(files)} ${files === 1 ? 'file' : 'files'} · ${formatBytes(bytes)}`;

const amountOf = (breakdown: TierBreakdown) =>
  Object.values(breakdown).reduce(
    (sum, amount) => ({
      objects: sum.objects + (amount?.objects ?? 0),
      bytes: sum.bytes + (amount?.bytes ?? 0),
    }),
    { objects: 0, bytes: 0 },
  );

/** The Storage page: what is in the vault, where S3 keeps it and what that costs a month. */
export function Storage() {
  const stats = useQuery(statsQueries.get());

  return (
    <>
      <PageHeader
        title="Storage"
        description={
          stats.data ? sizeAndFiles(stats.data.library.files, stats.data.library.bytes) : undefined
        }
      />
      {stats.isPending ? (
        <StorageLoading />
      ) : stats.isError ? (
        <div className="px-4 py-8 sm:px-8">
          <LoadError message="Couldn’t load the storage figures." onRetry={() => void stats.refetch()} />
        </div>
      ) : (
        <StorageFigures stats={stats.data} />
      )}
      <Section
        title="Export everything"
        description="Every original, in the folders it came from, checked against its SHA-256. Run it again to resume or to add new files."
      >
        <ExportCard />
        <p className="mt-3 text-xs text-ink-muted">
          For a few files or one folder, select them in Photos, Search or Folders and download.
        </p>
      </Section>
    </>
  );
}

function StorageLoading() {
  return (
    <div className="grid gap-3 border-b px-4 py-8 sm:grid-cols-2 sm:px-8 xl:grid-cols-4" aria-hidden="true">
      {Array.from({ length: 4 }, (_, index) => (
        <Skeleton key={index} className="h-[104px] rounded-lg" />
      ))}
    </div>
  );
}

function StorageFigures({ stats }: { stats: StatsResponse }) {
  const { library, quota, cost } = stats;
  const share = quota.quotaBytes ? quota.usedBytes / quota.quotaBytes : 0;
  return (
    <>
      <div className="grid gap-3 border-b px-4 py-8 sm:grid-cols-2 sm:px-8 xl:grid-cols-4">
        <StatTile
          label="In your library"
          value={formatBytes(library.bytes)}
          detail={`${formatCount(library.files)} files, not counting Trash`}
        />
        <StatTile
          label="Space used"
          value={`${Math.round(share * 1000) / 10}%`}
          meter={{ share, label: 'Space used of your quota' }}
          detail={`${formatBytes(quota.usedBytes)} of ${formatBytes(quota.quotaBytes, 0)}`}
        />
        <StatTile
          label="AWS cost a month"
          value={formatUsd(cost.total)}
          detail={
            cost.settled < cost.total - 0.005
              ? `About ${formatUsd(cost.settled)} once files settle into cheaper tiers`
              : 'Storage at today’s tiers; downloads extra'
          }
        />
        <StatTile
          label="Not stored twice"
          value={formatBytes(library.duplicates.bytes)}
          detail={`${formatCount(library.duplicates.copies)} copies found in more than one place`}
        />
      </div>
      <WhatsInIt stats={stats} />
      <ByYear stats={stats} />
      <Sources stats={stats} />
      <CloudStorage stats={stats} />
      <Growth stats={stats} />
    </>
  );
}

function WhatsInIt({ stats }: { stats: StatsResponse }) {
  const { library, trash, previews, locked } = stats;
  const counts = [
    ['Folders', library.folders],
    ['Albums', library.albums],
    ['People named', library.people],
    ['Favourites', library.favorites],
  ] as const;
  return (
    <Section
      title="What’s in it"
      description="Your library by kind of file. Trash and the app’s own previews are counted separately."
    >
      <BarList
        label="Library size by kind of file"
        rows={library.byKind.map((kind) => ({
          key: kind.kind,
          name: KIND_NAMES[kind.kind],
          value: kind.bytes,
          figure: formatBytes(kind.bytes),
          tip: { label: KIND_NAMES[kind.kind], value: sizeAndFiles(kind.files, kind.bytes) },
        }))}
        empty="Nothing uploaded yet."
      />
      <dl className="mt-6 grid grid-cols-2 gap-x-6 gap-y-3 text-sm sm:grid-cols-4">
        {counts.map(([name, value]) => (
          <div key={name}>
            <dt className="text-ink-muted">{name}</dt>
            <dd className="mt-0.5 font-medium tabular-nums">{formatCount(value)}</dd>
          </div>
        ))}
      </dl>
      <dl className="mt-6 divide-y rounded-lg border bg-surface text-sm">
        {[
          [
            'In Trash',
            sizeAndFiles(trash.files, trash.bytes),
            'Deleted for good 30 days after you move them there',
          ],
          ...(locked.folders
            ? [
                [
                  'Locked folders',
                  sizeAndFiles(locked.files, locked.bytes),
                  `${locked.folders} encrypted folders`,
                ],
              ]
            : []),
          [
            'Previews',
            `${formatCount(previews.objects)} · ${formatBytes(previews.bytes)}`,
            'Thumbnails and streaming copies; made again from the originals if lost',
          ],
        ].map(([name, value, detail]) => (
          <div
            key={name}
            className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 px-4 py-3"
          >
            <dt>
              {name}
              <span className="block text-xs text-ink-subtle">{detail}</span>
            </dt>
            <dd className="text-ink-muted tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
    </Section>
  );
}

function ByYear({ stats }: { stats: StatsResponse }) {
  const years = stats.library.byYear;
  return (
    <Section
      title="By year"
      description="When each was taken, or for files without that, when they were last changed."
    >
      <ColumnChart
        label="Library size by year"
        columns={years.map((year) => ({
          key: String(year.year),
          tick: String(year.year),
          value: year.bytes,
          tip: { label: String(year.year), value: sizeAndFiles(year.files, year.bytes) },
        }))}
        formatValue={(bytes) => formatBytes(bytes)}
        table={{
          head: ['Year', 'Files', 'Size'],
          rows: years.map((year) => [year.year, formatCount(year.files), formatBytes(year.bytes)]),
        }}
      />
    </Section>
  );
}

function Sources({ stats }: { stats: StatsResponse }) {
  return (
    <Section
      title="Where it came from"
      description="Files found on each device. A file found on two is counted on both, and stored once."
    >
      <BarList
        label="Files found on each device"
        rows={stats.library.bySource.map((source) => ({
          key: source.source,
          name: sourceLabel(source.source),
          value: source.files,
          figure: formatCount(source.files),
          tip: { label: sourceLabel(source.source), value: sizeAndFiles(source.files, source.bytes) },
        }))}
      />
    </Section>
  );
}

function CloudStorage({ stats }: { stats: StatsResponse }) {
  const { tiers, cost, prices } = stats;
  const { totals } = tiers;
  const byTier = new Map<AccessTier, number>();
  const groups: [StorageCategory | 'kept' | 'system', TierBreakdown][] = [
    ...STORAGE_CATEGORIES.map((category): [StorageCategory, TierBreakdown] => [
      category,
      totals.current[category],
    ]),
    ['kept', totals.kept],
    ['system', totals.system],
  ];
  for (const [, breakdown] of groups)
    for (const [tier, amount] of Object.entries(breakdown) as [AccessTier, TierBreakdown[AccessTier]][])
      byTier.set(tier, (byTier.get(tier) ?? 0) + (amount?.bytes ?? 0));
  const total = [...byTier.values()].reduce((sum, bytes) => sum + bytes, 0);
  const rows = groups
    .map(([key, breakdown]) => ({ key, ...amountOf(breakdown), cost: breakdownCost(breakdown) }))
    .filter((row) => row.objects > 0);

  return (
    <Section
      title="Cloud storage"
      description={
        <>
          S3 Intelligent-Tiering moves a file nobody opens for 30 days to Infrequent, and after 90 to Archive
          Instant, each cheaper; opening it brings it back. Files under 128 KB stay in Frequent.
        </>
      }
    >
      <p className="mb-4 text-sm text-ink-muted">
        {tiers.source === 'inventory' ? (
          <>From S3’s own inventory of {formatDate(tiers.asOf)}.</>
        ) : (
          <>
            Estimated from upload dates until S3’s first daily inventory arrives (see{' '}
            <span className="font-mono text-xs">docs/setup/phase-2-aws-m6.md</span>). Older versions show once
            it does.
          </>
        )}
      </p>
      <SegmentedBar
        label="All objects in S3 by access tier"
        segments={ACCESS_TIERS.filter((tier) => byTier.get(tier)).map((tier) => ({
          key: tier,
          name: TIER_NAMES[tier],
          value: byTier.get(tier)!,
          className: TIER_CLASS[tier],
          tip: {
            label: TIER_NAMES[tier],
            value: `${formatBytes(byTier.get(tier)!)} · ${Math.round((byTier.get(tier)! / total) * 100)}% · ${formatUsd(cost.byTier[tier] ?? 0)} a month`,
          },
        }))}
      />
      <table className="mt-5 w-full text-left text-sm tabular-nums">
        <caption className="sr-only">What each kind of object costs a month</caption>
        <thead className="text-xs text-ink-subtle">
          <tr>
            <th scope="col" className="py-1.5 font-normal">
              In S3
            </th>
            <th scope="col" className="py-1.5 text-right font-normal">
              Size
            </th>
            <th scope="col" className="py-1.5 text-right font-normal">
              A month
            </th>
          </tr>
        </thead>
        <tbody className="divide-y border-y">
          {rows.map((row) => (
            <tr key={row.key}>
              <th scope="row" className="py-2.5 pr-4 font-normal">
                {CATEGORY_NAMES[row.key].name}
                <span className="block text-xs text-ink-subtle">{CATEGORY_NAMES[row.key].detail}</span>
              </th>
              <td className="py-2.5 text-right whitespace-nowrap text-ink-muted">{formatBytes(row.bytes)}</td>
              <td className="py-2.5 pl-4 text-right whitespace-nowrap text-ink-muted">
                {formatUsd(row.cost.storage + row.cost.monitoring)}
              </td>
            </tr>
          ))}
          <tr>
            <th scope="row" className="py-2.5 pr-4 font-normal">
              S3 Inventory
              <span className="block text-xs text-ink-subtle">The daily list of every object</span>
            </th>
            <td />
            <td className="py-2.5 pl-4 text-right whitespace-nowrap text-ink-muted">
              {formatUsd(cost.inventory)}
            </td>
          </tr>
        </tbody>
        <tfoot>
          <tr className="font-medium">
            <th scope="row" className="py-2.5 font-medium">
              Total
            </th>
            <td className="py-2.5 text-right whitespace-nowrap">{formatBytes(total)}</td>
            <td className="py-2.5 pl-4 text-right whitespace-nowrap">{formatUsd(cost.total)}</td>
          </tr>
        </tfoot>
      </table>
      <TableView
        head={['Tier', 'Size', 'Share', 'A month']}
        rows={ACCESS_TIERS.filter((tier) => byTier.get(tier)).map((tier) => [
          TIER_NAMES[tier],
          formatBytes(byTier.get(tier)!),
          `${Math.round((byTier.get(tier)! / total) * 100)}%`,
          formatUsd(cost.byTier[tier] ?? 0),
        ])}
      />
      <ul className="mt-3 space-y-1 text-xs text-ink-subtle">
        <li>
          Once everything not opened for 90 days has moved down: about {formatUsd(cost.settled)} a month.
        </li>
        <li>
          Downloads: the first {dataTransferPricing.freeGbPerMonth} GB a month are free, then $
          {dataTransferPricing.outPerGb} per GB. Uploads are free.
        </li>
        <li>
          {prices.region} prices from the AWS price list of {formatDate(`${prices.fetchedOn}T00:00:00Z`)};
          includes the monitoring fee ({formatUsd(cost.monitoring)}).
        </li>
      </ul>
    </Section>
  );
}

function Growth({ stats }: { stats: StatsResponse }) {
  const months = stats.growth;
  return (
    <Section
      title="Growth"
      description="Your files at the end of each month, Trash included. Before the first daily count, from when each file was uploaded."
    >
      <ColumnChart
        label="Size at the end of each month"
        columns={months.map((month) => ({
          key: month.month,
          tick: monthName.format(new Date(`${month.month}-15T00:00:00Z`)),
          group: month.month.slice(0, 4),
          value: month.bytes,
          tip: { label: formatShortMonth(month.month), value: sizeAndFiles(month.files, month.bytes) },
        }))}
        formatValue={(bytes) => formatBytes(bytes)}
        table={{
          head: ['Month', 'Files', 'Size'],
          rows: months.map((month) => [
            formatShortMonth(month.month),
            formatCount(month.files),
            formatBytes(month.bytes),
          ]),
        }}
      />
    </Section>
  );
}
