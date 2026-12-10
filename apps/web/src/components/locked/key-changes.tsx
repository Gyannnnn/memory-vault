'use client';

import type { LockedFolderSummary, LockedKeyBundle, StepUpRequest } from '@memory-vault/shared';
import { newRecoveryKey, toHex, type FolderKeys } from '@memory-vault/shared/locked';
import { useQueryClient } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { useId, useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import { StepUpDialog } from '@/components/step-up-dialog';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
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
import { rewrapPassphrase, unlockKeys } from '@/lib/locked/kdf';
import { MIN_PASSPHRASE, passphraseProblem } from './create-folder-dialog';
import { RecoveryKeyPanel } from './recovery-key';

export type KeyChange = 'passphrase' | 'recovery-key';

type Stage =
  | { step: 'passphrase' }
  | { step: 'confirm-recovery' }
  | { step: 'step-up'; change: KeyChange; bundle: LockedKeyBundle; recoveryKey?: string }
  | { step: 'show-key'; recoveryKey: string };

/** The new bundle opens the folder to the same key: checked before the server gets it. */
async function checkOpens(keys: FolderKeys, bundle: LockedKeyBundle, secret: string) {
  const reopened = await unlockKeys(keys.folderId, bundle, secret);
  if (toHex(reopened.raw) !== toHex(keys.raw))
    throw new Error('The new key didn’t check out; nothing was changed');
}

/**
 * A new passphrase, or a new recovery key, for an unlocked folder: the folder key itself stays
 * the same (no file is encrypted again), only how it is wrapped changes. Both ask for the password
 * and second factor first. Mounted for one change, unmounted by `onClose`.
 */
export function KeyChanges({
  folder,
  keys,
  change,
  onClose,
}: {
  folder: LockedFolderSummary;
  keys: FolderKeys;
  change: KeyChange;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const [stage, setStage] = useState<Stage>(
    change === 'passphrase' ? { step: 'passphrase' } : { step: 'confirm-recovery' },
  );
  const [busy, setBusy] = useState(false);

  const save = async (stepUp: StepUpRequest) => {
    if (stage.step !== 'step-up') return;
    await lockedApi.changeBundle(folder.id, {
      bundle: stage.bundle,
      proof: keys.proof,
      change: stage.change,
      stepUp,
    });
    await refreshLocked(queryClient);
    if (stage.recoveryKey) setStage({ step: 'show-key', recoveryKey: stage.recoveryKey });
    else {
      toast.success('Passphrase changed', { description: 'The recovery key still opens the folder.' });
      onClose();
    }
  };

  const makeRecoveryKey = async () => {
    if (!folder.bundle) return;
    setBusy(true);
    try {
      const made = await newRecoveryKey(keys, folder.bundle);
      await checkOpens(keys, made.bundle, made.recoveryKey);
      setStage({
        step: 'step-up',
        change: 'recovery-key',
        bundle: made.bundle,
        recoveryKey: made.recoveryKey,
      });
    } catch (error) {
      toast.error('No new recovery key was made', { description: errorMessage(error) });
      onClose();
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Dialog open={stage.step === 'passphrase'} onOpenChange={(open) => !open && onClose()}>
        <DialogContent className="sm:max-w-md">
          {stage.step === 'passphrase' && (
            <PassphraseForm
              folder={folder}
              keys={keys}
              onCancel={onClose}
              onReady={(bundle) => setStage({ step: 'step-up', change: 'passphrase', bundle })}
            />
          )}
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={stage.step === 'confirm-recovery'}
        onOpenChange={(open) => !open && !busy && onClose()}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Make a new recovery key for “{folder.name}”?</AlertDialogTitle>
            <AlertDialogDescription>
              The old recovery key stops working, so a printed copy of it (or a recovery kit) can’t open this
              folder any more. The passphrase doesn’t change.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={busy}
              onClick={(event) => {
                event.preventDefault();
                void makeRecoveryKey();
              }}
            >
              {busy && <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden="true" />}
              Make a new key
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <StepUpDialog
        open={stage.step === 'step-up'}
        onOpenChange={(open) => !open && onClose()}
        title={
          stage.step === 'step-up' && stage.change === 'recovery-key'
            ? 'Confirm the new recovery key'
            : 'Confirm the new passphrase'
        }
        description="Enter your password and a code from your authenticator to change how this folder is opened."
        actionLabel="Change"
        onConfirm={save}
      />

      <Dialog open={stage.step === 'show-key'}>
        <DialogContent
          className="sm:max-w-md"
          showCloseButton={false}
          onEscapeKeyDown={(event) => event.preventDefault()}
          onInteractOutside={(event) => event.preventDefault()}
        >
          <DialogHeader>
            <DialogTitle>Save the new recovery key</DialogTitle>
            <DialogDescription className="sr-only">The new recovery key for {folder.name}</DialogDescription>
          </DialogHeader>
          {stage.step === 'show-key' && (
            <RecoveryKeyPanel folderName={folder.name} recoveryKey={stage.recoveryKey} onDone={onClose} />
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

function PassphraseForm({
  folder,
  keys,
  onCancel,
  onReady,
}: {
  folder: LockedFolderSummary;
  keys: FolderKeys;
  onCancel: () => void;
  onReady: (bundle: LockedKeyBundle) => void;
}) {
  const [passphrase, setPassphrase] = useState('');
  const [again, setAgain] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const ids = { passphrase: useId(), again: useId(), error: useId() };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const problem = passphraseProblem(passphrase, again);
    if (problem) {
      setError(problem);
      return;
    }
    if (!folder.bundle) return;
    setBusy(true);
    setError(null);
    try {
      const bundle = await rewrapPassphrase(keys, folder.bundle, passphrase);
      await checkOpens(keys, bundle, passphrase);
      onReady(bundle);
    } catch (failure) {
      setError(errorMessage(failure));
      setBusy(false);
    }
  };

  return (
    <form onSubmit={(event) => void submit(event)} className="grid gap-5" noValidate>
      <DialogHeader>
        <DialogTitle>Change the passphrase</DialogTitle>
        <DialogDescription>
          For “{folder.name}”. Its files stay as they are; the recovery key keeps working.
        </DialogDescription>
      </DialogHeader>
      <div className="grid gap-2">
        <Label htmlFor={ids.passphrase}>New passphrase</Label>
        <Input
          id={ids.passphrase}
          type="password"
          value={passphrase}
          onChange={(event) => setPassphrase(event.target.value)}
          autoComplete="new-password"
          autoFocus
          aria-describedby={error ? ids.error : undefined}
          className="h-10"
        />
        <p className="text-xs text-ink-muted">At least {MIN_PASSPHRASE} characters.</p>
      </div>
      <div className="grid gap-2">
        <Label htmlFor={ids.again}>New passphrase again</Label>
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
        <Button type="button" variant="outline" onClick={onCancel} disabled={busy}>
          Cancel
        </Button>
        <Button type="submit" disabled={busy}>
          {busy && <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden="true" />}
          {busy ? 'Making the key…' : 'Continue'}
        </Button>
      </DialogFooter>
    </form>
  );
}
