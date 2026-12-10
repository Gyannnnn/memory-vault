'use client';

import { formatBytes, type LockedFileSummary, type LockedFolderSummary } from '@memory-vault/shared';
import type { FolderKeys } from '@memory-vault/shared/locked';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  File as FileIcon,
  FileText,
  Film,
  ImageIcon,
  KeyRound,
  Loader2,
  Lock,
  MoreHorizontal,
  Pencil,
  Plus,
  RotateCcw,
  Trash2,
  TriangleAlert,
  X,
} from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react';
import { toast } from 'sonner';
import { useAccess } from '@/components/access/access';
import { AlbumNameDialog } from '@/components/albums/album-name-dialog';
import { PageHeader } from '@/components/page-header';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Skeleton } from '@/components/ui/skeleton';
import { errorMessage } from '@/lib/api';
import { lockedApi, lockedQueries, refreshLocked } from '@/lib/locked/api';
import type { LockedUploadState } from '@/lib/locked/upload';
import { cn } from '@/lib/utils';
import { KeyChanges, type KeyChange } from './key-changes';
import { LockedViewer } from './locked-viewer';
import { useLocked, type OpenedTile } from './locked-provider';
import { UnlockForm } from './unlock-form';
import { useLockedUploads, type LockedUploadItem } from './use-locked-uploads';
import { useOpened } from './use-opened';

const files = (count: number) => `${count.toLocaleString()} ${count === 1 ? 'file' : 'files'}`;

function Trail() {
  return (
    <>
      <Link
        href="/locked"
        aria-label="Back to Locked folders"
        className="-ml-2 grid size-9 shrink-0 place-items-center rounded-md text-ink-muted hover:bg-ink/[0.04] hover:text-ink sm:hidden"
      >
        <ChevronLeft className="size-5" aria-hidden="true" />
      </Link>
      <nav aria-label="Folder path" className="hidden shrink-0 items-center gap-1.5 text-lg sm:flex">
        <Link href="/locked" className="rounded-sm text-ink-muted transition-colors hover:text-ink">
          Locked
        </Link>
        <ChevronRight className="size-4 text-ink-subtle" aria-hidden="true" />
      </nav>
    </>
  );
}

function Message({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <div role="alert" className="px-4 py-16 text-center sm:px-8">
      <p className="font-medium">{title}</p>
      {children && <p className="mx-auto mt-1 max-w-sm text-sm text-ink-muted">{children}</p>}
      <Link
        href="/locked"
        className="mt-4 inline-flex min-h-11 items-center text-sm font-medium underline underline-offset-4"
      >
        All locked folders
      </Link>
    </div>
  );
}

/** One locked folder: asks for its passphrase, then shows its files, decrypted in this browser. */
export function LockedFolderView({ folderId }: { folderId: string }) {
  const list = useQuery(lockedQueries.folders());
  const { canEdit } = useAccess();
  const { keysFor } = useLocked();
  const folder = list.data?.find((candidate) => candidate.id === folderId);
  const keys = keysFor(folderId);

  if (!canEdit) return <Message title="Only the owner can open locked folders" />;
  if (list.isPending)
    return (
      <>
        <PageHeader title=" " trail={<Trail />} />
        <Skeleton className="mx-auto mt-16 h-64 max-w-sm rounded-lg" />
      </>
    );
  if (list.isError)
    return (
      <Message title="This folder couldn’t be loaded">
        <button type="button" onClick={() => void list.refetch()} className="underline underline-offset-4">
          Try again
        </button>
      </Message>
    );
  if (!folder)
    return <Message title="This locked folder doesn’t exist">It may have been removed for good.</Message>;
  if (folder.deletedAt)
    return (
      <Message title={`“${folder.name}” is deleted`}>
        Restore it from Recently deleted on the Locked folders page to open it again.
      </Message>
    );
  if (!keys)
    return (
      <>
        <PageHeader title={folder.name} trail={<Trail />} description={files(folder.files)} />
        <div className="px-4 pb-16 sm:px-8">
          <UnlockForm folder={folder} />
        </div>
      </>
    );
  return <OpenFolder key={folder.id} folder={folder} keys={keys} />;
}

