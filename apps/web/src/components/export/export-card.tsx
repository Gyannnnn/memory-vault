'use client';

import {
  dataTransferPricing,
  estimateDownloadCost,
  formatBytes,
  formatCount,
  type ExportRecord,
} from '@memory-vault/shared';
import { useQuery } from '@tanstack/react-query';
import {
  AlertCircle,
  CheckCircle2,
  FolderDown,
  HardDriveDownload,
  Loader2,
  Play,
  Square,
} from 'lucide-react';
import Link from 'next/link';
import { useState, useSyncExternalStore } from 'react';
import { toast } from 'sonner';
import { useAccess } from '@/components/access/access';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { api } from '@/lib/api';
import { formatDate } from '@/lib/format';
import { canExportToFolder, EXPORT_FOLDER, type ExportProgress } from '@/lib/export/engine';
import { cn } from '@/lib/utils';
import { useExport } from './export-provider';

const noop = () => () => undefined;
/** Only Chrome and Edge let a page write into a folder; decided after hydration. */
export function useFolderAccess() {
  return useSyncExternalStore(noop, canExportToFolder, () => false);
}

const percent = (progress: ExportProgress) =>
  progress.totalBytes ? Math.min(100, Math.floor((progress.bytesDone / progress.totalBytes) * 100)) : 0;

function timeLeft(progress: ExportProgress): string | null {
  if (progress.rate < 1024 || !progress.totalBytes) return null;
  const seconds = (progress.totalBytes - progress.bytesDone) / progress.rate;
  if (seconds < 90) return 'about a minute left';
  if (seconds < 90 * 60) return `about ${Math.round(seconds / 60)} min left`;
  if (seconds < 48 * 3600) return `about ${Math.round(seconds / 3600)} h left`;
  return `about ${Math.round(seconds / 86_400)} days left`;
}

const money = (value: number) =>
  value < 0.01 ? '$0' : value.toLocaleString('en', { style: 'currency', currency: 'USD' });

/** The CLI way, for browsers that can't write to a folder. */
function CliExport() {
  return (
    <div className="mt-3">
      <p className="text-sm text-ink-muted">
        This browser can’t write to a folder. Use Chrome or Edge, or run this on the laptop:
      </p>
      <pre className="mt-2 overflow-x-auto rounded-md border bg-surface-sunken px-3 py-2.5 font-mono text-sm">
        <code>pnpm vault export /path/to/drive</code>
      </pre>
    </div>
  );
}

/**
 * "Export to a drive": every original into a folder you pick, checked as it goes. Shown in
 * Backup & recovery, on Storage, and (for emergency access) on its own page.
 */
