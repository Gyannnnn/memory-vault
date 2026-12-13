'use client';

import type { AssetTile } from '@memory-vault/shared';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { MapPinOff, X } from 'lucide-react';
import dynamic from 'next/dynamic';
import { useSearchParams } from 'next/navigation';
import { useTheme } from 'next-themes';
import { useCallback, useMemo, useRef, useState } from 'react';
import { MediaTile } from '@/components/media/media-tile';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { PhotoViewer } from '@/components/viewer/photo-viewer';
import { usePhotoParam } from '@/components/viewer/use-photo-param';
import { libraryQueries } from '@/lib/library';
import { canUseWebGL2, type Bbox, type MapView } from './map-common';
import type { Unavailable } from './vector-map';

const loadingMap = () => <Skeleton className="size-full rounded-none" />;
// Each kind of map loads only when it is used: MapLibre when the browser has WebGL2, Leaflet when not.
const VectorMap = dynamic(() => import('./vector-map'), { ssr: false, loading: loadingMap });
const TileMap = dynamic(() => import('./tile-map'), { ssr: false, loading: loadingMap });

function AreaPanel({
  items,
  total,
  loading,
  hasMore,
  loadingMore,
  onMore,
  onOpen,
}: {
  items: AssetTile[];
  total: number;
  loading: boolean;
  hasMore: boolean;
  loadingMore: boolean;
  onMore: () => void;
  onOpen: (id: string) => void;
}) {
  return (
    <aside
      aria-label="Photos in this area"
      className="flex h-[42%] shrink-0 flex-col border-t bg-surface md:h-auto md:w-[340px] md:border-t-0 md:border-l"
    >
      <div className="flex h-12 shrink-0 items-center justify-between px-4">
        <h2 className="text-sm font-medium">In this area</h2>
        <p className="text-xs text-ink-subtle tabular-nums" aria-live="polite">
          {loading ? '' : `${total.toLocaleString()} ${total === 1 ? 'item' : 'items'}`}
        </p>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-4">
        {loading ? (
          <div className="grid grid-cols-3 gap-1">
            {Array.from({ length: 12 }, (_, index) => (
              <Skeleton key={index} className="aspect-square rounded-none" />
            ))}
          </div>
        ) : items.length === 0 ? (
          <p className="py-8 text-center text-sm text-ink-muted">No photos here. Zoom out or move the map.</p>
        ) : (
          <>
            <ul className="grid grid-cols-3 gap-1">
              {items.map((item) => (
                <li key={item.id} className="aspect-square">
                  <MediaTile tile={item} sizes="(min-width: 768px) 104px, 33vw" onOpen={onOpen} />
                </li>
              ))}
            </ul>
            {hasMore && (
              <Button variant="outline" className="mt-3 w-full" onClick={onMore} disabled={loadingMore}>
                {loadingMore ? 'Loading…' : 'Show more'}
              </Button>
            )}
          </>
        )}
      </div>
    </aside>
  );
}

const NOTES: Record<Unavailable, { first: string; again: string }> = {
  graphics: {
    first:
      'Graphics acceleration is off in this browser right now. Restarting the browser usually brings the full map back.',
    again: 'Graphics acceleration is still off. Restart the browser, then try again.',
  },
  network: {
    first: 'The detailed map didn’t download. The connection may be slow or offline.',
    again: 'The detailed map still didn’t download. Check the connection, then try again.',
  },
};

/** Says why the map looks simpler, and brings the full map back when it can be shown. */
function SimpleMapNote({
  reason,
  again,
  onRetry,
}: {
  reason: Unavailable;
  again: boolean;
  onRetry: () => boolean;
}) {
  const [open, setOpen] = useState(true);
  const [stillOff, setStillOff] = useState(again);
  if (!open) return null;
  return (
    <div
      role="status"
      className="absolute top-3 left-3 z-[1000] max-w-xs rounded-lg border bg-surface/95 p-3 pr-9 text-sm shadow-md backdrop-blur"
    >
      <p className="font-medium">Simple map</p>
      <p className="mt-0.5 text-ink-muted">{stillOff ? NOTES[reason].again : NOTES[reason].first}</p>
      <Button
        variant="outline"
        size="sm"
        className="mt-2.5"
        onClick={() => {
          if (!onRetry()) setStillOff(true);
        }}
      >
        Try the full map
      </Button>
      <button
        type="button"
        onClick={() => setOpen(false)}
        aria-label="Close this note"
        className="absolute top-1.5 right-1.5 grid size-8 place-items-center rounded-md text-ink-muted hover:bg-surface-sunken hover:text-ink"
      >
        <X className="size-4" aria-hidden="true" />
      </button>
    </div>
  );
}

