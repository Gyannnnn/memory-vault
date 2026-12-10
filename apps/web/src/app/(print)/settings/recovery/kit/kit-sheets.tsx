'use client';

import type { ContinuityStatus, EmergencyCode, LockedFolderSummary, MeResponse } from '@memory-vault/shared';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, Printer } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import QRCode from 'qrcode';
import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';
import { continuityQueries, kitSecrets, type PendingKit } from '@/lib/continuity';
import { formatDate } from '@/lib/format';
import { lockedQueries } from '@/lib/locked/api';
import { cn } from '@/lib/utils';

const noop = () => () => undefined;
const WAIT_LABELS: Record<number, string> = {
  1: 'a day',
  3: '3 days',
  7: 'a week',
  14: 'two weeks',
  30: '30 days',
};

function useQr(text: string | null) {
  const [qr, setQr] = useState<string | null>(null);
  useEffect(() => {
    if (!text) return;
    // Dark on white: scanners read that most reliably.
    void QRCode.toDataURL(text, { margin: 0, width: 360, color: { dark: '#0A0A0B', light: '#FFFFFF' } }).then(
      setQr,
    );
  }, [text]);
  return qr;
}

/**
 * The emergency kit, ready to print: your way back in, the way to your files without the
 * app, and a letter for each emergency contact. The codes on it exist only in this page's
 * memory; reloading or leaving loses them (that's the point), so it asks first.
 */
