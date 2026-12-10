'use client';

import { formatBytes, type LockedFileSummary } from '@memory-vault/shared';
import type { FolderKeys, LockedFileMeta } from '@memory-vault/shared/locked';
import { ChevronLeft, ChevronRight, Download, FileText, Loader2, RotateCcw, Trash2, X } from 'lucide-react';
import { Dialog as DialogPrimitive } from 'radix-ui';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { ToolbarButton } from '@/components/viewer/photo-viewer';
import { errorMessage } from '@/lib/api';
import { decryptFile, saveBlob } from '@/lib/locked/open';
import type { OpenedTile } from './locked-provider';

/** Larger files aren't decrypted just to be looked at: they can still be downloaded. */
const PREVIEW_LIMIT = 1024 ** 3;

type Shown =
  | { fileId: string; phase: 'decrypting'; fraction: number }
  | { fileId: string; phase: 'ready'; url: string; blob: Blob; meta: LockedFileMeta }
  | { fileId: string; phase: 'failed'; message: string };

const previewable = (type: string) =>
  type.startsWith('image/') ||
  type.startsWith('video/') ||
  type.startsWith('audio/') ||
  type === 'application/pdf';

function Preview({ shown, meta }: { shown: Shown | null; meta: LockedFileMeta | null }) {
  if (!shown || shown.phase === 'decrypting')
    return (
      <div className="m-auto grid justify-items-center gap-3 text-sm text-ink-muted" role="status">
        <Loader2 className="size-6 animate-spin motion-reduce:animate-none" aria-hidden="true" />
        Decrypting{shown && shown.fraction > 0 ? ` · ${Math.floor(shown.fraction * 100)}%` : '…'}
      </div>
    );
  if (shown.phase === 'failed')
    return (
      <div role="alert" className="m-auto max-w-sm px-6 text-center">
        <p className="font-medium">This file couldn’t be decrypted</p>
        <p className="mt-1 text-sm text-ink-muted">{shown.message}</p>
      </div>
    );
  const { type, name } = shown.meta;
  if (type.startsWith('image/'))
    return (
      // eslint-disable-next-line @next/next/no-img-element -- a decrypted blob, not something Next can optimise
      <img
        src={shown.url}
        alt={name}
        className="m-auto max-h-full max-w-full object-contain"
        draggable={false}
      />
    );
  if (type.startsWith('video/'))
    return (
      <video
        src={shown.url}
        controls
        playsInline
        className="m-auto max-h-full max-w-full"
        aria-label={name}
      />
    );
  if (type.startsWith('audio/')) return <audio src={shown.url} controls className="m-auto w-full max-w-md" />;
  if (type === 'application/pdf')
    return <iframe src={shown.url} title={name} className="size-full rounded-md bg-white" />;
  return (
    <div className="m-auto px-6 text-center text-ink-muted">
      <FileText className="mx-auto size-12" aria-hidden="true" />
      <p className="mt-3 font-medium text-ink">{meta?.name ?? name}</p>
      <p className="mt-1 text-sm">No preview for this kind of file. Download it to open it.</p>
    </div>
  );
}

