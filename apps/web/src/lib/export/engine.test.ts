import { createHash } from 'node:crypto';
import {
  LOCKED_EXPORT_DIR,
  lockedExportFolder,
  type ExportItem,
  type LockedFileSummary,
  type LockedFolderFile,
  type LockedFolderSummary,
} from '@memory-vault/shared';
import { describe, expect, it } from 'vitest';
import { runBrowserExport, type ExportSource } from './engine';

const notFound = () => Object.assign(new Error('not found'), { name: 'NotFoundError' });

/** A folder on a drive, as the File System Access API shows it, kept in memory. */
class FakeDirectory {
  readonly directories = new Map<string, FakeDirectory>();
  readonly files = new Map<string, Uint8Array>();
  constructor(readonly name: string) {}

  getDirectoryHandle(name: string, options: { create?: boolean } = {}) {
    let directory = this.directories.get(name);
    if (!directory) {
      if (!options.create) return Promise.reject(notFound());
      directory = new FakeDirectory(name);
      this.directories.set(name, directory);
    }
    return Promise.resolve(directory);
  }

  getFileHandle(name: string, options: { create?: boolean } = {}) {
    if (!this.files.has(name)) {
      if (!options.create) return Promise.reject(notFound());
      this.files.set(name, new Uint8Array());
    }
    const files = this.files;
    return Promise.resolve({
      getFile: () => Promise.resolve(new File([files.get(name)! as Uint8Array<ArrayBuffer>], name)),
      createWritable: () => {
        const chunks: Uint8Array[] = [];
        return Promise.resolve({
          write: (chunk: Uint8Array | string) => {
            chunks.push(typeof chunk === 'string' ? new TextEncoder().encode(chunk) : chunk);
            return Promise.resolve();
          },
          close: () => {
            files.set(name, new Uint8Array(Buffer.concat(chunks)));
            return Promise.resolve();
          },
          abort: () => Promise.resolve(),
        });
      },
    });
  }

  removeEntry(name: string) {
    return this.files.delete(name) || this.directories.delete(name)
      ? Promise.resolve()
      : Promise.reject(notFound());
  }

  /** Every file below, by path, with its text (or its size, for binary content). */
  list(prefix = ''): Record<string, Uint8Array> {
    const out: Record<string, Uint8Array> = {};
    for (const [name, bytes] of this.files) out[`${prefix}${name}`] = bytes;
    for (const [name, directory] of this.directories) Object.assign(out, directory.list(`${prefix}${name}/`));
    return out;
  }
}

const bytes = (text: string) => new TextEncoder().encode(text);
const sha256 = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');

const photo = bytes('a photo, as stored');
const item: ExportItem = {
  id: '11111111-1111-4111-8111-111111111111',
  sha256: sha256(photo),
  sizeBytes: photo.length,
  kind: 'photo',
  mimeType: 'image/jpeg',
  originalName: 'IMG_1.jpg',
  modifiedAt: null,
  takenAt: null,
  localAt: '2024-05-01T10:00:00',
  location: null,
  camera: null,
  origins: [{ sourceId: 'phone:s21fe', path: 'DCIM/Camera/IMG_1.jpg', modifiedAt: null }],
  url: 'https://s3.test/library/1',
};

const folder: LockedFolderSummary = {
  id: '22222222-2222-4222-8222-222222222222',
  name: 'Papers/2024',
  files: 2,
  bytes: 0,
  deletedFiles: 0,
  createdAt: '2026-12-01T00:00:00Z',
  bundleChangedAt: '2026-12-01T00:00:00Z',
  deletedAt: null,
};
const deletedFolder: LockedFolderSummary = {
  ...folder,
  id: '33333333-3333-4333-8333-333333333333',
  name: 'Gone',
  deletedAt: '2026-12-05T00:00:00Z',
};
const keyFile = {
  format: 'memory-vault locked folder',
  v: 1,
  folderId: folder.id,
} as unknown as LockedFolderFile;
const sealed = [bytes('MVLK encrypted one'), bytes('MVLK encrypted number two')];
const lockedFiles: LockedFileSummary[] = sealed.map((content, index) => ({
  id: `4444444${index}-4444-4444-8444-444444444444`,
  folderId: folder.id,
  size: 10,
  objectSize: content.length,
  wrappedKey: 'x',
  meta: 'x',
  thumbUrl: null,
  storedAt: '2026-12-02T00:00:00Z',
  deletedAt: null,
}));

