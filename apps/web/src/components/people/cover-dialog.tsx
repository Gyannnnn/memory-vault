'use client';

import type { FaceCrop, PersonSummary } from '@memory-vault/shared';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Loader2, Sparkles } from 'lucide-react';
import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';
import { errorMessage } from '@/lib/api';
import { libraryQueries } from '@/lib/library';
import { people as peopleActions } from '@/lib/organise';
import { cn } from '@/lib/utils';
import { FaceThumb } from './face-thumb';
import { displayName } from './people-utils';

/** The same face of the same photo (signed links differ in their query string). */
const sameFace = (a: FaceCrop | null, b: FaceCrop) =>
  a !== null && a.src.split('?')[0] === b.src.split('?')[0] && a.box.join() === b.box.join();

/** Picks the face shown for someone, from all of theirs, the best-looking first. */
export function CoverDialog({
  person,
  open,
  onOpenChange,
}: {
  person: PersonSummary;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const faces = useInfiniteQuery({ ...libraryQueries.personFaces(person.id), enabled: open });
  const [busy, setBusy] = useState<string | null>(null);
  const items = useMemo(() => faces.data?.pages.flatMap((page) => page.faces) ?? [], [faces.data]);
  const total = faces.data?.pages[0]?.total ?? 0;

  const choose = async (key: string, coverFaceId: string | null) => {
    setBusy(key);
    try {
      await peopleActions.update(queryClient, person.id, { coverFaceId });
      toast.success(coverFaceId ? 'Cover changed' : 'Cover chosen automatically again');
      onOpenChange(false);
    } catch (error) {
      toast.error('The cover didn’t change', { description: errorMessage(error) });
    } finally {
      setBusy(null);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => busy === null && onOpenChange(next)}>
      <DialogContent className="flex max-h-[min(680px,calc(100dvh-2rem))] flex-col gap-0 overflow-hidden p-0 sm:max-w-2xl">
        <div className="shrink-0 border-b px-5 pt-5 pb-4 pr-12">
          <DialogTitle className="text-base">Choose a cover for {displayName(person)}</DialogTitle>
          <DialogDescription className="mt-1 text-sm text-ink-muted">
            {total > 0
              ? `${total.toLocaleString()} ${total === 1 ? 'face' : 'faces'}, the clearest first.`
              : 'Their faces, the clearest first.'}
          </DialogDescription>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          {faces.isPending ? (
            <ul className="grid grid-cols-4 gap-3 sm:grid-cols-6" aria-label="Loading faces">
              {Array.from({ length: 12 }, (_, index) => (
                <li key={index}>
                  <Skeleton className="aspect-square rounded-full" />
                </li>
              ))}
            </ul>
          ) : faces.isError ? (
            <div role="alert" className="py-10 text-center text-sm">
              <p className="font-medium">Their faces couldn’t be loaded</p>
              <Button variant="link" onClick={() => void faces.refetch()}>
                Try again
              </Button>
            </div>
          ) : (
            <>
              <ul className="grid grid-cols-4 gap-3 sm:grid-cols-6">
                {items.map((face, index) => {
                  const current = sameFace(person.cover, face.crop);
                  return (
                    <li key={face.faceId}>
                      <button
                        type="button"
                        disabled={busy !== null}
                        aria-label={`Face ${index + 1}${current ? ', the cover now' : ''}`}
                        aria-current={current || undefined}
                        onClick={() =>
                          current ? onOpenChange(false) : void choose(face.faceId, face.faceId)
                        }
                        className={cn(
                          'group relative block w-full rounded-full transition-transform duration-(--duration-fast) disabled:opacity-60',
                          'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-focus',
                          '[@media(hover:hover)]:hover:scale-[1.04] motion-reduce:hover:scale-100',
                          current && 'ring-2 ring-ink ring-offset-2 ring-offset-surface',
                        )}
                      >
                        <FaceThumb crop={face.crop} eager={index < 12} className="aspect-square w-full" />
                        {current && (
                          <span className="absolute right-0 bottom-0 grid size-6 place-items-center rounded-full bg-ink text-ink-inverse ring-2 ring-surface">
                            <Check className="size-3.5" aria-hidden="true" />
                          </span>
                        )}
                        {busy === face.faceId && (
                          <span className="absolute inset-0 grid place-items-center rounded-full bg-scrim/40">
                            <Loader2 className="size-5 animate-spin text-ink-inverse" aria-label="Saving" />
                          </span>
                        )}
                      </button>
                    </li>
                  );
                })}
              </ul>
              {faces.hasNextPage && (
                <div className="mt-4 text-center">
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={faces.isFetchingNextPage}
                    onClick={() => void faces.fetchNextPage()}
                  >
                    {faces.isFetchingNextPage && <Loader2 className="animate-spin" aria-hidden="true" />}
                    Show more
                  </Button>
                </div>
              )}
            </>
          )}
        </div>
        {person.coverChosen && (
          <div className="flex shrink-0 items-center justify-between gap-3 border-t px-5 py-3">
            <p className="text-sm text-ink-muted">You chose this cover.</p>
            <Button
              variant="outline"
              size="sm"
              disabled={busy !== null}
              onClick={() => void choose('auto', null)}
            >
              {busy === 'auto' ? (
                <Loader2 className="animate-spin" aria-hidden="true" />
              ) : (
                <Sparkles aria-hidden="true" />
              )}
              Choose automatically
            </Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
