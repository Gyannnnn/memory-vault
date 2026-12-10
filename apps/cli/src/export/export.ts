import { createHash, type Hash } from 'node:crypto';
import {
  copyFileSync,
  createReadStream,
  createWriteStream,
  existsSync,
  linkSync,
  mkdirSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ExportFinishedRequest, ExportItem, ExportPage } from '@memory-vault/shared';
import {
  exportCatalogue,
  exportPaths,
  exportReadme,
  fileTime,
  formatBytes,
  formatCount,
  formatDuration,
} from '@memory-vault/shared';
import { exportLocked, type LockedExportApi } from '../locked/export';
import { LiveView, progressLine, RateMeter } from '../ui/live';
import { interruptSignal, runPool } from '../ui/pool';

/**
 * `vault export`: every original, back in the folders it came from, under its own name and
 * date, each checked against its SHA-256. Runs again to resume or to add what's new. The
 * layout (shared with the web app's export) is in `@memory-vault/shared`'s export-layout.
 */

export { exportPaths, fileTime, safeSegment } from '@memory-vault/shared';

export class ConflictError extends Error {}

async function hashExisting(path: string, hash: Hash): Promise<void> {
  for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
}

/**
 * Downloads to `<target>.part`, checking size and SHA-256, then renames it into place. A
 * `.part` from an earlier run is continued with a range request. A file already at the
 * target is left alone: if it's the right size it counts as done (re-hashed with `verify`),
 * otherwise it's someone else's file and is reported, never overwritten.
 */
export async function fetchVerified(
  url: () => Promise<string>,
  target: string,
  /** Without a SHA-256 (an encrypted locked-folder file), only the size is checked here. */
  expected: { size: number; sha256?: string },
  options: { fetch?: typeof fetch; onBytes?: (bytes: number) => void; verify?: boolean } = {},
): Promise<'downloaded' | 'resumed' | 'present'> {
  const doFetch = options.fetch ?? fetch;
  if (existsSync(target)) {
    if (statSync(target).size !== expected.size)
      throw new ConflictError('a different file is already there; left as it is');
    if (options.verify && expected.sha256) {
      const hash = createHash('sha256');
      await hashExisting(target, hash);
      if (hash.digest('hex') !== expected.sha256)
        throw new ConflictError('the file there differs from the original; left as it is');
    }
    options.onBytes?.(expected.size);
    return 'present';
  }
  mkdirSync(dirname(target), { recursive: true });
  const part = `${target}.part`;
  let have = existsSync(part) ? statSync(part).size : 0;
  if (have > expected.size) {
    rmSync(part);
    have = 0;
  }
  const hash = createHash('sha256');
  if (have > 0) await hashExisting(part, hash);
  options.onBytes?.(have);

  if (have < expected.size) {
    const request = async () => doFetch(await url(), have ? { headers: { range: `bytes=${have}-` } } : {});
    let response = await request();
    if (response.status === 403) {
      // Links expire after a few hours; ask for a fresh one once.
      await response.body?.cancel();
      response = await request();
    }
    if (have > 0 && response.status === 200) {
      // The server ignored the range and sent the whole file: start that file over.
      await response.body?.cancel();
      rmSync(part);
      options.onBytes?.(-have);
      return fetchVerified(url, target, expected, options);
    }
    if (response.status !== 200 && response.status !== 206)
      throw new Error(`storage answered ${response.status}`);
    if (!response.body) throw new Error('empty response');
    const count = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        hash.update(chunk);
        options.onBytes?.(chunk.length);
        done(null, chunk);
      },
    });
    await pipeline(
      Readable.fromWeb(response.body),
      count,
      createWriteStream(part, { flags: have ? 'a' : 'w' }),
    );
  }
  const size = statSync(part).size;
  const digest = hash.digest('hex');
  if (size !== expected.size || (expected.sha256 && digest !== expected.sha256)) {
    rmSync(part, { force: true });
    throw new Error(
      size !== expected.size
        ? `got ${size} bytes instead of ${expected.size}`
        : 'the download does not match its SHA-256',
    );
  }
  renameSync(part, target);
  return have > 0 ? 'resumed' : 'downloaded';
}

/** Puts the same file at another path without using more space (or copies it if it must). */
function placeCopy(from: string, to: string): void {
  if (existsSync(to)) {
    if (statSync(to).size === statSync(from).size) return;
    throw new ConflictError('a different file is already there; left as it is');
  }
  mkdirSync(dirname(to), { recursive: true });
  try {
    linkSync(from, to);
  } catch {
    copyFileSync(from, to);
  }
}

export interface ExportApi {
  exportPage(cursor?: string, limit?: number): Promise<ExportPage>;
  downloadUrl(assetId: string): Promise<string>;
  /** Tells the vault a whole export finished, for Settings › Backup & recovery. */
  exportFinished?(record: ExportFinishedRequest): Promise<void>;
  /** Locked folders, exported encrypted; without these, an export has the library only. */
  lockedFolders?: LockedExportApi['lockedFolders'];
  lockedKeyFile?: LockedExportApi['lockedKeyFile'];
  lockedFiles?: LockedExportApi['lockedFiles'];
  lockedContentUrl?: LockedExportApi['lockedContentUrl'];
}

