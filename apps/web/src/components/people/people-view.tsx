'use client';

import type { PersonSummary } from '@memory-vault/shared';
import { useQuery } from '@tanstack/react-query';
import { ArrowDownUp, Check, Heart, Search, Users, X } from 'lucide-react';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  useCallback,
  useDeferredValue,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
} from 'react';
import { PageHeader } from '@/components/page-header';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { libraryQueries } from '@/lib/library';
import { cn } from '@/lib/utils';
import { MergePeopleDialog } from './merge-people-dialog';
import { PersonCard, type PersonCardActions } from './person-card';
import { PersonDialogs, usePersonDialogs, usePersonToggles } from './person-dialogs';
import { fold, labelsInUse, matches, sortPeople, type PeopleSort } from './people-utils';
import { PeopleSelectionBar } from './people-selection-bar';
import { useAccess } from '@/components/access/access';

/** Unnamed people with fewer photos than this wait under "More people". */
const SHOWN_FROM = 5;
/** Long lists show this many at a time. */
const PAGE = 48;
/** A tap that ends a long press isn't also a tap on the card. */
const AFTER_LONG_PRESS_MS = 700;

const GRID = 'grid grid-cols-3 gap-2.5 sm:grid-cols-[repeat(auto-fill,minmax(8.5rem,1fr))] sm:gap-3';

const peopleCount = (n: number) => `${n.toLocaleString()} ${n === 1 ? 'person' : 'people'}`;

/** How many columns a grid has now (0 until it's on screen). */
function useColumns() {
  const [columns, setColumns] = useState(0);
  const observer = useRef<ResizeObserver | null>(null);
  const ref = useCallback((element: HTMLUListElement | null) => {
    observer.current?.disconnect();
    observer.current = null;
    if (!element) return;
    const measure = () =>
      setColumns(getComputedStyle(element).gridTemplateColumns.split(' ').filter(Boolean).length);
    measure();
    observer.current = new ResizeObserver(measure);
    observer.current.observe(element);
  }, []);
  return { ref, columns };
}

function Chip({ active, children, className, ...props }: ComponentProps<'button'> & { active?: boolean }) {
  return (
    <button
      type="button"
      aria-pressed={active}
      {...props}
      className={cn(
        'inline-flex h-9 shrink-0 items-center gap-1.5 rounded-full border px-3.5 text-sm whitespace-nowrap transition-colors duration-(--duration-fast)',
        'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus',
        active
          ? 'border-primary bg-primary text-on-primary'
          : 'border-border-strong bg-surface text-ink hover:bg-surface-sunken',
        className,
      )}
    >
      {children}
    </button>
  );
}

const CountBadge = ({ n, active }: { n: number; active?: boolean }) => (
  <span className={cn('tabular-nums', active ? 'text-on-primary/75' : 'text-ink-subtle')}>
    {n.toLocaleString()}
  </span>
);

interface CardSettings {
  selecting: boolean;
  selected: ReadonlySet<string>;
  actions: PersonCardActions;
}

/**
 * A titled group of people. `rows`: only that many rows until "Show all". `page`: that many
 * people, then "Show more". `collapsed`: closed until "Show".
 */
