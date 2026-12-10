import { createHash, randomBytes, randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  LOCKED_EXPORT_DIR,
  lockedExportFolder,
  type LockedFileSummary,
  type LockedFolderFile,
  type LockedFolderSummary,
} from '@memory-vault/shared';
import {
  createFolderKeys,
  dedupTag,
  LockedObjectWriter,
  sealFile,
  type FolderKeys,
} from '@memory-vault/shared/locked';
import { runDecrypt } from './decrypt';
import { exportLocked } from './export';

const FAST = { memoryKiB: 19_456, iterations: 2, parallelism: 1 };
const sha256Hex = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
let directory: string;

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'vault-decrypt-'));
});

async function encrypt(keys: FolderKeys, plain: Buffer, meta: { name: string; modifiedAt?: string }) {
  const fileId = randomUUID();
  const sha256 = sha256Hex(plain);
  const sealed = await sealFile(keys, fileId, { type: 'image/jpeg', size: plain.length, sha256, ...meta });
  const writer = await LockedObjectWriter.create(sealed.fileKey, {
    folderId: keys.folderId,
    fileId,
    tag: await dedupTag(keys, sha256),
    size: plain.length,
    wrappedKey: sealed.wrappedKey,
    meta: sealed.meta,
  });
  const parts: Uint8Array[] = [];
  for (let part = 1; part <= writer.layout.partCount; part += 1)
    parts.push(await writer.part(part, (start, end) => plain.subarray(start, end)));
  return { fileId, object: Buffer.concat(parts) };
}

async function lockedFolder(name: string, passphrase: string) {
  const folderId = randomUUID();
  const created = await createFolderKeys(folderId, passphrase, FAST);
  const file: LockedFolderFile = {
    format: 'memory-vault locked folder',
    v: 1,
    folderId,
    name,
    createdAt: new Date().toISOString(),
    bundle: created.bundle,
    keyVerifier: 'a'.repeat(64),
  };
  return { ...created, folderId, file };
}

describe('vault decrypt', () => {
  it('decrypts each folder with its passphrase or recovery key, checks every file, and resumes', async () => {
    const one = await lockedFolder('Papers', 'first passphrase');
    const two = await lockedFolder('Medical', 'second passphrase');
    const plain = {
      a: randomBytes(5000),
      b: randomBytes(9 * 1024 * 1024 + 7),
      c: randomBytes(100),
      d: randomBytes(10),
    };
    const folderOne = join(directory, 'Papers (x)');
    const folderTwo = join(directory, 'nested', 'Medical (y)');
    mkdirSync(folderOne, { recursive: true });
    mkdirSync(folderTwo, { recursive: true });
    writeFileSync(join(folderOne, 'folder.json'), JSON.stringify(one.file));
    writeFileSync(join(folderTwo, 'folder.json'), JSON.stringify(two.file));
    const a = await encrypt(one.keys, plain.a, { name: 'scan.pdf', modifiedAt: '2019-03-04T05:06:07.000Z' });
    const b = await encrypt(one.keys, plain.b, { name: 'scan.pdf' });
    const c = await encrypt(one.keys, plain.c, { name: '../escape.txt' });
    const d = await encrypt(two.keys, plain.d, { name: 'x-ray.jpg' });
    writeFileSync(join(folderOne, `${a.fileId}.mvlk`), a.object);
    writeFileSync(join(folderOne, `${b.fileId}.mvlk`), b.object);
    const tampered = Buffer.from(c.object);
    tampered[tampered.length - 20]! ^= 1;
    writeFileSync(join(folderOne, `${c.fileId}.mvlk`), tampered);
    writeFileSync(join(folderTwo, `${d.fileId}.mvlk`), d.object);

    const asked: string[] = [];
    const answers: Record<string, string[]> = {
      Papers: ['wrong passphrase', 'first passphrase'],
      Medical: [two.recoveryKey.toLowerCase().replaceAll('-', ' ')],
    };
    const result = await runDecrypt(directory, {
      secret: (folder, attempt) => {
        asked.push(`${folder.name} ${attempt}`);
        return Promise.resolve(answers[folder.name]![attempt - 1] ?? '');
      },
      log: () => undefined,
    });
    expect(asked).toEqual(['Papers 1', 'Papers 2', 'Medical 1']);
    expect(result).toMatchObject({ folders: 2, decrypted: 3, present: 0, locked: [] });
    expect(result.failures).toEqual([
      { path: join('Papers (x)', `${c.fileId}.mvlk`), reason: expect.stringMatching(/changed or damaged/) },
    ]);

    const out = join(folderOne, 'Decrypted');
    expect(
      readdirSync(out)
        .filter((name) => !name.startsWith('.'))
        .sort(),
    ).toEqual(['scan (2).pdf', 'scan.pdf']);
    const names = JSON.parse(readFileSync(join(out, '.decrypted.json'), 'utf8')) as Record<string, string>;
    expect(sha256Hex(readFileSync(join(out, names[a.fileId]!)))).toBe(sha256Hex(plain.a));
    expect(sha256Hex(readFileSync(join(out, names[b.fileId]!)))).toBe(sha256Hex(plain.b));
    expect(statSync(join(out, names[a.fileId]!)).mtime.toISOString()).toBe('2019-03-04T05:06:07.000Z');
    expect(readFileSync(join(folderTwo, 'Decrypted', 'x-ray.jpg')).equals(plain.d)).toBe(true);
    expect(existsSync(join(directory, 'decrypt-problems.txt'))).toBe(true);
    // Nothing escaped its folder, and no half-written file was left behind.
    expect(readdirSync(directory).sort()).toEqual(['Papers (x)', 'decrypt-problems.txt', 'nested']);
    expect(readdirSync(out).some((name) => name.endsWith('.part'))).toBe(false);

    // Again: what is done stays done; skipping a folder is reported, not silent.
    const again = await runDecrypt(directory, {
      secret: (folder) => Promise.resolve(folder.name === 'Papers' ? 'first passphrase' : ''),
      log: () => undefined,
    });
    expect(again).toMatchObject({ decrypted: 0, present: 2, locked: [join('nested', 'Medical (y)')] });
    expect(again.failures).toHaveLength(1);
  });

  it('says so when there is nothing to decrypt', async () => {
    const lines: string[] = [];
    const result = await runDecrypt(directory, {
      secret: () => Promise.resolve(''),
      log: (line) => lines.push(line),
    });
    expect(result.folders).toBe(0);
    expect(lines[0]).toMatch(/No locked folders/);
  });
});

