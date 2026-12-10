'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { KeyRound, LifeBuoy, LogOut, ShieldAlert } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useState } from 'react';
import { toast } from 'sonner';
import { useAccess } from '@/components/access/access';
import { Button } from '@/components/ui/button';
import { errorMessage } from '@/lib/api';
import { continuity, continuityQueries } from '@/lib/continuity';
import { formatDate } from '@/lib/format';
import { cn } from '@/lib/utils';

/** Backup & recovery's status, for the owner only (emergency access can't read it). */
export function useContinuityStatus() {
  const { canEdit } = useAccess();
  return useQuery({ ...continuityQueries.status(), enabled: canEdit, refetchInterval: 5 * 60_000 });
}

const bar = 'flex flex-wrap items-center gap-x-4 gap-y-2 border-b px-4 py-2.5 text-sm sm:px-8';

/** On every page while someone has asked for emergency access, or has it. */
export function EmergencyRequestBanner() {
  const pathname = usePathname();
  const status = useContinuityStatus();
  const active = status.data?.emergency.active ?? [];
  if (!active.length || pathname.startsWith('/settings/recovery')) return null;
  const waiting = active.filter((request) => request.state === 'waiting');
  const first = waiting[0] ?? active[0]!;
  return (
    <div role="status" className={cn(bar, waiting.length ? 'bg-skip-soft' : 'bg-surface-sunken')}>
      <ShieldAlert
        className={cn('size-4 shrink-0', waiting.length ? 'text-skip' : 'text-ink-muted')}
        aria-hidden="true"
      />
      <p className="min-w-0 flex-1 basis-56">
        {first.state === 'waiting' ? (
          <>
            <span className="font-medium">{first.contactName} asked for emergency access</span>
            <span className="text-ink-muted"> · it opens {formatDate(first.opensAt)} unless you deny it</span>
          </>
        ) : (
          <>
            <span className="font-medium">{first.contactName} has emergency access</span>
            <span className="text-ink-muted"> · view only, until you end it</span>
          </>
        )}
        {active.length > 1 && <span className="text-ink-muted"> · and {active.length - 1} more</span>}
      </p>
      <Button asChild size="sm" variant="outline">
        <Link href="/settings/recovery#emergency">Review</Link>
      </Button>
    </div>
  );
}

/** Above Photos once a year: the restore drill is due. "In a week" puts it off. */
export function DrillReminder() {
  const queryClient = useQueryClient();
  const status = useContinuityStatus();
  const [busy, setBusy] = useState(false);
  if (!status.data?.drill.remind) return null;
  const last = status.data.drill.last;

  const snooze = async () => {
    setBusy(true);
    try {
      await continuity.snoozeDrill(queryClient);
    } catch (error) {
      toast.error('Couldn’t put the reminder off', { description: errorMessage(error) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div role="status" className={cn(bar, 'bg-surface-sunken')}>
      <LifeBuoy className="size-4 shrink-0 text-ink-muted" aria-hidden="true" />
      <p className="min-w-0 flex-1 basis-56">
        <span className="font-medium">Time for the yearly restore drill</span>
        <span className="text-ink-muted">
          {' '}
          · about 10 minutes to check your backups really come back
          {last?.completedAt ? ` (last one ${formatDate(last.completedAt)})` : ''}
        </span>
      </p>
      <div className="flex items-center gap-1">
        <Button size="sm" variant="ghost" disabled={busy} onClick={() => void snooze()}>
          In a week
        </Button>
        <Button asChild size="sm" variant="outline">
          <Link href="/settings/recovery/drill">Start drill</Link>
        </Button>
      </div>
    </div>
  );
}

/** At the top of every page for someone using emergency access: whose vault this is, and that it's view only. */
export function EmergencyViewerBanner({ onSignOut }: { onSignOut: () => void }) {
  const { access } = useAccess();
  const [signingOut, setSigningOut] = useState(false);
  if (access.kind !== 'emergency') return null;
  return (
    <div
      role="note"
      className="flex items-center gap-3 border-b bg-primary px-4 py-2 text-sm text-on-primary sm:px-8"
    >
      <KeyRound className="size-4 shrink-0" aria-hidden="true" />
      <p className="min-w-0 flex-1">
        You’re viewing <span className="font-medium">{access.ownerName}’s</span> vault with emergency access
        <span className="opacity-75"> · view only</span>
      </p>
      <button
        type="button"
        disabled={signingOut}
        onClick={() => {
          setSigningOut(true);
          onSignOut();
        }}
        className="flex h-9 shrink-0 items-center gap-1.5 rounded-md px-2.5 font-medium outline-none hover:bg-on-primary/10 focus-visible:outline-2 focus-visible:outline-on-primary"
      >
        <LogOut className="size-4" aria-hidden="true" />
        {signingOut ? 'Signing out…' : 'Sign out'}
      </button>
    </div>
  );
}
