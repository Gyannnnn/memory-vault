import type { ExportItem } from './api/export';
import { formatBytes } from './format';

/**
 * Where an export puts each file, shared by `vault export` and the web app's "Export to a
 * drive", so both make the same folder tree and either can carry on from the other.
 */

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i;

/** One path segment that works on Linux, macOS and Windows drives; null for "", "." and "..". */
export function safeSegment(segment: string): string | null {
  if (segment === '' || segment === '.' || segment === '..') return null;
  const cleaned = [...segment]
    .map((char) => (char.charCodeAt(0) < 32 || '<>:"\\|?*'.includes(char) ? '_' : char))
    .join('')
    .replace(/[. ]+$/, '');
  if (!cleaned) return '_';
  return WINDOWS_RESERVED.test(cleaned) ? `_${cleaned}` : cleaned;
}

/** Where a file goes: once per place it was found (source/path), or unsorted/ if it has none. */
export function exportPaths(item: Pick<ExportItem, 'origins' | 'originalName' | 'sha256'>): string[] {
  const paths = item.origins
    .map((origin) => {
      const segments = origin.path
        .split('/')
        .map(safeSegment)
        .filter((part): part is string => part !== null);
      const source = safeSegment(origin.sourceId.replace(':', '-'));
      return segments.length && source ? [source, ...segments].join('/') : null;
    })
    .filter((path): path is string => path !== null);
  const unique = [...new Set(paths)];
  return unique.length ? unique : [`unsorted/${safeSegment(item.originalName) ?? item.sha256}`];
}

/** The date a file should carry: when it was last changed where it was found. */
export function fileTime(
  item: Pick<ExportItem, 'modifiedAt' | 'takenAt' | 'localAt'>,
  originModifiedAt?: string | null,
): Date {
  const value = originModifiedAt ?? item.modifiedAt ?? item.takenAt ?? item.localAt;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? new Date() : date;
}

/** catalogue.json: every file with its SHA-256, dates, place and every path it was found at. */
export function exportCatalogue(items: Omit<ExportItem, 'url'>[], exportedAt = new Date()): string {
  const files = [...items].sort((a, b) => a.localAt.localeCompare(b.localAt) || a.id.localeCompare(b.id));
  return `${JSON.stringify({ exportedAt: exportedAt.toISOString(), files }, null, 1)}\n`;
}

/** README.txt at the top of an export. */
export function exportReadme(input: {
  files: number;
  bytes: number;
  when: Date;
  method: 'cli' | 'browser';
}): string {
  const where =
    input.method === 'cli'
      ? `A file that was in several places appears in each (as hard links, so it
takes the space of one). Each file carries its original modification date.`
      : `Made from the web app, which writes each file once: in the first place it
was found. catalogue.json lists every other place, and the original dates
(a browser can't set a file's date). Running \`vault export <this folder>\`
adds the other places as hard links and sets every file's original date,
without downloading anything already here.`;
  return `Memory Vault export
===================

Made ${input.when.toUTCString()}: ${input.files.toLocaleString('en')} files, ${formatBytes(input.bytes)}.

Every original is here exactly as it was uploaded, byte for byte, in the folders it came
from: one top-level folder per source (laptop-…, phone-…, web-…), then the same path the
file had there. Files with no recorded place are in unsorted/.

${where}

catalogue.json lists every file with its SHA-256, size, capture time, place, camera and
every path it was found at. To check a file by hand:

  sha256sum "phone-s21fe/DCIM/Camera/IMG_1.jpg"

and compare with its "sha256" in the catalogue.

Exporting into this folder again resumes an interrupted export and adds anything new.
Nothing here is changed or deleted by doing so.
`;
}
