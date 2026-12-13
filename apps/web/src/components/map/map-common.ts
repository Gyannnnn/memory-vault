import type { MapPointsResponse } from '@memory-vault/shared';

/** west, south, east, north in degrees */
export type Bbox = [number, number, number, number];

/**
 * Where a map opens. Zoom is in MapLibre's levels (512 px tiles); a 256 px tile map such as
 * Leaflet is one level higher for the same view.
 */
export type MapView =
  { latitude: number; longitude: number; zoom: number } | { bounds: Bbox; padding: number; maxZoom: number };

/** What the vector map and the simple map both need from the page. */
export interface MapEngineProps {
  points: MapPointsResponse['points'];
  view: MapView;
  dark: boolean;
  /** The area on screen, after each move. */
  onArea: (bbox: Bbox) => void;
  /** Where the map is, so the other kind of map can open at the same place. */
  onView: (view: { latitude: number; longitude: number; zoom: number }) => void;
  onOpen: (id: string) => void;
}

/** Map bounds can run past ±180° when the world wraps; the API wants plain degrees. */
export function normaliseBbox(west: number, south: number, east: number, north: number): Bbox {
  const s = Math.max(-90, south);
  const n = Math.min(90, north);
  if (east - west >= 360) return [-180, s, 180, n];
  const wrap = (lng: number) => ((((lng + 180) % 360) + 360) % 360) - 180;
  const round = (value: number) => Math.round(value * 1e5) / 1e5;
  return [round(wrap(west)), round(s), round(wrap(east)), round(n)];
}

/**
 * Whether this browser can draw the vector map right now. MapLibre needs WebGL2, which
 * Chrome, Edge and Brave turn off after their graphics process crashes (on Linux often after
 * sleep), until the browser is restarted.
 */
export function canUseWebGL2(): boolean {
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2');
    if (!gl) return false;
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return true;
  } catch {
    return false;
  }
}

/**
 * Raster tiles for the simple map and for still maps: OpenStreetMap's own tile server. No key or
 * account; the browser fetches only the area shown (with its usual Referer, as the tile usage
 * policy asks) and no photo or position is sent. Only one style exists, so the app tones it
 * down to sit with its colours, and turns it dark with a filter.
 */
export const RASTER = {
  url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
  attribution:
    '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap</a> contributors',
  credit: 'Map © OpenStreetMap contributors',
  maxZoom: 19,
  filter: {
    light: 'saturate(0.55) brightness(1.03)',
    dark: 'invert(1) hue-rotate(180deg) brightness(0.92) contrast(0.88) saturate(0.45)',
  },
} as const;

export function rasterTileUrl(z: number, x: number, y: number): string {
  return RASTER.url.replace('{z}', String(z)).replace('{x}', String(x)).replace('{y}', String(y));
}

/** Web Mercator: a position in pixels of the whole world at this zoom (256 px tiles). */
export function worldPixel(latitude: number, longitude: number, zoom: number): { x: number; y: number } {
  const size = 256 * 2 ** zoom;
  const lat = Math.max(-85.05112878, Math.min(85.05112878, latitude));
  const sin = Math.sin((lat * Math.PI) / 180);
  return {
    x: ((longitude + 180) / 360) * size,
    y: (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * size,
  };
}
