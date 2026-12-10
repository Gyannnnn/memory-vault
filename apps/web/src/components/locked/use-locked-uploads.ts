'use client';

import type { FolderKeys } from '@memory-vault/shared/locked';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { toast } from 'sonner';
import { errorMessage } from '@/lib/api';
import { uploadLockedFile, type LockedUploadState } from '@/lib/locked/upload';

/** Files encrypted and sent at once. */
const AT_ONCE = 2;

export interface LockedUploadItem {
  id: string;
  file: File;
  state: LockedUploadState;
}

const plural = (count: number, one: string, many = `${one}s`) =>
  `${count.toLocaleString()} ${count === 1 ? one : many}`;

/**
 * The files being added to one unlocked folder. Every file ends in a state that is shown: added,
 * already in the folder, or failed (with why, and a way to try again). Nothing is skipped quietly.
 */
class LockedUploader {
  private items: LockedUploadItem[] = [];
  private readonly listeners = new Set<() => void>();
  private readonly waiting: LockedUploadItem[] = [];
  private running = 0;
  private controller = new AbortController();
  private release: (() => void) | null = null;
  private refresh = 0;
  /** The files since the last summary: what the next one counts. */
  private readonly batch = new Set<string>();

  constructor(
    private readonly keys: FolderKeys,
    private readonly hold: () => () => void,
    private readonly onStored: () => void,
  ) {}

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  snapshot = () => this.items;

  get busy() {
    return this.running > 0 || this.waiting.length > 0;
  }

  add(files: File[]) {
    const added = files.map((file) => ({
      id: crypto.randomUUID(),
      file,
      state: { phase: 'waiting' } as const,
    }));
    this.items = [...this.items, ...added];
    this.waiting.push(...added);
    for (const item of added) this.batch.add(item.id);
    this.changed();
    this.pump();
  }

  retry(id: string) {
    const item = this.items.find((candidate) => candidate.id === id);
    if (!item || item.state.phase !== 'failed') return;
    this.set(id, { phase: 'waiting' });
    this.waiting.push(item);
    this.batch.add(id);
    this.pump();
  }

  /** Forgets the files that are finished; failed ones stay until they are tried again or dismissed. */
  clearFinished() {
    this.items = this.items.filter((item) => !['done', 'exists'].includes(item.state.phase));
    this.changed();
  }

  dismiss(id: string) {
    this.items = this.items.filter((item) => item.id !== id || item.state.phase !== 'failed');
    this.changed();
  }

  /** Leaving the folder (or locking it) stops the uploads; what was sent is kept, to carry on later. */
  stop() {
    const stopped = this.running + this.waiting.length;
    this.controller.abort();
    // A fresh one, should the page be shown again (React mounts twice in development).
    this.controller = new AbortController();
    for (const item of this.waiting)
      this.set(item.id, { phase: 'failed', message: 'Stopped before it started' });
    this.waiting.length = 0;
    this.settle();
    window.clearTimeout(this.refresh);
    if (stopped > 0) {
      this.onStored();
      toast.warning(`Stopped ${plural(stopped, 'upload')} to the locked folder`, {
        description: 'Unlock the folder and add the same files again: they carry on where they stopped.',
        duration: 15_000,
      });
    }
  }

  private set(id: string, state: LockedUploadState) {
    this.items = this.items.map((item) => (item.id === id ? { ...item, state } : item));
    this.changed();
  }

  private changed() {
    for (const listener of this.listeners) listener();
  }

  private pump() {
    const { signal } = this.controller;
    while (this.running < AT_ONCE && this.waiting.length > 0) {
      const item = this.waiting.shift()!;
      this.running += 1;
      if (!this.release) {
        this.release = this.hold();
        window.addEventListener('beforeunload', warn);
      }
      void uploadLockedFile(this.keys, item.file, (state) => this.set(item.id, state), signal)
        .then(
          (state) => {
            this.set(item.id, state);
            if (state.phase === 'done') this.storedSoon();
          },
          (error: unknown) =>
            this.set(item.id, {
              phase: 'failed',
              message: signal.aborted ? 'Stopped: add it again to carry on' : errorMessage(error),
            }),
        )
        .finally(() => {
          this.running -= 1;
          if (signal.aborted) return;
          this.pump();
          if (!this.busy) this.finished();
        });
    }
  }

  /** The grid catches up every few seconds while files arrive, not once per file. */
  private storedSoon() {
    if (this.refresh) return;
    this.refresh = window.setTimeout(() => {
      this.refresh = 0;
      this.onStored();
    }, 2000);
  }

  private settle() {
    this.release?.();
    this.release = null;
    window.removeEventListener('beforeunload', warn);
  }

  private finished() {
    this.settle();
    window.clearTimeout(this.refresh);
    this.refresh = 0;
    this.onStored();
    const batch = this.items.filter((item) => this.batch.has(item.id));
    this.batch.clear();
    const count = (phase: LockedUploadState['phase']) =>
      batch.filter((item) => item.state.phase === phase).length;
    const [done, exists, failed] = [count('done'), count('exists'), count('failed')];
    const parts = [
      done ? `${plural(done, 'file')} added` : null,
      exists ? `${plural(exists, 'file was', 'files were')} already in the folder` : null,
    ].filter(Boolean);
    if (failed)
      toast.error(`${plural(failed, 'file')} couldn’t be added`, {
        description: [...parts, 'The list says why; you can try again.'].join('. '),
      });
    else if (parts.length) toast.success(parts.join(' · '));
  }
}

function warn(event: BeforeUnloadEvent) {
  event.preventDefault();
}

export function useLockedUploads(keys: FolderKeys, hold: () => () => void, onStored: () => void) {
  const [uploader] = useState(() => new LockedUploader(keys, hold, onStored));
  useEffect(() => () => uploader.stop(), [uploader]);
  const items = useSyncExternalStore(uploader.subscribe, uploader.snapshot, () => EMPTY);
  return { items, uploader };
}

const EMPTY: LockedUploadItem[] = [];
