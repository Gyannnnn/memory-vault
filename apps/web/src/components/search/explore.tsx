'use client';

/* eslint-disable @next/next/no-img-element -- presigned S3 WebP derivatives, already sized */
import type { AssetTile, ExploreCollection, ExploreResponse } from '@memory-vault/shared';
import {
  ChevronRight,
  FileText,
  Film,
  Heart,
  type LucideIcon,
  Camera,
  Images,
  MessageCircle,
  Smartphone,
} from 'lucide-react';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { MediaTile } from '@/components/media/media-tile';
import { FaceThumb } from '@/components/people/face-thumb';
import { Skeleton } from '@/components/ui/skeleton';

const COLLECTIONS: Record<ExploreCollection, { label: string; icon: LucideIcon }> = {
  favorites: { label: 'Favourites', icon: Heart },
  videos: { label: 'Videos', icon: Film },
  screenshots: { label: 'Screenshots', icon: Smartphone },
  whatsapp: { label: 'WhatsApp', icon: MessageCircle },
  documents: { label: 'Documents', icon: FileText },
  camera: { label: 'Camera', icon: Camera },
};

const items = (count: number) => `${count.toLocaleString()} ${count === 1 ? 'item' : 'items'}`;

const GRID = 'grid grid-cols-2 gap-x-3 gap-y-5 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6';
/** One swipeable row on a phone, a grid from `sm` up. */
const SHELF =
  '-mx-4 flex snap-x snap-mandatory scroll-px-4 gap-3 overflow-x-auto px-4 pb-1 [scrollbar-width:none] sm:mx-0 sm:grid sm:snap-none sm:gap-x-3 sm:gap-y-5 sm:overflow-visible sm:px-0';
const SHELF_ITEM = 'w-[42%] shrink-0 snap-start sm:w-auto';

function Group({
  title,
  link,
  children,
}: {
  title: string;
  link?: { href: string; label: string };
  children: ReactNode;
}) {
  return (
    <section aria-label={title}>
      <div className="mb-3 flex items-baseline justify-between gap-4">
        <h2 className="text-md font-medium">{title}</h2>
        {link && (
          <Link
            href={link.href}
            className="inline-flex min-h-9 items-center gap-0.5 rounded-sm text-sm text-ink-muted hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
          >
            {link.label}
            <ChevronRight className="size-4" aria-hidden="true" />
          </Link>
        )}
      </div>
      {children}
    </section>
  );
}

/** A way in, with a photo from it: a place, a year or a collection. */
function Card({
  title,
  detail,
  cover,
  icon: Icon = Images,
  className,
  onClick,
}: {
  title: string;
  detail: string;
  cover: AssetTile | null;
  icon?: LucideIcon;
  className?: string;
  onClick: () => void;
}) {
  return (
    <li className={className}>
      <button
        type="button"
        onClick={onClick}
        className="group block w-full rounded-lg text-left focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-focus"
      >
        <span className="relative grid aspect-[4/3] place-items-center overflow-hidden rounded-lg bg-surface-sunken ring-1 ring-border/60 ring-inset">
          {cover?.thumb ? (
            <img
              src={cover.thumb.sm}
              srcSet={`${cover.thumb.sm} 400w, ${cover.thumb.md} 1080w`}
              sizes="(min-width: 1280px) 16vw, (min-width: 768px) 24vw, (min-width: 640px) 32vw, 48vw"
              alt=""
              loading="lazy"
              decoding="async"
              className="size-full object-cover transition-transform duration-(--duration-slow) group-hover:scale-[1.03] motion-reduce:group-hover:scale-100"
            />
          ) : (
            <Icon className="size-7 text-ink-subtle" strokeWidth={1.6} aria-hidden="true" />
          )}
        </span>
        <span className="mt-2 block truncate text-sm font-medium">{title}</span>
        <span className="block truncate text-xs text-ink-muted tabular-nums">{detail}</span>
      </button>
    </li>
  );
}

export function ExploreSkeleton() {
  return (
    <div className="space-y-10" aria-label="Loading">
      <div className="flex gap-5 overflow-hidden">
        {Array.from({ length: 8 }, (_, index) => (
          <Skeleton key={index} className="size-20 shrink-0 rounded-full" />
        ))}
      </div>
      <div className={GRID}>
        {Array.from({ length: 6 }, (_, index) => (
          <Skeleton key={index} className="aspect-[4/3] rounded-lg" />
        ))}
      </div>
    </div>
  );
}

