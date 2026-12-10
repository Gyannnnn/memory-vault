'use client';

import type { ContinuityStatus, MakeKitRequest, StepUpRequest } from '@memory-vault/shared';
import { useQueryClient } from '@tanstack/react-query';
import { FileText, Loader2, Printer } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useId, useState } from 'react';
import { toast } from 'sonner';
import { StepUpDialog } from '@/components/step-up-dialog';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { errorMessage } from '@/lib/api';
import { continuity, kitSecrets } from '@/lib/continuity';
import { formatDate } from '@/lib/format';
import { Row, Rows, Section } from '../security/section';
import { Pill } from './pill';

export function KitSection({ status, description }: { status: ContinuityStatus; description: string }) {
  const { madeAt, outdated } = status.kit;
  const [choosing, setChoosing] = useState(false);
  return (
    <Section
      title="Emergency kit"
      description={description}
      action={
        <Button
          variant={!madeAt || outdated.length ? 'default' : 'outline'}
          onClick={() => setChoosing(true)}
        >
          <Printer aria-hidden="true" />
          {madeAt ? 'Make a new kit…' : 'Make kit…'}
        </Button>
      }
    >
      <Rows>
        <Row
          icon={<FileText className="size-4" aria-hidden="true" />}
          title={madeAt ? `Made ${formatDate(madeAt)}` : 'Not made yet'}
          badge={
            !madeAt ? undefined : outdated.length ? (
              <Pill tone="warn">Out of date</Pill>
            ) : (
              <Pill tone="ok">Up to date</Pill>
            )
          }
          meta={
            outdated.length
              ? outdated.join(' · ')
              : `${status.recoveryCodesLeft} unused recovery code${status.recoveryCodesLeft === 1 ? '' : 's'}`
          }
        />
      </Rows>
      <MakeKitDialog
        key={choosing ? 'open' : 'closed'}
        open={choosing}
        onOpenChange={setChoosing}
        status={status}
      />
    </Section>
  );
}

function Option({
  checked,
  onChange,
  title,
  detail,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  title: string;
  detail: string;
}) {
  const id = useId();
  return (
    <label
      htmlFor={id}
      className="flex cursor-pointer items-start gap-3 rounded-lg border px-3.5 py-3 hover:bg-surface-sunken/50"
    >
      <input
        id={id}
        type="checkbox"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
        className="mt-0.5 size-4 shrink-0 accent-primary"
      />
      <span className="min-w-0">
        <span className="block text-sm font-medium">{title}</span>
        <span className="mt-0.5 block text-sm text-ink-muted">{detail}</span>
      </span>
    </label>
  );
}

/**
 * What goes in the kit. New recovery codes or contact codes need the password and a code;
 * they are shown on the kit page only, held in memory, and gone when it's closed.
 */
function MakeKitDialog({
  open,
  onOpenChange,
  status,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  status: ContinuityStatus;
}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const contacts = status.emergency.contacts;
  const [codes, setCodes] = useState(true);
  const [letters, setLetters] = useState<string[]>(contacts.map((contact) => contact.id));
  const [stepUp, setStepUp] = useState(false);
  const [busy, setBusy] = useState(false);
  const secrets = codes || letters.length > 0;

  const make = async (proof?: StepUpRequest) => {
    const request: MakeKitRequest = { recoveryCodes: codes, contactIds: letters, stepUp: proof };
    const kit = await continuity.makeKit(queryClient, request);
    kitSecrets.set(kit);
    setStepUp(false);
    onOpenChange(false);
    router.push('/settings/recovery/kit');
  };

  const next = async () => {
    if (secrets) {
      setStepUp(true);
      return;
    }
    setBusy(true);
    try {
      await make();
    } catch (error) {
      toast.error('Couldn’t make the kit', { description: errorMessage(error) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Dialog open={open && !stepUp} onOpenChange={onOpenChange}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Make your emergency kit</DialogTitle>
            <DialogDescription>
              It’s made on the next page, for you to print or save as a PDF. Nothing secret is stored or sent
              anywhere.
            </DialogDescription>
          </DialogHeader>
          <div className="mt-4 grid gap-2">
            <Option
              checked={codes}
              onChange={setCodes}
              title="New recovery codes"
              detail={`Your ${status.recoveryCodesLeft} unused code${
                status.recoveryCodesLeft === 1 ? '' : 's'
              } stop working; the kit has the new ones.`}
            />
            {contacts.map((contact) => (
              <Option
                key={contact.id}
                checked={letters.includes(contact.id)}
                onChange={(checked) =>
                  setLetters((current) =>
                    checked ? [...current, contact.id] : current.filter((id) => id !== contact.id),
                  )
                }
                title={`A letter for ${contact.name}`}
                detail="With a new emergency code for them; their old code stops working."
              />
            ))}
            {contacts.length === 0 && (
              <p className="px-1 pt-1 text-sm text-ink-muted">
                Add emergency contacts below to include a letter for each of them.
              </p>
            )}
          </div>
          <DialogFooter className="mt-4">
            <Button variant="ghost" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button onClick={() => void next()} disabled={busy}>
              {busy && <Loader2 className="animate-spin" aria-hidden="true" />}
              Continue
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <StepUpDialog
        open={stepUp}
        onOpenChange={(next) => {
          setStepUp(next);
          if (!next) onOpenChange(false);
        }}
        title="Confirm it’s you"
        description={
          codes
            ? 'New recovery codes and emergency codes are made for the kit, and the old ones stop working.'
            : 'New emergency codes are made for the letters, and the old ones stop working.'
        }
        actionLabel="Make kit"
        onConfirm={make}
      />
    </>
  );
}