function KindIcon({ tile }: { tile: OpenedTile }) {
  const props = { className: 'size-8', strokeWidth: 1.5, 'aria-hidden': true } as const;
  const type = tile.file?.meta.type;
  if (!tile.file) return <TriangleAlert {...props} />;
  if (type?.startsWith('image/')) return <ImageIcon {...props} />;
  if (type?.startsWith('video/')) return <Film {...props} />;
  if (type === 'application/pdf' || type?.startsWith('text/')) return <FileText {...props} />;
  return <FileIcon {...props} />;
}

function Tile({
  file,
  tile,
  selected,
  selecting,
  onOpen,
  onToggle,
}: {
  file: LockedFileSummary;
  tile: OpenedTile | undefined;
  selected: boolean;
  selecting: boolean;
  onOpen: () => void;
  onToggle: () => void;
}) {
  const meta = tile?.file?.meta;
  const name = meta?.name ?? (tile ? 'Can’t be decrypted' : 'Decrypting…');
  return (
    <li className="group relative [contain-intrinsic-size:auto_220px] [content-visibility:auto]">
      <button
        type="button"
        onClick={selecting ? onToggle : onOpen}
        aria-label={selecting ? `${selected ? 'Deselect' : 'Select'} ${name}` : name}
        aria-pressed={selecting ? selected : undefined}
        data-file-id={file.id}
        className="block w-full rounded-md text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
      >
        <span
          className={cn(
            'relative grid aspect-square place-items-center overflow-hidden rounded-md bg-surface-sunken text-ink-subtle',
            selected && 'ring-2 ring-focus ring-offset-2 ring-offset-background',
          )}
        >
          {tile?.thumb ? (
            // eslint-disable-next-line @next/next/no-img-element -- a decrypted blob
            <img src={tile.thumb} alt="" draggable={false} className="size-full object-cover" />
          ) : tile ? (
            <KindIcon tile={tile} />
          ) : (
            <Skeleton className="size-full rounded-none" />
          )}
        </span>
        <span className="mt-1.5 block truncate text-sm">{name}</span>
        <span className="block truncate text-xs text-ink-muted tabular-nums">
          {tile?.problem && tile.file ? 'No thumbnail · ' : ''}
          {formatBytes(file.size)}
        </span>
      </button>
      <button
        type="button"
        onClick={onToggle}
        aria-label={`${selected ? 'Deselect' : 'Select'} ${name}`}
        aria-pressed={selected}
        className={cn(
          'absolute top-1.5 left-1.5 grid size-8 place-items-center rounded-full border-2 border-white/90 bg-black/30 text-white shadow ring-1 ring-black/25 focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus',
          selected && 'border-transparent bg-focus',
          !selecting && 'opacity-100 sm:opacity-0 sm:group-hover:opacity-100',
          selecting && 'hidden',
        )}
      >
        {selected && <Check className="size-4" aria-hidden="true" />}
      </button>
      {selecting && (
        <span
          aria-hidden="true"
          className={cn(
            'pointer-events-none absolute top-1.5 left-1.5 grid size-8 place-items-center rounded-full border-2 border-white/90 bg-black/30 text-white shadow ring-1 ring-black/25',
            selected && 'border-transparent bg-focus',
          )}
        >
          {selected && <Check className="size-4" />}
        </span>
      )}
    </li>
  );
}

function uploadStatus(state: LockedUploadState): string {
  switch (state.phase) {
    case 'waiting':
      return 'Waiting';
    case 'reading':
      return `Reading · ${Math.floor(state.fraction * 100)}%`;
    case 'uploading':
      return `Encrypting and uploading · ${Math.floor(state.fraction * 100)}%`;
    case 'done':
      return 'Added';
    case 'exists':
      return state.deleted
        ? 'Already in this folder’s Recently deleted: restore it from there'
        : 'Already in this folder: not added twice';
    case 'failed':
      return state.message;
  }
}