export function ExportCard({ lastExport }: { lastExport?: ExportRecord | null }) {
  const { canEdit } = useAccess();
  const exporter = useExport();
  const folders = useFolderAccess();
  const [confirming, setConfirming] = useState(false);
  const summary = useQuery({
    queryKey: ['export-summary'],
    queryFn: () => api<{ files: number; bytes: number }>('/export/summary'),
    staleTime: 5 * 60_000,
  });
  const { progress, running } = exporter;

  const pick = async () => {
    try {
      const folder = await window.showDirectoryPicker!({ id: 'memory-vault-export', mode: 'readwrite' });
      setConfirming(false);
      exporter.start(folder);
    } catch (error) {
      if ((error as { name?: string }).name !== 'AbortError')
        toast.error('That folder can’t be used', { description: (error as Error).message });
    }
  };

  return (
    <div className="rounded-lg border bg-surface">
      <div className="flex items-start gap-4 px-4 py-4">
        <span className="grid size-9 shrink-0 place-items-center rounded-md bg-surface-sunken text-ink-muted">
          <HardDriveDownload className="size-4" aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium tabular-nums">
            {summary.data
              ? `${formatCount(summary.data.files)} files · ${formatBytes(summary.data.bytes)}`
              : 'Everything in the vault'}
          </p>
          <p className="mt-0.5 text-xs text-ink-subtle">
            {lastExport
              ? `Last whole export ${formatDate(lastExport.at)}: ${formatCount(lastExport.files)} files${
                  lastExport.failed ? `, ${lastExport.failed} problems` : ''
                }${lastExport.folder ? ` to ${lastExport.folder}` : ''}`
              : canEdit
                ? 'Not exported yet'
                : 'Every original, byte for byte, in the folders it came from'}
          </p>
        </div>
        {!progress && folders && (
          <Button variant="outline" onClick={() => setConfirming(true)} disabled={!summary.data}>
            <FolderDown aria-hidden="true" />
            Export…
          </Button>
        )}
      </div>

      {!progress && !folders && (
        <div className="border-t px-4 pb-4">
          <CliExport />
        </div>
      )}

      {progress && <ExportStatus progress={progress} running={running} />}

      <Dialog open={confirming} onOpenChange={setConfirming}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Export everything to a drive</DialogTitle>
            <DialogDescription>
              Choose your drive (or a folder on it). A “{EXPORT_FOLDER}” folder is made there.
            </DialogDescription>
          </DialogHeader>
          {summary.data && (
            <ul className="mt-4 grid gap-2.5 text-sm">
              <li>
                <span className="font-medium tabular-nums">
                  {formatCount(summary.data.files)} files, {formatBytes(summary.data.bytes)}
                </span>{' '}
                <span className="text-ink-muted">— make sure the drive has room.</span>
              </li>
              <li className="text-ink-muted">
                Downloading it from AWS costs about{' '}
                <span className="font-medium text-ink">
                  {money(estimateDownloadCost(summary.data.bytes))}
                </span>{' '}
                (the first {dataTransferPricing.freeGbPerMonth} GB each month are free, then $
                {dataTransferPricing.outPerGb} per GB).
              </li>
              <li className="text-ink-muted">
                Keep this tab open; you can use the app meanwhile. To carry on later, choose the same folder:
                files already there are skipped.
              </li>
              <li className="text-ink-muted">
                Each file is written once and checked against its SHA-256. Files found in several places are
                listed in catalogue.json; <code className="font-mono text-xs">vault export</code> into the
                same folder adds those copies and the original file dates.
              </li>
            </ul>
          )}
          <DialogFooter className="mt-4">
            <Button variant="ghost" onClick={() => setConfirming(false)}>
              Cancel
            </Button>
            <Button onClick={() => void pick()}>
              <FolderDown aria-hidden="true" />
              Choose folder…
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function ExportStatus({ progress, running }: { progress: ExportProgress; running: boolean }) {
  const exporter = useExport();
  const value = percent(progress);
  const done = progress.state === 'done';
  const failed = progress.state === 'error';
  const [showAll, setShowAll] = useState(false);
  const failures = showAll ? progress.failures : progress.failures.slice(0, 5);

  return (
    <div className="border-t px-4 py-4">
      <div className="flex items-center gap-3">
        {running ? (
          <Loader2 className="size-4 shrink-0 animate-spin text-focus" aria-hidden="true" />
        ) : done && !progress.failures.length ? (
          <CheckCircle2 className="size-4 shrink-0 text-keep" aria-hidden="true" />
        ) : (
          <AlertCircle
            className={cn('size-4 shrink-0', failed ? 'text-skip' : 'text-warning')}
            aria-hidden="true"
          />
        )}
        <p className="min-w-0 flex-1 text-sm font-medium" aria-live="polite">
          {running
            ? `Exporting to ${progress.folder}`
            : done
              ? progress.failures.length
                ? `Finished with ${progress.failures.length} problem${progress.failures.length === 1 ? '' : 's'}`
                : 'Export finished'
              : failed
                ? `Stopped: ${progress.error}`
                : 'Stopped'}
        </p>
        {running ? (
          <Button variant="outline" size="sm" onClick={exporter.stop}>
            <Square aria-hidden="true" />
            Stop
          </Button>
        ) : (
          <>
            {(!done || progress.failures.length > 0) && exporter.canResume && (
              <Button variant="outline" size="sm" onClick={exporter.resume}>
                <Play aria-hidden="true" />
                {done ? 'Try again' : 'Carry on'}
              </Button>
            )}
            <Button variant="ghost" size="sm" onClick={exporter.dismiss}>
              Close
            </Button>
          </>
        )}
      </div>
      <div
        className="mt-3 h-1.5 overflow-hidden rounded-full bg-surface-sunken"
        role="progressbar"
        aria-label="Export"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={value}
      >
        <div
          className={cn(
            'h-full rounded-full transition-[width] duration-(--duration-slow)',
            failed ? 'bg-skip' : done ? (progress.failures.length ? 'bg-warning' : 'bg-keep') : 'bg-focus',
          )}
          style={{ width: `${done ? 100 : value}%` }}
        />
      </div>
      <p className="mt-2 text-xs text-ink-subtle tabular-nums">
        {[
          `${formatCount(progress.done)} of ${formatCount(progress.total)} files`,
          `${formatBytes(progress.bytesDone)} of ${formatBytes(progress.totalBytes)}`,
          running && progress.rate > 0 ? `${formatBytes(progress.rate)}/s` : null,
          running ? timeLeft(progress) : null,
          progress.present ? `${formatCount(progress.present)} already there` : null,
        ]
          .filter(Boolean)
          .join(' · ')}
      </p>
      {done && (
        <p className="mt-1 text-xs text-ink-muted">
          In {progress.folder}. Every file written was checked against its SHA-256; catalogue.json and
          README.txt explain the rest.
        </p>
      )}
      {progress.failures.length > 0 && (
        <div className="mt-3 rounded-md border border-skip/30 bg-skip-soft px-3 py-2.5">
          <p className="text-xs font-medium">
            Not exported ({progress.failures.length}) — also listed in export-problems.txt:
          </p>
          <ul className="mt-1.5 grid gap-1 text-xs">
            {failures.map((failure) => (
              <li key={failure.path} className="break-all">
                <span className="font-mono">{failure.path}</span>{' '}
                <span className="text-ink-muted">— {failure.reason}</span>
              </li>
            ))}
          </ul>
          {progress.failures.length > 5 && (
            <button
              type="button"
              className="mt-1.5 text-xs font-medium underline-offset-4 hover:underline"
              onClick={() => setShowAll(!showAll)}
            >
              {showAll ? 'Show fewer' : `Show all ${progress.failures.length}`}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/** A small card in the corner while an export runs, wherever the person is in the app. */
export function ExportTray({ href }: { href: string }) {
  const { progress, running, stop } = useExport();
  if (!progress || !running) return null;
  const value = percent(progress);
  return (
    <section
      aria-label="Export"
      className="fixed right-4 bottom-[calc(4.75rem+env(safe-area-inset-bottom))] z-40 w-[min(300px,calc(100vw-2rem))] rounded-xl border bg-surface-raised shadow-lg md:bottom-4"
    >
      <div className="flex items-center gap-2 px-4 pt-3">
        <Loader2 className="size-4 shrink-0 animate-spin text-focus" aria-hidden="true" />
        <Link href={href} className="min-w-0 flex-1 truncate text-sm font-medium hover:underline">
          Exporting · {value}%
        </Link>
        <Button variant="ghost" size="icon" aria-label="Stop the export" onClick={stop}>
          <Square />
        </Button>
      </div>
      <div className="px-4 pt-1 pb-3">
        <div className="h-1.5 overflow-hidden rounded-full bg-surface-sunken" aria-hidden="true">
          <div className="h-full rounded-full bg-focus" style={{ width: `${value}%` }} />
        </div>
        <p className="mt-1.5 truncate text-xs text-ink-subtle tabular-nums">
          {[`${formatCount(progress.done)} of ${formatCount(progress.total)}`, timeLeft(progress)]
            .filter(Boolean)
            .join(' · ')}
        </p>
      </div>
    </section>
  );
}