describe('locked folders in vault export', () => {
  const objects = new Map<string, Buffer>();
  let server: Server;
  let base: string;

  beforeAll(async () => {
    server = createServer((request, response) => {
      const body = objects.get(new URL(request.url!, 'http://x').pathname);
      if (!body) response.writeHead(404).end();
      else response.writeHead(200, { 'content-length': body.length }).end(body);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => {
    server.close();
  });

  it('writes them encrypted with folder.json and a README, and vault decrypt opens the result', async () => {
    const folder = await lockedFolder('Family / IDs', 'export passphrase');
    const plain = randomBytes(3000);
    const file = await encrypt(folder.keys, plain, { name: 'aadhaar.jpg' });
    objects.set(`/${file.fileId}`, file.object);
    const summary: LockedFolderSummary = {
      id: folder.folderId,
      name: folder.file.name,
      files: 1,
      deletedFiles: 0,
      bytes: file.object.length,
      createdAt: folder.file.createdAt,
      bundleChangedAt: folder.file.createdAt,
      deletedAt: null,
    };
    const api = {
      lockedFolders: () =>
        Promise.resolve([summary, { ...summary, id: randomUUID(), deletedAt: new Date().toISOString() }]),
      lockedKeyFile: () => Promise.resolve(folder.file),
      lockedFiles: () =>
        Promise.resolve([{ id: file.fileId, objectSize: file.object.length } as LockedFileSummary]),
      lockedContentUrl: (fileId: string) => Promise.resolve(`${base}/${fileId}`),
    };
    const result = await exportLocked(directory, api);
    expect(result).toMatchObject({ folders: 1, files: 1, failures: [] });
    const root = join(directory, LOCKED_EXPORT_DIR);
    expect(readFileSync(join(root, 'README.txt'), 'utf8')).toContain('vault decrypt');
    const folderDir = join(root, lockedExportFolder(summary));
    expect(lockedExportFolder(summary)).toBe(`Family _ IDs (${folder.folderId.slice(0, 8)})`);
    expect(readdirSync(folderDir).sort()).toEqual([`${file.fileId}.mvlk`, 'folder.json']);

    // Run again: nothing downloaded twice.
    objects.clear();
    expect((await exportLocked(directory, api)).failures).toEqual([]);

    const decrypted = await runDecrypt(root, {
      secret: () => Promise.resolve('export passphrase'),
      log: () => undefined,
    });
    expect(decrypted.decrypted).toBe(1);
    expect(readFileSync(join(folderDir, 'Decrypted', 'aadhaar.jpg')).equals(plain)).toBe(true);
    rmSync(directory, { recursive: true, force: true });
  });
});
