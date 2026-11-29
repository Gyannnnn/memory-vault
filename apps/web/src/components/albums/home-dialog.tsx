'use client';

import type { TripHome } from '@memory-vault/shared';
import { useQuery } from '@tanstack/react-query';
import { Check, Loader2, MapPin, Search } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { libraryQueries } from '@/lib/library';
import { cn } from '@/lib/utils';

const rowClass = cn(
  'flex w-full items-center gap-3 rounded-md p-2 text-left transition-colors duration-(--duration-fast)',
  'hover:bg-ink/[0.04] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus disabled:opacity-60',
);

/** Picks home, one of the places in the library; trips are measured from it. */
export function HomeDialog({
  home,
  open,
  onOpenChange,
  onPick,
}: {
  home: TripHome;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** null: back to the place with the most photos. */
  onPick: (placeId: number | null) => Promise<void>;
}) {
  const facets = useQuery({ ...libraryQueries.facets(), enabled: open });
  const [filter, setFilter] = useState('');
  const [busy, setBusy] = useState<number | 'auto' | null>(null);
  const places = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    return (facets.data?.places ?? []).filter(
      (place) => !needle || [place.name, place.admin1].some((part) => part?.toLowerCase().includes(needle)),
    );
  }, [facets.data, filter]);

  const pick = (key: number | 'auto', placeId: number | null) => {
    setBusy(key);
    onPick(placeId).then(
      () => setBusy(null),
      () => setBusy(null),
    );
  };

  return (
    <Dialog open={open} onOpenChange={(next) => busy === null && onOpenChange(next)}>
      <DialogContent className="flex max-h-[min(560px,calc(100dvh-2rem))] flex-col gap-0 overflow-hidden p-0 sm:max-w-md">
        <div className="shrink-0 border-b px-5 pt-5 pb-4 pr-12">
          <DialogTitle className="text-base">Where’s home?</DialogTitle>
          <DialogDescription className="mt-1 text-sm text-ink-muted">
            Time spent more than 100 km from home becomes a trip, until a photo at home or a week without
            photos.
          </DialogDescription>
          <div className="relative mt-4">
            <Search
              className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-subtle"
              aria-hidden="true"
            />
            <label htmlFor="home-filter" className="sr-only">
              Find a place
            </label>
            <Input
              id="home-filter"
              type="search"
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
              placeholder="Find a place"
              autoComplete="off"
              className="h-10 pl-9"
            />
          </div>
        </div>
        <ul className="min-h-0 flex-1 overflow-y-auto p-2">
          {home.chosen && !filter && (
            <li>
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => pick('auto', null)}
                className={rowClass}
              >
                <span className="grid size-9 shrink-0 place-items-center rounded-full bg-surface-sunken">
                  <MapPin className="size-4 text-ink-muted" aria-hidden="true" />
                </span>
                <span className="min-w-0 flex-1 text-sm">Where most of my photos are</span>
                {busy === 'auto' && (
                  <Loader2 className="size-4 animate-spin text-ink-muted" aria-label="Finding trips" />
                )}
              </button>
            </li>
          )}
          {facets.isPending ? (
            <li className="p-4">
              <Loader2 className="mx-auto size-5 animate-spin text-ink-muted" aria-label="Loading places" />
            </li>
          ) : places.length === 0 ? (
            <li className="p-3 text-sm text-ink-muted">No place by that name in your photos.</li>
          ) : (
            places.map((place) => {
              const current = place.ids.includes(home.place.id);
              return (
                <li key={place.ids.join(',')}>
                  <button
                    type="button"
                    disabled={busy !== null}
                    aria-current={current || undefined}
                    onClick={() => (current ? onOpenChange(false) : pick(place.ids[0]!, place.ids[0]!))}
                    className={rowClass}
                  >
                    <span className="grid size-9 shrink-0 place-items-center rounded-full bg-surface-sunken">
                      <MapPin className="size-4 text-ink-muted" aria-hidden="true" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium">{place.name}</span>
                      <span className="block truncate text-xs text-ink-subtle tabular-nums">
                        {[place.admin1, `${place.count.toLocaleString()} photos`].filter(Boolean).join(' · ')}
                      </span>
                    </span>
                    {busy === place.ids[0] ? (
                      <Loader2 className="size-4 animate-spin text-ink-muted" aria-label="Finding trips" />
                    ) : (
                      current && <Check className="size-4 text-ink" aria-label="Home now" />
                    )}
                  </button>
                </li>
              );
            })
          )}
        </ul>
      </DialogContent>
    </Dialog>
  );
}
