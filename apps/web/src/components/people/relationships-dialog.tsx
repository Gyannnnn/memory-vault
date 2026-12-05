'use client';

import {
  MAX_RELATIONSHIP_LENGTH,
  MAX_RELATIONSHIPS,
  PERSON_RELATIONSHIPS,
  type PersonSummary,
} from '@memory-vault/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Loader2, Plus } from 'lucide-react';
import { useMemo, useState, type FormEvent } from 'react';
import { toast } from 'sonner';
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
import { errorMessage } from '@/lib/api';
import { libraryQueries } from '@/lib/library';
import { people as peopleActions } from '@/lib/organise';
import { cn } from '@/lib/utils';
import { displayName, fold, labelsInUse } from './people-utils';

/** How you know someone: any of the ready-made labels, labels used on others, or your own. */
export function RelationshipsDialog({
  person,
  open,
  onOpenChange,
}: {
  person: PersonSummary;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        {open && <RelationshipsForm person={person} onDone={() => onOpenChange(false)} />}
      </DialogContent>
    </Dialog>
  );
}

function RelationshipsForm({ person, onDone }: { person: PersonSummary; onDone: () => void }) {
  const queryClient = useQueryClient();
  const everyone = useQuery(libraryQueries.people());
  const [chosen, setChosen] = useState<string[]>(person.relationships);
  const [typed, setTyped] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const offered = useMemo(
    () =>
      labelsInUse(
        [...(everyone.data?.people ?? []), { ...person, relationships: chosen }],
        PERSON_RELATIONSHIPS,
      ),
    [everyone.data, person, chosen],
  );
  const has = (label: string) => chosen.some((item) => fold(item) === fold(label));
  const full = chosen.length >= MAX_RELATIONSHIPS;

  const toggle = (label: string) => {
    setError(null);
    if (has(label)) setChosen((items) => items.filter((item) => fold(item) !== fold(label)));
    else if (!full) setChosen((items) => [...items, label]);
  };

  const add = (event: FormEvent) => {
    event.preventDefault();
    const label = typed.trim().replace(/\s+/g, ' ');
    if (!label) return;
    if (label.length > MAX_RELATIONSHIP_LENGTH) {
      setError(`Keep it under ${MAX_RELATIONSHIP_LENGTH} characters.`);
      return;
    }
    if (!has(label)) {
      if (full) {
        setError(`At most ${MAX_RELATIONSHIPS} for one person.`);
        return;
      }
      // An existing label in its usual spelling, else as typed.
      setChosen((items) => [...items, offered.find((item) => fold(item) === fold(label)) ?? label]);
    }
    setTyped('');
    setError(null);
  };

  const save = async () => {
    setBusy(true);
    try {
      await peopleActions.update(queryClient, person.id, { relationships: chosen });
      toast.success(
        chosen.length
          ? `${displayName(person)}: ${chosen.join(', ')}`
          : `No relationship for ${displayName(person)}`,
      );
      onDone();
    } catch (failure) {
      setError(errorMessage(failure));
      setBusy(false);
    }
  };

  return (
    <div className="grid gap-5">
      <DialogHeader>
        <DialogTitle>Relationships</DialogTitle>
        <DialogDescription>
          How you know {person.name ?? 'them'}. Choose any; each becomes a filter on the People page.
        </DialogDescription>
      </DialogHeader>

      <div role="group" aria-label="Relationships" className="flex flex-wrap gap-2">
        {offered.map((label) => {
          const on = has(label);
          return (
            <button
              key={label}
              type="button"
              aria-pressed={on}
              disabled={!on && full}
              onClick={() => toggle(label)}
              className={cn(
                'inline-flex h-9 items-center gap-1.5 rounded-full border px-3.5 text-sm transition-colors duration-(--duration-fast) disabled:opacity-50',
                on
                  ? 'border-primary bg-primary text-on-primary'
                  : 'border-border-strong bg-surface text-ink hover:bg-surface-sunken',
              )}
            >
              {on && <Check className="-ml-1 size-3.5" aria-hidden="true" />}
              {label}
            </button>
          );
        })}
      </div>

      <form onSubmit={add} className="grid gap-2" noValidate>
        <label htmlFor="relationship-own" className="text-sm font-medium">
          Add your own
        </label>
        <div className="flex gap-2">
          <Input
            id="relationship-own"
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
            placeholder="e.g. Cousin, Teammate"
            autoComplete="off"
            maxLength={MAX_RELATIONSHIP_LENGTH + 10}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? 'relationship-error' : 'relationship-hint'}
            className="h-10"
          />
          <Button type="submit" variant="outline" className="h-10" disabled={!typed.trim()}>
            <Plus aria-hidden="true" /> Add
          </Button>
        </div>
        {error ? (
          <p id="relationship-error" role="alert" className="text-sm text-skip">
            {error}
          </p>
        ) : (
          <p id="relationship-hint" className="text-xs text-ink-subtle tabular-nums">
            {chosen.length} of {MAX_RELATIONSHIPS} chosen
          </p>
        )}
      </form>

      <DialogFooter>
        <Button variant="ghost" onClick={onDone} disabled={busy}>
          Cancel
        </Button>
        <Button onClick={() => void save()} disabled={busy}>
          {busy && <Loader2 className="animate-spin" aria-hidden="true" />}
          Save
        </Button>
      </DialogFooter>
    </div>
  );
}
