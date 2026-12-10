'use client';

import type { LockedFileSummary } from '@memory-vault/shared';
import type { FolderKeys } from '@memory-vault/shared/locked';
import { useEffect, useReducer } from 'react';
import { errorMessage } from '@/lib/api';
import { openEntry, thumbnailUrl } from '@/lib/locked/open';
import { useLocked, type OpenedTile } from './locked-provider';

/** Thumbnails fetched and decrypted at once. */
const AT_ONCE = 4;

/**
 * Decrypts each file's details and thumbnail, a few at a time, into the provider's cache (so
 * coming back to the folder shows them at once). Returns a lookup by file id.
 */
export function useOpened(keys: FolderKeys, files: LockedFileSummary[] | undefined) {
  const { opened, version } = useLocked();
  const [, rerender] = useReducer((count: number) => count + 1, 0);

  useEffect(() => {
    if (!files) return;
    const cache = opened();
    const waiting = files.filter((file) => !cache.has(file.id));
    if (waiting.length === 0) return;
    const controller = new AbortController();
    let frame = 0;
    // One render per frame, however many thumbnails finish in it.
    const changed = () => {
      if (!frame)
        frame = requestAnimationFrame(() => {
          frame = 0;
          rerender();
        });
    };
    const work = async () => {
      for (let next = waiting.shift(); next && !controller.signal.aborted; next = waiting.shift()) {
        const file = next;
        let tile: OpenedTile;
        try {
          const entry = await openEntry(keys, file);
          let thumb: string | null = null;
          let problem: string | null = null;
          try {
            thumb = await thumbnailUrl(file, entry, controller.signal);
          } catch (error) {
            if (controller.signal.aborted) return;
            problem = `Its thumbnail couldn’t be shown: ${errorMessage(error)}`;
          }
          tile = { file: entry, thumb, problem };
        } catch (error) {
          tile = { file: null, thumb: null, problem: `It couldn’t be decrypted: ${errorMessage(error)}` };
        }
        if (controller.signal.aborted) {
          if (tile.thumb) URL.revokeObjectURL(tile.thumb);
          return;
        }
        cache.set(file.id, tile);
        changed();
      }
    };
    for (let worker = 0; worker < AT_ONCE; worker += 1) void work();
    return () => {
      controller.abort();
      cancelAnimationFrame(frame);
    };
  }, [keys, files, opened, version]);

  return (fileId: string) => opened().get(fileId);
}
