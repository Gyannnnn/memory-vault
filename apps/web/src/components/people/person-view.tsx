'use client';

import type { PersonSummary, SimilarPeople } from '@memory-vault/shared';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Eye,
  EyeOff,
  Heart,
  ImageUp,
  Loader2,
  MoreHorizontal,
  Pencil,
  Plus,
  Tags,
  UserX,
  Users,
} from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useId, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { sectionsByMonth } from '@/components/media/sections';
import { VirtualGallery } from '@/components/media/virtual-gallery';
import { PageHeader } from '@/components/page-header';
import { useAccess } from '@/components/access/access';
import { SelectionProvider } from '@/components/selection/selection';
import { BarAction, SelectionBar } from '@/components/selection/selection-bar';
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
import { PhotoViewer } from '@/components/viewer/photo-viewer';
import { usePhotoParam } from '@/components/viewer/use-photo-param';
import { errorMessage } from '@/lib/api';
import { libraryQueries } from '@/lib/library';
import { people as peopleActions } from '@/lib/organise';
import { useMounted } from '@/lib/use-mounted';
import { cn } from '@/lib/utils';
import { FaceThumb } from './face-thumb';
import { PersonDialogs, usePersonDialogs, usePersonToggles } from './person-dialogs';
import { displayName, photos, years } from './people-utils';

/** Everyone a person's face was found in, with who they are to you and people who may be them too. */
export function PersonView({ personId }: { personId: string }) {
  const mounted = useMounted();
  const router = useRouter();
  const queryClient = useQueryClient();
  const viewer = usePhotoParam();
  const dialogs = usePersonDialogs();
  const { toggleFavorite, toggleHidden } = usePersonToggles();
  // Emergency access (view only) sees who they are, and can't change it.
  const { canEdit } = useAccess();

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

  const data = person.data;
  const name = data?.name ?? null;

  return (
    <>
      <PageHeader
        title={data ? displayName(data) : ' '}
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
          </>
        }
        actions={
          data &&
          canEdit && (
            <>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-pressed={data.favorite}
                aria-label="Favourite"
                onClick={() => void toggleFavorite(data)}
                className={data.favorite ? 'text-tint-rose hover:text-tint-rose' : undefined}
              >
                <Heart className={data.favorite ? 'fill-current' : undefined} />
              </Button>
              <Button variant="outline" size="sm" onClick={() => dialogs.show('name', data)}>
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
                  <DropdownMenuItem onSelect={() => dialogs.show('relationships', data)}>
                    <Tags aria-hidden="true" /> Relationships…
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => dialogs.show('cover', data)}>
                    <ImageUp aria-hidden="true" /> Choose cover…
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={() => dialogs.show('merge', data)}>
                    <Users aria-hidden="true" /> Same person as…
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => void toggleHidden(data)}>
                    {data.hidden ? <Eye aria-hidden="true" /> : <EyeOff aria-hidden="true" />}
                    {data.hidden ? 'Show in People' : 'Hide from People'}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </>
          )
        }
      />

      {data ? (
        <Profile
          person={data}
          editable={canEdit}
          onCover={() => dialogs.show('cover', data)}
          onRelationships={() => dialogs.show('relationships', data)}
        />
      ) : (
        <div className="flex items-center gap-4 px-4 pt-5 pb-2 sm:px-8" aria-hidden="true">
          <Skeleton className="size-16 rounded-full sm:size-20" />
          <div className="grid gap-2">
            <Skeleton className="h-4 w-40" />
            <Skeleton className="h-7 w-56" />
          </div>
        </div>
      )}

      {data && canEdit && <Suggestions person={data} />}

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

      <PersonDialogs
        state={dialogs.state}
        close={dialogs.close}
        onMerged={(merged) => merged.id !== personId && router.replace(`/people/${merged.id}`)}
      />
    </>
  );
}

/** Their face (tap to change it), how many photos over which years, and who they are to you. */
function Profile({
  person,
  editable,
  onCover,
  onRelationships,
}: {
  person: PersonSummary;
  editable: boolean;
  onCover: () => void;
  onRelationships: () => void;
}) {
  const span = years(person.span);
  return (
    <section aria-label="About them" className="flex items-center gap-4 px-4 pt-5 pb-2 sm:gap-5 sm:px-8">
      {!editable && <FaceThumb crop={person.cover} eager className="size-16 shrink-0 sm:size-20" />}
      {editable && (
        <button
          type="button"
          onClick={onCover}
          aria-label={`Choose a cover for ${displayName(person)}`}
          className="group relative shrink-0 rounded-full focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-focus"
        >
          <FaceThumb
            crop={person.cover}
            eager
            className="size-16 transition-[filter] duration-(--duration-hover) group-hover:brightness-90 sm:size-20"
          />
          <span className="absolute -right-0.5 -bottom-0.5 grid size-7 place-items-center rounded-full border bg-surface text-ink-muted shadow-sm transition-colors group-hover:text-ink">
            <ImageUp className="size-3.5" aria-hidden="true" />
          </span>
        </button>
      )}
      <div className="min-w-0 flex-1">
        <p className="text-sm text-ink-muted tabular-nums">
          {[photos(person.count), span].filter(Boolean).join(' · ')}
          {person.hidden && (
            <span className="ml-2 inline-flex items-center gap-1 rounded-full bg-surface-sunken px-2 py-px text-xs">
              <EyeOff className="size-3" aria-hidden="true" /> Hidden from People
            </span>
          )}
        </p>
        <ul aria-label="Relationships" className="mt-2 flex flex-wrap items-center gap-1.5">
          {person.relationships.map((relationship) => (
            <li
              key={relationship}
              className="inline-flex h-7 items-center rounded-full bg-surface-sunken px-3 text-sm text-ink"
            >
              {relationship}
            </li>
          ))}
          {editable && (
            <li>
              <button
                type="button"
                onClick={onRelationships}
                className="inline-flex h-7 items-center gap-1 rounded-full border border-dashed border-border-strong px-3 text-sm text-ink-muted transition-colors hover:border-ink/40 hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
              >
                {person.relationships.length ? (
                  <>
                    <Pencil className="size-3.5" aria-hidden="true" /> Edit
                    <span className="sr-only"> relationships</span>
                  </>
                ) : (
                  <>
                    <Plus className="size-3.5" aria-hidden="true" /> Add relationship
                  </>
                )}
              </button>
            </li>
          )}
        </ul>
      </div>
    </section>
  );
}

