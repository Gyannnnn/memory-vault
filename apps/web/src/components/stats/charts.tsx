'use client';

import { useState, type CSSProperties, type ReactNode } from 'react';
import { cn } from '@/lib/utils';

/**
 * Small charts for the Storage page, drawn with HTML: thin marks with a 4 px rounded data
 * end, one teal for magnitude (tokens chart-*), selective labels, and a tooltip on hover and
 * keyboard focus. Every value is also in a table (or written beside its mark), so nothing
 * depends on hovering or on colour.
 */

export interface Tip {
  /** What the mark is: "2024". */
  label: string;
  /** Its value: "3,201 files · 12.3 GB". */
  value: string;
}

/** A mark that shows its value on hover and focus. The hit area is the whole slot, not only the ink. */
function Marked({
  tip,
  className,
  style,
  children,
  as: Tag = 'li',
}: {
  tip: Tip;
  className?: string;
  style?: CSSProperties;
  children: ReactNode;
  as?: 'li' | 'span';
}) {
  const [open, setOpen] = useState(false);
  return (
    <Tag
      tabIndex={0}
      aria-label={`${tip.label}: ${tip.value}`}
      className={cn('group relative outline-none', className)}
      style={style}
      onPointerEnter={() => setOpen(true)}
      onPointerLeave={() => setOpen(false)}
      onFocus={() => setOpen(true)}
      onBlur={() => setOpen(false)}
    >
      {children}
      {open && (
        <span
          role="tooltip"
          className="pointer-events-none absolute bottom-full left-1/2 z-10 mb-2 -translate-x-1/2 rounded-md border bg-surface-raised px-2.5 py-1.5 text-left whitespace-nowrap shadow-md"
        >
          <span className="block text-sm font-medium tabular-nums">{tip.value}</span>
          <span className="block text-xs text-ink-muted">{tip.label}</span>
        </span>
      )}
    </Tag>
  );
}

export interface BarRow {
  key: string;
  name: ReactNode;
  value: number;
  /** Written at the bar's end: one number. */
  figure: string;
  tip: Tip;
}

/** Ranked horizontal bars, one per row, on one baseline. On a phone the bar drops under the name. */
export function BarList({ label, rows, empty }: { label: string; rows: BarRow[]; empty?: string }) {
  if (!rows.length) return <p className="text-sm text-ink-muted">{empty ?? 'Nothing here yet.'}</p>;
  const max = Math.max(...rows.map((row) => row.value), 1);
  return (
    <ul aria-label={label} className="space-y-2.5">
      {rows.map((row) => (
        <Marked
          key={row.key}
          tip={row.tip}
          className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-1.5 rounded-sm py-1 focus-visible:ring-2 focus-visible:ring-focus sm:grid-cols-[minmax(0,11rem)_minmax(0,1fr)_5.5rem]"
        >
          <span className="truncate text-sm">{row.name}</span>
          <span
            className="col-span-2 row-start-2 block h-2 sm:col-span-1 sm:row-start-auto"
            aria-hidden="true"
          >
            <span
              className="block h-full rounded-r-[4px] bg-chart-mark transition-opacity group-hover:opacity-80"
              style={{ width: row.value > 0 ? `max(${(row.value / max) * 100}%, 3px)` : 0 }}
            />
          </span>
          <span className="col-start-2 row-start-1 text-right text-sm text-ink-muted tabular-nums sm:col-start-3">
            {row.figure}
          </span>
        </Marked>
      ))}
    </ul>
  );
}

export interface Column {
  key: string;
  /** Under the column: "2024", "Nov". */
  tick: string;
  /** A second line under the tick where it changes, e.g. the year under months. */
  group?: string;
  value: number;
  tip: Tip;
}

/**
 * Columns on one baseline, at most 24 px wide. The tallest is labelled at its cap; the rest
 * are in the tooltip and the table below.
 */
