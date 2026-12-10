'use client';

import type { AssetDetail, ExportPage } from '@memory-vault/shared';
import { useQueryClient } from '@tanstack/react-query';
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
import { toast } from 'sonner';
import { useAccess } from '@/components/access/access';
import { api } from '@/lib/api';
import { continuity } from '@/lib/continuity';
import { runBrowserExport, type ExportProgress, type ExportSource } from '@/lib/export/engine';

export const librarySource: ExportSource = {
  page: (cursor) => api<ExportPage>(`/export?limit=200${cursor ? `&cursor=${cursor}` : ''}`),
  freshUrl: async (assetId) => (await api<AssetDetail>(`/assets/${assetId}`)).downloadUrl,
};

interface ExportContextValue {
  progress: ExportProgress | null;
  running: boolean;
  /** The folder picked last, so "Carry on" doesn't ask again. */
  canResume: boolean;
  start: (picked: FileSystemDirectoryHandle) => void;
  resume: () => void;
  stop: () => void;
  dismiss: () => void;
}

const ExportContext = createContext<ExportContextValue | null>(null);

export function useExport(): ExportContextValue {
  const value = useContext(ExportContext);
  if (!value) throw new Error('useExport outside ExportProvider');
  return value;
}

/** One export at a time, kept going while the person moves around the app. */
export function ExportProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient();
  const { canEdit } = useAccess();
  const [progress, setProgress] = useState<ExportProgress | null>(null);
  const [running, setRunning] = useState(false);
  const [folderPicked, setFolderPicked] = useState(false);
  const picked = useRef<FileSystemDirectoryHandle | null>(null);
  const controller = useRef<AbortController | null>(null);

  const run = useCallback(
    (folder: FileSystemDirectoryHandle) => {
      if (controller.current) return;
      picked.current = folder;
      setFolderPicked(true);
      const abort = new AbortController();
      controller.current = abort;
      setRunning(true);
      void runBrowserExport(folder, librarySource, {
        signal: abort.signal,
        onProgress: setProgress,
        writeCatalogue: true,
      })
        .then(async (result) => {
          setProgress(result);
          if (result.state === 'done') {
            toast.success(
              result.failures.length
                ? `Export finished with ${result.failures.length} problem${result.failures.length === 1 ? '' : 's'}`
                : 'Export finished',
              { description: result.folder },
            );
            // Emergency access can't record anything; the owner's activity shows their export started.
            if (canEdit)
              await continuity
                .recordExport(queryClient, {
                  files: result.written + result.present,
                  bytes: result.totalBytes,
                  failed: result.failures.length,
                  method: 'browser',
                  folder: result.folder,
                  sample: false,
                })
                .catch(() => undefined);
          }
        })
        .finally(() => {
          controller.current = null;
          setRunning(false);
        });
    },
    [canEdit, queryClient],
  );

  // Closing the tab would stop it: ask first.
  useEffect(() => {
    if (!running) return;
    const onLeave = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener('beforeunload', onLeave);
    return () => window.removeEventListener('beforeunload', onLeave);
  }, [running]);

  const value = useMemo<ExportContextValue>(
    () => ({
      progress,
      running,
      canResume: folderPicked && !running,
      start: run,
      resume: () => picked.current && run(picked.current),
      stop: () => controller.current?.abort(new DOMException('Stopped', 'AbortError')),
      dismiss: () => {
        if (!controller.current) setProgress(null);
      },
    }),
    [progress, running, folderPicked, run],
  );

  return <ExportContext.Provider value={value}>{children}</ExportContext.Provider>;
}
