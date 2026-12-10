'use client';

import type { LockedFolderSummary } from '@memory-vault/shared';
import { LockedKeyError } from '@memory-vault/shared/locked';
import { Loader2, LockKeyhole } from 'lucide-react';
import { useId, useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { errorMessage } from '@/lib/api';
import { unlockKeys } from '@/lib/locked/kdf';
import { useLocked } from './locked-provider';

/** Opens a locked folder with its passphrase or its recovery key. The key stays in this tab's memory. */
export function UnlockForm({ folder }: { folder: LockedFolderSummary }) {
  const { remember } = useLocked();
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ids = { secret: useId(), error: useId(), hint: useId() };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!folder.bundle || !secret.trim()) return;
    setBusy(true);
    setError(null);
    try {
      remember(await unlockKeys(folder.id, folder.bundle, secret));
    } catch (failure) {
      setError(
        failure instanceof LockedKeyError
          ? 'That passphrase or recovery key doesn’t open this folder.'
          : errorMessage(failure),
      );
      setBusy(false);
    }
  };

  return (
    <form
      onSubmit={(event) => void submit(event)}
      className="mx-auto mt-10 grid max-w-sm gap-5 rounded-lg border bg-surface p-6 sm:mt-16"
      noValidate
    >
      <div className="grid justify-items-center gap-3 text-center">
        <span className="grid size-12 place-items-center rounded-full bg-surface-sunken text-ink-muted">
          <LockKeyhole className="size-6" aria-hidden="true" />
        </span>
        <h2 className="text-base font-medium">“{folder.name}” is locked</h2>
      </div>
      <div className="grid gap-2">
        <Label htmlFor={ids.secret}>Passphrase or recovery key</Label>
        <Input
          id={ids.secret}
          type="password"
          value={secret}
          onChange={(event) => setSecret(event.target.value)}
          autoComplete="current-password"
          autoFocus
          spellCheck={false}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? `${ids.error} ${ids.hint}` : ids.hint}
          className="h-11"
        />
        <p id={ids.hint} className="text-xs text-ink-muted">
          It stays in this tab, and the folder locks again after 10 idle minutes.
        </p>
      </div>
      <p id={ids.error} role="alert" aria-live="assertive" className="-my-2 min-h-5 text-sm text-skip">
        {error}
      </p>
      <Button type="submit" disabled={busy || !secret.trim() || !folder.bundle} className="h-11">
        {busy && <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden="true" />}
        {busy ? 'Unlocking…' : 'Unlock'}
      </Button>
    </form>
  );
}