export function ColumnChart({
  label,
  columns,
  formatValue,
  table,
}: {
  label: string;
  columns: Column[];
  formatValue: (value: number) => string;
  table: { head: string[]; rows: (string | number)[][] };
}) {
  if (!columns.length) return <p className="text-sm text-ink-muted">Nothing here yet.</p>;
  const max = Math.max(...columns.map((column) => column.value), 1);
  const tallest = columns.findIndex((column) => column.value === max);
  // Up to a dozen named (six on a phone), counted back from the latest.
  const named = columns.map(
    (_, index) => (columns.length - 1 - index) % Math.ceil(columns.length / 12) === 0,
  );
  const namedOnPhone = columns.map(
    (_, index) => (columns.length - 1 - index) % Math.ceil(columns.length / 6) === 0,
  );
  // The group (a year under months) under the first named tick, then wherever it changes.
  const namedGroups = columns.map((column, index) => (named[index] ? column.group : undefined));
  const groups = namedGroups.map((group, index) =>
    group !== undefined && group !== namedGroups.slice(0, index).findLast((value) => value !== undefined)
      ? group
      : '',
  );
  // The cap label stays inside the chart at either end.
  const capAlign =
    tallest >= columns.length - 2 ? 'right-0' : tallest <= 1 ? 'left-0' : 'left-1/2 -translate-x-1/2';
  return (
    <figure>
      <ul aria-label={label} className="flex h-44 items-end gap-0.5 border-b pt-7">
        {columns.map((column, index) => (
          <Marked
            key={column.key}
            tip={column.tip}
            className="flex h-full min-w-0 flex-1 flex-col items-center justify-end rounded-sm focus-visible:ring-2 focus-visible:ring-focus"
          >
            <span
              aria-hidden="true"
              className="relative block w-full max-w-6 rounded-t-[4px] bg-chart-mark transition-opacity group-hover:opacity-80"
              style={{ height: column.value > 0 ? `max(${(column.value / max) * 100}%, 2px)` : 0 }}
            >
              {index === tallest && (
                <span
                  className={cn(
                    'absolute bottom-full mb-1 text-xs whitespace-nowrap text-ink-muted tabular-nums',
                    capAlign,
                  )}
                >
                  {formatValue(column.value)}
                </span>
              )}
            </span>
          </Marked>
        ))}
      </ul>
      <div className="mt-1.5 flex gap-0.5" aria-hidden="true">
        {columns.map((column, index) => (
          <span
            key={column.key}
            className={cn(
              'min-w-0 flex-1 text-center text-xs text-ink-subtle tabular-nums',
              !namedOnPhone[index] && 'max-sm:invisible',
            )}
          >
            <span className="block whitespace-nowrap">{named[index] ? column.tick : ''}</span>
            {groups.some(Boolean) && <span className="block whitespace-nowrap">{groups[index]}</span>}
          </span>
        ))}
      </div>
      <TableView head={table.head} rows={table.rows} />
    </figure>
  );
}

/** The chart's numbers as a table, folded away. */
export function TableView({ head, rows }: { head: string[]; rows: (string | number)[][] }) {
  return (
    <details className="mt-3 text-sm">
      <summary className="inline-flex min-h-[var(--target-min)] cursor-pointer items-center text-ink-muted hover:text-ink">
        Show as a table
      </summary>
      <table className="mt-1 w-full text-left tabular-nums">
        <thead className="text-xs text-ink-subtle">
          <tr>
            {head.map((cell, index) => (
              <th key={cell} scope="col" className={cn('py-1.5 font-normal', index > 0 && 'text-right')}>
                {cell}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y">
          {rows.map((row) => (
            <tr key={String(row[0])}>
              {row.map((cell, index) =>
                index === 0 ? (
                  <th key={index} scope="row" className="py-1.5 font-normal">
                    {cell}
                  </th>
                ) : (
                  <td key={index} className="py-1.5 text-right whitespace-nowrap text-ink-muted">
                    {cell}
                  </td>
                ),
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </details>
  );
}

export interface Segment {
  key: string;
  name: string;
  value: number;
  /** A chart token class, e.g. bg-chart-tier1. */
  className: string;
  tip: Tip;
}

/** One whole split into parts: a thin bar with 2 px gaps, and a legend of names in the same order. */
export function SegmentedBar({ label, segments }: { label: string; segments: Segment[] }) {
  const shown = segments.filter((segment) => segment.value > 0);
  if (!shown.length) return null;
  return (
    <div>
      <ul aria-label={label} className="flex gap-0.5">
        {shown.map((segment) => (
          <Marked
            key={segment.key}
            tip={segment.tip}
            className="min-w-1 rounded-full py-2 focus-visible:ring-2 focus-visible:ring-focus"
            style={{ flexGrow: segment.value, flexBasis: 0 }}
          >
            <span aria-hidden="true" className={cn('block h-2 rounded-full', segment.className)} />
          </Marked>
        ))}
      </ul>
      <ul className="mt-1 flex flex-wrap gap-x-5 gap-y-1.5 text-sm text-ink-muted" aria-hidden="true">
        {shown.map((segment) => (
          <li key={segment.key} className="flex items-center gap-2">
            <span className={cn('size-2.5 rounded-[3px]', segment.className)} />
            {segment.name}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** A headline number: label, value, one line of detail, and optionally a meter against a limit. */
export function StatTile({
  label,
  value,
  detail,
  meter,
}: {
  label: string;
  value: string;
  detail?: ReactNode;
  /** 0–1 of a limit, drawn as a track of the same teal. */
  meter?: { share: number; label: string };
}) {
  return (
    <div className="min-w-0 rounded-lg border bg-surface px-4 py-3.5">
      <p className="text-sm text-ink-muted">{label}</p>
      <p className="mt-1 text-2xl font-medium tracking-tight">{value}</p>
      {meter && (
        <div
          role="meter"
          aria-label={meter.label}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(meter.share * 100)}
          className="mt-2 h-2 rounded-full bg-chart-mark/20"
        >
          <div
            className="h-full rounded-full bg-chart-mark"
            style={{ width: meter.share > 0 ? `max(${Math.min(meter.share, 1) * 100}%, 4px)` : 0 }}
          />
        </div>
      )}
      {detail && <p className="mt-1.5 text-xs text-ink-subtle">{detail}</p>}
    </div>
  );
}
