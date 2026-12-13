/* eslint-disable @next/next/no-img-element -- map tiles from the tile server, drawn as they are */
'use client';

import { useLayoutEffect, useRef, useState } from 'react';
import { RASTER, rasterTileUrl, worldPixel } from './map-common';

const TILE = 256;

/**
 * A still map with a pin: where a photo was taken. Plain map pictures around the point, so it
 * needs no WebGL and no map library, and always shows the place of the photo on screen.
 */
export function StaticMap({
  latitude,
  longitude,
  dark,
  zoom = 12,
}: {
  latitude: number;
  longitude: number;
  dark: boolean;
  zoom?: number;
}) {
  const frame = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 400, height: 160 });

  useLayoutEffect(() => {
    const element = frame.current;
    if (!element) return;
    const measure = () => setSize({ width: element.clientWidth, height: element.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // The tiles that cover the frame with the point in its middle.
  const { x, y } = worldPixel(latitude, longitude, zoom);
  const count = 2 ** zoom;
  const halfWidth = size.width / 2 + 1;
  const halfHeight = size.height / 2 + 1;
  const tiles: { key: string; tx: number; ty: number; left: number; top: number }[] = [];
  for (let ty = Math.floor((y - halfHeight) / TILE); ty <= Math.floor((y + halfHeight) / TILE); ty += 1) {
    if (ty < 0 || ty >= count) continue;
    for (let tx = Math.floor((x - halfWidth) / TILE); tx <= Math.floor((x + halfWidth) / TILE); tx += 1) {
      tiles.push({
        key: `${tx}/${ty}`,
        tx: ((tx % count) + count) % count,
        ty,
        left: tx * TILE - x,
        top: ty * TILE - y,
      });
    }
  }

  return (
    <div ref={frame} className="relative size-full overflow-hidden bg-surface-sunken" aria-hidden="true">
      <div
        className="absolute top-1/2 left-1/2"
        style={{ filter: dark ? RASTER.filter.dark : RASTER.filter.light }}
      >
        {tiles.map((tile) => (
          <img
            key={tile.key}
            src={rasterTileUrl(zoom, tile.tx, tile.ty)}
            width={TILE}
            height={TILE}
            alt=""
            decoding="async"
            draggable={false}
            className="absolute max-w-none select-none"
            style={{ left: tile.left, top: tile.top }}
          />
        ))}
      </div>
      <svg
        viewBox="0 0 24 32"
        className="absolute top-1/2 left-1/2 h-8 w-6 -translate-x-1/2 -translate-y-full drop-shadow"
      >
        <path
          d="M12 0C5.4 0 0 5.2 0 11.7 0 20.4 12 32 12 32s12-11.6 12-20.3C24 5.2 18.6 0 12 0Z"
          className="fill-primary"
        />
        <circle cx="12" cy="11.5" r="4.5" className="fill-on-primary" />
      </svg>
    </div>
  );
}
