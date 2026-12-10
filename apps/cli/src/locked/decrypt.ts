import {
  createReadStream,
  createWriteStream,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { extname, join, relative, resolve } from 'node:path';
import { once } from 'node:events';
import {
  formatBytes,
  formatCount,
  LOCKED_FOLDER_FILE,
  lockedFolderFileSchema,
  safeSegment,
} from '@memory-vault/shared';
import type { LockedFolderFile } from '@memory-vault/shared';
import {
  LockedKeyError,
  LockedObjectReader,
  unlockWithPassphrase,
  unlockWithRecoveryKey,
  type FolderKeys,
} from '@memory-vault/shared/locked';

/**
 * `vault decrypt`: turns locked folders (from `vault export`, the web app's export, or a copy
 * of the bucket's `users/<you>/locked/`) back into ordinary files, with the folder's
 * passphrase or its recovery key. Every file is checked against its SHA-256 as it is
 * decrypted; nothing encrypted is changed, and a file already decrypted is left alone.
 */

const DECRYPTED = 'Decrypted';
const DONE_FILE = '.decrypted.json';
const ATTEMPTS = 3;

export interface DecryptResult {
  folders: number;
  decrypted: number;
  present: number;
  bytes: number;
  failures: { path: string; reason: string }[];
  /** Folders not opened (no passphrase or recovery key that worked). */
  locked: string[];
}

function findFolders(root: string): string[] {
  const found: string[] = [];
  const walk = (directory: string) => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.isDirectory() && entry.name !== DECRYPTED) walk(join(directory, entry.name));
      else if (entry.isFile() && entry.name === LOCKED_FOLDER_FILE) found.push(directory);
    }
  };
  walk(root);
  return found.sort();
}

async function unlock(folderId: string, file: LockedFolderFile, secret: string): Promise<FolderKeys> {
  return /^\s*mvrk/i.test(secret)
    ? unlockWithRecoveryKey(folderId, file.bundle, secret)
    : unlockWithPassphrase(folderId, file.bundle, secret);
}

/** A name not yet used in `directory` (nor by another file this run): "a.jpg", then "a (2).jpg". */
function freeName(directory: string, wanted: string, taken: Set<string>): string {
  const extension = extname(wanted);
  const stem = wanted.slice(0, wanted.length - extension.length);
  for (let index = 1; ; index += 1) {
    const name = index === 1 ? wanted : `${stem} (${index})${extension}`;
    if (!taken.has(name.toLowerCase()) && !existsSync(join(directory, name))) return name;
  }
}

async function decryptFile(
  keys: FolderKeys,
  source: string,
  partPath: string,
): Promise<{ name: string; modifiedAt?: string; bytes: number }> {
  const reader = new LockedObjectReader(keys);
  const out = createWriteStream(partPath);
  let bytes = 0;
  try {
    for await (const chunk of createReadStream(source, { highWaterMark: 4 * 1024 * 1024 })) {
      for (const plain of await reader.push(chunk as Buffer)) {
        bytes += plain.length;
        if (!out.write(plain)) await once(out, 'drain');
      }
    }
    const { meta } = reader.finish();
    out.end();
    await once(out, 'finish');
    return { name: meta.name, ...(meta.modifiedAt ? { modifiedAt: meta.modifiedAt } : {}), bytes };
  } catch (error) {
    out.destroy();
    rmSync(partPath, { force: true });
    throw error;
  }
}

