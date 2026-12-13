'use client';

import { EXPLORE_COLLECTIONS, type ExploreCollection } from '@memory-vault/shared';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { Loader2, Search, SearchX, SlidersHorizontal, X } from 'lucide-react';
import { useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { sectionsByMonth } from '@/components/media/sections';
import { VirtualGallery } from '@/components/media/virtual-gallery';
import { SelectionProvider } from '@/components/selection/selection';
import { SelectionBar } from '@/components/selection/selection-bar';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { PhotoViewer } from '@/components/viewer/photo-viewer';
import { usePhotoParam } from '@/components/viewer/use-photo-param';
import { libraryQueries } from '@/lib/library';
import { sourceLabel } from '@/lib/sources';
import { useMounted } from '@/lib/use-mounted';
import { Explore, ExploreSkeleton } from './explore';
import { FilterSheet, type FilterOptions, type PersonOption } from './filter-sheet';
import {
  countFilters,
  EMPTY,
  FILTER_KEYS,
  kindLabel,
  readFilters,
  writeFilters,
  yearOf,
  yearRange,
  type Filters,
} from './filters';

/** A filter in use, shown under the search box; pressing it takes the filter off. */
function ActiveChip({ label, onRemove }: { label: string; onRemove: () => void }) {
  return (
    <li className="shrink-0">
      <button
        type="button"
        onClick={onRemove}
        aria-label={`Remove filter: ${label}`}
        className="inline-flex h-8 max-w-64 items-center gap-1 rounded-full bg-surface-sunken pr-2 pl-3 text-sm text-ink ring-1 ring-border transition-colors duration-(--duration-fast) ring-inset hover:bg-border focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
      >
        <span className="truncate">{label}</span>
        <X className="size-3.5 shrink-0 text-ink-muted" aria-hidden="true" />
      </button>
    </li>
  );
}

export function SearchView() {
  const mounted = useMounted();
  const params = useSearchParams();
  const [filters, setFilters] = useState<Filters>(() => readFilters(params));
  const [text, setText] = useState(filters.q ?? '');
  const [panelOpen, setPanelOpen] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const viewer = usePhotoParam();
  const facets = useQuery(libraryQueries.facets());
  const explore = useQuery(libraryQueries.explore());

  const update = useCallback((patch: Partial<Filters>) => {
    setFilters((current) => {
      const next = { ...current, ...patch };
      for (const key of FILTER_KEYS) if (!next[key]) delete next[key];
      return next;
    });
  }, []);

  // Keep the address in step with the filters (after render, never during it).
  useEffect(() => writeFilters(filters), [filters]);

  // Search as you type, a moment after typing stops.
  useEffect(() => {
    const timer = setTimeout(() => {
      const q = text.trim() || undefined;
      if (q !== filters.q) update({ q });
    }, 300);
    return () => clearTimeout(timer);
  }, [text, filters.q, update]);

  const active = FILTER_KEYS.some((key) => filters[key]);
  const results = useInfiniteQuery({
    ...libraryQueries.search({ ...filters, limit: 120 }),
    enabled: active,
  });
  const items = useMemo(() => results.data?.pages.flatMap((page) => page.items) ?? [], [results.data]);
  const sections = useMemo(() => sectionsByMonth(items), [items]);
  const total = results.data?.pages[0]?.total;
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = results;
  const loadMore = useCallback(() => {
    if (hasNextPage && !isFetchingNextPage) void fetchNextPage();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);

  const options = useMemo<FilterOptions>(() => {
    // People with a face to show first (the Search page's own), then everyone else named.
    const people = new Map<string, PersonOption>(
      (explore.data?.people ?? []).map(({ id, name, count, cover }) => [id, { id, name, count, cover }]),
    );
    for (const person of facets.data?.people ?? [])
      if (!people.has(person.id)) people.set(person.id, { ...person, cover: null });
    return {
      years: (facets.data?.years ?? []).map((entry) => ({
        value: String(entry.year),
        label: String(entry.year),
        count: entry.count,
      })),
      places: (facets.data?.places ?? []).map((place) => ({
        value: place.ids.join(','),
        label: [place.name, place.admin1].filter(Boolean).join(', '),
        count: place.count,
      })),
      cameras: (facets.data?.cameras ?? []).map((camera) => ({
        value: camera.name,
        label: camera.name,
        count: camera.count,
      })),
      sources: (facets.data?.sources ?? []).map((source) => ({
        value: source.id,
        label: sourceLabel(source.id),
        count: source.count,
      })),
      people: [...people.values()],
    };
  }, [facets.data, explore.data]);

  /** The filters in use, as chips under the search box. */
  const chips = useMemo(() => {
    const list: { key: string; label: string; remove: Partial<Filters> }[] = [];
    if (filters.kind) list.push({ key: 'kind', label: kindLabel(filters.kind), remove: { kind: undefined } });
    if (filters.favorite)
      list.push({ key: 'favorite', label: 'Favourites', remove: { favorite: undefined } });
    if (filters.from || filters.to) {
      const label = yearOf(filters) ?? [filters.from, filters.to].filter(Boolean).join(' – ');
      list.push({ key: 'date', label, remove: { from: undefined, to: undefined } });
    }
    if (filters.place) {
      const place = options.places.find((item) => item.value === filters.place);
      const named = explore.data?.places.find((item) => item.ids.join(',') === filters.place);
      list.push({
        key: 'place',
        label: place?.label ?? named?.name ?? 'Place',
        remove: { place: undefined },
      });
    }
    const people = filters.person ? filters.person.split(',') : [];
    for (const id of people) {
      const person = options.people.find((item) => item.id === id);
      const rest = people.filter((other) => other !== id);
      list.push({
        key: `person-${id}`,
        label: person?.name ?? 'Person not named yet',
        remove: { person: rest.length ? rest.join(',') : undefined },
      });
    }
    if (filters.camera) list.push({ key: 'camera', label: filters.camera, remove: { camera: undefined } });
    if (filters.source)
      list.push({ key: 'source', label: sourceLabel(filters.source), remove: { source: undefined } });
    if (filters.order) list.push({ key: 'order', label: 'Oldest first', remove: { order: undefined } });
    return list;
  }, [filters, options, explore.data]);

  const clearAll = () => {
    setText('');
    update(EMPTY);
    inputRef.current?.focus();
  };

  const openCollection = (key: ExploreCollection) => {
    const patch: Partial<Filters> = EXPLORE_COLLECTIONS[key];
    if (patch.q) setText(patch.q);
    update(patch);
  };

  const filterCount = countFilters(filters);
  // Before a search, the viewer steps through the latest uploads it was opened from.
  const viewerItems = active ? items : (explore.data?.recent ?? []);

  return (
    <>
      <div className="border-b px-4 py-4 sm:px-8">
        <h1 className="sr-only">Search</h1>
        <div className="flex max-w-3xl items-center gap-2">
          <div className="relative min-w-0 flex-1">
            <label htmlFor="library-search" className="sr-only">
              Search your library
            </label>
            <Search
              className="pointer-events-none absolute top-1/2 left-4 size-5 -translate-y-1/2 text-ink-subtle"
              aria-hidden="true"
            />
            <input
              ref={inputRef}
              id="library-search"
              type="search"
              autoFocus
              autoComplete="off"
              spellCheck={false}
              value={text}
              onChange={(event) => setText(event.target.value)}
              placeholder="People, places, text in photos, file names…"
              className="h-12 w-full rounded-full border border-border-strong bg-surface pr-12 pl-12 text-base outline-none placeholder:text-ink-subtle focus-visible:border-focus focus-visible:ring-2 focus-visible:ring-focus/30 [&::-webkit-search-cancel-button]:hidden"
            />
            {text && (
              <button
                type="button"
                onClick={() => {
                  setText('');
                  inputRef.current?.focus();
                }}
                aria-label="Clear the search text"
                className="absolute top-1/2 right-2 grid size-9 -translate-y-1/2 place-items-center rounded-full text-ink-muted hover:bg-surface-sunken hover:text-ink"
              >
                <X className="size-4" aria-hidden="true" />
              </button>
            )}
          </div>
          <Button
            variant="outline"
            onClick={() => setPanelOpen(true)}
            aria-label={filterCount ? `Filters, ${filterCount} in use` : 'Filters'}
            className="relative h-12 shrink-0 rounded-full px-4 has-[>svg]:px-4"
          >
            <SlidersHorizontal className="size-4.5" aria-hidden="true" />
            <span className="hidden sm:inline">Filters</span>
            {filterCount > 0 && (
              <span
                aria-hidden="true"
                className="grid h-5 min-w-5 place-items-center rounded-full bg-primary px-1.5 text-xs font-medium text-on-primary tabular-nums"
              >
                {filterCount}
              </span>
            )}
          </Button>
        </div>

        {chips.length > 0 && (
          <div className="mt-3 flex max-w-3xl items-center gap-2">
            <ul
              className="-my-1 flex min-w-0 flex-1 gap-2 overflow-x-auto py-1 [scrollbar-width:none]"
              aria-label="Filters in use"
            >
              {chips.map((chip) => (
                <ActiveChip key={chip.key} label={chip.label} onRemove={() => update(chip.remove)} />
              ))}
            </ul>
            <Button variant="ghost" size="sm" onClick={clearAll} className="h-8 shrink-0">
              Clear all
            </Button>
          </div>
        )}
      </div>

      <div className="px-4 pt-6 pb-16 sm:px-8">
        {!active ? (
          explore.isPending ? (
            <ExploreSkeleton />
          ) : explore.isError ? (
            <p role="alert" className="py-12 text-center text-sm text-ink-muted">
              This page couldn’t be loaded. Check that the API is running, then reload.
            </p>
          ) : (
            <Explore
              data={explore.data}
              onPerson={(id) => update({ person: id })}
              onPlace={(ids) => update({ place: ids.join(',') })}
              onYear={(year) => update(yearRange(year))}
              onCollection={openCollection}
              onOpen={viewer.open}
            />
          )
        ) : results.isPending ? (
          <div className="space-y-3" aria-label="Searching">
            <Skeleton className="h-5 w-32" />
            <div className="grid grid-cols-3 gap-1 sm:grid-cols-6">
              {Array.from({ length: 12 }, (_, index) => (
                <Skeleton key={index} className="aspect-square rounded-none" />
              ))}
            </div>
          </div>
        ) : results.isError ? (
          <p role="alert" className="py-12 text-center text-sm text-ink-muted">
            The search didn’t work. Check that the API is running, then try again.
          </p>
        ) : items.length === 0 ? (
          <div className="mx-auto max-w-md py-16 text-center">
            <span className="mx-auto grid size-12 place-items-center rounded-full bg-surface-sunken text-ink-muted ring-1 ring-border">
              <SearchX className="size-5" aria-hidden="true" />
            </span>
            <p className="mt-5 font-medium">
              {filters.q ? `Nothing matches “${filters.q}”` : 'Nothing matches these filters'}
            </p>
            <p className="mt-1.5 text-sm text-ink-muted">
              Try fewer words or the start of a word (“kora” finds Koraput), a folder such as WhatsApp or
              Screenshots, or remove a filter.
            </p>
            <Button variant="outline" className="mt-5" onClick={clearAll}>
              Clear the search
            </Button>
          </div>
        ) : (
          <>
            <p className="mb-1 text-sm text-ink-muted" aria-live="polite">
              {total !== undefined ? `${total.toLocaleString()} ${total === 1 ? 'result' : 'results'}` : ''}
            </p>
            {/* A new search starts a new selection. */}
            <SelectionProvider key={JSON.stringify(filters)} tiles={items}>
              <VirtualGallery sections={sections} onOpen={viewer.open} onEndReached={loadMore} />
              <SelectionBar />
            </SelectionProvider>
            {isFetchingNextPage && (
              <Loader2
                className="mx-auto mt-6 size-5 animate-spin text-ink-muted"
                aria-label="Loading more"
              />
            )}
          </>
        )}
      </div>

      <FilterSheet
        open={panelOpen}
        onOpenChange={setPanelOpen}
        filters={filters}
        update={update}
        options={options}
        total={active && !results.isPending ? total : undefined}
        onClearAll={clearAll}
      />

      {mounted && viewer.photoId && (
        <PhotoViewer
          items={viewerItems}
          currentId={viewer.photoId}
          onShow={viewer.show}
          onClose={viewer.close}
          onNearEdge={(direction) => active && direction === 'next' && loadMore()}
        />
      )}
    </>
  );
}