function Uploads({
  items,
  onRetry,
  onDismiss,
  onClear,
}: {
  items: LockedUploadItem[];
  onRetry: (id: string) => void;
  onDismiss: (id: string) => void;
  onClear: () => void;
}) {
  const pending = items.filter((item) =>
    ['waiting', 'reading', 'uploading'].includes(item.state.phase),
  ).length;
  const finished = items.filter((item) => ['done', 'exists'].includes(item.state.phase)).length;
  return (
    <section aria-label="Files being added" className="mb-6 rounded-lg border bg-surface">
      <header className="flex min-h-12 items-center gap-3 border-b px-4 py-2">
        <p className="flex-1 text-sm font-medium" aria-live="polite">
          {pending > 0 ? `Adding ${files(pending)}…` : 'Finished adding files'}
        </p>
        {finished > 0 && (
          <Button variant="ghost" size="sm" onClick={onClear}>
            Clear finished
          </Button>
        )}
      </header>
      <ul className="max-h-64 divide-y overflow-y-auto">
        {items.map((item) => {
          const { state } = item;
          const fraction = state.phase === 'reading' || state.phase === 'uploading' ? state.fraction : null;
          return (
            <li key={item.id} className="flex min-h-12 items-center gap-3 px-4 py-2">
              <span className="w-5 shrink-0" aria-hidden="true">
                {state.phase === 'done' ? (
                  <Check className="size-4 text-keep" />
                ) : state.phase === 'failed' ? (
                  <TriangleAlert className="size-4 text-skip" />
                ) : state.phase === 'exists' ? (
                  <Check className="size-4 text-ink-subtle" />
                ) : (
                  <Loader2 className="size-4 animate-spin text-ink-subtle motion-reduce:animate-none" />
                )}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm">{item.file.name}</span>
                <span
                  className={cn(
                    'block text-xs tabular-nums',
                    state.phase === 'failed' ? 'text-skip' : 'text-ink-muted',
                  )}
                >
                  {formatBytes(item.file.size)} · {uploadStatus(state)}
                </span>
                {fraction !== null && (
                  <span className="mt-1 block h-1 overflow-hidden rounded-full bg-border" aria-hidden="true">
                    <span
                      className="block h-full rounded-full bg-ink"
                      style={{ width: `${fraction * 100}%` }}
                    />
                  </span>
                )}
              </span>
              {state.phase === 'failed' && (
                <>
                  <Button variant="outline" size="sm" onClick={() => onRetry(item.id)}>
                    Try again
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    onClick={() => onDismiss(item.id)}
                    aria-label={`Dismiss ${item.file.name}`}
                  >
                    <X />
                  </Button>
                </>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function OpenFolder({ folder, keys }: { folder: LockedFolderSummary; keys: FolderKeys }) {
  const queryClient = useQueryClient();
  const router = useRouter();
  const { lock, hold } = useLocked();
  const [view, setView] = useState<'stored' | 'deleted'>('stored');
  const list = useQuery(lockedQueries.files(folder.id, view));
  const lookup = useOpened(keys, list.data);
  const onStored = useCallback(() => void refreshLocked(queryClient, folder.id), [queryClient, folder.id]);
  const { items, uploader } = useLockedUploads(keys, hold, onStored);
  const [viewing, setViewing] = useState<number | null>(null);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [dragging, setDragging] = useState(false);
  const [keyChange, setKeyChange] = useState<KeyChange | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);

  // Just unlocked: the form that had focus is gone, so focus goes to the first thing to do here.
  useEffect(() => {
    if (document.activeElement === document.body) addButton.current?.focus();
  }, []);
  const shown = useMemo(() => list.data ?? [], [list.data]);
  const inRecentlyDeleted = view === 'deleted';

  const add = (picked: FileList | null) => {
    const chosen = [...(picked ?? [])];
    if (chosen.length > 0) uploader.add(chosen);
  };

  const changeView = (next: 'stored' | 'deleted') => {
    setView(next);
    setSelected(new Set());
    setViewing(null);
  };

  const toggle = (id: string) =>
    setSelected((current) => {
      const next = new Set(current);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  const moveFiles = async (ids: string[], to: 'deleted' | 'stored') => {
    setBusy(true);
    try {
      if (to === 'deleted') {
        const { deleted } = await lockedApi.deleteFiles(ids);
        toast.success(`Moved ${files(deleted)} to Recently deleted`, {
          description: 'They’re removed for good after 30 days.',
        });
      } else {
        const { restored } = await lockedApi.restoreFiles(ids);
        toast.success(`Restored ${files(restored)}`);
      }
      setSelected(new Set());
      await refreshLocked(queryClient, folder.id);
    } catch (error) {
      toast.error(to === 'deleted' ? 'Nothing was deleted' : 'Nothing was restored', {
        description: errorMessage(error),
      });
    } finally {
      setBusy(false);
    }
  };

  const fromViewer = (file: LockedFileSummary, to: 'deleted' | 'stored') => {
    const index = shown.findIndex((candidate) => candidate.id === file.id);
    void moveFiles([file.id], to).then(() => {
      // Next file, or close if it was the only one.
      setViewing(shown.length <= 1 ? null : Math.min(index, shown.length - 2));
    });
  };

  const deleteFolder = async () => {
    setBusy(true);
    try {
      await lockedApi.deleteFolder(folder.id);
      await refreshLocked(queryClient);
      toast.success(`Deleted “${folder.name}”`, {
        description: 'It can be restored from Locked folders for 30 days.',
      });
      router.push('/locked');
    } catch (error) {
      toast.error('The folder wasn’t deleted', { description: errorMessage(error) });
      setBusy(false);
      setDeleting(false);
    }
  };

  const onDrop = (event: DragEvent) => {
    event.preventDefault();
    setDragging(false);
    if (!inRecentlyDeleted) add(event.dataTransfer.files);
  };

  const selecting = selected.size > 0;
  const description = `${files(folder.files)} · ${formatBytes(folder.bytes)}`;

  return (
    <>
      <PageHeader
        title={folder.name}
        trail={<Trail />}
        description={description}
        actions={
          <>
            <Button
              ref={addButton}
              size="sm"
              onClick={() => input.current?.click()}
              disabled={inRecentlyDeleted}
            >
              <Plus aria-hidden="true" />
              <span className="max-sm:sr-only">Add files</span>
            </Button>
            <Button variant="outline" size="sm" onClick={() => lock(folder.id)}>
              <Lock aria-hidden="true" />
              <span className="max-sm:sr-only">Lock now</span>
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon-sm" aria-label="More folder actions">
                  <MoreHorizontal />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-56">
                <DropdownMenuItem onSelect={() => setKeyChange('passphrase')}>
                  <KeyRound aria-hidden="true" /> Change passphrase
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => setKeyChange('recovery-key')}>
                  <RotateCcw aria-hidden="true" /> New recovery key
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => setRenaming(true)}>
                  <Pencil aria-hidden="true" /> Rename
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem variant="destructive" onSelect={() => setDeleting(true)}>
                  <Trash2 aria-hidden="true" /> Delete folder
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </>
        }
      />

      <div
        className={cn(
          'relative min-h-[calc(100dvh-8rem)] px-4 pt-4 pb-28 sm:px-8',
          dragging && 'outline-2 -outline-offset-8 outline-focus outline-dashed',
        )}
        onDragOver={(event) => {
          if (inRecentlyDeleted || !event.dataTransfer.types.includes('Files')) return;
          event.preventDefault();
          setDragging(true);
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false);
        }}
        onDrop={onDrop}
      >
        <div className="mb-5 flex flex-wrap items-center gap-2" role="group" aria-label="Show">
          {(
            [
              ['stored', 'Files'],
              [
                'deleted',
                `Recently deleted${folder.deletedFiles ? ` (${folder.deletedFiles.toLocaleString()})` : ''}`,
              ],
            ] as const
          ).map(([value, label]) => (
            <Button
              key={value}
              variant={view === value ? 'secondary' : 'ghost'}
              size="sm"
              aria-pressed={view === value}
              onClick={() => changeView(value)}
            >
              {label}
            </Button>
          ))}
        </div>

        {items.length > 0 && (
          <Uploads
            items={items}
            onRetry={(id) => uploader.retry(id)}
            onDismiss={(id) => uploader.dismiss(id)}
            onClear={() => uploader.clearFinished()}
          />
        )}

        {inRecentlyDeleted && shown.length > 0 && (
          <p className="mb-4 text-sm text-ink-muted">
            Files here are removed for good 30 days after they were deleted.
          </p>
        )}

        {list.isPending ? (
          <ul className="grid grid-cols-2 gap-4 sm:grid-cols-4 xl:grid-cols-6" aria-label="Loading files">
            {Array.from({ length: 6 }, (_, index) => (
              <li key={index}>
                <Skeleton className="aspect-square rounded-md" />
                <Skeleton className="mt-2 h-3.5 w-3/4" />
              </li>
            ))}
          </ul>
        ) : list.isError ? (
          <div role="alert" className="py-16 text-center">
            <p className="font-medium">The files couldn’t be loaded</p>
            <button
              type="button"
              onClick={() => void list.refetch()}
              className="mt-3 min-h-11 text-sm font-medium underline underline-offset-4"
            >
              Try again
            </button>
          </div>
        ) : shown.length === 0 ? (
          inRecentlyDeleted ? (
            <p className="py-16 text-center text-sm text-ink-muted">Nothing was deleted from this folder.</p>
          ) : (
            <div className="rounded-lg border border-dashed px-6 py-14 text-center">
              <p className="font-medium">This folder is empty</p>
              <p className="mx-auto mt-1 max-w-sm text-sm text-ink-muted">
                Drop files here or choose Add files. They’re encrypted in this browser before they’re
                uploaded.
              </p>
              <Button className="mt-4" onClick={() => input.current?.click()}>
                <Plus aria-hidden="true" /> Add files
              </Button>
            </div>
          )
        ) : (
          <ul className="grid grid-cols-2 gap-x-4 gap-y-5 sm:grid-cols-4 xl:grid-cols-6">
            {shown.map((file, index) => (
              <Tile
                key={file.id}
                file={file}
                tile={lookup(file.id)}
                selected={selected.has(file.id)}
                selecting={selecting}
                onOpen={() => setViewing(index)}
                onToggle={() => toggle(file.id)}
              />
            ))}
          </ul>
        )}
      </div>

      {selecting && (
        <div
          role="region"
          aria-label="Selected files"
          className="fixed inset-x-0 bottom-[calc(4rem+env(safe-area-inset-bottom))] z-40 mx-auto flex w-fit max-w-[calc(100%-2rem)] items-center gap-2 rounded-full border bg-surface px-3 py-2 shadow-lg md:bottom-6"
        >
          <Button
            variant="ghost"
            size="icon-sm"
            onClick={() => setSelected(new Set())}
            aria-label="Clear selection"
          >
            <X />
          </Button>
          <span className="px-1 text-sm font-medium tabular-nums">
            {selected.size.toLocaleString()} selected
          </span>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setSelected(new Set(shown.map((file) => file.id)))}
            disabled={selected.size === shown.length}
          >
            Select all
          </Button>
          {inRecentlyDeleted ? (
            <Button size="sm" disabled={busy} onClick={() => void moveFiles([...selected], 'stored')}>
              <RotateCcw aria-hidden="true" /> Restore
            </Button>
          ) : (
            <Button
              size="sm"
              variant="destructive"
              disabled={busy}
              onClick={() => void moveFiles([...selected], 'deleted')}
            >
              <Trash2 aria-hidden="true" /> Delete
            </Button>
          )}
        </div>
      )}

      <input
        ref={input}
        type="file"
        multiple
        hidden
        onChange={(event) => {
          add(event.currentTarget.files);
          event.currentTarget.value = '';
        }}
      />

      {viewing !== null && shown[viewing] && (
        <LockedViewer
          keys={keys}
          files={shown}
          index={viewing}
          lookup={lookup}
          inRecentlyDeleted={inRecentlyDeleted}
          onIndexChange={setViewing}
          onClose={() => setViewing(null)}
          onDelete={(file) => fromViewer(file, 'deleted')}
          onRestore={(file) => fromViewer(file, 'stored')}
        />
      )}

      {keyChange && (
        <KeyChanges folder={folder} keys={keys} change={keyChange} onClose={() => setKeyChange(null)} />
      )}

      <AlbumNameDialog
        open={renaming}
        onOpenChange={setRenaming}
        title="Rename locked folder"
        initial={folder.name}
        submitLabel="Rename"
        emptyMessage="Give the folder a name"
        onSubmit={async (name) => {
          await lockedApi.rename(folder.id, name);
          await refreshLocked(queryClient);
          setRenaming(false);
        }}
      />

      <AlertDialog open={deleting} onOpenChange={(open) => !busy && setDeleting(open)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete “{folder.name}”?</AlertDialogTitle>
            <AlertDialogDescription>
              {folder.files > 0
                ? `It still has ${files(folder.files)}. Delete them first (select them, then Delete); they stay in Recently deleted for 30 days.`
                : 'The folder can be restored from Locked folders for 30 days, then it’s removed for good, with anything left in its Recently deleted.'}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>{folder.files > 0 ? 'Close' : 'Cancel'}</AlertDialogCancel>
            {folder.files === 0 && (
              <AlertDialogAction
                variant="destructive"
                disabled={busy}
                onClick={(event) => {
                  event.preventDefault();
                  void deleteFolder();
                }}
              >
                Delete folder
              </AlertDialogAction>
            )}
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
