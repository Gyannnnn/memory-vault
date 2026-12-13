import type {
  PeopleList,
  PersonFacesPage,
  PersonSummary,
  SimilarPeople,
  AlbumList,
  AlbumSummary,
  AssetDetail,
  AssetPage,
  AssetSearchQuery,
  AssetTile,
  ExploreResponse,
  FacetsResponse,
  FolderListing,
  MapPointsResponse,
  OnThisDayResponse,
  TimelineResponse,
} from '@memory-vault/shared';
import { infiniteQueryOptions, queryOptions } from '@tanstack/react-query';
import { api } from './api';

/** Media links are signed for at least two hours; refresh well before that. */
const MEDIA_STALE_MS = 45 * 60_000;

export const libraryQueries = {
  timeline: () =>
    queryOptions({
      queryKey: ['timeline'],
      queryFn: () => api<TimelineResponse>('/timeline'),
      staleTime: 5 * 60_000,
    }),
  month: (month: string) =>
    queryOptions({
      queryKey: ['timeline', month],
      queryFn: async () => (await api<{ items: AssetTile[] }>(`/timeline/${month}`)).items,
      staleTime: MEDIA_STALE_MS,
      gcTime: 2 * 60 * 60_000,
    }),
  asset: (id: string) =>
    queryOptions({
      queryKey: ['asset', id],
      queryFn: () => api<AssetDetail>(`/assets/${id}`),
      staleTime: MEDIA_STALE_MS,
    }),
  facets: () =>
    queryOptions({
      queryKey: ['facets'],
      queryFn: () => api<FacetsResponse>('/search/facets'),
      staleTime: 10 * 60_000,
    }),
  /** The Search page before anything is typed. */
  explore: () =>
    queryOptions({
      queryKey: ['explore'],
      queryFn: () => api<ExploreResponse>('/search/explore'),
      staleTime: MEDIA_STALE_MS,
    }),
  onThisDay: (date: string) =>
    queryOptions({
      queryKey: ['on-this-day', date],
      queryFn: () => api<OnThisDayResponse>(`/memories/on-this-day?date=${date}`),
      staleTime: MEDIA_STALE_MS,
    }),
  mapPoints: () =>
    queryOptions({
      queryKey: ['map-points'],
      queryFn: () => api<MapPointsResponse>('/map/points'),
      staleTime: 10 * 60_000,
    }),
  search: (query: Omit<AssetSearchQuery, 'cursor'>) =>
    infiniteQueryOptions({
      queryKey: ['search', query],
      queryFn: ({ pageParam }) =>
        api<AssetPage>(`/assets?${toSearchParams({ ...query, cursor: pageParam })}`),
      initialPageParam: undefined as string | undefined,
      getNextPageParam: (page) => page.nextCursor ?? undefined,
      staleTime: MEDIA_STALE_MS,
    }),
  albums: () =>
    queryOptions({
      queryKey: ['albums'],
      queryFn: () => api<AlbumList>('/albums'),
      staleTime: MEDIA_STALE_MS,
    }),
  people: () =>
    queryOptions({
      queryKey: ['people'],
      queryFn: () => api<PeopleList>('/people'),
      staleTime: MEDIA_STALE_MS,
    }),
  person: (id: string) =>
    queryOptions({
      queryKey: ['people', id],
      queryFn: () => api<PersonSummary>(`/people/${id}`),
      staleTime: MEDIA_STALE_MS,
    }),
  /** A person's faces, best cover first. */
  personFaces: (id: string) =>
    infiniteQueryOptions({
      queryKey: ['people', id, 'faces'],
      queryFn: ({ pageParam }) => api<PersonFacesPage>(`/people/${id}/faces?offset=${pageParam}&limit=48`),
      initialPageParam: 0,
      getNextPageParam: (page, pages) => {
        const loaded = pages.reduce((sum, item) => sum + item.faces.length, 0);
        return page.faces.length > 0 && loaded < page.total ? loaded : undefined;
      },
      staleTime: MEDIA_STALE_MS,
    }),
  /** People who might be the same person as this one. */
  similarPeople: (id: string) =>
    queryOptions({
      queryKey: ['people', id, 'similar'],
      queryFn: () => api<SimilarPeople>(`/people/${id}/similar`),
      staleTime: MEDIA_STALE_MS,
    }),
  album: (id: string) =>
    queryOptions({
      queryKey: ['albums', id],
      queryFn: () => api<AlbumSummary>(`/albums/${id}`),
      staleTime: MEDIA_STALE_MS,
    }),
  folder: (id: string | null) =>
    infiniteQueryOptions({
      queryKey: ['folder', id ?? 'root'],
      queryFn: ({ pageParam }) =>
        api<FolderListing>(
          `/folders${id ? `/${id}` : ''}?limit=200${pageParam ? `&cursor=${encodeURIComponent(pageParam)}` : ''}`,
        ),
      initialPageParam: undefined as string | undefined,
      getNextPageParam: (page) => page.nextCursor ?? undefined,
      staleTime: MEDIA_STALE_MS,
    }),
};

export function toSearchParams(
  query: Record<string, string | number | readonly string[] | undefined>,
): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null || value === '') continue;
    params.set(key, Array.isArray(value) ? value.join(',') : String(value));
  }
  return params.toString();
}

/** Today's date on this device, as the API expects for "On this day". */
export function localToday(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}