export async function runExport(
  directory: string,
  api: ExportApi,
  options: { concurrency?: number; verify?: boolean; fetch?: typeof fetch; quiet?: boolean } = {},
): Promise<{ files: number; bytes: number; failures: { path: string; reason: string }[] }> {
  const root = resolve(directory);
  mkdirSync(root, { recursive: true });
  const view = new LiveView();
  const meter = new RateMeter();
  const interrupt = interruptSignal(() =>
    view.finish(['Stopping… (partly downloaded files are kept and resumed next time)']),
  );
  const counts = { downloaded: 0, resumed: 0, present: 0, links: 0 };
  const failures: { path: string; reason: string }[] = [];
  const catalogue: Omit<ExportItem, 'url'>[] = [];
  let total = 0;
  let totalBytes = 0;
  let doneBytes = 0;
  let cursor: string | undefined;

  const render = () => {
    if (options.quiet) return;
    view.render([
      progressLine('Exporting', doneBytes, totalBytes, meter),
      `${formatCount(catalogue.length)} of ${formatCount(total)} files · ${formatCount(counts.downloaded + counts.resumed)} downloaded, ${formatCount(counts.present)} already there${failures.length ? ` · ${formatCount(failures.length)} problems` : ''}`,
    ]);
  };

  try {
    do {
      const page = await api.exportPage(cursor, 200);
      if (page.total !== null) total = page.total;
      if (page.totalBytes !== null) totalBytes = page.totalBytes;
      await runPool(
        page.items,
        options.concurrency ?? 3,
        async (item) => {
          const [first, ...others] = exportPaths(item);
          const target = join(root, first!);
          let url: string | null = item.url;
          try {
            const result = await fetchVerified(
              async () => {
                const current = url ?? (await api.downloadUrl(item.id));
                url = null; // a second request (expired link, restart) gets a fresh one
                return current;
              },
              target,
              { size: item.sizeBytes, sha256: item.sha256 },
              {
                fetch: options.fetch,
                verify: options.verify,
                onBytes: (bytes) => {
                  doneBytes += bytes;
                  if (bytes > 0) meter.add(bytes);
                  render();
                },
              },
            );
            counts[result] += 1;
            const origins = item.origins;
            utimesSync(target, new Date(), fileTime(item, origins[0]?.modifiedAt));
            for (const other of others) {
              placeCopy(target, join(root, other));
              counts.links += 1;
            }
            const { url: _link, ...entry } = item;
            catalogue.push(entry);
          } catch (error) {
            failures.push({ path: first!, reason: error instanceof Error ? error.message : String(error) });
          }
          render();
        },
        interrupt.signal,
      );
      cursor = interrupt.signal.aborted ? undefined : (page.nextCursor ?? undefined);
    } while (cursor);
  } finally {
    interrupt.dispose();
  }

  let stopped = interrupt.signal.aborted;
  let locked = { folders: 0, files: 0, bytes: 0 };
  if (!stopped && api.lockedFolders && api.lockedKeyFile && api.lockedFiles && api.lockedContentUrl) {
    const done = await exportLocked(
      root,
      {
        lockedFolders: api.lockedFolders.bind(api),
        lockedKeyFile: api.lockedKeyFile.bind(api),
        lockedFiles: api.lockedFiles.bind(api),
        lockedContentUrl: api.lockedContentUrl.bind(api),
      },
      {
        ...(options.fetch ? { fetch: options.fetch } : {}),
        ...(options.verify ? { verify: options.verify } : {}),
        onBytes: (bytes) => {
          doneBytes += bytes;
          if (bytes > 0) meter.add(bytes);
          render();
        },
      },
    );
    failures.push(...done.failures);
    locked = done;
    stopped = interrupt.signal.aborted;
  }
  if (!stopped) {
    writeFileSync(join(root, 'catalogue.json'), exportCatalogue(catalogue));
    writeFileSync(
      join(root, 'README.txt'),
      exportReadme({ files: catalogue.length, bytes: totalBytes, when: new Date(), method: 'cli' }),
    );
    // Recorded for the status card; an export that can't say so is still a good export.
    await api
      .exportFinished?.({
        files: catalogue.length,
        bytes: totalBytes,
        failed: failures.length,
        method: 'cli',
        folder: root,
        sample: false,
      })
      .catch(() => undefined);
  }
  const reportPath = join(root, 'export-problems.txt');
  if (failures.length > 0)
    writeFileSync(
      reportPath,
      failures.map((failure) => `${failure.path}\t${failure.reason}`).join('\n') + '\n',
    );
  else rmSync(reportPath, { force: true });

  if (!options.quiet)
    view.finish(
      [
        stopped ? 'Stopped. Run the same command again to carry on.' : 'Done.',
        `  Downloaded: ${formatCount(counts.downloaded + counts.resumed)}${counts.resumed ? ` (${formatCount(counts.resumed)} resumed)` : ''} · already there: ${formatCount(counts.present)} · extra locations: ${formatCount(counts.links)}`,
        `  ${formatBytes(doneBytes)} in ${formatDuration(meter.elapsedSeconds())}`,
        ...(failures.length
          ? [
              `  ${formatCount(failures.length)} problems, listed in ${reportPath}`,
              ...failures.slice(0, 5).map((failure) => `    ${failure.path}: ${failure.reason}`),
            ]
          : []),
        locked.folders
          ? `  Locked folders: ${formatCount(locked.folders)}, ${formatCount(locked.files)} files, encrypted (vault decrypt opens them)`
          : '',
        stopped ? '' : `  Every file checked against its SHA-256. Catalogue: ${join(root, 'catalogue.json')}`,
      ].filter(Boolean),
    );
  return { files: catalogue.length, bytes: doneBytes, failures };
}
