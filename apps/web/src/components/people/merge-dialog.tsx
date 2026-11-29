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

/** Picks who this person really is: their photos then all go to that person. */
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
  const [filter, setFilter] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const others = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    return (list.data?.people ?? []).filter(
      (other) =>
        other.id !== person.id &&
        (!needle || (other.name ?? '').toLowerCase().includes(needle) || !other.name),
    );
  }, [list.data, filter, person.id]);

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
              placeholder="Find someone"
              autoComplete="off"
              className="h-10 pl-9"
            />
          </div>
        </div>
        <ul className="min-h-0 flex-1 overflow-y-auto p-2">
          {list.isPending ? (
            <li className="p-4">
              <Loader2 className="mx-auto size-5 animate-spin text-ink-muted" aria-label="Loading people" />
            </li>
          ) : others.length === 0 ? (
            <li className="p-3 text-sm text-ink-muted">No one else to choose.</li>
          ) : (
            others.map((other) => (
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
                    <span
                      className={cn('block truncate text-sm', other.name ? 'font-medium' : 'text-ink-muted')}
                    >
                      {other.name ?? 'Unnamed'}
                    </span>
                    <span className="block text-xs text-ink-subtle tabular-nums">
                      {other.count.toLocaleString()} {other.count === 1 ? 'photo' : 'photos'}
                    </span>
                  </span>
                  {busy === other.id && (
                    <Loader2 className="size-4 animate-spin text-ink-muted" aria-label="Merging" />
                  )}
                </button>
              </li>
            ))
          )}
        </ul>
      </DialogContent>
    </Dialog>
  );
}
