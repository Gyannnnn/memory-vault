import type { PersonSummary } from '@memory-vault/shared';

export const photos = (count: number) => `${count.toLocaleString()} ${count === 1 ? 'photo' : 'photos'}`;

export const displayName = (person: Pick<PersonSummary, 'name'>) => person.name ?? 'Unnamed person';

/** Lower case without accents, so "Srínibas" and "srinibas" are the same. */
export const fold = (text: string) =>
  text
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase();

/**
 * Whether every word typed starts a word of their name or of one of their relationships:
 * "srini" and "das" both find "Srinibas Das", "class" finds a Classmate.
 */
export function matches(person: PersonSummary, query: string): boolean {
  const typed = fold(query).split(/\s+/).filter(Boolean);
  if (typed.length === 0) return true;
  const words = fold([person.name ?? '', ...person.relationships].join(' '))
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
  return typed.every((part) => words.some((word) => word.startsWith(part)));
}

export type PeopleSort = 'name' | 'photos';

/** By name (the unnamed last, most photos first), or by most photos. */
export function sortPeople(people: PersonSummary[], sort: PeopleSort): PersonSummary[] {
  return [...people].sort((a, b) => {
    if (sort === 'name' && (a.name || b.name)) {
      if (!a.name) return 1;
      if (!b.name) return -1;
      return a.name.localeCompare(b.name);
    }
    return b.count - a.count || (a.name ?? '').localeCompare(b.name ?? '') || a.id.localeCompare(b.id);
  });
}

/** "2019 – 2026", or "2024" when every photo is from one year. */
export function years(span: PersonSummary['span']): string | null {
  if (!span) return null;
  const from = span.from.slice(0, 4);
  const to = span.to.slice(0, 4);
  return from === to ? from : `${from} – ${to}`;
}

/** Every relationship label in use, the ready-made ones first, each once. */
export function labelsInUse(people: PersonSummary[], presets: readonly string[]): string[] {
  const labels: string[] = [];
  for (const label of [...presets, ...people.flatMap((person) => person.relationships)])
    if (!labels.some((have) => fold(have) === fold(label))) labels.push(label);
  return labels;
}
