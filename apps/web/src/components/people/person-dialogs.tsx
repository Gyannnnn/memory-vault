'use client';

import type { PeopleList, PersonSummary } from '@memory-vault/shared';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useState } from 'react';
import { toast } from 'sonner';
import { AlbumNameDialog } from '@/components/albums/album-name-dialog';
import { errorMessage } from '@/lib/api';
import { people as peopleActions } from '@/lib/organise';
import { CoverDialog } from './cover-dialog';
import { MergeDialog } from './merge-dialog';
import { displayName } from './people-utils';
import { RelationshipsDialog } from './relationships-dialog';

export type PersonDialogKind = 'name' | 'relationships' | 'cover' | 'merge';

interface DialogState {
  kind: PersonDialogKind;
  person: PersonSummary;
  open: boolean;
}

/** Which person dialog is showing (kept while it closes, so it can animate out). */
export function usePersonDialogs() {
  const [state, setState] = useState<DialogState | null>(null);
  const show = useCallback(
    (kind: PersonDialogKind, person: PersonSummary) => setState({ kind, person, open: true }),
    [],
  );
  const close = useCallback(() => setState((current) => current && { ...current, open: false }), []);
  return { state, show, close };
}

/** Favourite and hide, shown at once and put right if the change fails. */
export function usePersonToggles() {
  const queryClient = useQueryClient();

  const patchCache = useCallback(
    (id: string, change: Partial<PersonSummary>) => {
      queryClient.setQueryData<PeopleList>(
        ['people'],
        (data) =>
          data && { people: data.people.map((item) => (item.id === id ? { ...item, ...change } : item)) },
      );
      queryClient.setQueryData<PersonSummary>(['people', id], (data) => data && { ...data, ...change });
    },
    [queryClient],
  );

  const toggleFavorite = useCallback(
    async (person: PersonSummary) => {
      const favorite = !person.favorite;
      patchCache(person.id, { favorite });
      try {
        await peopleActions.update(queryClient, person.id, { favorite });
        toast.success(
          favorite
            ? `${displayName(person)} added to favourites`
            : `${displayName(person)} removed from favourites`,
        );
      } catch (error) {
        patchCache(person.id, { favorite: person.favorite });
        toast.error('Nothing changed', { description: errorMessage(error) });
      }
    },
    [patchCache, queryClient],
  );

  const toggleHidden = useCallback(
    async (person: PersonSummary) => {
      const hidden = !person.hidden;
      patchCache(person.id, { hidden });
      try {
        await peopleActions.update(queryClient, person.id, { hidden });
        toast.success(
          hidden ? `${displayName(person)} hidden from People` : `${displayName(person)} shown again`,
        );
      } catch (error) {
        patchCache(person.id, { hidden: person.hidden });
        toast.error('Nothing changed', { description: errorMessage(error) });
      }
    },
    [patchCache, queryClient],
  );

  return { toggleFavorite, toggleHidden };
}

/** Naming, relationships, cover and "Same person as…" for one person. */
export function PersonDialogs({
  state,
  close,
  onMerged,
}: {
  state: DialogState | null;
  close: () => void;
  /** After "Same person as…": the person they now are. */
  onMerged?: (person: PersonSummary) => void;
}) {
  const queryClient = useQueryClient();
  if (!state) return null;
  const { person, kind, open } = state;
  const onOpenChange = (next: boolean) => !next && close();

  return (
    <>
      <AlbumNameDialog
        open={open && kind === 'name'}
        onOpenChange={onOpenChange}
        title={person.name ? 'Rename' : 'Who is this?'}
        initial={person.name ?? ''}
        submitLabel="Save"
        emptyMessage="Type their name"
        onSubmit={async (name) => {
          await peopleActions.update(queryClient, person.id, { name });
          toast.success(person.name ? `Renamed to ${name}` : `Named ${name}`);
          close();
        }}
      />
      <RelationshipsDialog
        person={person}
        open={open && kind === 'relationships'}
        onOpenChange={onOpenChange}
      />
      <CoverDialog person={person} open={open && kind === 'cover'} onOpenChange={onOpenChange} />
      <MergeDialog
        person={person}
        open={open && kind === 'merge'}
        onOpenChange={onOpenChange}
        onPick={async (into) => {
          try {
            const merged = await peopleActions.merge(queryClient, person.id, into.id);
            toast.success(`Now one person: ${displayName(merged)}`);
            close();
            onMerged?.(merged);
          } catch (error) {
            toast.error('They weren’t merged', { description: errorMessage(error) });
            throw error;
          }
        }}
      />
    </>
  );
}