/**
 * The Search page before anything is typed: people, places, collections and years, each
 * with a photo, and the latest uploads. Choosing one searches for it.
 */
export function Explore({
  data,
  onPerson,
  onPlace,
  onYear,
  onCollection,
  onOpen,
}: {
  data: ExploreResponse;
  onPerson: (id: string) => void;
  onPlace: (ids: number[]) => void;
  onYear: (year: number) => void;
  onCollection: (key: ExploreCollection) => void;
  onOpen: (id: string) => void;
}) {
  const empty =
    data.people.length +
      data.places.length +
      data.collections.length +
      data.years.length +
      data.recent.length ===
    0;
  if (empty) {
    return (
      <p className="py-16 text-center text-sm text-ink-muted">
        Nothing to search yet. Photos you upload appear here.
      </p>
    );
  }

  return (
    <div className="space-y-10">
      {data.people.length > 0 && (
        <Group title="People" link={{ href: '/people', label: 'All people' }}>
          <ul className="-mx-1 flex gap-4 overflow-x-auto px-1 pb-1 [scrollbar-width:thin]">
            {data.people.map((person) => (
              <li key={person.id} className="w-20 shrink-0">
                <button
                  type="button"
                  onClick={() => onPerson(person.id)}
                  className="group flex w-full flex-col items-center rounded-lg text-center focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-focus"
                >
                  <FaceThumb
                    crop={person.cover}
                    eager
                    className="size-20 transition-transform duration-(--duration-fast) group-hover:scale-[1.04] motion-reduce:group-hover:scale-100"
                  />
                  <span
                    className={
                      person.name
                        ? 'mt-2 line-clamp-2 text-sm font-medium break-words'
                        : 'mt-2 text-sm text-ink-muted'
                    }
                  >
                    {person.name ?? 'Not named'}
                  </span>
                  <span className="text-xs text-ink-subtle tabular-nums">
                    {person.count.toLocaleString()}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </Group>
      )}

      {data.places.length > 0 && (
        <Group title="Places" link={{ href: '/map', label: 'Map' }}>
          <ul className={`${SHELF} sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6`}>
            {data.places.map((place) => (
              <Card
                className={SHELF_ITEM}
                key={place.ids.join(',')}
                title={place.name}
                detail={[place.admin1, items(place.count)].filter(Boolean).join(' · ')}
                cover={place.cover}
                onClick={() => onPlace(place.ids)}
              />
            ))}
          </ul>
        </Group>
      )}

      {data.collections.length > 0 && (
        <Group title="Categories">
          <ul className={`${SHELF} sm:grid-cols-3 md:grid-cols-6`}>
            {data.collections.map((collection) => (
              <Card
                className={SHELF_ITEM}
                key={collection.key}
                title={COLLECTIONS[collection.key].label}
                detail={items(collection.count)}
                cover={collection.cover}
                icon={COLLECTIONS[collection.key].icon}
                onClick={() => onCollection(collection.key)}
              />
            ))}
          </ul>
        </Group>
      )}

      {data.years.length > 0 && (
        <Group title="Years">
          <ul className={`${SHELF} sm:grid-cols-4 md:grid-cols-6 xl:grid-cols-8`}>
            {data.years.map((year) => (
              <Card
                className={SHELF_ITEM}
                key={year.year}
                title={String(year.year)}
                detail={items(year.count)}
                cover={year.cover}
                onClick={() => onYear(year.year)}
              />
            ))}
          </ul>
        </Group>
      )}

      {data.recent.length > 0 && (
        <Group title="Recently added">
          <ul className="grid grid-cols-3 gap-1 sm:grid-cols-4 md:grid-cols-6">
            {data.recent.map((tile) => (
              <li key={tile.id} className="aspect-square">
                <MediaTile
                  tile={tile}
                  sizes="(min-width: 768px) 16vw, (min-width: 640px) 25vw, 33vw"
                  onOpen={onOpen}
                />
              </li>
            ))}
          </ul>
        </Group>
      )}
    </div>
  );
}
