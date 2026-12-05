'use client';

import type { PersonSummary } from '@memory-vault/shared';
import { useQueryClient } from '@tanstack/react-query';
import { Eye, EyeOff, Heart, Loader2, Users, X } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { BarAction } from '@/components/selection/selection-bar';
import { Button } from '@/components/ui/button';
import { errorMessage } from '@/lib/api';
import { people as peopleActions } from '@/lib/organise';

const count = (n: number) => `${n.toLocaleString()} ${n === 1 ? 'person' : 'people'}`;

/** What can be done to the people picked on the People page: merge, favourite, hide. */
export function PeopleSelectionBar({
  selected,
  onMerge,
  onDone,
}: {
  selected: PersonSummary[];
  onMerge: () => void;
  onDone: () => void;
}) {
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);
  const allFavourite = selected.length > 0 && selected.every((person) => person.favorite);
  const allHidden = selected.length > 0 && selected.every((person) => person.hidden);

  const change = async (body: { favorite?: boolean; hidden?: boolean }, done: string) => {
    setBusy(true);
    try {
      await peopleActions.updateMany(queryClient, { ids: selected.map((person) => person.id), ...body });
      toast.success(done);
      onDone();
    } catch (error) {
      toast.error('Nothing changed', { description: errorMessage(error) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      role="toolbar"
      aria-label="Selected people"
      className="fixed inset-x-4 bottom-[calc(4.75rem+env(safe-area-inset-bottom))] z-40 mx-auto flex max-w-lg items-center gap-0.5 rounded-full border bg-surface-raised p-1.5 shadow-lg md:bottom-4 md:left-[calc(var(--sidebar)+1rem)]"
    >
      <BarAction label="Stop selecting" onClick={onDone}>
        <X />
      </BarAction>
      <p aria-live="polite" className="min-w-0 flex-1 truncate px-1 text-sm font-medium tabular-nums">
        {selected.length === 0 ? 'Choose people' : `${selected.length.toLocaleString()} selected`}
      </p>
      {busy && <Loader2 className="mx-2 size-4 animate-spin text-ink-muted" aria-label="Saving" />}
      <BarAction
        label={allFavourite ? 'Remove from favourites' : 'Add to favourites'}
        disabled={busy || selected.length === 0}
        onClick={() =>
          void change(
            { favorite: !allFavourite },
            allFavourite
              ? `${count(selected.length)} removed from favourites`
              : `${count(selected.length)} added to favourites`,
          )
        }
      >
        <Heart className={allFavourite ? 'fill-current' : undefined} />
      </BarAction>
      <BarAction
        label={allHidden ? 'Show in People' : 'Hide from People'}
        disabled={busy || selected.length === 0}
        onClick={() =>
          void change(
            { hidden: !allHidden },
            allHidden ? `${count(selected.length)} shown again` : `${count(selected.length)} hidden`,
          )
        }
      >
        {allHidden ? <Eye /> : <EyeOff />}
      </BarAction>
      <Button
        size="sm"
        className="ml-1 rounded-full"
        disabled={busy || selected.length < 2}
        onClick={onMerge}
        title={selected.length < 2 ? 'Choose two or more people to merge' : undefined}
      >
        <Users aria-hidden="true" />
        Merge
      </Button>
    </div>
  );
}
