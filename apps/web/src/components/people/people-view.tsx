'use client';

import type { PersonSummary } from '@memory-vault/shared';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Users } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { AlbumNameDialog } from '@/components/albums/album-name-dialog';
import { PageHeader } from '@/components/page-header';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { libraryQueries } from '@/lib/library';
import { people as peopleActions } from '@/lib/organise';
import { FaceThumb } from './face-thumb';

/** Unnamed people with fewer photos than this wait under "More people". */
const SHOWN_FROM = 5;

const photos = (count: number) => `${count.toLocaleString()} ${count === 1 ? 'photo' : 'photos'}`;

function PersonCard({ person, onName }: { person: PersonSummary; onName: (person: PersonSummary) => void }) {
  return (
    <li className="flex flex-col items-center text-center">
      <Link
        href={`/people/${person.id}`}
        aria-label={`${person.name ?? 'Unnamed person'}, ${photos(person.count)}`}
        className="group block w-full rounded-full outline-none focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-focus"
      >
        <FaceThumb
          crop={person.cover}
          className="aspect-square w-full transition-transform duration-(--duration-hover) group-hover:scale-[1.03] motion-reduce:group-hover:scale-100"
        />
      </Link>
      {person.name ? (
        <p className="mt-2 w-full truncate text-sm font-medium">{person.name}</p>
      ) : (
        <button
          type="button"
          onClick={() => onName(person)}
          className="mt-1.5 min-h-8 rounded-md px-2 text-sm text-ink-muted underline-offset-4 hover:text-ink hover:underline focus-visible:outline-2 focus-visible:outline-focus"
        >
          Add a name
        </button>
      )}
      <p className="text-xs text-ink-subtle tabular-nums">{photos(person.count)}</p>
    </li>
  );
}

function Grid({ people, onName }: { people: PersonSummary[]; onName: (person: PersonSummary) => void }) {
  return (
    <ul className="grid grid-cols-3 gap-x-4 gap-y-6 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 xl:grid-cols-8">
      {people.map((person) => (
        <PersonCard key={person.id} person={person} onName={onName} />
      ))}
    </ul>
  );
}

export function PeopleView() {
  const list = useQuery(libraryQueries.people());
  const queryClient = useQueryClient();
  const [naming, setNaming] = useState<PersonSummary | null>(null);
  const [showMore, setShowMore] = useState(false);
  const [showHidden, setShowHidden] = useState(false);

  const everyone = list.data?.people ?? [];
  const visible = everyone.filter((person) => !person.hidden);
  const main = visible.filter((person) => person.name || person.count >= SHOWN_FROM);
  const more = visible.filter((person) => !person.name && person.count < SHOWN_FROM);
  const hidden = everyone.filter((person) => person.hidden);

  return (
    <>
      <PageHeader
        title="People"
        description={
          list.data && visible.length > 0
            ? `${visible.length.toLocaleString()} ${visible.length === 1 ? 'person' : 'people'}`
            : undefined
        }
      />
      <div className="space-y-10 px-4 py-6 sm:px-8">
        {list.isPending ? (
          <ul className="grid grid-cols-3 gap-4 sm:grid-cols-5 lg:grid-cols-8" aria-label="Loading people">
            {Array.from({ length: 8 }, (_, index) => (
              <li key={index}>
                <Skeleton className="aspect-square rounded-full" />
              </li>
            ))}
          </ul>
        ) : list.isError ? (
          <div role="alert" className="py-16 text-center">
            <p className="font-medium">People couldn’t be loaded</p>
            <button
              type="button"
              onClick={() => void list.refetch()}
              className="mt-3 min-h-11 text-sm font-medium underline underline-offset-4"
            >
              Try again
            </button>
          </div>
        ) : everyone.length === 0 ? (
          <div className="py-24 text-center">
            <Users className="mx-auto size-6 text-ink-subtle" strokeWidth={1.6} aria-hidden="true" />
            <p className="mt-4 text-lg font-medium">No people yet</p>
            <p className="mx-auto mt-1.5 max-w-sm text-sm text-ink-muted">
              Faces are grouped as your photos are processed. Name someone once and their new photos join
              them.
            </p>
          </div>
        ) : (
          <>
            {main.length > 0 && <Grid people={main} onName={setNaming} />}

            {more.length > 0 && (
              <section aria-labelledby="more-people">
                <div className="flex items-center justify-between gap-4 border-t pt-6">
                  <h2 id="more-people" className="text-sm font-medium">
                    More people{' '}
                    <span className="font-normal text-ink-muted">· {more.length.toLocaleString()}</span>
                  </h2>
                  <Button variant="ghost" size="sm" onClick={() => setShowMore((value) => !value)}>
                    {showMore ? 'Show fewer' : 'Show them'}
                  </Button>
                </div>
                {showMore && (
                  <div className="mt-6">
                    <Grid people={more} onName={setNaming} />
                  </div>
                )}
              </section>
            )}

            {hidden.length > 0 && (
              <section aria-labelledby="hidden-people">
                <div className="flex items-center justify-between gap-4 border-t pt-6">
                  <h2 id="hidden-people" className="text-sm font-medium">
                    Hidden{' '}
                    <span className="font-normal text-ink-muted">· {hidden.length.toLocaleString()}</span>
                  </h2>
                  <Button variant="ghost" size="sm" onClick={() => setShowHidden((value) => !value)}>
                    {showHidden ? 'Show fewer' : 'Show them'}
                  </Button>
                </div>
                {showHidden && (
                  <div className="mt-6">
                    <Grid people={hidden} onName={setNaming} />
                  </div>
                )}
              </section>
            )}
          </>
        )}
      </div>

      <AlbumNameDialog
        open={naming !== null}
        onOpenChange={(open) => !open && setNaming(null)}
        title="Who is this?"
        submitLabel="Save"
        emptyMessage="Type their name"
        onSubmit={async (name) => {
          await peopleActions.update(queryClient, naming!.id, { name });
          setNaming(null);
        }}
      />
    </>
  );
}
