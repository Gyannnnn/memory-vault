import {
  exportCatalogue,
  exportPaths,
  exportReadme,
  type ExportItem,
  type ExportPage,
} from '@memory-vault/shared';
import { createSHA256 } from 'hash-wasm';

/**
 * "Export to a drive" in the browser: every original, written into a folder the person picked
 * (Chrome and Edge let a page write to one), in the same layout as `vault export`, each
 * checked against its SHA-256 as it streams in. A browser can't make hard links or set file
 * dates, so each file is written once, in the first place it was found; catalogue.json lists
 * the rest, and `vault export` into the same folder adds them.
 */

declare global {
  interface Window {
    showDirectoryPicker?: (options?: {
      id?: string;
      mode?: 'read' | 'readwrite';
      startIn?: 'desktop' | 'documents' | 'downloads';
    }) => Promise<FileSystemDirectoryHandle>;
  }
}

export const canExportToFolder = () => typeof window !== 'undefined' && 'showDirectoryPicker' in window;

/** The folder an export goes into, inside the one picked (unless that already is one). */
export const EXPORT_FOLDER = 'Memory Vault export';

export interface ExportSource {
  /** A page of the library (or, for a sample, one page of random files). */
  page: (cursor?: string) => Promise<ExportPage>;
  /** A fresh download link, when one has expired. */
  freshUrl: (assetId: string) => Promise<string>;
}

export interface ExportFailure {
  path: string;
  reason: string;
}

export interface ExportProgress {
  state: 'running' | 'stopped' | 'done' | 'error';
  /** Where it's going, as far as a browser can tell: "T7/Memory Vault export". */
  folder: string;
  total: number;
  totalBytes: number;
  /** Files dealt with so far: written, already there, or failed. */
  done: number;
  written: number;
  present: number;
  bytesDone: number;
  failures: ExportFailure[];
  /** Why it stopped, when something stopped all of it (a full drive, a lost permission). */
  error: string | null;
  startedAt: number;
  /** Bytes a second over the last half minute or so. */
  rate: number;
}

export interface ExportOptions {
  signal: AbortSignal;
  onProgress: (progress: ExportProgress) => void;
  concurrency?: number;
  /** Read every written file back from the drive and check it again (the drill's sample). */
  verifyOnDisk?: boolean;
  /** Write catalogue.json and README.txt at the end (a whole export, not a sample). */
  writeCatalogue?: boolean;
  fetch?: typeof fetch;
}

class FatalError extends Error {}

const errorName = (error: unknown) => (error as { name?: string } | null)?.name;

function describe(error: unknown): string {
  if (errorName(error) === 'QuotaExceededError') return 'The drive is full';
  if (errorName(error) === 'NotAllowedError') return 'The browser no longer allows writing to that folder';
  return error instanceof Error ? error.message : String(error);
}

/** Chooses (or creates) the export folder inside the picked one. */
export async function exportRoot(
  picked: FileSystemDirectoryHandle,
  name = EXPORT_FOLDER,
): Promise<{ root: FileSystemDirectoryHandle; label: string }> {
  if (picked.name === name) return { root: picked, label: picked.name };
  // An export folder picked directly (it has the catalogue from last time): carry on in it.
  const isExport = await picked
    .getFileHandle('catalogue.json')
    .then(() => true)
    .catch(() => false);
  if (isExport) return { root: picked, label: picked.name };
  return { root: await picked.getDirectoryHandle(name, { create: true }), label: `${picked.name}/${name}` };
}

async function hashFile(file: File): Promise<string> {
  const hasher = await createSHA256();
  hasher.init();
  const reader = file.stream().getReader();
  for (let next = await reader.read(); !next.done; next = await reader.read()) hasher.update(next.value);
  return hasher.digest('hex');
}

