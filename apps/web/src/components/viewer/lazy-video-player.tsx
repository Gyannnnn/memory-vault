'use client';

import { Loader2 } from 'lucide-react';
import dynamic from 'next/dynamic';

/**
 * The video player (vidstack and hls.js, about 230 KB compressed) loads the first time a video
 * is opened, not with every page that shows a grid.
 */
export const VideoPlayer = dynamic(() => import('./video-player').then((module) => module.VideoPlayer), {
  ssr: false,
  loading: () => (
    <Loader2
      className="m-auto size-6 animate-spin text-ink-muted motion-reduce:animate-none"
      aria-label="Loading the player"
    />
  ),
});
