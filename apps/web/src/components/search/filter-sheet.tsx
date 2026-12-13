'use client';

import type { FaceCrop } from '@memory-vault/shared';
import { Check, ChevronDown, Heart, Search } from 'lucide-react';
import { useId, useState, type ReactNode } from 'react';
import { FaceThumb } from '@/components/people/face-thumb';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet';
import { cn } from '@/lib/utils';
import { KINDS, yearOf, yearRange, type Filters } from './filters';

export interface Option {
  value: string;
  label: string;
  count: number;
}

export interface PersonOption {
  id: string;
  name: string | null;
  count: number;
  cover: FaceCrop | null;
}

export interface FilterOptions {
  years: Option[];
  places: Option[];
  cameras: Option[];
  sources: Option[];
  people: PersonOption[];
}

/** A small toggle among a few choices. */
function Choice({
  pressed,
  onClick,
  children,
}: {
  pressed: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      onClick={onClick}
      className={cn(
        'inline-flex h-9 items-center gap-1.5 rounded-full border px-3.5 text-sm whitespace-nowrap transition-colors duration-(--duration-fast) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus',
        pressed
          ? 'border-primary bg-primary text-on-primary'
          : 'border-border-strong bg-surface text-ink hover:bg-surface-sunken',
      )}
    >
      {children}
    </button>
  );
}

/** One line of a longer list: a place, a camera, a source or a person. */
function Row({
  pressed,
  onClick,
  label,
  count,
  leading,
}: {
  pressed: boolean;
  onClick: () => void;
  label: ReactNode;
  count: number;
  leading?: ReactNode;
}) {
  return (
    <li>
      <button
        type="button"
        aria-pressed={pressed}
        onClick={onClick}
        className={cn(
          'flex min-h-11 w-full items-center gap-3 rounded-md px-2.5 text-left text-sm transition-colors duration-(--duration-fast) hover:bg-surface-sunken focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus',
          pressed && 'bg-surface-sunken font-medium',
        )}
      >
        {leading}
        <span className="min-w-0 flex-1 truncate">{label}</span>
        <span className="text-xs text-ink-subtle tabular-nums">{count.toLocaleString()}</span>
        <Check className={cn('size-4 shrink-0', pressed ? 'opacity-100' : 'opacity-0')} aria-hidden="true" />
      </button>
    </li>
  );
}