export function KitSheets() {
  const router = useRouter();
  const pending = useSyncExternalStore(noop, kitSecrets.take, () => null);
  const me = useQuery({ queryKey: ['me'], queryFn: () => api<MeResponse>('/auth/me') });
  const status = useQuery(continuityQueries.status());
  const locked = useQuery(lockedQueries.folders());
  const origin = useSyncExternalStore(
    noop,
    () => window.location.origin,
    () => null,
  );

  useEffect(() => {
    if (!pending) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [pending]);

  const done = () => {
    kitSecrets.clear();
    router.push('/settings/recovery');
  };

  if (!pending)
    return (
      <main className="grid min-h-dvh place-items-center px-4">
        <div className="max-w-md text-center">
          <h1 className="text-lg font-medium">Nothing to print</h1>
          <p className="mt-2 text-sm text-ink-muted">
            For safety, a kit’s codes are only kept on the page that made them, and are gone after a reload.
            If you made a kit and didn’t print it, make it again: its codes were replaced.
          </p>
          <Button asChild variant="outline" className="mt-6">
            <Link href="/settings/recovery">Back to Backup & recovery</Link>
          </Button>
        </div>
      </main>
    );

  const ready = me.data && status.data && origin && !locked.isPending;
  const lockedFolders = locked.data?.filter((folder) => !folder.deletedAt) ?? [];
  return (
    <div className="min-h-dvh bg-surface-sunken print:min-h-0 print:bg-transparent">
      <header className="sticky top-0 z-10 border-b bg-surface print:hidden">
        <div className="mx-auto flex max-w-[210mm] flex-wrap items-center gap-3 px-4 py-3">
          <Button variant="ghost" size="sm" className="-ml-2" onClick={done}>
            <ArrowLeft aria-hidden="true" />
            Done
          </Button>
          <p className="min-w-0 flex-1 text-sm text-ink-muted">
            {pending.only === 'letters'
              ? 'Print the letter, or save it as a PDF, and give it to them.'
              : 'Print it, or save it as a PDF somewhere only you can reach. The codes are shown only here.'}
          </p>
          <Button onClick={() => window.print()} disabled={!ready}>
            <Printer aria-hidden="true" />
            Print or save as PDF
          </Button>
        </div>
      </header>
      {ready ? (
        <div className="mx-auto grid max-w-[210mm] gap-6 px-4 py-6 print:block print:max-w-none print:p-0">
          {pending.only === 'everything' && (
            <>
              <KitPage me={me.data} status={status.data} kit={pending} origin={origin} />
              <AppGonePage status={status.data} kit={pending} locked={lockedFolders} />
            </>
          )}
          {pending.kit.letters.map((letter) => (
            <LetterPage
              key={letter.contactId}
              letter={letter}
              ownerName={me.data.displayName}
              origin={origin}
            />
          ))}
        </div>
      ) : (
        <p className="py-24 text-center text-sm text-ink-muted" role="status">
          {me.isError || status.isError ? 'Couldn’t load your details. Reload to try again.' : 'Preparing…'}
        </p>
      )}
    </div>
  );
}

function Sheet({ children, label }: { children: ReactNode; label: string }) {
  return (
    <section
      aria-label={label}
      className={cn(
        'paper flex flex-col rounded-md px-[16mm] py-[16mm] text-[10.5pt] leading-relaxed shadow-sm',
        'print:h-[297mm] print:w-[210mm] print:overflow-hidden print:rounded-none print:shadow-none print:break-after-page print:last:break-after-auto',
      )}
    >
      {children}
    </section>
  );
}

function SheetHead({ kicker, title, madeAt }: { kicker: string; title: string; madeAt: string }) {
  return (
    <header className="border-b-2 border-ink pb-4">
      <p className="text-[9pt] font-medium tracking-wide text-ink-muted uppercase">{kicker}</p>
      <h1 className="mt-1 text-[20pt] leading-tight font-medium tracking-tight">{title}</h1>
      <p className="mt-1 text-[9pt] text-ink-muted">
        Made {formatDate(madeAt)}. Keep it private and somewhere safe.
      </p>
    </header>
  );
}

function Block({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mt-6 break-inside-avoid">
      <h2 className="text-[11pt] font-medium">{title}</h2>
      <div className="mt-1.5 text-ink-muted">{children}</div>
    </section>
  );
}

function Blank({ label }: { label: string }) {
  return (
    <div className="mt-3 flex items-end gap-3">
      <span className="shrink-0 text-ink">{label}</span>
      <span className="h-6 flex-1 border-b border-ink-subtle" aria-hidden="true" />
    </div>
  );
}

const localOnly = (origin: string) => /\/\/(localhost|127\.|\[::1\])/.test(origin);

function KitPage({
  me,
  status,
  kit,
  origin,
}: {
  me: MeResponse;
  status: ContinuityStatus;
  kit: PendingKit;
  origin: string;
}) {
  const qr = useQr(origin);
  const codes = kit.kit.recoveryCodes;
  return (
    <Sheet label="Your emergency kit">
      <SheetHead
        kicker="Memory Vault · emergency kit"
        title={`${me.displayName}’s way back in`}
        madeAt={kit.kit.madeAt}
      />

      <div className="mt-6 flex items-start gap-6">
        <div className="min-w-0 flex-1">
          <Block title="The app">
            <p className="font-mono text-[11pt] text-ink">{origin}</p>
            {localOnly(origin) && (
              <p className="mt-1 text-[9pt]">
                This address works only on the laptop the app runs on, until it’s deployed.
              </p>
            )}
          </Block>
          <Block title="Signing in">
            <p>
              Email: <span className="text-ink">{me.email}</span>
            </p>
            <Blank label="Password (or where it’s kept):" />
            <p className="mt-3">
              Then the 6-digit code from the authenticator app (the “Memory Vault” entry), a passkey, or one
              of the recovery codes below.
            </p>
          </Block>
        </div>
        {qr && (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={qr} alt={`QR code for ${origin}`} className="mt-6 size-[32mm] shrink-0" />
        )}
      </div>

      <Block title="Recovery codes">
        {codes ? (
          <>
            <p>
              Each works once, instead of the authenticator code. Codes from before this kit no longer work.
            </p>
            <ol className="mt-3 grid grid-cols-2 gap-x-8 gap-y-2 font-mono text-[11.5pt] text-ink">
              {codes.map((code, index) => (
                <li key={code} className="flex gap-3">
                  <span className="w-5 text-right text-ink-subtle tabular-nums">{index + 1}.</span>
                  <span className="tracking-wide">{code}</span>
                  <span
                    className="ml-auto size-3.5 self-center rounded-sm border border-ink-subtle"
                    aria-hidden="true"
                  />
                </li>
              ))}
            </ol>
            <p className="mt-2 text-[9pt]">
              Tick a code off when you use it. When few are left, make a new kit.
            </p>
          </>
        ) : (
          <p>
            Not in this kit. You had {status.recoveryCodesLeft} unused recovery code
            {status.recoveryCodesLeft === 1 ? '' : 's'} when it was made; keep them with it.
          </p>
        )}
      </Block>

      <Block title="Emergency contacts">
        {status.emergency.contacts.length ? (
          <ul className="grid gap-0.5">
            {status.emergency.contacts.map((contact) => (
              <li key={contact.id}>
                <span className="text-ink">{contact.name}</span> · can ask for view-only access; it opens
                after {WAIT_LABELS[contact.waitDays] ?? `${contact.waitDays} days`} unless you say no
              </li>
            ))}
          </ul>
        ) : (
          <p>None. No one else can get in.</p>
        )}
      </Block>

      <p className="mt-auto pt-6 text-[9pt] text-ink-subtle">
        If you lose your password and your authenticator, the recovery codes get you in. If the app itself is
        gone, turn the page.
      </p>
    </Sheet>
  );
}

function AppGonePage({
  status,
  kit,
  locked,
}: {
  status: ContinuityStatus;
  kit: PendingKit;
  locked: LockedFolderSummary[];
}) {
  const { bucket, region, userId, accountId } = status.storage;
  const s3 = `s3://${bucket}`;
  return (
    <Sheet label="If the app is gone">
      <SheetHead kicker="Memory Vault · emergency kit" title="If the app is gone" madeAt={kit.kit.madeAt} />

      <Block title="Where your files are">
        <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1">
          <dt>Amazon Web Services account</dt>
          <dd className="font-mono text-ink">{accountId ?? '—'}</dd>
          <dt>Storage bucket (S3)</dt>
          <dd className="font-mono text-ink">{bucket}</dd>
          <dt>Region</dt>
          <dd className="font-mono text-ink">{region}</dd>
          <dt>Your user ID</dt>
          <dd className="font-mono text-[9.5pt] text-ink">{userId}</dd>
        </dl>
        <Blank label="AWS sign-in email:" />
      </Block>

      <Block title="What is stored where">
        <ul className="grid list-disc gap-1 pl-4">
          <li>
            Every original, byte for byte, named by its SHA-256:{' '}
            <span className="font-mono text-[9pt] text-ink">users/{userId}/originals/</span>
          </li>
          <li>
            The catalogue (every file’s names, folders and dates), every night:{' '}
            <span className="font-mono text-[9pt] text-ink">system/catalog/{userId}/latest.jsonl.gz</span>
          </li>
          <li>
            The app’s database, every night:{' '}
            <span className="font-mono text-[9pt] text-ink">system/db-backups/daily/</span>
          </li>
        </ul>
      </Block>

      <Block title="Three ways back to your files">
        <ol className="grid list-decimal gap-2 pl-4">
          <li>
            <span className="text-ink">With the app:</span> Settings › Backup & recovery › Export to a drive.
          </li>
          <li>
            <span className="text-ink">With the project’s code</span> (while its API runs):{' '}
            <span className="font-mono text-[9pt] text-ink">pnpm vault export /path/to/drive</span>
          </li>
          <li>
            <span className="text-ink">With only AWS:</span> install the AWS command line, sign in, then:
            <pre className="mt-1.5 overflow-hidden rounded-sm bg-surface-sunken px-3 py-2 font-mono text-[8pt] leading-snug whitespace-pre-wrap text-ink">
              {`aws s3 cp ${s3}/system/catalog/${userId}/latest.jsonl.gz .
aws s3 sync ${s3}/users/${userId}/originals/ ./originals`}
            </pre>
            The originals are named by content; the catalogue puts back their names and folders. The project’s{' '}
            <span className="font-mono text-[9pt] text-ink">docs/runbook-restore.md</span> (section 4) has the
            short script that does it.
          </li>
        </ol>
      </Block>

      {locked.length > 0 && (
        <Block title="Locked folders">
          <p>
            {locked.map((folder) => `“${folder.name}”`).join(', ')}: encrypted, under{' '}
            <span className="font-mono text-[9pt] text-ink">users/{userId}/locked/</span>. Nobody, not even
            the app, opens them without the folder’s passphrase or its own recovery key, printed when the
            folder was made or last given a new key. Keep those sheets with this kit. To open a copy:{' '}
            <span className="font-mono text-[9pt] text-ink">pnpm vault decrypt ./locked</span> (runbook,
            “Locked folders”).
          </p>
        </Block>
      )}

      <p className="mt-auto pt-6 text-[9pt] text-ink-subtle">
        Rebuilding the whole app from these backups is in the same runbook, section 1.
      </p>
    </Sheet>
  );
}

function LetterPage({
  letter,
  ownerName,
  origin,
}: {
  letter: EmergencyCode;
  ownerName: string;
  origin: string;
}) {
  const url = `${origin}/emergency`;
  const qr = useQr(url);
  const wait = WAIT_LABELS[letter.waitDays] ?? `${letter.waitDays} days`;
  return (
    <Sheet label={`Letter for ${letter.name}`}>
      <header className="border-b-2 border-ink pb-4">
        <p className="text-[9pt] font-medium tracking-wide text-ink-muted uppercase">
          Memory Vault · emergency access
        </p>
        <h1 className="mt-1 text-[20pt] leading-tight font-medium tracking-tight">For {letter.name}</h1>
      </header>

      <p className="mt-6 text-[11pt]">
        {ownerName} trusts you with emergency access to their private photo and video library. If something
        happens to them and you need it, this is how.
      </p>

      <ol className="mt-6 grid gap-5 text-[11pt]">
        <li className="flex items-start gap-6">
          <div className="min-w-0 flex-1">
            <p className="font-medium">1. Go to</p>
            <p className="mt-1 font-mono text-ink">{url}</p>
            {localOnly(origin) && (
              <p className="mt-1 text-[9pt] text-ink-muted">
                For now this works only on {ownerName}’s laptop, where the app runs.
              </p>
            )}
          </div>
          {qr && (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={qr} alt={`QR code for ${url}`} className="size-[28mm] shrink-0" />
          )}
        </li>
        <li>
          <p className="font-medium">2. Enter this code</p>
          <p className="mt-2 rounded-md border-2 border-ink px-4 py-3 text-center font-mono text-[17pt] font-medium tracking-wider">
            {letter.code}
          </p>
        </li>
        <li>
          <p className="font-medium">3. Wait {wait}</p>
          <p className="mt-1 text-ink-muted">
            {ownerName} is told when you ask, and can say no during that time. After it, enter the same code
            again and you’re in.
          </p>
        </li>
      </ol>

      <section className="mt-6 grid grid-cols-2 gap-6 text-[10pt]">
        <div>
          <h2 className="font-medium">You can</h2>
          <p className="mt-1 text-ink-muted">
            See, search and download everything, or export all of it to a drive, with its folders and names.
          </p>
        </div>
        <div>
          <h2 className="font-medium">You can’t</h2>
          <p className="mt-1 text-ink-muted">
            Change, delete or share anything. Everything you do is logged.
          </p>
        </div>
      </section>

      <p className="mt-auto pt-6 text-[9pt] text-ink-subtle">
        Keep this letter private: anyone with the code can ask for access. If it’s lost, ask {ownerName} for a
        new one; the old code then stops working.
      </p>
    </Sheet>
  );
}
