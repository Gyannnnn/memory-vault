'use client';

import {
  EMERGENCY_DEFAULT_WAIT_DAYS,
  EMERGENCY_WAIT_DAYS,
  MAX_EMERGENCY_CONTACTS,
  type ContinuityStatus,
  type EmergencyCode,
  type EmergencyContactSummary,
  type EmergencyRequestSummary,
  type StepUpRequest,
} from '@memory-vault/shared';
import { useQueryClient } from '@tanstack/react-query';
import {
  Copy,
  KeyRound,
  Loader2,
  MoreHorizontal,
  Pencil,
  Plus,
  Printer,
  ShieldAlert,
  Trash2,
  UserRound,
} from 'lucide-react';
import { useRouter } from 'next/navigation';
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
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { errorMessage } from '@/lib/api';
import { continuity, kitSecrets } from '@/lib/continuity';
import { formatDate, formatRelative } from '@/lib/format';
import { cn } from '@/lib/utils';
import { Row, Rows, Section } from '../security/section';

const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const when = (iso: string) => dateTime.format(new Date(iso));

const WAIT_LABELS: Record<number, string> = {
  1: '1 day',
  3: '3 days',
  7: '1 week',
  14: '2 weeks',
  30: '30 days',
};
const waitLabel = (days: number) => WAIT_LABELS[days] ?? `${days} days`;

type Busy = (action: () => Promise<void>, failure: string) => Promise<void>;