function setup(serve: Record<string, Uint8Array> = {}) {
  const content: Record<string, Uint8Array> = {
    [item.url]: photo,
    'https://s3.test/locked/0': sealed[0]!,
    'https://s3.test/locked/1': sealed[1]!,
    ...serve,
  };
  const fetched: string[] = [];
  const fakeFetch = ((url: string) => {
    fetched.push(url);
    const body = content[url];
    return Promise.resolve(
      body ? new Response(body as Uint8Array<ArrayBuffer>) : new Response('missing', { status: 404 }),
    );
  }) as typeof fetch;
  const source: ExportSource = {
    page: () => Promise.resolve({ total: 1, totalBytes: photo.length, items: [item], nextCursor: null }),
    freshUrl: () => Promise.resolve(item.url),
    locked: {
      folders: () => Promise.resolve([folder, deletedFolder]),
      keyFile: (id) =>
        id === folder.id ? Promise.resolve(keyFile) : Promise.reject(new Error('not this one')),
      files: (id) => Promise.resolve(id === folder.id ? lockedFiles : []),
      contentUrl: (id) =>
        Promise.resolve(`https://s3.test/locked/${lockedFiles.findIndex((file) => file.id === id)}`),
    },
  };
  return { source, fakeFetch, fetched };
}

const run = (drive: FakeDirectory, source: ExportSource, fakeFetch: typeof fetch) =>
  runBrowserExport(drive as unknown as FileSystemDirectoryHandle, source, {
    signal: new AbortController().signal,
    onProgress: () => undefined,
    writeCatalogue: true,
    fetch: fakeFetch,
  });

describe('browser export with locked folders', () => {
  const lockedDir = `Memory Vault export/${LOCKED_EXPORT_DIR}/${lockedExportFolder(folder)}`;

  it('writes the library, then each live locked folder encrypted with its folder.json', async () => {
    const drive = new FakeDirectory('T7');
    const { source, fakeFetch } = setup();
    const result = await run(drive, source, fakeFetch);

    expect(result.state).toBe('done');
    expect(result.failures).toEqual([]);
    expect(result).toMatchObject({ total: 3, written: 3, present: 0, done: 3 });
    expect(result.totalBytes).toBe(photo.length + sealed[0]!.length + sealed[1]!.length);
    const files = drive.list();
    expect(Object.keys(files).sort()).toEqual(
      [
        'Memory Vault export/README.txt',
        'Memory Vault export/catalogue.json',
        'Memory Vault export/phone-s21fe/DCIM/Camera/IMG_1.jpg',
        `Memory Vault export/${LOCKED_EXPORT_DIR}/README.txt`,
        `${lockedDir}/folder.json`,
        `${lockedDir}/${lockedFiles[0]!.id}.mvlk`,
        `${lockedDir}/${lockedFiles[1]!.id}.mvlk`,
      ].sort(),
    );
    expect(lockedExportFolder(folder)).toBe('Papers_2024 (22222222)');
    expect(JSON.parse(new TextDecoder().decode(files[`${lockedDir}/folder.json`]))).toEqual(keyFile);
    expect(files[`${lockedDir}/${lockedFiles[1]!.id}.mvlk`]).toEqual(sealed[1]);
    // Deleted folders are left out, as Trash is.
    expect(Object.keys(files).some((path) => path.includes('Gone'))).toBe(false);
  });

  it('leaves what is already there, and reports a locked file that comes back the wrong size', async () => {
    const drive = new FakeDirectory('T7');
    const first = setup({ 'https://s3.test/locked/1': bytes('short') });
    const result = await run(drive, first.source, first.fakeFetch);
    expect(result.state).toBe('done');
    expect(result.failures).toEqual([
      {
        path: `${LOCKED_EXPORT_DIR}/${lockedExportFolder(folder)}/${lockedFiles[1]!.id}.mvlk`,
        reason: expect.stringContaining('bytes instead of') as string,
      },
    ]);
    expect(drive.list()[`${lockedDir}/${lockedFiles[1]!.id}.mvlk`]).toBeUndefined();
    expect(new TextDecoder().decode(drive.list()['Memory Vault export/export-problems.txt'])).toContain(
      'bytes instead of',
    );

    const second = setup();
    const again = await run(drive, second.source, second.fakeFetch);
    expect(again).toMatchObject({ written: 1, present: 2, failures: [] });
    expect(second.fetched).toEqual(['https://s3.test/locked/1']);
    expect(drive.list()['Memory Vault export/export-problems.txt']).toBeUndefined();
  });

  it('leaves locked folders out of a drill sample, and when the source has none', async () => {
    const drive = new FakeDirectory('T7');
    const { source, fakeFetch } = setup();
    const result = await runBrowserExport(drive as unknown as FileSystemDirectoryHandle, source, {
      signal: new AbortController().signal,
      onProgress: () => undefined,
      fetch: fakeFetch,
    });
    expect(result).toMatchObject({ state: 'done', written: 1, total: 1 });
    expect(Object.keys(drive.list()).some((path) => path.includes(LOCKED_EXPORT_DIR))).toBe(false);
  });
});
