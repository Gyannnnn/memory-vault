'use client';

/* eslint-disable @next/next/no-img-element -- presigned S3 WebP derivatives */
import type { AlbumList, MediaUrls } from '@memory-vault/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { BookImage, Heart, Plane, Plus } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { toast } from 'sonner';
import { PageHeader } from '@/components/page-header';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { errorMessage } from '@/lib/api';
import { formatWallDays } from '@/lib/format';
import { libraryQueries } from '@/lib/library';
import { albums, trips } from '@/lib/organise';
import { AlbumNameDialog } from './album-name-dialog';
import { OwnerOnly } from '@/components/access/access';
import { HomeDialog } from './home-dialog';

const items = (count: number) => `${count.toLocaleString()} ${count === 1 ? 'item' : 'items'}`;

function AlbumCard({
  href,
  name,
  detail,
  cover,
  empty: Empty,
}: {
  href: string;
  name: string;
  detail: string;
  cover: MediaUrls | null;
  empty: typeof BookImage;
}) {
  return (
    <li>
      <Link
        href={href}
        className="group block rounded-lg outline-none focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-focus"
      >
        <span className="relative grid aspect-square place-items-center overflow-hidden rounded-lg bg-surface-sunken ring-1 ring-border/60 ring-inset">
          {cover ? (
            <img
              src={cover.md}
              alt=""
              loading="lazy"
              className="size-full object-cover transition-transform duration-(--duration-slow) group-hover:scale-[1.03] motion-reduce:group-hover:scale-100"
            />
          ) : (
            <Empty className="size-7 text-ink-subtle" strokeWidth={1.6} aria-hidden="true" />
          )}
        </span>
        <span className="mt-2 line-clamp-2 text-sm font-medium break-words">{name}</span>
        <span className="block truncate text-xs text-ink-muted tabular-nums">{detail}</span>
      </Link>
    </li>
  );
}

export function AlbumsView() {
  const list = useQuery(libraryQueries.albums());
  const queryClient = useQueryClient();
  const router = useRouter();
  const [creating, setCreating] = useState(false);
  const count = list.data?.albums.length;

  return (
    <>
      <PageHeader
        title="Albums"
        description={
          count === undefined ? undefined : `${count.toLocaleString()} ${count === 1 ? 'album' : 'albums'}`
        }
        actions={
          <OwnerOnly>
            <Button size="sm" onClick={() => setCreating(true)}>
              <Plus aria-hidden="true" /> New album
            </Button>
          </OwnerOnly>
        }
      />

      <div className="px-4 py-6 sm:px-8">
        {list.isPending ? (
          <ul
            className="grid grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6"
            aria-label="Loading albums"
          >
            {Array.from({ length: 6 }, (_, index) => (
              <li key={index}>
                <Skeleton className="aspect-square rounded-lg" />
                <Skeleton className="mt-2 h-4 w-2/3" />
              </li>
            ))}
          </ul>
        ) : list.isError ? (
          <div role="alert" className="py-16 text-center">
            <p className="font-medium">Your albums couldn’t be loaded</p>
            <button
              type="button"
              onClick={() => void list.refetch()}
              className="mt-3 min-h-11 text-sm font-medium underline underline-offset-4"
            >
              Try again
            </button>
          </div>
        ) : (
          <>
            <ul className="grid grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6">
              <AlbumCard
                href="/albums/favorites"
                name="Favourites"
                detail={items(list.data.favorites.count)}
                cover={list.data.favorites.cover}
                empty={Heart}
              />
              {list.data.albums.map((album) => (
                <AlbumCard
                  key={album.id}
                  href={`/albums/${album.id}`}
                  name={album.name}
                  detail={items(album.count)}
                  cover={album.cover}
                  empty={BookImage}
                />
              ))}
            </ul>
            {list.data.albums.length === 0 && (
              <p className="mt-10 max-w-sm text-sm text-ink-muted">
                Select photos in Photos, Search or Folders, then choose Add to album.
              </p>
            )}
            <Trips list={list.data} />
          </>
        )}
      </div>

      <AlbumNameDialog
        open={creating}
        onOpenChange={setCreating}
        title="New album"
        submitLabel="Create"
        onSubmit={async (name) => {
          const album = await albums.create(queryClient, name);
          setCreating(false);
          router.push(`/albums/${album.id}`);
        }}
      />
    </>
  );
}

/** Trips found in the library, and where home is. */
function Trips({ list }: { list: AlbumList }) {
  const queryClient = useQueryClient();
  const [choosing, setChoosing] = useState(false);
  if (!list.home) return null;
  const home = list.home;
  return (
    <section aria-labelledby="trips" className="mt-12 border-t pt-6">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 id="trips" className="text-base font-medium">
          Trips
          {list.trips.length > 0 && (
            <span className="font-normal text-ink-muted tabular-nums">
              {' '}
              · {list.trips.length.toLocaleString()}
            </span>
          )}
        </h2>
        <p className="text-sm text-ink-muted">
          Home: <span className="text-ink">{home.place.name}</span>
          <OwnerOnly>
            <span aria-hidden="true"> · </span>
            <button
              type="button"
              onClick={() => setChoosing(true)}
              className="-my-2 min-h-11 rounded-sm font-medium text-ink underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-focus sm:min-h-0"
            >
              Change<span className="sr-only"> home</span>
            </button>
          </OwnerOnly>
        </p>
      </div>
      {list.trips.length > 0 ? (
        <ul className="mt-5 grid grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6">
          {list.trips.map((trip) => (
            <AlbumCard
              key={trip.id}
              href={`/albums/${trip.id}`}
              name={trip.name}
              detail={
                trip.trip
                  ? `${formatWallDays(trip.trip.start, trip.trip.end)} · ${items(trip.count)}`
                  : items(trip.count)
              }
              cover={trip.cover}
              empty={Plane}
            />
          ))}
        </ul>
      ) : (
        <p className="mt-3 max-w-md text-sm text-ink-muted">
          No trips yet. Time spent more than 100 km from home becomes a trip here on its own, until a photo at
          home or a week without photos.
        </p>
      )}
      <HomeDialog
        home={home}
        open={choosing}
        onOpenChange={setChoosing}
        onPick={async (placeId) => {
          try {
            const next = await trips.setHome(queryClient, placeId);
            toast.success(`Home is ${next.home?.place.name ?? 'set'}`, {
              description: `${next.trips.length.toLocaleString()} ${next.trips.length === 1 ? 'trip' : 'trips'} from there.`,
            });
            setChoosing(false);
          } catch (error) {
            toast.error('Home wasn’t changed', { description: errorMessage(error) });
            throw error;
          }
        }}
      />
    </section>
  );
}
