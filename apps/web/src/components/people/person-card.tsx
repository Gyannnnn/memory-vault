'use client';

import type { PersonSummary } from '@memory-vault/shared';
import { Check, Eye, EyeOff, Heart, ImageUp, MoreHorizontal, Pencil, Tags, Users } from 'lucide-react';
import Link from 'next/link';
import { memo, useRef } from 'react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useAccess } from '@/components/access/access';
import { cn } from '@/lib/utils';
import { FaceThumb } from './face-thumb';
import type { PersonDialogKind } from './person-dialogs';
import { displayName, photos } from './people-utils';

/** Holding a card this long on a touch screen starts selecting. */
const LONG_PRESS_MS = 450;

/** Shown on touch screens, on hover or focus otherwise, and while their menu is open. */
const CORNER = cn(
  'pointer-events-auto absolute top-1 z-10 grid size-7 place-items-center rounded-full sm:top-1.5 sm:size-8',
  'transition-[opacity,background-color,color] duration-(--duration-fast)',
  'focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-focus',
);
const REVEAL =
  'opacity-0 group-hover/card:opacity-100 group-focus-within/card:opacity-100 data-[state=open]:opacity-100 [@media(hover:none)]:opacity-100';

export interface PersonCardActions {
  onFavorite: (person: PersonSummary) => void;
  onHide: (person: PersonSummary) => void;
  onDialog: (kind: PersonDialogKind, person: PersonSummary) => void;
  /** Starts selecting with this person (long press). */
  onStartSelecting: (person: PersonSummary) => void;
  onToggleSelected: (person: PersonSummary) => void;
}

/**
 * A person: their face, name (or "Add a name"), photo count and relationships, with a
 * favourite heart and a menu. While selecting, the whole card ticks on and off.
 */
