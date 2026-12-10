'use client';

import {
  DRILL_INTERVAL_DAYS,
  DRILL_SAMPLE_EXPORT_FILES,
  type ExportPage,
  type RestoreDrillSummary,
} from '@memory-vault/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Check, FolderDown, Loader2, Play } from 'lucide-react';
import Link from 'next/link';
import { useId, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { toast } from 'sonner';
import { useFolderAccess } from '@/components/export/export-card';
import { librarySource } from '@/components/export/export-provider';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { api, errorMessage } from '@/lib/api';
import { continuity, continuityQueries } from '@/lib/continuity';
import { runBrowserExport, type ExportProgress, type ExportSource } from '@/lib/export/engine';
import { formatDate } from '@/lib/format';
import { cn } from '@/lib/utils';
import { DrillChecks } from '../drill-checks';
import { Pill } from '../pill';

const sampleSource: ExportSource = {
  page: () => api<ExportPage>(`/export?sample=${DRILL_SAMPLE_EXPORT_FILES}`),
  freshUrl: librarySource.freshUrl,
};

/** A drill whose checks ran within the hour (or still run) and that isn't finished yet carries on. */
const resumable = (drill: RestoreDrillSummary | null | undefined): drill is RestoreDrillSummary =>
  Boolean(drill && !drill.completedAt && Date.now() - new Date(drill.startedAt).getTime() < 24 * 3600_000);

type SampleResult = { files: number; failed: number } | 'skipped';

/**
 * The yearly restore drill, guided: the automatic checks run on the server while you check
 * your kit and try a small export, then it's recorded and the next one is due in a year.
 */
export function DrillFlow() {
  const queryClient = useQueryClient();
  const status = useQuery(continuityQueries.status());
  const latest = useQuery(continuityQueries.latestDrill());
  const drill = resumable(latest.data) ? latest.data : null;

  const [starting, setStarting] = useState(false);
  const [kit, setKit] = useState<'code' | 'location' | null>(null);
  const [sample, setSample] = useState<SampleResult | null>(null);
  const [finishing, setFinishing] = useState(false);
  const [finished, setFinished] = useState<RestoreDrillSummary | null>(null);

  const start = async () => {
    setStarting(true);
    try {
      await continuity.startDrill(queryClient);
    } catch (error) {
      toast.error('Couldn’t start the checks', { description: errorMessage(error) });
    } finally {
      setStarting(false);
    }
  };

  const finish = async () => {
    if (!drill || !kit || !sample) return;
    setFinishing(true);
    try {
      setFinished(await continuity.completeDrill(queryClient, drill.id, { kit, sampleExport: sample }));
    } catch (error) {
      toast.error('Couldn’t record the drill', { description: errorMessage(error) });
    } finally {
      setFinishing(false);
    }
  };

  if (finished) return <Finished drill={finished} />;

  const checksDone = Boolean(drill && drill.status !== 'running');
  return (
    <div className="px-4 py-8 sm:px-8">
      <div className="max-w-2xl">
        <Link
          href="/settings/recovery"
          className="inline-flex items-center gap-1.5 rounded-sm text-sm text-ink-muted hover:text-ink"
        >
          <ArrowLeft className="size-4" aria-hidden="true" />
          Backup & recovery
        </Link>
        <h2 className="mt-4 text-xl font-medium tracking-tight">Restore drill</h2>
        <p className="mt-1 text-sm text-ink-muted">
          About 10 minutes, once a year: proof that your backups come back and your kit works, before you need
          them.
          {status.data?.drill.last?.completedAt &&
            ` The last one was ${formatDate(status.data.drill.last.completedAt)}.`}
        </p>

        <ol className="mt-8 grid gap-4">
          <Step
            number={1}
            title="Automatic checks"
            done={checksDone}
            summary="The newest database backup is restored into a scratch database and compared, the catalogue is read, 25 originals are downloaded and their SHA-256 checked, and the weekly integrity check is looked at."
          >
            {drill ? (
              <div className="grid gap-4">
                <DrillChecks checks={drill.checks} />
                {checksDone && <ChecksVerdict drill={drill} />}
              </div>
            ) : (
              <Button onClick={() => void start()} disabled={starting || latest.isPending}>
                {starting ? (
                  <Loader2 className="animate-spin" aria-hidden="true" />
                ) : (
                  <Play aria-hidden="true" />
                )}
                Start the checks
              </Button>
            )}
          </Step>

          <Step
            number={2}
            title="Your emergency kit"
            done={kit !== null}
            summary="Find your printed kit and type one of its recovery codes. It’s only checked, not used up."
          >
            <KitCheck value={kit} onDone={setKit} hasKit={Boolean(status.data?.kit.madeAt)} />
          </Step>

          <Step
            number={3}
            title="A small export"
            done={sample !== null}
            summary={`${DRILL_SAMPLE_EXPORT_FILES} random files to a folder you choose, each checked against its SHA-256 after it’s written.`}
          >
            <SampleExport value={sample} onDone={setSample} />
          </Step>
        </ol>

        <div className="mt-8 flex flex-wrap items-center gap-3">
          <Button
            size="lg"
            onClick={() => void finish()}
            disabled={!checksDone || !kit || !sample || finishing}
          >
            {finishing && <Loader2 className="animate-spin" aria-hidden="true" />}
            Finish the drill
          </Button>
          {(!checksDone || !kit || !sample) && (
            <p className="text-sm text-ink-muted">
              {!drill
                ? 'Start the checks, then do the other two while they run.'
                : 'Finish all three steps first.'}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

function Step({
  number,
  title,
  summary,
  done,
  children,
}: {
  number: number;
  title: string;
  summary: string;
  done: boolean;
  children: ReactNode;
}) {
  return (
    <li className="rounded-lg border bg-surface px-4 py-5 sm:px-5">
      <div className="flex items-start gap-4">
        <span
          className={cn(
            'grid size-7 shrink-0 place-items-center rounded-full text-sm font-medium tabular-nums',
            done ? 'bg-keep text-on-keep' : 'bg-surface-sunken text-ink-muted',
          )}
          aria-hidden="true"
        >
          {done ? <Check className="size-4" /> : number}
        </span>
        <div className="min-w-0 flex-1">
          <h3 className="text-md font-medium">
            {title}
            {done && <span className="sr-only"> (done)</span>}
          </h3>
          <p className="mt-1 text-sm text-ink-muted">{summary}</p>
          <div className="mt-4">{children}</div>
        </div>
      </div>
    </li>
  );
}

function ChecksVerdict({ drill }: { drill: RestoreDrillSummary }) {
  if (drill.status === 'passed') return <p className="text-sm text-keep">Everything checked out.</p>;
  if (drill.status === 'warnings')
    return (
      <p className="text-sm text-warning">
        Passed, with something to look at above. Your files are safe; the warning says what’s behind.
      </p>
    );
  return (
    <p className="text-sm text-skip">
      Something failed. Don’t delete anything anywhere until it’s fixed: see docs/runbook-restore.md, or run{' '}
      <code className="font-mono text-xs">pnpm vault-admin integrity</code>.
    </p>
  );
}

function KitCheck({
  value,
  onDone,
  hasKit,
}: {
  value: 'code' | 'location' | null;
  onDone: (value: 'code' | 'location') => void;
  hasKit: boolean;
}) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const ids = { code: useId(), message: useId() };

  const check = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setMessage(null);
    try {
      const result = await continuity.checkRecoveryCode(code);
      if (result.valid) {
        setMessage({
          ok: true,
          text: `That code works. ${result.left} unused codes left; it wasn’t used up.`,
        });
        setCode('');
        onDone('code');
      } else
        setMessage({
          ok: false,
          text: 'That isn’t one of your unused recovery codes. Check for typos, or try another.',
        });
    } catch (error) {
      setMessage({ ok: false, text: errorMessage(error) });
    } finally {
      setBusy(false);
    }
  };

  if (value)
    return (
      <p className="text-sm text-keep" role="status">
        {value === 'code'
          ? (message?.text ?? 'Your kit’s recovery code works.')
          : 'You know where your kit is.'}
      </p>
    );

  return (
    <div className="grid gap-3">
      {!hasKit && (
        <p className="text-sm text-warning">
          You haven’t made a kit yet.{' '}
          <Link href="/settings/recovery" className="underline underline-offset-4">
            Make one
          </Link>{' '}
          first, or use a recovery code you keep elsewhere.
        </p>
      )}
      <form onSubmit={(event) => void check(event)} className="flex flex-wrap items-end gap-2" noValidate>
        <div className="grid min-w-0 flex-1 basis-60 gap-2">
          <Label htmlFor={ids.code}>A recovery code from your kit</Label>
          <Input
            id={ids.code}
            value={code}
            autoComplete="off"
            spellCheck={false}
            placeholder="XXXXX-XXXXX-XXXXX-XXXXX"
            onChange={(event) => setCode(event.target.value.toUpperCase())}
            aria-describedby={message ? ids.message : undefined}
            aria-invalid={message ? !message.ok : undefined}
            className="h-10 font-mono"
          />
        </div>
        <Button type="submit" variant="outline" disabled={busy || code.trim().length < 16}>
          {busy && <Loader2 className="animate-spin" aria-hidden="true" />}
          Check
        </Button>
      </form>
      <p
        id={ids.message}
        role="alert"
        className={cn('min-h-5 text-sm', message?.ok ? 'text-keep' : 'text-skip')}
      >
        {message && !message.ok ? message.text : null}
      </p>
      <button
        type="button"
        className="justify-self-start text-sm font-medium text-ink-muted underline-offset-4 hover:text-ink hover:underline"
        onClick={() => onDone('location')}
      >
        I can’t check a code now, but I know where my kit is
      </button>
    </div>
  );
}

function SampleExport({
  value,
  onDone,
}: {
  value: SampleResult | null;
  onDone: (value: SampleResult) => void;
}) {
  const queryClient = useQueryClient();
  const folders = useFolderAccess();
  const [progress, setProgress] = useState<ExportProgress | null>(null);
  const controller = useRef<AbortController | null>(null);

  const run = async () => {
    let picked: FileSystemDirectoryHandle;
    try {
      picked = await window.showDirectoryPicker!({ id: 'memory-vault-drill', mode: 'readwrite' });
    } catch (error) {
      if ((error as { name?: string }).name !== 'AbortError')
        toast.error('That folder can’t be used', { description: (error as Error).message });
      return;
    }
    const abort = new AbortController();
    controller.current = abort;
    const name = `Memory Vault drill ${new Date().toISOString().slice(0, 10)}`;
    const result = await runBrowserExport(
      picked,
      sampleSource,
      { signal: abort.signal, onProgress: setProgress, verifyOnDisk: true },
      name,
    );
    controller.current = null;
    setProgress(result);
    if (result.state === 'done') {
      const record = { files: result.written + result.present, failed: result.failures.length };
      onDone(record);
      await continuity
        .recordExport(queryClient, {
          ...record,
          bytes: result.totalBytes,
          method: 'browser',
          folder: result.folder,
          sample: true,
        })
        .catch(() => undefined);
    }
  };

  if (value)
    return value === 'skipped' ? (
      <p className="text-sm text-ink-muted" role="status">
        Skipped.
      </p>
    ) : (
      <div className="grid gap-2 text-sm" role="status">
        <p className={value.failed ? 'text-skip' : 'text-keep'}>
          {value.failed
            ? `${value.files} files written and checked; ${value.failed} failed.`
            : `${value.files} files written and checked on the drive.`}
          {progress && ` In ${progress.folder}; you can delete that folder now.`}
        </p>
        {progress?.failures.map((failure) => (
          <p key={failure.path} className="text-xs break-all text-ink-muted">
            <span className="font-mono">{failure.path}</span> — {failure.reason}
          </p>
        ))}
      </div>
    );

  if (!folders)
    return (
      <div className="grid gap-3">
        <p className="text-sm text-ink-muted">
          This browser can’t write to a folder (Chrome and Edge can). Skip it this time, or run{' '}
          <code className="font-mono text-xs">pnpm vault export</code> to a drive.
        </p>
        <Button variant="outline" className="justify-self-start" onClick={() => onDone('skipped')}>
          Skip this step
        </Button>
      </div>
    );

  if (progress?.state === 'running')
    return (
      <div className="flex flex-wrap items-center gap-3 text-sm" role="status">
        <Loader2 className="size-4 animate-spin text-focus" aria-hidden="true" />
        <span className="tabular-nums">
          {progress.done} of {progress.total || DRILL_SAMPLE_EXPORT_FILES} files
        </span>
        <Button size="sm" variant="ghost" onClick={() => controller.current?.abort()}>
          Stop
        </Button>
      </div>
    );

  return (
    <div className="grid gap-3">
      {progress && progress.state !== 'done' && (
        <p className="text-sm text-skip">{progress.error ? `Stopped: ${progress.error}` : 'Stopped.'}</p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" onClick={() => void run()}>
          <FolderDown aria-hidden="true" />
          {progress ? 'Try again…' : 'Choose a folder…'}
        </Button>
        <Button variant="ghost" onClick={() => onDone('skipped')}>
          Skip
        </Button>
      </div>
    </div>
  );
}

function Finished({ drill }: { drill: RestoreDrillSummary }) {
  const next = new Date(
    new Date(drill.completedAt ?? drill.startedAt).getTime() + DRILL_INTERVAL_DAYS * 86_400_000,
  );
  const tone = drill.status === 'passed' ? 'ok' : drill.status === 'warnings' ? 'warn' : 'bad';
  return (
    <div className="px-4 py-8 sm:px-8">
      <div className="max-w-2xl">
        <span className="grid size-10 place-items-center rounded-full bg-keep-soft text-keep">
          <Check className="size-5" aria-hidden="true" />
        </span>
        <h2 className="mt-5 text-xl font-medium tracking-tight" aria-live="polite">
          Drill done
        </h2>
        <p className="mt-1 flex flex-wrap items-center gap-2 text-sm text-ink-muted">
          <Pill tone={tone}>
            {drill.status === 'passed'
              ? 'Passed'
              : drill.status === 'warnings'
                ? 'Passed with warnings'
                : 'Failed'}
          </Pill>
          Recorded in Activity. The next one is due {formatDate(next.toISOString())}.
        </p>
        <div className="mt-6 rounded-lg border bg-surface px-4 py-4">
          <DrillChecks checks={drill.checks} />
        </div>
        <Button asChild variant="outline" className="mt-6">
          <Link href="/settings/recovery">Back to Backup & recovery</Link>
        </Button>
      </div>
    </div>
  );
}
