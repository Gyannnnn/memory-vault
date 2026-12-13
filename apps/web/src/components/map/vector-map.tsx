'use client';

import 'maplibre-gl/dist/maplibre-gl.css';
import './maplibre';
import type { FeatureCollection, Point } from 'geojson';
import type { GeoJSONSource } from 'maplibre-gl';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Layer,
  Map,
  NavigationControl,
  Source,
  type ErrorEvent,
  type MapLayerMouseEvent,
  type MapRef,
} from 'react-map-gl/maplibre';
import { Skeleton } from '@/components/ui/skeleton';
import { normaliseBbox, type MapEngineProps } from './map-common';
import { MAP_STYLES, tokenColor } from './map-styles';

/** How long a lost graphics context may take to come back before the simple map takes over. */
const RESTORE_WAIT_MS = 4000;
/** How long the map style may take to arrive before the simple map takes over. */
const STYLE_WAIT_MS = 15_000;

/** Why the vector map can't be shown: no graphics acceleration, or its tile server didn't answer. */
export type Unavailable = 'graphics' | 'network';

/** A failed download reported by MapLibre (its AJAXError). */
function failedUrl(error: unknown): string | null {
  if (typeof error !== 'object' || error === null) return null;
  const { url, status } = error as { url?: unknown; status?: unknown };
  return typeof url === 'string' && typeof status === 'number' ? url : null;
}

/** Single tiles, icons and label fonts can fail on their own; the map still works without them. */
const MINOR_RESOURCE = /\.(pbf|mvt|png|webp|json)(\?|$)|\/fonts\/|\/sprites?\//;

/** The vector map (MapLibre, WebGL2): crisp at every zoom. */
export default function VectorMap({
  points,
  view,
  dark,
  onArea,
  onView,
  onOpen,
  onUnavailable,
}: MapEngineProps & {
  /** It can't be shown: no WebGL2 or a graphics context lost for good, or no map style. */
  onUnavailable: (reason: Unavailable) => void;
}) {
  const mapRef = useRef<MapRef>(null);
  const restoreTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const styleReady = useRef(false);
  const [colors, setColors] = useState<{ primary: string; onPrimary: string; surface: string } | null>(null);

  // Paint colours come from the design tokens of the current theme.
  useEffect(() => {
    const frame = requestAnimationFrame(() =>
      setColors({
        primary: tokenColor('primary'),
        onPrimary: tokenColor('on-primary'),
        surface: tokenColor('surface'),
      }),
    );
    return () => cancelAnimationFrame(frame);
  }, [dark]);

  useEffect(() => () => clearTimeout(restoreTimer.current), []);

  // No style after a while (offline, or the tile server is down): an empty map helps nobody.
  useEffect(() => {
    const timer = setTimeout(() => styleReady.current || onUnavailable('network'), STYLE_WAIT_MS);
    return () => clearTimeout(timer);
  }, [onUnavailable]);

  const geojson = useMemo<FeatureCollection<Point>>(
    () => ({
      type: 'FeatureCollection',
      features: points.map(([id, latitude, longitude, video]) => ({
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [longitude, latitude] },
        properties: { id, video },
      })),
    }),
    [points],
  );

  const initialViewState = useMemo(
    () =>
      'bounds' in view
        ? { bounds: view.bounds, fitBoundsOptions: { padding: view.padding, maxZoom: view.maxZoom } }
        : view,
    // Only the first view: later changes must not move the map under the user.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const onMoveEnd = useCallback(() => {
    const map = mapRef.current;
    if (!map) return;
    const bounds = map.getBounds();
    onArea(normaliseBbox(bounds.getWest(), bounds.getSouth(), bounds.getEast(), bounds.getNorth()));
    const center = map.getCenter();
    onView({ latitude: center.lat, longitude: center.lng, zoom: map.getZoom() });
  }, [onArea, onView]);

  const onClick = useCallback(
    (event: MapLayerMouseEvent) => {
      const feature = event.features?.[0];
      const map = mapRef.current;
      if (!feature || !map || feature.geometry.type !== 'Point') return;
      const [longitude, latitude] = feature.geometry.coordinates as [number, number];
      if (feature.properties?.cluster) {
        const source = map.getSource<GeoJSONSource>('photos');
        void source
          ?.getClusterExpansionZoom(feature.properties.cluster_id as number)
          .then((zoom) =>
            map.easeTo({ center: [longitude, latitude], zoom: Math.min(zoom, 18), duration: 400 }),
          );
      } else {
        onOpen(String(feature.properties?.id));
      }
    },
    [onOpen],
  );

  const onError = useCallback(
    (event: ErrorEvent) => {
      // No WebGL2 when the map starts, or a lost context that couldn't be made again.
      if (event.error?.name === 'GPUInitializationError') return onUnavailable('graphics');
      // The style, or the index of the base map's tiles, didn't download: the map would stay empty.
      const url = failedUrl(event.error);
      if (url && !MINOR_RESOURCE.test(url)) return onUnavailable('network');
      if (!url) console.error(event.error);
    },
    [onUnavailable],
  );

  const onLoad = useCallback(() => {
    onMoveEnd();
    const map = mapRef.current?.getMap();
    // The browser can take the graphics context away (its GPU process restarted); MapLibre
    // rebuilds the map when it comes back. If it doesn't, switch to the simple map.
    map?.on('webglcontextlost', () => {
      clearTimeout(restoreTimer.current);
      restoreTimer.current = setTimeout(() => onUnavailable('graphics'), RESTORE_WAIT_MS);
    });
    map?.on('webglcontextrestored', () => clearTimeout(restoreTimer.current));
  }, [onMoveEnd, onUnavailable]);

  if (!colors) return <Skeleton className="size-full rounded-none" />;
  return (
    <Map
      ref={mapRef}
      initialViewState={initialViewState}
      mapStyle={dark ? MAP_STYLES.dark : MAP_STYLES.light}
      interactiveLayerIds={['clusters', 'points']}
      onClick={onClick}
      onLoad={onLoad}
      onMoveEnd={onMoveEnd}
      onError={onError}
      onStyleData={() => {
        styleReady.current = true;
      }}
      cursor="auto"
      style={{ width: '100%', height: '100%' }}
      attributionControl={{ compact: true }}
    >
      <NavigationControl position="top-right" showCompass={false} />
      <Source id="photos" type="geojson" data={geojson} cluster clusterRadius={48} clusterMaxZoom={16}>
        <Layer
          id="clusters"
          type="circle"
          filter={['has', 'point_count']}
          paint={{
            'circle-color': colors.primary,
            'circle-opacity': 0.92,
            'circle-radius': ['step', ['get', 'point_count'], 15, 25, 19, 250, 24, 2500, 30],
            'circle-stroke-width': 3,
            'circle-stroke-color': colors.surface,
          }}
        />
        <Layer
          id="cluster-count"
          type="symbol"
          filter={['has', 'point_count']}
          layout={{
            'text-field': ['get', 'point_count_abbreviated'],
            'text-font': ['Noto Sans Regular'],
            'text-size': 12,
            'text-allow-overlap': true,
          }}
          paint={{ 'text-color': colors.onPrimary }}
        />
        <Layer
          id="points"
          type="circle"
          filter={['!', ['has', 'point_count']]}
          paint={{
            'circle-color': colors.primary,
            'circle-radius': 7,
            'circle-stroke-width': 2.5,
            'circle-stroke-color': colors.surface,
          }}
        />
      </Source>
    </Map>
  );
}
