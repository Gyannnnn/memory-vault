import type { AssetSearchQuery } from '@memory-vault/shared';

/** Everything a search can be narrowed by; all of it lives in the address. */
export interface Filters {
  q?: string;
  kind?: string;
  from?: string;
  to?: string;
  place?: string;
  camera?: string;
  source?: string;
  /** Comma-separated person ids: photos with all of them. */
  person?: string;
  favorite?: '1';
  order?: 'oldest';
}

export const FILTER_KEYS = [
  'q',
  'kind',
  'from',
  'to',
  'place',
  'camera',
  'source',
  'person',
  'favorite',
  'order',
] as const satisfies readonly (keyof Filters & keyof AssetSearchQuery)[];

export const KINDS = [
  { value: undefined, label: 'All' },
  { value: 'photo,raw', label: 'Photos' },
  { value: 'video', label: 'Videos' },
  { value: 'document', label: 'Documents' },
] as const;

const KIND_NAMES: Record<string, string> = {
  photo: 'Photos',
  raw: 'RAW photos',
  video: 'Videos',
  document: 'Documents',
};

/** "Photos" for `photo,raw`; a link with other kinds still reads as words. */
export function kindLabel(kind: string): string {
  return (
    KINDS.find((item) => item.value === kind)?.label ??
    kind
      .split(',')
      .map((name) => KIND_NAMES[name] ?? name)
      .join(', ')
  );
}

export function readFilters(params: URLSearchParams): Filters {
  const filters: Filters = {};
  for (const key of FILTER_KEYS) {
    const value = params.get(key);
    if (!value) continue;
    if (key === 'favorite') {
      if (value === '1') filters.favorite = '1';
    } else if (key === 'order') {
      if (value === 'oldest') filters.order = 'oldest';
    } else {
      filters[key] = value;
    }
  }
  return filters;
}

/** Filters live in the address, so a search can be bookmarked and Back works; typing doesn't add history. */
export function writeFilters(filters: Filters) {
  const url = new URL(window.location.href);
  for (const key of FILTER_KEYS) {
    const value = filters[key];
    if (value) url.searchParams.set(key, value);
    else url.searchParams.delete(key);
  }
  const next = `${url.pathname}${url.search}`;
  if (next !== `${window.location.pathname}${window.location.search}`)
    window.history.replaceState(null, '', next);
}

/** A whole calendar year as a date range. */
export const yearRange = (year: string | number) => ({ from: `${year}-01-01`, to: `${year}-12-31` });

/** The year a range stands for, if it is exactly one year. */
export function yearOf(filters: Filters): string | undefined {
  const year = filters.from?.slice(0, 4);
  return year && filters.from === `${year}-01-01` && filters.to === `${year}-12-31` ? year : undefined;
}

/** How many filters are set, the search text aside (for the Filters button). */
export function countFilters(filters: Filters): number {
  return (
    Number(Boolean(filters.kind)) +
    Number(Boolean(filters.from || filters.to)) +
    Number(Boolean(filters.place)) +
    Number(Boolean(filters.camera)) +
    Number(Boolean(filters.source)) +
    (filters.person ? filters.person.split(',').length : 0) +
    Number(Boolean(filters.favorite)) +
    Number(Boolean(filters.order))
  );
}

/** Every filter off. */
export const EMPTY: Partial<Filters> = {
  q: undefined,
  kind: undefined,
  from: undefined,
  to: undefined,
  place: undefined,
  camera: undefined,
  source: undefined,
  person: undefined,
  favorite: undefined,
  order: undefined,
};
