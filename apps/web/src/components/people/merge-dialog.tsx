'use client';

import type { PersonSummary } from '@memory-vault/shared';
import { useQuery } from '@tanstack/react-query';
import { Loader2, Search } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { libraryQueries } from '@/lib/library';
import { cn } from '@/lib/utils';
import { FaceThumb } from './face-thumb';
import { matches, photos } from './people-utils';

/**
 * Picks who this person really is: their photos then all go to that person. People whose
 * faces look most like theirs come first.
 */
export function MergeDialog({
  person,
  open,
  onOpenChange,
  onPick,
}: {
  person: PersonSummary;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onPick: (into: PersonSummary) => Promise<void>;
}) {
  const list = useQuery({ ...libraryQueries.people(), enabled: open });
  const similar = useQuery({ ...libraryQueries.similarPeople(person.id), enabled: open });
  const [filter, setFilter] = useState('');
  const [busy, setBusy] = useState<string | null>(null);

  const { alike, others } = useMemo(() => {
    const keep = (other: PersonSummary) =>
      other.id !== person.id && (!filter.trim() || matches(other, filter));
    const alikeIds = new Set((similar.data?.people ?? []).map((item) => item.person.id));
    return {
      alike: (similar.data?.people ?? []).map((item) => item.person).filter(keep),
      others: (list.data?.people ?? []).filter((other) => !alikeIds.has(other.id) && keep(other)),
    };
  }, [list.data, similar.data, filter, person.id]);

  const row = (other: PersonSummary, looksAlike: boolean) => (
    <li key={other.id}>
      <button
        type="button"
        disabled={busy !== null}
        onClick={() => {
          setBusy(other.id);
          onPick(other).catch(() => setBusy(null));
        }}
        className={cn(
          'flex w-full items-center gap-3 rounded-md p-2 text-left transition-colors duration-(--duration-fast)',
          'hover:bg-ink/[0.04] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus disabled:opacity-60',
        )}
      >
        <FaceThumb crop={other.cover} className="size-11" />
        <span className="min-w-0 flex-1">
          <span className={cn('block truncate text-sm', other.name ? 'font-medium' : 'text-ink-muted')}>
            {other.name ?? 'Unnamed'}
          </span>
          <span className="block text-xs text-ink-subtle tabular-nums">{photos(other.count)}</span>
        </span>
        {looksAlike && (
          <span className="shrink-0 rounded-full bg-info-soft px-2 py-0.5 text-xs font-medium text-info">
            Looks alike
          </span>
        )}
        {busy === other.id && <Loader2 className="size-4 animate-spin text-ink-muted" aria-label="Merging" />}
      </button>
    </li>
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[min(560px,calc(100dvh-2rem))] flex-col gap-0 overflow-hidden p-0 sm:max-w-md">
        <div className="shrink-0 border-b px-5 pt-5 pb-4 pr-12">
          <DialogTitle className="text-base">Same person as…</DialogTitle>
          <DialogDescription className="mt-1 text-sm text-ink-muted">
            Their photos join the person you choose.
          </DialogDescription>
          <div className="relative mt-4">
            <Search
              className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-subtle"
              aria-hidden="true"
            />
            <label htmlFor="merge-filter" className="sr-only">
              Find someone
            </label>
            <Input
              id="merge-filter"
              type="search"
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
              placeholder="Find someone by name"
              autoComplete="off"
              className="h-10 pl-9"
            />
          </div>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-2">
          {list.isPending ? (
            <Loader2
              className="mx-auto my-4 size-5 animate-spin text-ink-muted"
              aria-label="Loading people"
            />
          ) : alike.length + others.length === 0 ? (
            <p className="p-3 text-sm text-ink-muted">No one else by that name.</p>
          ) : (
            <>
              {alike.length > 0 && (
                <section aria-labelledby="merge-alike">
                  <h3 id="merge-alike" className="px-2 pt-1 pb-1 text-xs font-medium text-ink-subtle">
                    Look most like them
                  </h3>
                  <ul>{alike.map((other) => row(other, true))}</ul>
                </section>
              )}
              {others.length > 0 && (
                <section aria-labelledby="merge-everyone">
                  {alike.length > 0 && (
                    <h3 id="merge-everyone" className="px-2 pt-3 pb-1 text-xs font-medium text-ink-subtle">
                      Everyone else
                    </h3>
                  )}
                  <ul aria-label={alike.length ? undefined : 'People'}>
                    {others.map((other) => row(other, false))}
                  </ul>
                </section>
              )}
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