/**
 * People whose faces look a lot like this person's (often them from the side): "Same person"
 * merges them in, "Not the same" stops suggesting them.
 */
function Suggestions({ person }: { person: PersonSummary }) {
  const queryClient = useQueryClient();
  const similar = useQuery(libraryQueries.similarPeople(person.id));
  const [open, setOpen] = useState(true);
  const [confirming, setConfirming] = useState<PersonSummary | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const id = useId();
  const people = similar.data?.people ?? [];
  if (people.length === 0) return null;

  const drop = (otherId: string) =>
    queryClient.setQueryData<SimilarPeople>(
      ['people', person.id, 'similar'],
      (data) => data && { people: data.people.filter((item) => item.person.id !== otherId) },
    );

  const notSame = async (other: PersonSummary) => {
    setBusy(other.id);
    try {
      await peopleActions.notSame(queryClient, person.id, other.id);
      drop(other.id);
      toast.success('Won’t suggest them again');
    } catch (error) {
      toast.error('Nothing changed', { description: errorMessage(error) });
    } finally {
      setBusy(null);
    }
  };

  const merge = async (other: PersonSummary) => {
    setBusy(other.id);
    try {
      const merged = await peopleActions.mergeMany(queryClient, [other.id], person.id);
      drop(other.id);
      toast.success(`${photos(other.count)} joined ${displayName(merged)}`);
      setConfirming(null);
    } catch (error) {
      toast.error('They weren’t merged', { description: errorMessage(error) });
    } finally {
      setBusy(null);
    }
  };

  return (
    <section aria-labelledby={id} className="mx-4 mt-4 rounded-lg border bg-surface sm:mx-8">
      <div className="flex items-start justify-between gap-3 px-4 pt-3.5 pb-3">
        <div className="min-w-0">
          <h2 id={id} className="text-sm font-medium">
            Might be {person.name ?? 'this person'} too{' '}
            <span className="font-normal text-ink-muted tabular-nums">· {people.length}</span>
          </h2>
          <p className="mt-0.5 text-xs text-ink-subtle">
            These faces look a lot like theirs, often the same person from the side or years apart.
          </p>
        </div>
        <Button
          variant="ghost"
          size="sm"
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
          className="-mr-2 shrink-0"
        >
          {open ? 'Hide' : 'Show'}
          <ChevronDown
            className={cn('transition-transform duration-(--duration-fast)', open && 'rotate-180')}
            aria-hidden="true"
          />
        </Button>
      </div>
      {open && (
        <ul className="grid grid-cols-2 gap-2.5 border-t p-3 sm:grid-cols-[repeat(auto-fill,minmax(10rem,1fr))] sm:gap-3 sm:p-4">
          {people.map(({ person: other }) => (
            <li
              key={other.id}
              className="flex flex-col items-center rounded-lg border bg-background p-3 text-center"
            >
              <Link
                href={`/people/${other.id}`}
                className="group flex flex-col items-center rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus"
              >
                <FaceThumb
                  crop={other.cover}
                  className="size-14 transition-[filter] duration-(--duration-hover) group-hover:brightness-90"
                />
                <span
                  className={cn(
                    'mt-2 max-w-full truncate text-sm',
                    other.name ? 'font-medium' : 'text-ink-muted',
                  )}
                >
                  {other.name ?? 'Unnamed'}
                </span>
                <span className="text-xs text-ink-subtle tabular-nums">{photos(other.count)}</span>
              </Link>
              <div className="mt-3 grid w-full gap-1.5">
                <Button
                  size="xs"
                  className="h-8"
                  disabled={busy !== null}
                  onClick={() => setConfirming(other)}
                >
                  Same person
                </Button>
                <Button
                  size="xs"
                  variant="ghost"
                  className="h-8"
                  disabled={busy !== null}
                  onClick={() => void notSame(other)}
                >
                  {busy === other.id && confirming === null && (
                    <Loader2 className="animate-spin" aria-hidden="true" />
                  )}
                  Not the same
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}

      <AlertDialog
        open={confirming !== null}
        onOpenChange={(next) => !next && busy === null && setConfirming(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Is this {person.name ?? 'the same person'}?</AlertDialogTitle>
            <AlertDialogDescription>
              {confirming &&
                `${photos(confirming.count)} ${confirming.count === 1 ? 'joins' : 'join'} ${displayName(person)}, and new photos of them will too.`}{' '}
              If one is someone else, select it on this page and choose “Not this person”.
            </AlertDialogDescription>
          </AlertDialogHeader>
          {confirming && (
            <div className="flex items-center justify-center gap-3" aria-hidden="true">
              <FaceThumb crop={confirming.cover} eager className="size-16" />
              <ChevronRight className="size-5 text-ink-subtle" />
              <FaceThumb crop={person.cover} eager className="size-16" />
            </div>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy !== null}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={busy !== null}
              onClick={(event) => {
                event.preventDefault();
                if (confirming) void merge(confirming);
              }}
            >
              {busy !== null && <Loader2 className="animate-spin" aria-hidden="true" />}
              Yes, same person
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
