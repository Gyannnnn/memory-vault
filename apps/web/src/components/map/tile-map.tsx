'use client';

import 'leaflet/dist/leaflet.css';
import './tile-map.css';
import L from 'leaflet';
import { useEffect, useMemo, useRef } from 'react';
import Supercluster, { type ClusterProperties } from 'supercluster';
import { normaliseBbox, RASTER, type MapEngineProps } from './map-common';

/** Leaflet's zoom levels are 256 px tiles: one more than MapLibre's for the same view. */
const LEVEL_OFFSET = 1;
const MAX_ZOOM = RASTER.maxZoom;

type PointProps = { id: string; video: number };

/** Clusters sized like the vector map's: by how many photos they hold. */
function clusterSize(count: number): number {
  return count >= 2500 ? 60 : count >= 250 ? 48 : count >= 25 ? 38 : 30;
}

const abbreviate = (count: number) =>
  count >= 10_000
    ? `${Math.round(count / 1000)}k`
    : count >= 1000
      ? `${(count / 1000).toFixed(1)}k`
      : `${count}`;

/**
 * The simple map: picture tiles drawn by the browser itself, with no WebGL, for when the
 * vector map can't run. Same clusters, same panel; markers are real buttons, so Tab and Enter
 * reach them.
 */
export default function TileMap({ points, view, dark, onArea, onView, onOpen }: MapEngineProps) {
  const container = useRef<HTMLDivElement>(null);
  const mapRef = useRef<L.Map | null>(null);
  const markers = useRef<L.LayerGroup | null>(null);
  const tiles = useRef<L.TileLayer | null>(null);
  // The latest callbacks, for Leaflet's listeners that are set up once.
  const handlers = useRef({ onArea, onView, onOpen });
  useEffect(() => {
    handlers.current = { onArea, onView, onOpen };
  }, [onArea, onView, onOpen]);

  const index = useMemo(() => {
    const clusters = new Supercluster<PointProps>({ radius: 48, maxZoom: 16 });
    clusters.load(
      points.map(([id, latitude, longitude, video]) => ({
        type: 'Feature' as const,
        geometry: { type: 'Point' as const, coordinates: [longitude, latitude] },
        properties: { id, video },
      })),
    );
    return clusters;
  }, [points]);

  // The map itself, once.
  useEffect(() => {
    const element = container.current;
    if (!element) return;
    const map = L.map(element, {
      zoomControl: false,
      worldCopyJump: true,
      minZoom: 1,
      maxZoom: MAX_ZOOM,
      zoomSnap: 1,
    });
    map.attributionControl.setPrefix(false);
    L.control.zoom({ position: 'topright' }).addTo(map);
    if ('bounds' in view) {
      const [west, south, east, north] = view.bounds;
      map.fitBounds(
        [
          [south, west],
          [north, east],
        ],
        { padding: [view.padding, view.padding], maxZoom: view.maxZoom + LEVEL_OFFSET },
      );
    } else {
      map.setView([view.latitude, view.longitude], Math.round(view.zoom) + LEVEL_OFFSET);
    }
    markers.current = L.layerGroup().addTo(map);
    mapRef.current = map;
    return () => {
      map.remove();
      mapRef.current = null;
      markers.current = null;
      tiles.current = null;
    };
    // Only the first view: later changes must not move the map under the user.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The tiles, toned to the theme.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    if (!tiles.current) {
      tiles.current = L.tileLayer(RASTER.url, {
        attribution: RASTER.attribution,
        maxZoom: MAX_ZOOM,
      }).addTo(map);
    }
    map.getPane('tilePane')!.style.filter = dark ? RASTER.filter.dark : RASTER.filter.light;
  }, [dark]);

  // Clusters for what is on screen, redrawn after every move.
  useEffect(() => {
    const map = mapRef.current;
    const layer = markers.current;
    if (!map || !layer) return;

    const draw = () => {
      const bounds = map.getBounds();
      const bbox = normaliseBbox(bounds.getWest(), bounds.getSouth(), bounds.getEast(), bounds.getNorth());
      const zoom = map.getZoom();
      layer.clearLayers();
      // Supercluster's zoom is MapLibre's (512 px tiles).
      for (const feature of index.getClusters(bbox, Math.max(0, Math.round(zoom) - LEVEL_OFFSET))) {
        const [longitude, latitude] = feature.geometry.coordinates as [number, number];
        const properties = feature.properties as Partial<ClusterProperties> & Partial<PointProps>;
        if (properties.cluster) {
          const count = properties.point_count ?? 0;
          const size = clusterSize(count);
          const marker = L.marker([latitude, longitude], {
            icon: L.divIcon({
              className: 'tile-map-cluster',
              html: `<span>${abbreviate(count)}</span>`,
              iconSize: [size, size],
            }),
            keyboard: true,
            title: `${count.toLocaleString()} photos here: zoom in`,
          });
          marker.on('click', () => {
            const expansion = index.getClusterExpansionZoom(properties.cluster_id!);
            map.flyTo([latitude, longitude], Math.min(expansion + LEVEL_OFFSET, MAX_ZOOM - 1), {
              duration: 0.4,
            });
          });
          layer.addLayer(marker);
          marker.getElement()?.setAttribute('role', 'button');
          marker.getElement()?.setAttribute('aria-label', `${count.toLocaleString()} photos here: zoom in`);
        } else {
          const label = properties.video ? 'Open this video' : 'Open this photo';
          const marker = L.marker([latitude, longitude], {
            icon: L.divIcon({ className: 'tile-map-point', iconSize: [18, 18] }),
            keyboard: true,
            title: label,
          });
          marker.on('click', () => handlers.current.onOpen(String(properties.id)));
          layer.addLayer(marker);
          marker.getElement()?.setAttribute('role', 'button');
          marker.getElement()?.setAttribute('aria-label', label);
        }
      }
      handlers.current.onArea(bbox);
      const center = map.getCenter();
      handlers.current.onView({ latitude: center.lat, longitude: center.lng, zoom: zoom - LEVEL_OFFSET });
    };

    draw();
    map.on('moveend', draw);
    return () => {
      map.off('moveend', draw);
    };
  }, [index]);

  return <div ref={container} className="tile-map isolate size-full" />;
}