/** One file of an unlocked folder, decrypted in this browser to be shown or saved. */
export function LockedViewer({
  keys,
  files,
  index,
  lookup,
  inRecentlyDeleted,
  onIndexChange,
  onClose,
  onDelete,
  onRestore,
}: {
  keys: FolderKeys;
  files: LockedFileSummary[];
  index: number;
  lookup: (fileId: string) => OpenedTile | undefined;
  inRecentlyDeleted: boolean;
  onIndexChange: (index: number) => void;
  onClose: () => void;
  onDelete: (file: LockedFileSummary) => void;
  onRestore: (file: LockedFileSummary) => void;
}) {
  const file = files[index];
  const meta = file ? (lookup(file.id)?.file?.meta ?? null) : null;
  const [shown, setShown] = useState<Shown | null>(null);
  const [saving, setSaving] = useState(false);
  const previous = index > 0 ? index - 1 : null;
  const next = index < files.length - 1 ? index + 1 : null;
  // Shown at once only if it's a kind this page can show and not huge; anything can be downloaded.
  const autoDecrypt = Boolean(file && meta && previewable(meta.type) && file.size <= PREVIEW_LIMIT);

  useEffect(() => {
    if (!file || !autoDecrypt) return;
    const controller = new AbortController();
    let url: string | null = null;
    decryptFile(
      keys,
      file,
      (fraction) => setShown({ fileId: file.id, phase: 'decrypting', fraction }),
      controller.signal,
    ).then(
      ({ blob, meta: opened }) => {
        if (controller.signal.aborted) return;
        url = URL.createObjectURL(blob);
        setShown({ fileId: file.id, phase: 'ready', url, blob, meta: opened });
      },
      (error: unknown) => {
        if (!controller.signal.aborted)
          setShown({ fileId: file.id, phase: 'failed', message: errorMessage(error) });
      },
    );
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [keys, file, autoDecrypt]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
      if (event.target instanceof HTMLElement && event.target.closest('video, audio, iframe')) return;
      if (event.key === 'ArrowLeft' && previous !== null) onIndexChange(previous);
      else if (event.key === 'ArrowRight' && next !== null) onIndexChange(next);
      else return;
      event.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [previous, next, onIndexChange]);

  const current = shown?.fileId === file?.id ? shown : null;

  const download = async () => {
    if (!file) return;
    if (current?.phase === 'ready') {
      saveBlob(current.blob, current.meta.name);
      return;
    }
    setSaving(true);
    try {
      const { blob, meta: opened } = await decryptFile(
        keys,
        file,
        () => undefined,
        new AbortController().signal,
      );
      saveBlob(blob, opened.name);
    } catch (error) {
      toast.error('The file wasn’t saved', { description: errorMessage(error) });
    } finally {
      setSaving(false);
    }
  };

  const details = [
    file ? formatBytes(file.size) : null,
    meta?.modifiedAt
      ? new Date(meta.modifiedAt).toLocaleDateString(undefined, { dateStyle: 'medium' })
      : null,
    files.length > 1 ? `${index + 1} of ${files.length}` : null,
  ]
    .filter(Boolean)
    .join(' · ');

  return (
    <DialogPrimitive.Root open onOpenChange={(open) => !open && onClose()}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Content
          data-theme="dark"
          aria-describedby={undefined}
          onOpenAutoFocus={(event) => {
            event.preventDefault();
            (event.currentTarget as HTMLElement).focus();
          }}
          // Back to the tile of the file last shown (the arrows may have moved on from the one opened).
          onCloseAutoFocus={(event) => {
            const tile = file && document.querySelector<HTMLElement>(`[data-file-id="${file.id}"]`);
            if (!tile) return;
            event.preventDefault();
            tile.focus();
          }}
          tabIndex={-1}
          className="fixed inset-0 z-50 flex flex-col bg-background text-ink outline-none"
        >
          <header className="flex h-14 shrink-0 items-center gap-0.5 px-1 sm:gap-2 sm:px-3">
            <ToolbarButton label="Close (Esc)" onClick={onClose}>
              <X />
            </ToolbarButton>
            <div className="min-w-0 flex-1 px-1">
              <DialogPrimitive.Title className="truncate text-sm font-medium">
                {meta?.name ?? 'Encrypted file'}
              </DialogPrimitive.Title>
              <p className="truncate text-xs text-ink-muted tabular-nums">{details}</p>
            </div>
            {file &&
              (inRecentlyDeleted ? (
                <Button variant="outline" size="sm" onClick={() => onRestore(file)} className="mx-1">
                  <RotateCcw aria-hidden="true" /> Restore
                </Button>
              ) : (
                <ToolbarButton label="Delete" onClick={() => onDelete(file)}>
                  <Trash2 />
                </ToolbarButton>
              ))}
            <ToolbarButton label={saving ? 'Decrypting…' : 'Download'} onClick={() => void download()}>
              {saving ? <Loader2 className="animate-spin motion-reduce:animate-none" /> : <Download />}
            </ToolbarButton>
          </header>

          <div className="relative flex min-h-0 flex-1 p-2 sm:p-4">
            {autoDecrypt ? (
              <Preview shown={current} meta={meta} />
            ) : (
              <div className="m-auto px-6 text-center text-ink-muted">
                <FileText className="mx-auto size-12" aria-hidden="true" />
                <p className="mt-3 font-medium text-ink">{meta?.name ?? 'Encrypted file'}</p>
                <p className="mt-1 text-sm">
                  {meta && previewable(meta.type)
                    ? 'Too large to show here. Download it to open it.'
                    : 'No preview for this kind of file. Download it to open it.'}
                </p>
                <Button variant="outline" className="mt-4" onClick={() => void download()} disabled={saving}>
                  {saving ? (
                    <Loader2 className="animate-spin motion-reduce:animate-none" aria-hidden="true" />
                  ) : (
                    <Download aria-hidden="true" />
                  )}
                  {saving ? 'Decrypting…' : 'Download'}
                </Button>
              </div>
            )}
            {previous !== null && (
              <Button
                variant="ghost"
                size="icon-lg"
                onClick={() => onIndexChange(previous)}
                aria-label="Previous (←)"
                className="absolute top-1/2 left-2 -translate-y-1/2 rounded-full bg-scrim/60 hover:bg-scrim max-sm:hidden"
              >
                <ChevronLeft />
              </Button>
            )}
            {next !== null && (
              <Button
                variant="ghost"
                size="icon-lg"
                onClick={() => onIndexChange(next)}
                aria-label="Next (→)"
                className="absolute top-1/2 right-2 -translate-y-1/2 rounded-full bg-scrim/60 hover:bg-scrim max-sm:hidden"
              >
                <ChevronRight />
              </Button>
            )}
          </div>
          {files.length > 1 && (
            <nav aria-label="Move between files" className="flex justify-between px-2 pb-2 sm:hidden">
              <Button
                variant="ghost"
                size="lg"
                onClick={() => previous !== null && onIndexChange(previous)}
                disabled={previous === null}
              >
                <ChevronLeft /> Previous
              </Button>
              <Button
                variant="ghost"
                size="lg"
                onClick={() => next !== null && onIndexChange(next)}
                disabled={next === null}
              >
                Next <ChevronRight />
              </Button>
            </nav>
          )}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
