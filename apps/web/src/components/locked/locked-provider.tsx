'use client';

import type { FolderKeys } from '@memory-vault/shared/locked';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import type { OpenedFile } from '@/lib/locked/open';

/** Unlocked folders lock again after this long without a click or a key press. */
export const IDLE_LOCK_MS = 10 * 60_000;

/** A file of an unlocked folder, decrypted for showing: its key and details, and its thumbnail. */
export interface OpenedTile {
  /** Null when it couldn't be decrypted: `problem` says why. */
  file: OpenedFile | null;
  /** An object URL of the decrypted thumbnail. */
  thumb: string | null;
  problem: string | null;
}

interface LockedContextValue {
  keysFor: (folderId: string) => FolderKeys | null;
  remember: (keys: FolderKeys) => void;
  /** One folder, or every folder. */
  lock: (folderId?: string) => void;
  /** What has been decrypted for showing, by file id; emptied (and its thumbnails revoked) on locking. */
  opened: () => Map<string, OpenedTile>;
  /** While something holds (an upload), being idle doesn't lock. Returns the release. */
  hold: () => () => void;
  version: number;
}

const LockedContext = createContext<LockedContextValue | null>(null);

/**
 * Keys of unlocked folders: in this tab's memory only (never stored), gone on reload, on
 * "Lock now", on leaving the locked pages, and after ten idle minutes.
 */
export function LockedProvider({ children }: { children: ReactNode }) {
  const keys = useRef(new Map<string, FolderKeys>());
  const opened = useRef(new Map<string, OpenedTile>());
  const holds = useRef(0);
  const [version, setVersion] = useState(0);

  const lock = useCallback((folderId?: string) => {
    if (folderId) keys.current.delete(folderId);
    else keys.current.clear();
    // Decrypted details don't say which folder they came from: all go, and open folders decrypt theirs again.
    for (const tile of opened.current.values()) if (tile.thumb) URL.revokeObjectURL(tile.thumb);
    opened.current.clear();
    setVersion((current) => current + 1);
  }, []);

  const remember = useCallback((next: FolderKeys) => {
    keys.current.set(next.folderId, next);
    setVersion((current) => current + 1);
  }, []);

  const hold = useCallback(() => {
    holds.current += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      holds.current -= 1;
    };
  }, []);

  useEffect(() => {
    let timer = 0;
    const arm = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (holds.current > 0) arm();
        else lock();
      }, IDLE_LOCK_MS);
    };
    arm();
    const events = ['pointerdown', 'keydown', 'wheel', 'touchstart'] as const;
    for (const event of events) window.addEventListener(event, arm, { passive: true });
    return () => {
      window.clearTimeout(timer);
      for (const event of events) window.removeEventListener(event, arm);
    };
  }, [lock]);

  // Leaving the locked pages locks everything.
  useEffect(() => () => lock(), [lock]);

  const value = useMemo<LockedContextValue>(
    () => ({
      keysFor: (folderId) => keys.current.get(folderId) ?? null,
      remember,
      lock,
      opened: () => opened.current,
      hold,
      version,
    }),
    // A new value whenever a folder is unlocked or locked, so what shows it updates.
    [remember, lock, hold, version],
  );
  return <LockedContext.Provider value={value}>{children}</LockedContext.Provider>;
}

export function useLocked(): LockedContextValue {
  const value = useContext(LockedContext);
  if (!value) throw new Error('useLocked needs a LockedProvider');
  return value;
}