export function EmergencySection({ status, description }: { status: ContinuityStatus; description: string }) {
  const queryClient = useQueryClient();
  const { contacts, active } = status.emergency;
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<EmergencyContactSummary | null>(null);
  const [recoding, setRecoding] = useState<EmergencyContactSummary | null>(null);
  const [removing, setRemoving] = useState<EmergencyContactSummary | null>(null);
  const [shown, setShown] = useState<EmergencyCode | null>(null);
  const [answering, setAnswering] = useState<{
    request: EmergencyRequestSummary;
    action: 'deny' | 'allow' | 'end';
  } | null>(null);
  const [pending, setPending] = useState(false);

  const busy: Busy = async (action, failure) => {
    setPending(true);
    try {
      await action();
    } catch (error) {
      toast.error(failure, { description: errorMessage(error) });
    } finally {
      setPending(false);
    }
  };

  const full = contacts.length >= MAX_EMERGENCY_CONTACTS;

  return (
    <div id="emergency" className="scroll-mt-4">
      <Section
        title="Emergency access"
        description={description}
        action={
          <Button variant="outline" onClick={() => setAdding(true)} disabled={full}>
            <Plus aria-hidden="true" />
            Add a contact
          </Button>
        }
      >
        {active.length > 0 && (
          <div className="mb-4 grid gap-3">
            {active.map((request) => (
              <RequestCard
                key={request.id}
                request={request}
                sessions={contacts.find((contact) => contact.id === request.contactId)?.sessions ?? 0}
                onAnswer={(action) => setAnswering({ request, action })}
              />
            ))}
          </div>
        )}

        {contacts.length === 0 ? (
          <div className="rounded-lg border border-dashed px-4 py-8 text-center text-sm text-ink-muted">
            Off. No one can get in but you.
          </div>
        ) : (
          <Rows>
            {contacts.map((contact) => (
              <Row
                key={contact.id}
                icon={<UserRound className="size-4" aria-hidden="true" />}
                title={contact.name}
                meta={[
                  `Waits ${waitLabel(contact.waitDays)}`,
                  `code made ${formatDate(contact.codeMadeAt)}`,
                  contact.request?.state === 'denied'
                    ? `declined ${formatDate(contact.request.deniedAt!)}`
                    : null,
                  contact.request?.state === 'ended'
                    ? `access ended ${formatDate(contact.request.endedAt!)}`
                    : null,
                ]
                  .filter(Boolean)
                  .join(' · ')}
                actions={
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button variant="ghost" size="icon-sm" aria-label={`Options for ${contact.name}`}>
                        <MoreHorizontal />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="w-52">
                      <DropdownMenuItem onSelect={() => setRecoding(contact)}>
                        <KeyRound aria-hidden="true" />
                        New code…
                      </DropdownMenuItem>
                      <DropdownMenuItem onSelect={() => setEditing(contact)}>
                        <Pencil aria-hidden="true" />
                        Name and waiting period…
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem variant="destructive" onSelect={() => setRemoving(contact)}>
                        <Trash2 aria-hidden="true" />
                        Remove…
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                }
              />
            ))}
          </Rows>
        )}
        {contacts.length > 0 && (
          <p className="mt-3 text-xs text-ink-subtle">
            They sign in at /emergency with their code. You’re told here when they ask; until their waiting
            period is over you can say no. Access is view and download only.
            {full && ` You can have up to ${MAX_EMERGENCY_CONTACTS} contacts.`}
          </p>
        )}
      </Section>

      <ContactDialog
        key={adding ? 'add' : 'add-closed'}
        open={adding}
        onOpenChange={setAdding}
        onAdded={setShown}
      />
      <ContactDialog
        key={editing?.id ?? 'edit-closed'}
        open={editing !== null}
        onOpenChange={(open) => !open && setEditing(null)}
        contact={editing ?? undefined}
      />

      <StepUpDialog
        open={recoding !== null}
        onOpenChange={(open) => !open && setRecoding(null)}
        title={`New code for ${recoding?.name ?? ''}`}
        description="Their old code stops working at once, and if they’re signed in they’re signed out."
        actionLabel="Make new code"
        onConfirm={async (proof) => {
          const code = await continuity.newCode(queryClient, recoding!.id, proof);
          setRecoding(null);
          setShown(code);
        }}
      />

      <CodeDialog code={shown} onClose={() => setShown(null)} />

      <AlertDialog open={removing !== null} onOpenChange={(open) => !open && setRemoving(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove {removing?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              Their code stops working, and if they’re signed in they’re signed out at once.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep them</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              disabled={pending}
              onClick={(event) => {
                event.preventDefault();
                const contact = removing!;
                void busy(async () => {
                  await continuity.removeContact(queryClient, contact.id);
                  toast.success(`Removed ${contact.name}`);
                  setRemoving(null);
                }, 'Couldn’t remove them');
              }}
            >
              {pending && <Loader2 className="animate-spin" aria-hidden="true" />}
              Remove
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AnswerDialogs answering={answering} onDone={() => setAnswering(null)} busy={busy} pending={pending} />
    </div>
  );
}

function RequestCard({
  request,
  sessions,
  onAnswer,
}: {
  request: EmergencyRequestSummary;
  sessions: number;
  onAnswer: (action: 'deny' | 'allow' | 'end') => void;
}) {
  const waiting = request.state === 'waiting';
  return (
    <div
      className={cn(
        'rounded-lg border px-4 py-3.5',
        waiting ? 'border-skip/30 bg-skip-soft' : 'border-border bg-surface-sunken',
      )}
    >
      <div className="flex items-start gap-3">
        <ShieldAlert
          className={cn('mt-0.5 size-4 shrink-0', waiting ? 'text-skip' : 'text-ink-muted')}
          aria-hidden="true"
        />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium">
            {waiting
              ? `${request.contactName} asked for emergency access`
              : `${request.contactName} has emergency access`}
          </p>
          <p className="mt-0.5 text-sm text-ink-muted">
            {waiting
              ? [
                  `Asked ${formatRelative(request.requestedAt)}`,
                  request.device ? `from ${request.device}` : null,
                  `opens ${when(request.opensAt)} unless you deny it`,
                ]
                  .filter(Boolean)
                  .join(' · ')
              : [
                  `Since ${when(request.allowedAt ?? request.opensAt)}`,
                  sessions
                    ? `signed in on ${sessions} device${sessions === 1 ? '' : 's'}`
                    : 'not signed in now',
                  'view only',
                ].join(' · ')}
          </p>
        </div>
      </div>
      <div className="mt-3 flex flex-wrap justify-end gap-2">
        {waiting ? (
          <>
            <Button size="sm" variant="outline" onClick={() => onAnswer('allow')}>
              Allow now…
            </Button>
            <Button size="sm" onClick={() => onAnswer('deny')}>
              Deny
            </Button>
          </>
        ) : (
          <Button size="sm" onClick={() => onAnswer('end')}>
            End access
          </Button>
        )}
      </div>
    </div>
  );
}

function AnswerDialogs({
  answering,
  onDone,
  busy,
  pending,
}: {
  answering: { request: EmergencyRequestSummary; action: 'deny' | 'allow' | 'end' } | null;
  onDone: () => void;
  busy: Busy;
  pending: boolean;
}) {
  const queryClient = useQueryClient();
  const request = answering?.request;
  const confirm = answering && answering.action !== 'allow' ? answering : null;
  const copy = {
    deny: {
      title: `Deny ${request?.contactName ?? ''}’s request?`,
      body: 'Access won’t open. They can ask again with the same code after their waiting period.',
      action: 'Deny',
      done: 'Request denied',
    },
    end: {
      title: `End ${request?.contactName ?? ''}’s access?`,
      body: 'They’re signed out at once. They can ask again with the same code, and wait again.',
      action: 'End access',
      done: 'Access ended',
    },
  };
  const text = confirm ? copy[confirm.action as 'deny' | 'end'] : null;

  return (
    <>
      <AlertDialog open={confirm !== null} onOpenChange={(open) => !open && onDone()}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{text?.title}</AlertDialogTitle>
            <AlertDialogDescription>{text?.body}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={pending}
              onClick={(event) => {
                event.preventDefault();
                if (!confirm || !text) return;
                void busy(async () => {
                  await continuity.answer(queryClient, confirm.request.id, confirm.action);
                  toast.success(text.done);
                  onDone();
                }, 'That didn’t work');
              }}
            >
              {pending && <Loader2 className="animate-spin" aria-hidden="true" />}
              {text?.action}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <StepUpDialog
        open={answering?.action === 'allow'}
        onOpenChange={(open) => !open && onDone()}
        title={`Let ${request?.contactName ?? ''} in now?`}
        description="Their access opens now instead of after the waiting period: they can see and download everything, but not change anything. You can end it at any time."
        actionLabel="Allow now"
        onConfirm={async (proof) => {
          await continuity.answer(queryClient, request!.id, 'allow', proof);
          toast.success(`${request!.contactName} can sign in now`);
          onDone();
        }}
      />
    </>
  );
}

/** Add a contact (then their code, once), or change one's name and waiting period. */
function ContactDialog({
  open,
  onOpenChange,
  contact,
  onAdded,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  contact?: EmergencyContactSummary;
  onAdded?: (code: EmergencyCode) => void;
}) {
  const queryClient = useQueryClient();
  const [name, setName] = useState(contact?.name ?? '');
  const [waitDays, setWaitDays] = useState<number>(contact?.waitDays ?? EMERGENCY_DEFAULT_WAIT_DAYS);
  const [stepUp, setStepUp] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ids = { name: useId(), wait: useId(), error: useId() };
  const adding = !contact;
  // A shorter wait (or a new contact) gives someone access sooner: that needs the password and a code.
  const needsStepUp = adding || waitDays < contact.waitDays;

  const save = async (proof?: StepUpRequest) => {
    if (adding) {
      const code = await continuity.addContact(queryClient, { name: name.trim(), waitDays, stepUp: proof! });
      setStepUp(false);
      onOpenChange(false);
      onAdded?.(code);
      return;
    }
    await continuity.updateContact(queryClient, contact.id, {
      ...(name.trim() !== contact.name ? { name: name.trim() } : {}),
      ...(waitDays !== contact.waitDays ? { waitDays } : {}),
      ...(proof ? { stepUp: proof } : {}),
    });
    toast.success('Saved');
    setStepUp(false);
    onOpenChange(false);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    if (!name.trim()) {
      setError('Give them a name you’ll recognise.');
      return;
    }
    if (!adding && name.trim() === contact.name && waitDays === contact.waitDays) {
      onOpenChange(false);
      return;
    }
    if (needsStepUp) {
      setStepUp(true);
      return;
    }
    setBusy(true);
    try {
      await save();
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Dialog open={open && !stepUp} onOpenChange={onOpenChange}>
        <DialogContent className="sm:max-w-md">
          <form onSubmit={(event) => void submit(event)} noValidate>
            <DialogHeader>
              <DialogTitle>{adding ? 'Add an emergency contact' : `Change ${contact.name}`}</DialogTitle>
              <DialogDescription>
                {adding
                  ? 'Someone you trust. They get a code; when they use it you’re told, and access opens after the waiting period unless you say no.'
                  : 'A shorter waiting period needs your password and a code.'}
              </DialogDescription>
            </DialogHeader>
            <div className="mt-6 grid gap-5">
              <div className="grid gap-2">
                <Label htmlFor={ids.name}>Name</Label>
                <Input
                  id={ids.name}
                  value={name}
                  maxLength={60}
                  autoFocus
                  autoComplete="off"
                  placeholder="e.g. Asha (sister)"
                  onChange={(event) => setName(event.target.value)}
                  aria-describedby={error ? ids.error : undefined}
                  aria-invalid={Boolean(error)}
                  className="h-11"
                />
              </div>
              <fieldset className="grid gap-2">
                <legend id={ids.wait} className="mb-2 text-sm font-medium">
                  Waiting period
                </legend>
                <div
                  role="radiogroup"
                  aria-labelledby={ids.wait}
                  className="grid grid-cols-5 gap-1 rounded-lg bg-surface-sunken p-1"
                >
                  {EMERGENCY_WAIT_DAYS.map((days) => (
                    <button
                      key={days}
                      type="button"
                      role="radio"
                      aria-checked={waitDays === days}
                      onClick={() => setWaitDays(days)}
                      className={cn(
                        'h-9 rounded-md text-sm font-medium whitespace-nowrap transition-colors duration-(--duration-fast)',
                        'focus-visible:outline-2 focus-visible:outline-focus',
                        waitDays === days ? 'bg-surface text-ink shadow-sm' : 'text-ink-muted hover:text-ink',
                      )}
                    >
                      {waitLabel(days)}
                    </button>
                  ))}
                </div>
                <p className="text-xs text-ink-subtle">How long you have to say no after they ask.</p>
              </fieldset>
              <p id={ids.error} role="alert" aria-live="assertive" className="min-h-5 text-sm text-skip">
                {error}
              </p>
            </div>
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <Button type="submit" disabled={busy}>
                {busy && <Loader2 className="animate-spin" aria-hidden="true" />}
                {adding ? 'Continue' : 'Save'}
              </Button>
            </DialogFooter>
          </form>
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
          adding
            ? `${name.trim()} will be able to ask for access to your library.`
            : `${contact.name}’s waiting period gets shorter.`
        }
        actionLabel={adding ? 'Add contact' : 'Save'}
        onConfirm={save}
      />
    </>
  );
}

/** A contact's code, shown this once: copy it, or print their letter. */
function CodeDialog({ code, onClose }: { code: EmergencyCode | null; onClose: () => void }) {
  const router = useRouter();
  return (
    <Dialog open={code !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{code?.name}’s emergency code</DialogTitle>
          <DialogDescription>
            This is the only time it’s shown. Give it to them on paper or in person, not by email or chat.
          </DialogDescription>
        </DialogHeader>
        <p className="mt-5 rounded-lg border bg-surface-sunken px-4 py-4 text-center font-mono text-base font-medium tracking-wide break-words select-all">
          {code?.code}
        </p>
        <p className="mt-3 text-sm text-ink-muted">
          They go to this app’s /emergency page and enter it. Access opens{' '}
          {code ? waitLabel(code.waitDays) : ''} after they ask, unless you say no.
        </p>
        <DialogFooter className="mt-5">
          <Button
            variant="ghost"
            onClick={() => {
              if (!code) return;
              void navigator.clipboard.writeText(code.code).then(
                () => toast.success('Copied'),
                () => toast.error('Couldn’t copy; select the code instead'),
              );
            }}
          >
            <Copy aria-hidden="true" />
            Copy
          </Button>
          <Button
            variant="outline"
            onClick={() => {
              if (!code) return;
              kitSecrets.set(
                { madeAt: new Date().toISOString(), recoveryCodes: null, letters: [code] },
                'letters',
              );
              onClose();
              router.push('/settings/recovery/kit');
            }}
          >
            <Printer aria-hidden="true" />
            Print their letter
          </Button>
          <Button onClick={onClose}>Done</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