function Section({
  title,
  icon,
  hint,
  people,
  rows,
  page,
  collapsed = false,
  empty,
  cards,
}: {
  title: string;
  icon?: React.ReactNode;
  hint?: string;
  people: PersonSummary[];
  rows?: number;
  page?: number;
  collapsed?: boolean;
  empty?: React.ReactNode;
  cards: CardSettings;
}) {
  const id = useId();
  const [open, setOpen] = useState(!collapsed);
  const [all, setAll] = useState(false);
  const [limit, setLimit] = useState(page ?? Number.POSITIVE_INFINITY);
  const { ref, columns } = useColumns();
  const rowLimit = rows && !all ? Math.max(columns, 1) * rows : Number.POSITIVE_INFINITY;
  const shown = people.slice(0, Math.min(rowLimit, limit));
  const overflowsRows = Boolean(rows) && columns > 0 && people.length > columns * rows!;

  return (
    <section aria-labelledby={id}>
      <div className="flex min-h-9 items-center justify-between gap-4">
        <div className="min-w-0">
          <h2 id={id} className="flex items-center gap-2 text-sm font-medium">
            {icon}
            {title}
            <span className="font-normal text-ink-muted tabular-nums">
              · {people.length.toLocaleString()}
            </span>
          </h2>
          {hint && <p className="mt-0.5 text-xs text-ink-subtle">{hint}</p>}
        </div>
        {collapsed ? (
          <Button variant="ghost" size="sm" aria-expanded={open} onClick={() => setOpen((value) => !value)}>
            {open ? 'Hide' : 'Show'}
          </Button>
        ) : (
          (overflowsRows || all) && (
            <Button variant="ghost" size="sm" aria-expanded={all} onClick={() => setAll((value) => !value)}>
              {all ? 'Show fewer' : `Show all ${people.length.toLocaleString()}`}
            </Button>
          )
        )}
      </div>
      {open &&
        (people.length === 0 ? (
          empty
        ) : (
          <>
            <ul ref={ref} className={cn(GRID, 'mt-3')}>
              {shown.map((person) => (
                <PersonCard
                  key={person.id}
                  person={person}
                  eager={false}
                  selecting={cards.selecting}
                  selected={cards.selected.has(person.id)}
                  actions={cards.actions}
                />
              ))}
            </ul>
            {people.length > limit && (
              <div className="mt-4 flex justify-center">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setLimit((value) => value + (page ?? PAGE))}
                >
                  Show more · {(people.length - limit).toLocaleString()} left
                </Button>
              </div>
            )}
          </>
        ))}
    </section>
  );
}

