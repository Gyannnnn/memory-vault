'use client';

import type { PersonSummary } from '@memory-vault/shared';
import { useQueryClient } from '@tanstack/react-query';
import { Loader2 } from 'lucide-react';
import { useState } from 'react';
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
import { errorMessage } from '@/lib/api';
import { people as peopleActions } from '@/lib/organise';
import { cn } from '@/lib/utils';
import { FaceThumb } from './face-thumb';
import { displayName, photos } from './people-utils';

/** The one to keep: someone named (the most photos among them), else the most photos. */
const defaultKeep = (people: PersonSummary[]) =>
  [...people].sort((a, b) => Number(Boolean(b.name)) - Number(Boolean(a.name)) || b.count - a.count)[0];

/** Makes several people one: you pick who they all become. */
export function MergePeopleDialog({
  people,
  open,
  onOpenChange,
  onMerged,
}: {
  people: PersonSummary[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onMerged: (person: PersonSummary) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[min(640px,calc(100dvh-2rem))] flex-col gap-0 overflow-hidden p-0 sm:max-w-md">
        {open && people.length > 1 && (
          <MergeForm people={people} onCancel={() => onOpenChange(false)} onMerged={onMerged} />
        )}
      </DialogContent>
    </Dialog>
  );
}

function MergeForm({
  people,
  onCancel,
  onMerged,
}: {
  people: PersonSummary[];
  onCancel: () => void;
  onMerged: (person: PersonSummary) => void;
}) {
  const queryClient = useQueryClient();
  const [keep, setKeep] = useState(defaultKeep(people)!.id);
  const [busy, setBusy] = useState(false);
  const kept = people.find((person) => person.id === keep)!;

  const merge = async () => {
    setBusy(true);
    try {
      const merged = await peopleActions.mergeMany(
        queryClient,
        people.filter((person) => person.id !== keep).map((person) => person.id),
        keep,
      );
      toast.success(`Now one person: ${displayName(merged)}`, { description: photos(merged.count) });
      onMerged(merged);
    } catch (error) {
      toast.error('They weren’t merged', { description: errorMessage(error) });
      setBusy(false);
    }
  };

  return (
    <>
      <DialogHeader className="shrink-0 border-b px-5 pt-5 pb-4 pr-12 text-left">
        <DialogTitle className="text-base">Merge {people.length} people into one</DialogTitle>
        <DialogDescription className="text-sm text-ink-muted">
          All their photos go to the person you keep, and their favourite and relationships carry over.
        </DialogDescription>
      </DialogHeader>
      <div className="min-h-0 flex-1 overflow-y-auto p-2">
        <p id="keep-label" className="px-2 pt-1 pb-2 text-xs font-medium text-ink-subtle">
          Keep as
        </p>
        <div role="radiogroup" aria-labelledby="keep-label" className="grid gap-1">
          {people.map((person) => {
            const on = person.id === keep;
            return (
              <button
                key={person.id}
                type="button"
                role="radio"
                aria-checked={on}
                disabled={busy}
                onClick={() => setKeep(person.id)}
                className={cn(
                  'flex w-full items-center gap-3 rounded-md border p-2 text-left transition-colors duration-(--duration-fast)',
                  'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus',
                  on ? 'border-ink bg-surface-sunken' : 'border-transparent hover:bg-ink/[0.04]',
                )}
              >
                <FaceThumb crop={person.cover} eager className="size-11" />
                <span className="min-w-0 flex-1">
                  <span
                    className={cn('block truncate text-sm', person.name ? 'font-medium' : 'text-ink-muted')}
                  >
                    {person.name ?? 'Unnamed'}
                  </span>
                  <span className="block text-xs text-ink-subtle tabular-nums">{photos(person.count)}</span>
                </span>
                <span
                  aria-hidden="true"
                  className={cn(
                    'grid size-5 shrink-0 place-items-center rounded-full border-2',
                    on ? 'border-ink' : 'border-border-strong',
                  )}
                >
                  {on && <span className="size-2.5 rounded-full bg-ink" />}
                </span>
              </button>
            );
          })}
        </div>
        <p className="px-2 pt-3 text-xs text-ink-subtle">
          If a photo ends up with the wrong person, select it on their page and choose “Not this person”.
        </p>
      </div>
      <DialogFooter className="shrink-0 border-t px-5 py-3">
        <Button variant="ghost" onClick={onCancel} disabled={busy}>
          Cancel
        </Button>
        <Button onClick={() => void merge()} disabled={busy}>
          {busy && <Loader2 className="animate-spin" aria-hidden="true" />}
          Merge into {kept.name ?? 'this person'}
        </Button>
      </DialogFooter>
    </>
  );
}
