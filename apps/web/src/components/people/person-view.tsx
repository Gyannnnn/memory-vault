'use client';

import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ChevronLeft,
  ChevronRight,
  Eye,
  EyeOff,
  Loader2,
  MoreHorizontal,
  Pencil,
  UserX,
  Users,
} from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { AlbumNameDialog } from '@/components/albums/album-name-dialog';
import { sectionsByMonth } from '@/components/media/sections';
import { VirtualGallery } from '@/components/media/virtual-gallery';
import { PageHeader } from '@/components/page-header';
import { SelectionProvider } from '@/components/selection/selection';
import { BarAction, SelectionBar } from '@/components/selection/selection-bar';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Skeleton } from '@/components/ui/skeleton';
import { PhotoViewer } from '@/components/viewer/photo-viewer';
import { usePhotoParam } from '@/components/viewer/use-photo-param';
import { errorMessage } from '@/lib/api';
import { libraryQueries } from '@/lib/library';
import { people as peopleActions } from '@/lib/organise';
import { useMounted } from '@/lib/use-mounted';
import { FaceThumb } from './face-thumb';
import { MergeDialog } from './merge-dialog';

const photos = (count: number) => `${count.toLocaleString()} ${count === 1 ? 'photo' : 'photos'}`;

/** Everyone a person's face was found in, with naming, merging, hiding and "Not this person". */
export function PersonView({ personId }: { personId: string }) {
  const mounted = useMounted();
  const router = useRouter();
  const queryClient = useQueryClient();
  const viewer = usePhotoParam();
  const [naming, setNaming] = useState(false);
  const [merging, setMerging] = useState(false);

  const person = useQuery(libraryQueries.person(personId));
  const results = useInfiniteQuery(libraryQueries.search({ person: personId, limit: 300 }));
  const tiles = useMemo(() => results.data?.pages.flatMap((page) => page.items) ?? [], [results.data]);
  const sections = useMemo(() => sectionsByMonth(tiles), [tiles]);
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = results;
  const loadMore = useCallback(() => {
    if (hasNextPage && !isFetchingNextPage) void fetchNextPage();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);

  if (person.isError) {
    return (
      <div role="alert" className="px-4 py-16 text-center sm:px-8">
        <p className="font-medium">This person couldn’t be found</p>
        <p className="mt-1 text-sm text-ink-muted">They may have been merged with someone else.</p>
        <Link
          href="/people"
          className="mt-4 inline-flex min-h-11 items-center text-sm font-medium underline underline-offset-4"
        >
          Everyone
        </Link>
      </div>
    );
  }

  const name = person.data?.name ?? null;
  const toggleHidden = async () => {
    const hidden = !person.data?.hidden;
    try {
      await peopleActions.update(queryClient, personId, { hidden });
      toast.success(hidden ? 'Hidden from People' : 'Shown in People again');
    } catch (error) {
      toast.error('Nothing changed', { description: errorMessage(error) });
    }
  };

  return (
    <>
      <PageHeader
        title={person.data ? (name ?? 'Unnamed person') : ' '}
        trail={
          <>
            <Link
              href="/people"
              aria-label="Back to People"
              className="-ml-2 grid size-9 shrink-0 place-items-center rounded-md text-ink-muted hover:bg-ink/[0.04] hover:text-ink sm:hidden"
            >
              <ChevronLeft className="size-5" aria-hidden="true" />
            </Link>
            <nav aria-label="People path" className="hidden shrink-0 items-center gap-1.5 text-lg sm:flex">
              <Link href="/people" className="rounded-sm text-ink-muted transition-colors hover:text-ink">
                People
              </Link>
              <ChevronRight className="size-4 text-ink-subtle" aria-hidden="true" />
            </nav>
            <FaceThumb crop={person.data?.cover ?? null} className="size-8" />
          </>
        }
        description={person.data ? photos(person.data.count) : undefined}
        actions={
          person.data && (
            <>
              <Button variant="outline" size="sm" onClick={() => setNaming(true)}>
                <Pencil aria-hidden="true" />
                <span className="max-sm:sr-only">{name ? 'Rename' : 'Add a name'}</span>
              </Button>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" size="icon-sm" aria-label="More for this person">
                    <MoreHorizontal />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-56">
                  <DropdownMenuItem onSelect={() => setMerging(true)}>
                    <Users aria-hidden="true" /> Same person as…
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => void toggleHidden()}>
                    {person.data.hidden ? <Eye aria-hidden="true" /> : <EyeOff aria-hidden="true" />}
                    {person.data.hidden ? 'Show in People' : 'Hide from People'}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </>
          )
        }
      />

      <div className="px-4 pt-2 pb-16 sm:px-8">
        {results.isPending ? (
          <div className="grid grid-cols-3 gap-1 pt-6 sm:grid-cols-5" aria-label="Loading">
            {Array.from({ length: 10 }, (_, index) => (
              <Skeleton key={index} className="aspect-square rounded-none" />
            ))}
          </div>
        ) : tiles.length === 0 ? (
          <p className="py-24 text-center text-sm text-ink-muted">No photos with them right now.</p>
        ) : (
          <SelectionProvider tiles={tiles}>
            <VirtualGallery sections={sections} onOpen={viewer.open} onEndReached={loadMore} />
            <SelectionBar
              actions={(selection) => (
                <BarAction
                  label={name ? `Not ${name}` : 'Not this person'}
                  onClick={() => {
                    const ids = [...selection.selected];
                    peopleActions.remove(queryClient, personId, ids).then(
                      (removed) => {
                        toast.success(`Took ${photos(removed)} away from ${name ?? 'this person'}`);
                        selection.clear();
                      },
                      (error: unknown) =>
                        toast.error('Nothing changed', { description: errorMessage(error) }),
                    );
                  }}
                >
                  <UserX />
                </BarAction>
              )}
            />
          </SelectionProvider>
        )}
        {isFetchingNextPage && (
          <Loader2 className="mx-auto mt-6 size-5 animate-spin text-ink-muted" aria-label="Loading more" />
        )}
      </div>

      {mounted && viewer.photoId && (
        <PhotoViewer
          items={tiles}
          currentId={viewer.photoId}
          onShow={viewer.show}
          onClose={viewer.close}
          onNearEdge={(direction) => direction === 'next' && loadMore()}
        />
      )}

      <AlbumNameDialog
        open={naming}
        onOpenChange={setNaming}
        title={name ? 'Rename' : 'Who is this?'}
        initial={name ?? ''}
        submitLabel="Save"
        emptyMessage="Type their name"
        onSubmit={async (next) => {
          await peopleActions.update(queryClient, personId, { name: next });
          setNaming(false);
        }}
      />

      {person.data && (
        <MergeDialog
          person={person.data}
          open={merging}
          onOpenChange={setMerging}
          onPick={async (into) => {
            try {
              const merged = await peopleActions.merge(queryClient, personId, into.id);
              toast.success(`Now one person: ${merged.name ?? 'unnamed'}`);
              setMerging(false);
              router.replace(`/people/${merged.id}`);
            } catch (error) {
              toast.error('They weren’t merged', { description: errorMessage(error) });
              throw error;
            }
          }}
        />
      )}
    </>
  );
}