/** Everyone found in the library: favourites first, then the named, then the rest. */
export function PeopleView() {
  const router = useRouter();
  const params = useSearchParams();
  const list = useQuery(libraryQueries.people());
  const dialogs = usePersonDialogs();
  const { toggleFavorite, toggleHidden } = usePersonToggles();
  const { canEdit } = useAccess();
  const searchRef = useRef<HTMLInputElement>(null);

  // Search and filter live in the address, so going back to People finds them again.
  const [typed, setTyped] = useState(() => params.get('q') ?? '');
  const query = useDeferredValue(typed.trim());
  const favouritesOnly = params.get('filter') === 'favourites';
  const tag = params.get('tag');
  const setParams = useCallback((change: Record<string, string | null>) => {
    const next = new URLSearchParams(window.location.search);
    for (const [key, value] of Object.entries(change)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    const search = next.toString();
    window.history.replaceState(null, '', search ? `?${search}` : window.location.pathname);
  }, []);
  const [sort, setSort] = useState<PeopleSort>('name');

  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [merging, setMerging] = useState(false);
  const longPressAt = useRef(0);
  const stopSelecting = useCallback(() => {
    setSelecting(false);
    setSelected(new Set());
  }, []);

  const actions = useMemo<PersonCardActions>(
    () => ({
      onFavorite: (person) => void toggleFavorite(person),
      onHide: (person) => void toggleHidden(person),
      onDialog: dialogs.show,
      onStartSelecting: (person) => {
        longPressAt.current = Date.now();
        setSelecting(true);
        setSelected(new Set([person.id]));
        navigator.vibrate?.(10);
      },
      onToggleSelected: (person) => {
        if (Date.now() - longPressAt.current < AFTER_LONG_PRESS_MS) return;
        setSelected((current) => {
          const next = new Set(current);
          if (next.has(person.id)) next.delete(person.id);
          else next.add(person.id);
          return next;
        });
      },
    }),
    [dialogs.show, toggleFavorite, toggleHidden],
  );
  const cards: CardSettings = { selecting, selected, actions };

  const everyone = useMemo(() => list.data?.people ?? [], [list.data]);
  const groups = useMemo(() => {
    const shown = everyone.filter((person) => !person.hidden);
    const unnamed = shown.filter((person) => !person.favorite && !person.name);
    return {
      shown,
      favourites: sortPeople(
        shown.filter((person) => person.favorite),
        sort,
      ),
      named: sortPeople(
        shown.filter((person) => !person.favorite && person.name),
        sort,
      ),
      unnamed: sortPeople(
        unnamed.filter((person) => person.count >= SHOWN_FROM),
        'photos',
      ),
      few: sortPeople(
        unnamed.filter((person) => person.count < SHOWN_FROM),
        'photos',
      ),
      hidden: sortPeople(
        everyone.filter((person) => person.hidden),
        sort,
      ),
      tags: labelsInUse(shown, [])
        .map((label) => ({
          label,
          count: shown.filter((person) => person.relationships.some((item) => fold(item) === fold(label)))
            .length,
        }))
        .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label)),
    };
  }, [everyone, sort]);

  const results = useMemo(
    () =>
      query
        ? sortPeople(
            everyone.filter((person) => matches(person, query)),
            sort,
          )
        : null,
    [everyone, query, sort],
  );
  const filtered = useMemo(() => {
    if (favouritesOnly) return groups.favourites;
    if (tag)
      return groups.shown.filter((person) => person.relationships.some((item) => fold(item) === fold(tag)));
    return null;
  }, [favouritesOnly, tag, groups]);

  // "/" finds someone; Esc stops selecting (when no dialog is open).
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing = target?.closest('input, textarea, [contenteditable="true"]');
      if (event.key === '/' && !typing && !event.metaKey && !event.ctrlKey) {
        event.preventDefault();
        searchRef.current?.focus();
      } else if (event.key === 'Escape' && selecting && !document.querySelector('[role="dialog"]')) {
        stopSelecting();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selecting, stopSelecting]);

  const selectedPeople = everyone.filter((person) => selected.has(person.id));
  const favouriteCount = groups.favourites.length;

  return (
    <>
      <PageHeader
        title="People"
        description={
          list.data && groups.shown.length > 0
            ? [
                peopleCount(groups.shown.length),
                favouriteCount ? `${favouriteCount.toLocaleString()} favourites` : null,
              ]
                .filter(Boolean)
                .join(' · ')
            : undefined
        }
        actions={
          everyone.length > 0 &&
          canEdit && (
            <Button
              variant={selecting ? 'secondary' : 'outline'}
              size="sm"
              aria-pressed={selecting}
              onClick={() => (selecting ? stopSelecting() : setSelecting(true))}
            >
              {selecting ? <X aria-hidden="true" /> : <Check aria-hidden="true" />}
              {selecting ? 'Cancel' : 'Select'}
            </Button>
          )
        }
      />

      {everyone.length > 0 && (
        <div className="z-20 border-b bg-background/92 px-4 py-3 backdrop-blur-md sm:sticky sm:top-0 sm:px-8">
          <div className="flex flex-col gap-3 lg:flex-row lg:items-start">
            <div className="relative lg:w-80 lg:shrink-0">
              <Search
                className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-subtle"
                aria-hidden="true"
              />
              <label htmlFor="people-search" className="sr-only">
                Find someone
              </label>
              <Input
                ref={searchRef}
                id="people-search"
                type="search"
                value={typed}
                onChange={(event) => {
                  setTyped(event.target.value);
                  setParams({ q: event.target.value.trim() || null });
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && results?.[0]) router.push(`/people/${results[0].id}`);
                  if (event.key === 'Escape' && typed) {
                    event.preventDefault();
                    setTyped('');
                    setParams({ q: null });
                  }
                }}
                placeholder="Search people"
                autoComplete="off"
                enterKeyHint="go"
                aria-describedby="people-search-hint"
                className="h-10 pr-16 pl-9 [&::-webkit-search-cancel-button]:hidden"
              />
              {typed ? (
                <button
                  type="button"
                  onClick={() => {
                    setTyped('');
                    setParams({ q: null });
                    searchRef.current?.focus();
                  }}
                  aria-label="Clear search"
                  className="absolute top-1/2 right-1.5 grid size-7 -translate-y-1/2 place-items-center rounded-md text-ink-muted hover:bg-surface-sunken hover:text-ink"
                >
                  <X className="size-4" aria-hidden="true" />
                </button>
              ) : (
                <kbd className="pointer-events-none absolute top-1/2 right-2.5 hidden -translate-y-1/2 rounded border bg-surface-sunken px-1.5 text-xs text-ink-subtle sm:block">
                  /
                </kbd>
              )}
              <p id="people-search-hint" className="sr-only">
                By name or relationship. Results show as you type; Enter opens the first person.
              </p>
            </div>

            {!query && (
              <div className="flex min-w-0 flex-1 items-start gap-2">
                <div
                  role="group"
                  aria-label="Show"
                  className={cn(
                    'flex min-w-0 flex-1 gap-2',
                    // Phones: one row that scrolls sideways; wider screens: rows that wrap.
                    '-my-1 overflow-x-auto py-1 [scrollbar-width:none] sm:flex-wrap sm:overflow-visible',
                    'max-sm:[mask-image:linear-gradient(to_right,black_calc(100%-2rem),transparent)] max-sm:pr-6',
                  )}
                >
                  <Chip
                    active={!favouritesOnly && !tag}
                    onClick={() => setParams({ filter: null, tag: null })}
                  >
                    Everyone <CountBadge n={groups.shown.length} active={!favouritesOnly && !tag} />
                  </Chip>
                  {favouriteCount > 0 && (
                    <Chip
                      active={favouritesOnly}
                      onClick={() => setParams({ filter: favouritesOnly ? null : 'favourites', tag: null })}
                    >
                      <Heart
                        className={cn('size-3.5', favouritesOnly ? 'fill-current' : 'text-tint-rose')}
                        aria-hidden="true"
                      />
                      Favourites <CountBadge n={favouriteCount} active={favouritesOnly} />
                    </Chip>
                  )}
                  {groups.tags.map(({ label, count }) => {
                    const on = tag !== null && fold(tag) === fold(label);
                    return (
                      <Chip
                        key={label}
                        active={on}
                        onClick={() => setParams({ tag: on ? null : label, filter: null })}
                      >
                        {label} <CountBadge n={count} active={on} />
                      </Chip>
                    );
                  })}
                </div>
                <SortMenu sort={sort} onSort={setSort} />
              </div>
            )}
          </div>
        </div>
      )}

      <div className="space-y-10 px-4 pt-6 pb-28 sm:px-8 md:pb-24">
        {list.isPending ? (
          <ul className={GRID} aria-label="Loading people">
            {Array.from({ length: 12 }, (_, index) => (
              <li key={index}>
                <Skeleton className="h-40 rounded-lg" />
              </li>
            ))}
          </ul>
        ) : list.isError ? (
          <div role="alert" className="py-16 text-center">
            <p className="font-medium">People couldn’t be loaded</p>
            <button
              type="button"
              onClick={() => void list.refetch()}
              className="mt-3 min-h-11 text-sm font-medium underline underline-offset-4"
            >
              Try again
            </button>
          </div>
        ) : everyone.length === 0 ? (
          <div className="py-24 text-center">
            <Users className="mx-auto size-6 text-ink-subtle" strokeWidth={1.6} aria-hidden="true" />
            <p className="mt-4 text-lg font-medium">No people yet</p>
            <p className="mx-auto mt-1.5 max-w-sm text-sm text-ink-muted">
              Faces are grouped as your photos are processed. Name someone once and their new photos join
              them.
            </p>
          </div>
        ) : results ? (
          results.length === 0 ? (
            <div className="py-16 text-center">
              <Search className="mx-auto size-6 text-ink-subtle" strokeWidth={1.6} aria-hidden="true" />
              <p className="mt-4 font-medium">No one named “{query}”</p>
              <p className="mx-auto mt-1.5 max-w-sm text-sm text-ink-muted">
                Search finds people by the names and relationships you’ve given them. Someone not named yet is
                under “Not named yet”: add their name there.
              </p>
              <Button
                variant="outline"
                size="sm"
                className="mt-4"
                onClick={() => {
                  setTyped('');
                  setParams({ q: null });
                }}
              >
                Clear search
              </Button>
            </div>
          ) : (
            <Section
              key={`q:${query}`}
              title={`Matching “${query}”`}
              people={results}
              page={PAGE}
              cards={cards}
            />
          )
        ) : filtered ? (
          <Section
            key={favouritesOnly ? 'favourites' : `tag:${tag}`}
            title={
              favouritesOnly
                ? 'Favourites'
                : (groups.tags.find((item) => fold(item.label) === fold(tag!))?.label ?? tag!)
            }
            icon={
              favouritesOnly ? (
                <Heart className="size-4 fill-current text-tint-rose" aria-hidden="true" />
              ) : undefined
            }
            people={filtered}
            page={PAGE}
            cards={cards}
            empty={<p className="mt-3 text-sm text-ink-muted">No one here right now.</p>}
          />
        ) : (
          <>
            <Section
              title="Favourites"
              icon={<Heart className="size-4 fill-current text-tint-rose" aria-hidden="true" />}
              people={groups.favourites}
              rows={2}
              cards={cards}
              empty={
                <p className="mt-2 rounded-lg border border-dashed px-4 py-5 text-center text-sm text-ink-muted">
                  Tap <Heart className="inline size-3.5 align-[-2px]" aria-label="the heart" /> on anyone to
                  keep them here, at the top.
                </p>
              }
            />
            {groups.named.length > 0 && (
              <Section title="Named" people={groups.named} page={PAGE * 2} cards={cards} />
            )}
            {groups.unnamed.length > 0 && (
              <Section
                title="Not named yet"
                hint="Most photos first. Name someone once and their new photos join them."
                people={groups.unnamed}
                page={PAGE}
                cards={cards}
              />
            )}
            {groups.few.length > 0 && (
              <Section
                title="More people"
                hint={`In fewer than ${SHOWN_FROM} photos each.`}
                people={groups.few}
                page={PAGE}
                collapsed
                cards={cards}
              />
            )}
            {groups.hidden.length > 0 && (
              <Section title="Hidden" people={groups.hidden} page={PAGE} collapsed cards={cards} />
            )}
          </>
        )}
      </div>

      {selecting && (
        <PeopleSelectionBar
          selected={selectedPeople}
          onMerge={() => setMerging(true)}
          onDone={stopSelecting}
        />
      )}
      <MergePeopleDialog
        people={selectedPeople}
        open={merging}
        onOpenChange={setMerging}
        onMerged={() => {
          setMerging(false);
          stopSelecting();
        }}
      />
      <PersonDialogs state={dialogs.state} close={dialogs.close} />
    </>
  );
}

function SortMenu({ sort, onSort }: { sort: PeopleSort; onSort: (sort: PeopleSort) => void }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          className="shrink-0"
          aria-label={`Sort: ${sort === 'name' ? 'name' : 'most photos'}`}
        >
          <ArrowDownUp aria-hidden="true" />
          <span className="max-sm:sr-only">{sort === 'name' ? 'Name' : 'Most photos'}</span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-44">
        <DropdownMenuLabel className="text-xs text-ink-subtle">Sort by</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={sort} onValueChange={(value) => onSort(value as PeopleSort)}>
          <DropdownMenuRadioItem value="name">Name</DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="photos">Most photos</DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