/** A titled part of the panel; long lists fold away, showing what is chosen. */
function Section({
  title,
  chosen,
  foldable = false,
  children,
}: {
  title: string;
  chosen?: string;
  foldable?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(!foldable || Boolean(chosen));
  const id = useId();
  return (
    <section className="border-b border-border py-4 last:border-b-0">
      {foldable ? (
        <h3>
          <button
            type="button"
            aria-expanded={open}
            aria-controls={id}
            onClick={() => setOpen(!open)}
            className="flex min-h-9 w-full items-center gap-2 rounded-md text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
          >
            <span className="text-sm font-medium">{title}</span>
            {chosen && <span className="min-w-0 flex-1 truncate text-sm text-ink-muted">{chosen}</span>}
            <ChevronDown
              className={cn(
                'ml-auto size-4 shrink-0 text-ink-muted transition-transform duration-(--duration-fast)',
                open && 'rotate-180',
              )}
              aria-hidden="true"
            />
          </button>
        </h3>
      ) : (
        <h3 className="mb-3 text-sm font-medium">{title}</h3>
      )}
      <div id={id} hidden={!open} className={foldable ? 'mt-2' : undefined}>
        {children}
      </div>
    </section>
  );
}

/** Places can be many: a box to find one when the list is long. */
function PlaceList({
  places,
  value,
  onChange,
}: {
  places: Option[];
  value: string | undefined;
  onChange: (value: string | undefined) => void;
}) {
  const [find, setFind] = useState('');
  const needle = find.trim().toLowerCase();
  const shown = needle ? places.filter((place) => place.label.toLowerCase().includes(needle)) : places;
  return (
    <>
      {places.length > 8 && (
        <div className="relative mb-2">
          <Search
            className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-subtle"
            aria-hidden="true"
          />
          <input
            type="search"
            value={find}
            onChange={(event) => setFind(event.target.value)}
            placeholder="Find a place"
            aria-label="Find a place"
            className="h-10 w-full rounded-md border border-border-strong bg-surface pr-3 pl-9 text-sm placeholder:text-ink-subtle focus-visible:border-focus focus-visible:ring-2 focus-visible:ring-focus/30 focus-visible:outline-none"
          />
        </div>
      )}
      <ul className="max-h-72 overflow-y-auto">
        {shown.map((place) => (
          <Row
            key={place.value}
            pressed={place.value === value}
            onClick={() => onChange(place.value === value ? undefined : place.value)}
            label={place.label}
            count={place.count}
          />
        ))}
        {shown.length === 0 && <li className="px-2.5 py-3 text-sm text-ink-muted">No place called that</li>}
      </ul>
    </>
  );
}

/**
 * Every way to narrow a search, behind one Filters button. Choices apply as they are made,
 * so the count on the button below is always what the page will show.
 */
export function FilterSheet({
  open,
  onOpenChange,
  filters,
  update,
  options,
  total,
  onClearAll,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  filters: Filters;
  update: (patch: Partial<Filters>) => void;
  options: FilterOptions;
  /** What the search finds now; undefined while counting or when nothing is set. */
  total: number | undefined;
  onClearAll: () => void;
}) {
  const year = yearOf(filters);
  const people = filters.person ? filters.person.split(',') : [];
  const label = (list: Option[], value: string | undefined) =>
    list.find((item) => item.value === value)?.label;
  const togglePerson = (id: string) => {
    const next = people.includes(id) ? people.filter((item) => item !== id) : [...people, id].slice(0, 10);
    update({ person: next.length ? next.join(',') : undefined });
  };
  const anything = Object.entries(filters).some(([key, value]) => key !== 'q' && value);

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-full gap-0 p-0 sm:max-w-md">
        <div className="border-b border-border px-5 py-4 pr-14">
          <SheetTitle className="text-md">Filters</SheetTitle>
          <SheetDescription className="sr-only">Narrow the search; changes apply at once.</SheetDescription>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-5">
          <Section title="Type">
            <div className="flex flex-wrap gap-2" role="group" aria-label="Type">
              {KINDS.map((kind) => (
                <Choice
                  key={kind.label}
                  pressed={filters.kind === kind.value}
                  onClick={() => update({ kind: kind.value })}
                >
                  {kind.label}
                </Choice>
              ))}
            </div>
            <div className="mt-2 flex flex-wrap gap-2">
              <Choice
                pressed={Boolean(filters.favorite)}
                onClick={() => update({ favorite: filters.favorite ? undefined : '1' })}
              >
                <Heart className={cn('size-3.5', filters.favorite && 'fill-current')} aria-hidden="true" />
                Favourites only
              </Choice>
            </div>
          </Section>

          <Section title="Order">
            <div className="flex flex-wrap gap-2" role="group" aria-label="Order">
              <Choice pressed={!filters.order} onClick={() => update({ order: undefined })}>
                Newest first
              </Choice>
              <Choice pressed={filters.order === 'oldest'} onClick={() => update({ order: 'oldest' })}>
                Oldest first
              </Choice>
            </div>
          </Section>

          {options.years.length > 0 && (
            <Section title="Year">
              <div className="flex flex-wrap gap-2" role="group" aria-label="Year">
                {options.years.map((option) => (
                  <Choice
                    key={option.value}
                    pressed={option.value === year}
                    onClick={() =>
                      update(
                        option.value === year ? { from: undefined, to: undefined } : yearRange(option.value),
                      )
                    }
                  >
                    {option.label}
                  </Choice>
                ))}
              </div>
            </Section>
          )}

          {options.people.length > 0 && (
            <Section
              title="People"
              foldable
              chosen={
                people.length
                  ? `${people.length} ${people.length === 1 ? 'person' : 'people'}, in the photo together`
                  : undefined
              }
            >
              <ul className="max-h-72 overflow-y-auto">
                {options.people.map((person) => (
                  <Row
                    key={person.id}
                    pressed={people.includes(person.id)}
                    onClick={() => togglePerson(person.id)}
                    label={person.name ?? <span className="text-ink-muted">Not named yet</span>}
                    count={person.count}
                    leading={<FaceThumb crop={person.cover} className="size-8" />}
                  />
                ))}
              </ul>
            </Section>
          )}

          {options.places.length > 0 && (
            <Section title="Place" foldable chosen={label(options.places, filters.place)}>
              <PlaceList
                places={options.places}
                value={filters.place}
                onChange={(place) => update({ place })}
              />
            </Section>
          )}

          {options.cameras.length > 0 && (
            <Section title="Camera" foldable chosen={label(options.cameras, filters.camera)}>
              <ul className="max-h-72 overflow-y-auto">
                {options.cameras.map((option) => (
                  <Row
                    key={option.value}
                    pressed={option.value === filters.camera}
                    onClick={() =>
                      update({ camera: option.value === filters.camera ? undefined : option.value })
                    }
                    label={option.label}
                    count={option.count}
                  />
                ))}
              </ul>
            </Section>
          )}

          {options.sources.length > 0 && (
            <Section title="Source" foldable chosen={label(options.sources, filters.source)}>
              <ul>
                {options.sources.map((option) => (
                  <Row
                    key={option.value}
                    pressed={option.value === filters.source}
                    onClick={() =>
                      update({ source: option.value === filters.source ? undefined : option.value })
                    }
                    label={option.label}
                    count={option.count}
                  />
                ))}
              </ul>
            </Section>
          )}
        </div>

        <div className="flex items-center gap-2 border-t border-border px-5 py-4">
          <Button variant="ghost" onClick={onClearAll} disabled={!anything && !filters.q}>
            Clear all
          </Button>
          <Button className="ml-auto" onClick={() => onOpenChange(false)}>
            {total === undefined
              ? 'Done'
              : `Show ${total.toLocaleString()} ${total === 1 ? 'result' : 'results'}`}
          </Button>
        </div>
      </SheetContent>
    </Sheet>
  );
}