export const PersonCard = memo(function PersonCard({
  person,
  selecting,
  selected,
  eager,
  actions,
}: {
  person: PersonSummary;
  selecting: boolean;
  selected: boolean;
  eager: boolean;
  actions: PersonCardActions;
}) {
  // Emergency access (view only): no names, hearts, menus or selecting.
  const { canEdit } = useAccess();
  const label = `${displayName(person)}, ${photos(person.count)}${person.favorite ? ', favourite' : ''}${
    person.relationships.length ? `, ${person.relationships.join(', ')}` : ''
  }`;
  // A touch press in progress; once it has fired, it swallows the tap that ends it.
  const press = useRef<{ timer: number; fired: boolean } | null>(null);
  const cancelPress = () => {
    if (press.current && !press.current.fired) {
      window.clearTimeout(press.current.timer);
      press.current = null;
    }
  };
  const labels = person.relationships;

  return (
    <li className="min-w-0">
      <div
        className={cn(
          'group/card relative flex h-full flex-col items-center rounded-lg border bg-surface px-1.5 pt-7 pb-3 text-center sm:px-2 sm:pt-8',
          'transition-[border-color,box-shadow,translate,background-color] duration-(--duration-hover) ease-(--ease-standard)',
          '[@media(hover:hover)]:hover:-translate-y-0.5 [@media(hover:hover)]:hover:border-border-strong [@media(hover:hover)]:hover:shadow-md',
          'motion-reduce:[@media(hover:hover)]:hover:translate-y-0',
          selected && 'border-focus bg-selection',
        )}
      >
        {selecting ? (
          <button
            type="button"
            role="checkbox"
            aria-checked={selected}
            aria-label={label}
            onClick={() => actions.onToggleSelected(person)}
            className="absolute inset-0 rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
          />
        ) : (
          <Link
            href={`/people/${person.id}`}
            aria-label={label}
            draggable={false}
            onPointerDown={(event) => {
              if (event.pointerType !== 'touch' || !canEdit) return;
              const state = { fired: false, timer: 0 };
              state.timer = window.setTimeout(() => {
                state.fired = true;
                actions.onStartSelecting(person);
              }, LONG_PRESS_MS);
              press.current = state;
            }}
            onPointerUp={cancelPress}
            onPointerLeave={cancelPress}
            onPointerCancel={cancelPress}
            // A long press on a phone selects, instead of the link menu.
            onContextMenu={(event) => press.current && event.preventDefault()}
            onClick={(event) => {
              if (press.current?.fired) event.preventDefault();
              press.current = null;
            }}
            className="absolute inset-0 rounded-lg [-webkit-touch-callout:none] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
          />
        )}

        <div className="pointer-events-none relative flex w-full min-w-0 flex-col items-center">
          <span className="relative">
            <FaceThumb
              crop={person.cover}
              eager={eager}
              className={cn(
                'size-14 transition-[scale] duration-(--duration-hover) ease-(--ease-standard) sm:size-[72px]',
                '[@media(hover:hover)]:group-hover/card:scale-[1.04] motion-reduce:[@media(hover:hover)]:group-hover/card:scale-100',
              )}
            />
            {person.hidden && (
              <span
                className="absolute -right-1 -bottom-1 grid size-6 place-items-center rounded-full border bg-surface text-ink-muted"
                title="Hidden from People"
              >
                <EyeOff className="size-3.5" aria-hidden="true" />
              </span>
            )}
          </span>

          {person.name ? (
            <p className="mt-2.5 w-full truncate px-1 text-sm font-medium" title={person.name}>
              {person.name}
            </p>
          ) : selecting || !canEdit ? (
            <p className="mt-2.5 w-full truncate px-1 text-sm text-ink-muted">Unnamed</p>
          ) : (
            <button
              type="button"
              onClick={() => actions.onDialog('name', person)}
              className="pointer-events-auto relative z-10 mt-1.5 -mb-1 min-h-8 rounded-md px-2 text-sm font-medium text-ink-muted underline-offset-4 hover:text-ink hover:underline focus-visible:outline-2 focus-visible:outline-focus"
            >
              Add a name
            </button>
          )}
          <p className="text-xs text-ink-subtle tabular-nums">{photos(person.count)}</p>

          {labels.length > 0 && (
            // One line of labels: two at most (one on phones), then "+n".
            <ul className="mt-2 flex max-w-full flex-nowrap justify-center gap-1" aria-hidden="true">
              <li className="min-w-0 truncate rounded-full bg-surface-sunken px-2 py-px text-xs text-ink-muted">
                {labels[0]}
              </li>
              {labels.length === 2 && (
                <li className="min-w-0 truncate rounded-full bg-surface-sunken px-2 py-px text-xs text-ink-muted max-sm:hidden">
                  {labels[1]}
                </li>
              )}
              {labels.length > 1 && (
                <li
                  className={cn(
                    'shrink-0 rounded-full bg-surface-sunken px-1.5 py-px text-xs text-ink-muted tabular-nums',
                    labels.length === 2 && 'sm:hidden',
                  )}
                >
                  +{labels.length - 1}
                </li>
              )}
            </ul>
          )}
        </div>

        {selecting ? (
          <span
            aria-hidden="true"
            className={cn(
              'pointer-events-none absolute top-2 left-2 grid size-5 place-items-center rounded-full border-2 transition-colors duration-(--duration-fast)',
              selected ? 'border-focus bg-focus text-on-tint' : 'border-border-strong bg-surface',
            )}
          >
            {selected && <Check className="size-3" strokeWidth={3} />}
          </span>
        ) : !canEdit ? (
          person.favorite && (
            <span className={cn(CORNER, 'pointer-events-none left-1 text-tint-rose sm:left-1.5')}>
              <Heart className="size-4 fill-current" aria-label="Favourite" />
            </span>
          )
        ) : (
          <>
            <button
              type="button"
              aria-pressed={person.favorite}
              aria-label={`Favourite: ${displayName(person)}`}
              onClick={() => actions.onFavorite(person)}
              className={cn(
                CORNER,
                'left-1 sm:left-1.5',
                person.favorite
                  ? 'text-tint-rose hover:bg-tint-rose/10'
                  : cn(REVEAL, 'text-ink-subtle hover:bg-surface-sunken hover:text-ink'),
              )}
            >
              <Heart className={cn('size-4', person.favorite && 'fill-current')} aria-hidden="true" />
            </button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  aria-label={`More for ${displayName(person)}`}
                  className={cn(
                    CORNER,
                    REVEAL,
                    'right-1 text-ink-muted hover:bg-surface-sunken hover:text-ink data-[state=open]:bg-surface-sunken sm:right-1.5',
                  )}
                >
                  <MoreHorizontal className="size-4" aria-hidden="true" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-52">
                <DropdownMenuItem onSelect={() => actions.onDialog('name', person)}>
                  <Pencil aria-hidden="true" /> {person.name ? 'Rename' : 'Add a name'}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => actions.onFavorite(person)}>
                  <Heart aria-hidden="true" />{' '}
                  {person.favorite ? 'Remove from favourites' : 'Add to favourites'}
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => actions.onDialog('relationships', person)}>
                  <Tags aria-hidden="true" /> Relationships…
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => actions.onDialog('cover', person)}>
                  <ImageUp aria-hidden="true" /> Choose cover…
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={() => actions.onDialog('merge', person)}>
                  <Users aria-hidden="true" /> Same person as…
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => actions.onHide(person)}>
                  {person.hidden ? <Eye aria-hidden="true" /> : <EyeOff aria-hidden="true" />}
                  {person.hidden ? 'Show in People' : 'Hide from People'}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </>
        )}
      </div>
    </li>
  );
});