export default function LibraryMap() {
  const { resolvedTheme } = useTheme();
  const dark = resolvedTheme === 'dark';
  const params = useSearchParams();
  const points = useQuery(libraryQueries.mapPoints());
  const [bbox, setBbox] = useState<Bbox | null>(null);
  const viewer = usePhotoParam();
  const area = useInfiniteQuery({
    ...libraryQueries.search({ bbox: bbox?.join(','), kind: 'photo,video,raw', limit: 60 }),
    enabled: Boolean(bbox),
  });
  const areaItems = useMemo(() => area.data?.pages.flatMap((page) => page.items) ?? [], [area.data]);
  // The vector map needs WebGL2 and its tile server; without either the simple map takes over.
  const [engine, setEngine] = useState<'vector' | 'tiles'>(() => (canUseWebGL2() ? 'vector' : 'tiles'));
  const [fallback, setFallback] = useState<{ reason: Unavailable; again: boolean }>({
    reason: 'graphics',
    again: false,
  });
  const retried = useRef(false);
  // Where the map is now, so switching kinds of map keeps the place.
  const current = useRef<{ latitude: number; longitude: number; zoom: number } | null>(null);
  const [switchedAt, setSwitchedAt] = useState<MapView | null>(null);

  const initialView = useMemo<MapView>(() => {
    const lat = Number(params.get('lat'));
    const lng = Number(params.get('lng'));
    if (params.get('lat') && Number.isFinite(lat) && Number.isFinite(lng)) {
      return { latitude: lat, longitude: lng, zoom: Number(params.get('z')) || 12 };
    }
    const all = points.data?.points ?? [];
    if (all.length === 0) return { latitude: 20, longitude: 0, zoom: 1.5 };
    const lats = all.map((point) => point[1]);
    const lngs = all.map((point) => point[2]);
    return {
      bounds: [Math.min(...lngs), Math.min(...lats), Math.max(...lngs), Math.max(...lats)],
      padding: 64,
      maxZoom: 12,
    };
    // Only the first view: later data or URL changes must not move the map under the user.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [points.isSuccess]);

  const onView = useCallback((view: { latitude: number; longitude: number; zoom: number }) => {
    current.current = view;
  }, []);
  const toSimpleMap = useCallback((reason: Unavailable) => {
    setFallback({ reason, again: retried.current });
    setSwitchedAt(current.current);
    setEngine('tiles');
  }, []);
  const retryFullMap = useCallback(() => {
    if (!canUseWebGL2()) return false;
    retried.current = true;
    setSwitchedAt(current.current);
    setEngine('vector');
    return true;
  }, []);

  if (points.isPending) return <Skeleton className="size-full rounded-none" />;
  if (points.isError) {
    return (
      <div role="alert" className="m-auto p-8 text-center">
        <p className="font-medium">The map couldn’t be loaded</p>
        <p className="mt-1 text-sm text-ink-muted">Check that the API is running, then reload.</p>
      </div>
    );
  }
  if (points.data.points.length === 0) {
    return (
      <div className="m-auto max-w-sm p-8 text-center">
        <span className="mx-auto grid size-12 place-items-center rounded-full bg-surface-sunken text-ink-muted ring-1 ring-border">
          <MapPinOff className="size-5" aria-hidden="true" />
        </span>
        <p className="mt-5 font-medium">No photos with a location yet</p>
        <p className="mt-1.5 text-sm text-ink-muted">
          Photos taken with location turned on appear here once they have been processed.
        </p>
      </div>
    );
  }

  const shared = {
    points: points.data.points,
    view: switchedAt ?? initialView,
    dark,
    onArea: setBbox,
    onView,
    onOpen: viewer.open,
  };
  return (
    <div className="flex min-h-0 flex-1 flex-col md:flex-row">
      <div className="relative min-h-0 min-w-0 flex-1">
        {engine === 'vector' ? (
          <VectorMap key="vector" {...shared} onUnavailable={toSimpleMap} />
        ) : (
          <>
            <TileMap key="tiles" {...shared} />
            <SimpleMapNote reason={fallback.reason} again={fallback.again} onRetry={retryFullMap} />
          </>
        )}
      </div>
      <AreaPanel
        items={areaItems}
        total={area.data?.pages[0]?.total ?? 0}
        loading={area.isPending}
        hasMore={Boolean(area.hasNextPage)}
        loadingMore={area.isFetchingNextPage}
        onMore={() => void area.fetchNextPage()}
        onOpen={viewer.open}
      />
      {viewer.photoId && (
        <PhotoViewer
          items={areaItems}
          currentId={viewer.photoId}
          onShow={viewer.show}
          onClose={viewer.close}
          onNearEdge={(direction) => direction === 'next' && area.hasNextPage && void area.fetchNextPage()}
        />
      )}
    </div>
  );
}