export async function runDecrypt(
  directory: string,
  options: {
    /** Asks for the passphrase or recovery key of a folder; `attempt` counts from 1. */
    secret: (folder: { name: string; path: string }, attempt: number) => Promise<string>;
    log?: (line: string) => void;
  },
): Promise<DecryptResult> {
  const root = resolve(directory);
  const log = options.log ?? ((line: string) => console.log(line));
  const result: DecryptResult = { folders: 0, decrypted: 0, present: 0, bytes: 0, failures: [], locked: [] };
  const folders = findFolders(root);
  if (folders.length === 0) {
    log(`No locked folders (folder.json) found in ${root}.`);
    return result;
  }

  for (const folderPath of folders) {
    const shown = relative(root, folderPath) || '.';
    const parsed = lockedFolderFileSchema.safeParse(
      JSON.parse(readFileSync(join(folderPath, LOCKED_FOLDER_FILE), 'utf8')),
    );
    if (!parsed.success) {
      result.failures.push({
        path: join(shown, LOCKED_FOLDER_FILE),
        reason: 'not a locked folder’s key file',
      });
      continue;
    }
    const file = parsed.data;
    result.folders += 1;
    let keys: FolderKeys | null = null;
    for (let attempt = 1; attempt <= ATTEMPTS && !keys; attempt += 1) {
      const secret = await options.secret({ name: file.name, path: shown }, attempt);
      if (!secret) break;
      try {
        keys = await unlock(file.folderId, file, secret);
      } catch (error) {
        if (!(error instanceof LockedKeyError)) throw error;
        log(`  ${error.message}`);
      }
    }
    if (!keys) {
      result.locked.push(shown);
      log(`Skipped “${file.name}”: not unlocked. Nothing in it was decrypted.`);
      continue;
    }

    const output = join(folderPath, DECRYPTED);
    mkdirSync(output, { recursive: true });
    const donePath = join(output, DONE_FILE);
    const done = (existsSync(donePath) ? JSON.parse(readFileSync(donePath, 'utf8')) : {}) as Record<
      string,
      string
    >;
    const taken = new Set(Object.values(done).map((name) => name.toLowerCase()));
    const encrypted = readdirSync(folderPath)
      .filter((name) => name.endsWith('.mvlk'))
      .sort();
    let decryptedHere = 0;
    for (const name of encrypted) {
      const fileId = name.slice(0, -'.mvlk'.length);
      if (done[fileId] && existsSync(join(output, done[fileId]))) {
        result.present += 1;
        continue;
      }
      const partPath = join(output, `.${fileId}.part`);
      try {
        const plain = await decryptFile(keys, join(folderPath, name), partPath);
        const target = freeName(
          output,
          safeSegment(plain.name.replaceAll('/', '_')) ?? `${fileId}.bin`,
          taken,
        );
        renameSync(partPath, join(output, target));
        if (plain.modifiedAt) {
          const when = new Date(plain.modifiedAt);
          if (!Number.isNaN(when.getTime())) utimesSync(join(output, target), new Date(), when);
        }
        taken.add(target.toLowerCase());
        done[fileId] = target;
        writeFileSync(donePath, `${JSON.stringify(done, null, 2)}\n`);
        result.decrypted += 1;
        decryptedHere += 1;
        result.bytes += plain.bytes;
      } catch (error) {
        result.failures.push({
          path: join(shown, name),
          reason: error instanceof Error ? error.message : String(error),
        });
      }
    }
    log(`“${file.name}”: ${formatCount(decryptedHere)} decrypted into ${join(shown, DECRYPTED)}`);
  }

  const reportPath = join(root, 'decrypt-problems.txt');
  if (result.failures.length > 0)
    writeFileSync(
      reportPath,
      result.failures.map((failure) => `${failure.path}\t${failure.reason}`).join('\n') + '\n',
    );
  else if (existsSync(reportPath)) rmSync(reportPath);
  log(
    [
      `Done: ${formatCount(result.decrypted)} files decrypted (${formatBytes(result.bytes)}), ${formatCount(result.present)} already decrypted.`,
      ...(result.locked.length ? [`  Not unlocked: ${result.locked.join(', ')}`] : []),
      ...(result.failures.length
        ? [
            `  ${formatCount(result.failures.length)} problems, listed in ${reportPath}`,
            ...result.failures.slice(0, 5).map((failure) => `    ${failure.path}: ${failure.reason}`),
          ]
        : []),
    ].join('\n'),
  );
  return result;
}
