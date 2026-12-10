'use client';

import type { EmergencyWaiting } from '@memory-vault/shared';
import { ArrowLeft, Clock, Loader2, ShieldX } from 'lucide-react';
import { useId, useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ApiError, authStep, errorMessage } from '@/lib/api';
import { formatDate } from '@/lib/format';

const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'long', timeStyle: 'short' });

type Result = { kind: 'waiting' | 'declined'; info: EmergencyWaiting };

/**
 * Someone the owner trusted enters the code from their letter. The first time it asks for
 * access (the owner is told); once the waiting period is over, the same code signs them in.
 */
export function EmergencyForm({ ended }: { ended: boolean }) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const errorId = useId();

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const answer = await authStep<EmergencyWaiting | { status: 'open' }>('emergency', { code });
      if (answer.status === 'open') {
        // A full page load into the vault, with the new session.
        // eslint-disable-next-line @next/next/no-location-assign-relative-destination
        window.location.assign('/');
        return;
      }
      setResult({ kind: 'waiting', info: answer });
    } catch (caught) {
      if (caught instanceof ApiError && caught.code === 'emergency_declined' && caught.details)
        setResult({ kind: 'declined', info: caught.details as EmergencyWaiting });
      else setError(errorMessage(caught));
    }
    // Not on the way into the vault: the form is usable again (after Back).
    setBusy(false);
  };

  if (result) {
    const { info } = result;
    const waiting = result.kind === 'waiting';
    const Icon = waiting ? Clock : ShieldX;
    return (
      <div>
        <span className="grid size-10 place-items-center rounded-full bg-surface-sunken text-ink-muted">
          <Icon className="size-5" aria-hidden="true" />
        </span>
        <h1 className="mt-5 text-2xl font-medium tracking-display" aria-live="polite">
          {waiting ? `Access to ${info.ownerName}’s vault opens soon` : `${info.ownerName} said no for now`}
        </h1>
        {waiting ? (
          <div className="mt-3 space-y-3 text-sm text-ink-muted">
            <p>
              You asked on {formatDate(info.requestedAt)}, {info.contactName}. {info.ownerName} has been told,
              and can say no until then.
            </p>
            <p className="rounded-lg border bg-surface px-4 py-3 text-ink">
              Opens <span className="font-medium">{dateTime.format(new Date(info.opensAt))}</span>
            </p>
            <p>Come back then and enter the same code: it signs you in, view only.</p>
          </div>
        ) : (
          <div className="mt-3 space-y-3 text-sm text-ink-muted">
            <p>
              Your request from {formatDate(info.requestedAt)} was declined. You can ask again with the same
              code from {dateTime.format(new Date(info.opensAt))}.
            </p>
          </div>
        )}
        <Button
          variant="ghost"
          className="mt-8 -ml-3"
          onClick={() => {
            setResult(null);
            setCode('');
          }}
        >
          <ArrowLeft aria-hidden="true" />
          Back
        </Button>
      </div>
    );
  }

  return (
    <div>
      <h1 className="text-2xl font-medium tracking-display">Emergency access</h1>
      <p className="mt-1.5 text-sm text-ink-muted">
        {ended
          ? 'Your emergency access has ended. If you still need it, enter your code to ask again.'
          : 'If someone gave you an emergency code for their Memory Vault, enter it here. They’re told straight away, and access opens after their waiting period unless they say no.'}
      </p>
      <form onSubmit={(event) => void submit(event)} className="mt-8 space-y-5" noValidate>
        <div className="space-y-2">
          <Label htmlFor="emergency-code">Emergency code</Label>
          <Input
            id="emergency-code"
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            required
            autoFocus
            placeholder="MVEA-XXXXX-XXXXX-XXXXX-XXXXX-XXXXX"
            value={code}
            onChange={(event) => setCode(event.target.value.toUpperCase())}
            aria-describedby={error ? errorId : undefined}
            aria-invalid={Boolean(error)}
            className="h-12 font-mono text-[15px] tracking-wide"
          />
        </div>
        <p id={errorId} role="alert" aria-live="assertive" className="min-h-5 text-sm text-skip">
          {error}
        </p>
        <Button type="submit" size="lg" className="h-11 w-full" disabled={busy || code.trim().length < 20}>
          {busy && <Loader2 className="animate-spin" aria-hidden="true" />}
          Continue
        </Button>
      </form>
    </div>
  );
}