export async function runBrowserExport(
  picked: FileSystemDirectoryHandle,
  source: ExportSource,
  options: ExportOptions,
  rootName = EXPORT_FOLDER,
): Promise<ExportProgress> {
  const doFetch = options.fetch ?? fetch.bind(globalThis);
  // Stopping, from outside (Stop) or inside (the drive is full), stops every download at once.
  const stopper = new AbortController();
  const signal = stopper.signal;
  const stop = () => stopper.abort(options.signal.reason);
  if (options.signal.aborted) stop();
  else options.signal.addEventListener('abort', stop, { once: true });
  const { root, label } = await exportRoot(picked, rootName);
  const progress: ExportProgress = {
    state: 'running',
    folder: label,
    total: 0,
    totalBytes: 0,
    done: 0,
    written: 0,
    present: 0,
    bytesDone: 0,
    failures: [],
    error: null,
    startedAt: Date.now(),
    rate: 0,
  };
  const samples: [number, number][] = [];
  let lastReport = 0;
  const report = (force = false) => {
    const now = Date.now();
    if (!force && now - lastReport < 250) return;
    lastReport = now;
    samples.push([now, progress.bytesDone]);
    while (samples.length > 2 && now - samples[0]![0] > 30_000) samples.shift();
    const [t0, b0] = samples[0]!;
    progress.rate = now > t0 ? ((progress.bytesDone - b0) * 1000) / (now - t0) : 0;
    options.onProgress({ ...progress, failures: [...progress.failures] });
  };

  const folders = new Map<string, Promise<FileSystemDirectoryHandle>>();
  const folder = (segments: string[]): Promise<FileSystemDirectoryHandle> => {
    const key = segments.join('/');
    if (!segments.length) return Promise.resolve(root);
    let handle = folders.get(key);
    if (!handle) {
      handle = folder(segments.slice(0, -1)).then((parent) =>
        parent.getDirectoryHandle(segments.at(-1)!, { create: true }),
      );
      folders.set(key, handle);
    }
    return handle;
  };

  const exportOne = async (item: ExportItem): Promise<'written' | 'present'> => {
    const path = exportPaths(item)[0]!;
    const segments = path.split('/');
    const name = segments.pop()!;
    const directory = await folder(segments);
    const existing = await directory
      .getFileHandle(name)
      .then((handle) => handle.getFile())
      .catch((error: unknown) => {
        if (errorName(error) === 'NotFoundError') return null;
        throw error;
      });
    // A 0-byte file is what an interrupted write leaves behind: do that one again.
    if (existing && existing.size === item.sizeBytes && (existing.size > 0 || item.sizeBytes === 0)) {
      if (options.verifyOnDisk && (await hashFile(existing)) !== item.sha256)
        throw new Error('the file there differs from the original; left as it is');
      progress.bytesDone += item.sizeBytes;
      return 'present';
    }
    if (existing && existing.size > 0) throw new Error('a different file is already there; left as it is');

    let lastError: unknown;
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      if (signal.aborted) throw signal.reason;
      let counted = 0;
      let writable: FileSystemWritableFileStream | null = null;
      try {
        const url = attempt === 1 ? item.url : await source.freshUrl(item.id);
        const response = await doFetch(url, { signal });
        if (!response.ok || !response.body) throw new Error(`storage answered ${response.status}`);
        const handle = await directory.getFileHandle(name, { create: true });
        writable = await handle.createWritable();
        const hasher = await createSHA256();
        hasher.init();
        const reader = response.body.getReader();
        for (let next = await reader.read(); !next.done; next = await reader.read()) {
          hasher.update(next.value);
          await writable.write(next.value);
          counted += next.value.byteLength;
          progress.bytesDone += next.value.byteLength;
          report();
        }
        if (counted !== item.sizeBytes) throw new Error(`got ${counted} bytes instead of ${item.sizeBytes}`);
        if (hasher.digest('hex') !== item.sha256) throw new Error('the download does not match its SHA-256');
        await writable.close();
        writable = null;
        if (options.verifyOnDisk) {
          const written = await (await directory.getFileHandle(name)).getFile();
          if ((await hashFile(written)) !== item.sha256)
            throw new Error('the copy on the drive does not match its SHA-256');
        }
        return 'written';
      } catch (error) {
        progress.bytesDone -= counted;
        lastError = error;
        if (writable) await writable.abort().catch(() => undefined);
        // Nothing half-written is left behind under the original's name.
        await directory.removeEntry(name).catch(() => undefined);
        if (errorName(error) === 'AbortError' || signal.aborted) throw error;
        if (errorName(error) === 'QuotaExceededError' || errorName(error) === 'NotAllowedError')
          throw new FatalError(describe(error));
      }
    }
    throw lastError;
  };

  const catalogue: Omit<ExportItem, 'url'>[] = [];
  try {
    let cursor: string | undefined;
    do {
      const page = await source.page(cursor);
      if (page.total !== null) progress.total = page.total;
      if (page.totalBytes !== null) progress.totalBytes = page.totalBytes;
      report(true);
      const queue = [...page.items];
      const worker = async () => {
        for (let item = queue.shift(); item; item = queue.shift()) {
          if (signal.aborted) return;
          try {
            const result = await exportOne(item);
            progress[result] += 1;
            const { url: _url, ...entry } = item;
            catalogue.push(entry);
          } catch (error) {
            if (error instanceof FatalError) {
              stopper.abort(error);
              throw error;
            }
            if (errorName(error) === 'AbortError' || signal.aborted) return;
            progress.failures.push({ path: exportPaths(item)[0]!, reason: describe(error) });
          }
          progress.done += 1;
          report();
        }
      };
      await Promise.all(Array.from({ length: options.concurrency ?? 3 }, worker));
      cursor = signal.aborted ? undefined : (page.nextCursor ?? undefined);
    } while (cursor);

    if (signal.aborted) {
      progress.state = signal.reason instanceof FatalError ? 'error' : 'stopped';
      if (signal.reason instanceof FatalError) progress.error = signal.reason.message;
    } else {
      const write = async (fileName: string, text: string) => {
        const handle = await root.getFileHandle(fileName, { create: true });
        const writable = await handle.createWritable();
        await writable.write(text);
        await writable.close();
      };
      if (options.writeCatalogue) {
        await write('catalogue.json', exportCatalogue(catalogue));
        await write(
          'README.txt',
          exportReadme({
            files: catalogue.length,
            bytes: progress.totalBytes,
            when: new Date(),
            method: 'browser',
          }),
        );
      }
      if (progress.failures.length)
        await write(
          'export-problems.txt',
          progress.failures.map((failure) => `${failure.path}\t${failure.reason}`).join('\n') + '\n',
        );
      else await root.removeEntry('export-problems.txt').catch(() => undefined);
      progress.state = 'done';
    }
  } catch (error) {
    progress.state = 'error';
    progress.error = describe(error);
  } finally {
    options.signal.removeEventListener('abort', stop);
  }
  report(true);
  return progress;
}
