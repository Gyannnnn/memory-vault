'use client';

import { formatBytes, type LockedFolderSummary } from '@memory-vault/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronRight, LockKeyhole, LockKeyholeOpen, Plus, RotateCcw } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { toast } from 'sonner';
import { useAccess } from '@/components/access/access';
import { PageHeader } from '@/components/page-header';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { errorMessage } from '@/lib/api';
import { lockedApi, lockedQueries, refreshLocked } from '@/lib/locked/api';
import { CreateFolderDialog } from './create-folder-dialog';
import { useLocked } from './locked-provider';

const files = (count: number) => `${count.toLocaleString()} ${count === 1 ? 'file' : 'files'}`;

function FolderRow({ folder, open, link }: { folder: LockedFolderSummary; open: boolean; link: boolean }) {
  const Icon = open ? LockKeyholeOpen : LockKeyhole;
  const body = (
    <>
      <span className="grid size-10 shrink-0 place-items-center rounded-md bg-surface-sunken text-ink-muted">
        <Icon className="size-5" aria-hidden="true" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium">{folder.name}</span>
        <span className="block truncate text-xs text-ink-muted tabular-nums">
          {files(folder.files)} · {formatBytes(folder.bytes)}
          {open && ' · unlocked'}
        </span>
      </span>
      {link && <ChevronRight className="size-4 text-ink-subtle" aria-hidden="true" />}
    </>
  );
  return (
    <li>
      {link ? (
        <Link
          href={`/locked/${folder.id}`}
          className="flex min-h-16 items-center gap-4 px-4 py-3 outline-none hover:bg-surface-sunken/60 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-focus"
        >
          {body}
        </Link>
      ) : (
        <div className="flex min-h-16 items-center gap-4 px-4 py-3">{body}</div>
      )}
    </li>
  );
}

export function LockedFoldersView() {
  const list = useQuery(lockedQueries.folders());
  const { canEdit } = useAccess();
  const { keysFor } = useLocked();
  const queryClient = useQueryClient();
  const [creating, setCreating] = useState(false);
  const live = list.data?.filter((folder) => !folder.deletedAt) ?? [];
  const deleted = list.data?.filter((folder) => folder.deletedAt) ?? [];

  return (
    <>
      <PageHeader
        title="Locked folders"
        description={
          list.data
            ? `${live.length.toLocaleString()} ${live.length === 1 ? 'folder' : 'folders'}`
            : undefined
        }
        actions={
          canEdit && (
            <Button size="sm" onClick={() => setCreating(true)}>
              <Plus aria-hidden="true" /> New locked folder
            </Button>
          )
        }
      />
      <div className="max-w-3xl px-4 py-6 sm:px-8">
        <p className="mb-6 max-w-xl text-sm text-ink-muted">
          {canEdit
            ? 'Encrypted in your browser with a passphrase only you know. The server stores them but can’t open them, and they stay out of Photos, Search, People and the map.'
            : 'These folders are encrypted with the owner’s passphrase. Only the owner can open them; emergency access can’t.'}
        </p>
        {list.isPending ? (
          <ul className="divide-y rounded-lg border" aria-label="Loading locked folders">
            {Array.from({ length: 3 }, (_, index) => (
              <li key={index} className="flex items-center gap-4 px-4 py-3">
                <Skeleton className="size-10 rounded-md" />
                <Skeleton className="h-4 w-40" />
              </li>
            ))}
          </ul>
        ) : list.isError ? (
          <div role="alert" className="py-16 text-center">
            <p className="font-medium">Locked folders couldn’t be loaded</p>
            <button
              type="button"
              onClick={() => void list.refetch()}
              className="mt-3 min-h-11 text-sm font-medium underline underline-offset-4"
            >
              Try again
            </button>
          </div>
        ) : live.length === 0 ? (
          <div className="rounded-lg border border-dashed px-6 py-12 text-center">
            <LockKeyhole className="mx-auto size-7 text-ink-subtle" strokeWidth={1.6} aria-hidden="true" />
            <p className="mt-3 font-medium">No locked folders</p>
            {canEdit && (
              <p className="mx-auto mt-1 max-w-sm text-sm text-ink-muted">
                Keep documents and private photos here: ID cards, medical records, anything only you should
                see.
              </p>
            )}
          </div>
        ) : (
          <ul className="divide-y rounded-lg border bg-surface">
            {live.map((folder) => (
              <FolderRow key={folder.id} folder={folder} open={Boolean(keysFor(folder.id))} link={canEdit} />
            ))}
          </ul>
        )}

        {canEdit && deleted.length > 0 && (
          <section aria-labelledby="deleted-folders" className="mt-10">
            <h2 id="deleted-folders" className="text-sm font-medium">
              Recently deleted
            </h2>
            <p className="mt-1 text-sm text-ink-muted">
              Deleted folders are removed for good 30 days after deletion.
            </p>
            <ul className="mt-3 divide-y rounded-lg border bg-surface">
              {deleted.map((folder) => (
                <li key={folder.id} className="flex min-h-14 items-center gap-4 px-4 py-2">
                  <span className="min-w-0 flex-1 truncate text-sm">{folder.name}</span>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      void lockedApi.restoreFolder(folder.id).then(
                        () => refreshLocked(queryClient),
                        (error: unknown) =>
                          toast.error('The folder wasn’t restored', { description: errorMessage(error) }),
                      );
                    }}
                  >
                    <RotateCcw aria-hidden="true" /> Restore
                  </Button>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
      <CreateFolderDialog open={creating} onOpenChange={setCreating} />
    </>
  );
}
