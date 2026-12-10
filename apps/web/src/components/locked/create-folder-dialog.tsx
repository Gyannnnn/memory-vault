'use client';

import { useQueryClient } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useId, useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { errorMessage } from '@/lib/api';
import { lockedApi, refreshLocked } from '@/lib/locked/api';
import { createKeys } from '@/lib/locked/kdf';
import { useLocked } from './locked-provider';
import { RecoveryKeyPanel } from './recovery-key';

/** Long enough that guessing it, even with the server's copy of the folder, takes far too long. */
export const MIN_PASSPHRASE = 12;

export function passphraseProblem(passphrase: string, again: string): string | null {
  if ([...passphrase].length < MIN_PASSPHRASE)
    return `Use at least ${MIN_PASSPHRASE} characters. A few unrelated words are easy to remember.`;
  if (passphrase !== again) return 'The two passphrases aren’t the same';
  return null;
}

export function CreateFolderDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  // While the recovery key is on screen, only its own button closes the dialog: not Escape or a stray click.
  const [showingKey, setShowingKey] = useState(false);
  const hold = (event: Event) => {
    if (showingKey) event.preventDefault();
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && showingKey) return;
        onOpenChange(next);
      }}
    >
      <DialogContent
        className="sm:max-w-md"
        showCloseButton={!showingKey}
        onEscapeKeyDown={hold}
        onInteractOutside={hold}
      >
        {open && (
          <CreateFolder
            onKeyShown={() => setShowingKey(true)}
            onClose={() => {
              setShowingKey(false);
              onOpenChange(false);
            }}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function CreateFolder({ onClose, onKeyShown }: { onClose: () => void; onKeyShown: () => void }) {
  const queryClient = useQueryClient();
  const router = useRouter();
  const { remember } = useLocked();
  const [name, setName] = useState('');
  const [passphrase, setPassphrase] = useState('');
  const [again, setAgain] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<{ id: string; name: string; recoveryKey: string } | null>(null);
  const ids = { name: useId(), passphrase: useId(), again: useId(), error: useId(), note: useId() };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = name.trim();
    const problem = trimmed ? passphraseProblem(passphrase, again) : 'Give the folder a name';
    if (problem) {
      setError(problem);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const id = crypto.randomUUID();
      const { bundle, recoveryKey, keys } = await createKeys(id, passphrase);
      await lockedApi.createFolder({ id, name: trimmed, bundle, proof: keys.proof });
      remember(keys);
      await refreshLocked(queryClient);
      setCreated({ id, name: trimmed, recoveryKey });
      onKeyShown();
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  };

  if (created)
    return (
      <div className="grid gap-5">
        <DialogHeader>
          <DialogTitle>Save the recovery key</DialogTitle>
          <DialogDescription className="sr-only">The recovery key for {created.name}</DialogDescription>
        </DialogHeader>
        <RecoveryKeyPanel
          folderName={created.name}
          recoveryKey={created.recoveryKey}
          doneLabel="Open the folder"
          onDone={() => {
            onClose();
            router.push(`/locked/${created.id}`);
          }}
        />
      </div>
    );

  return (
    <form onSubmit={(event) => void submit(event)} className="grid gap-5" noValidate>
      <DialogHeader>
        <DialogTitle>New locked folder</DialogTitle>
        <DialogDescription id={ids.note}>
          Files in it are encrypted in this browser before they’re uploaded. Only the passphrase or the
          recovery key opens them: if both are lost, so are the files. The folder’s name isn’t encrypted.
        </DialogDescription>
      </DialogHeader>
      <div className="grid gap-2">
        <Label htmlFor={ids.name}>Name</Label>
        <Input
          id={ids.name}
          value={name}
          onChange={(event) => setName(event.target.value)}
          maxLength={120}
          autoFocus
          autoComplete="off"
          className="h-10"
        />
      </div>
      <div className="grid gap-2">
        <Label htmlFor={ids.passphrase}>Passphrase</Label>
        <Input
          id={ids.passphrase}
          type="password"
          value={passphrase}
          onChange={(event) => setPassphrase(event.target.value)}
          autoComplete="new-password"
          aria-describedby={error ? ids.error : undefined}
          className="h-10"
        />
        <p className="text-xs text-ink-muted">
          At least {MIN_PASSPHRASE} characters. A few unrelated words work well.
        </p>
      </div>
      <div className="grid gap-2">
        <Label htmlFor={ids.again}>Passphrase again</Label>
        <Input
          id={ids.again}
          type="password"
          value={again}
          onChange={(event) => setAgain(event.target.value)}
          autoComplete="new-password"
          className="h-10"
        />
      </div>
      {error && (
        <p id={ids.error} role="alert" className="text-sm text-skip">
          {error}
        </p>
      )}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
          Cancel
        </Button>
        <Button type="submit" disabled={busy}>
          {busy && <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden="true" />}
          {busy ? 'Making the key…' : 'Create'}
        </Button>
      </DialogFooter>
    </form>
  );
}
