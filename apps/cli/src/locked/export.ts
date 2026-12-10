import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  LOCKED_EXPORT_DIR,
  LOCKED_FOLDER_FILE,
  lockedExportFolder,
  lockedExportReadme,
  type LockedFileSummary,
  type LockedFolderFile,
  type LockedFolderSummary,
} from '@memory-vault/shared';
import { fetchVerified } from '../export/export';

export interface LockedExportApi {
  lockedFolders(): Promise<LockedFolderSummary[]>;
  lockedKeyFile(folderId: string): Promise<LockedFolderFile>;
  lockedFiles(folderId: string): Promise<LockedFileSummary[]>;
  lockedContentUrl(fileId: string): Promise<string>;
}

/** Writes a file only when its content changed (folder.json changes with a new passphrase). */
function writeIfChanged(path: string, content: string): void {
  if (existsSync(path) && readFileSync(path, 'utf8') === content) return;
  writeFileSync(path, content);
}

/**
 * Locked folders go into an export as they are stored: encrypted, each with its folder.json,
 * so `vault decrypt` (or anyone following the README) can open them with the passphrase or
 * recovery key. What is in Recently deleted is left out, as Trash is from the library.
 */
export async function exportLocked(
  root: string,
  api: LockedExportApi,
  options: { fetch?: typeof fetch; verify?: boolean; onBytes?: (bytes: number) => void } = {},
): Promise<{ folders: number; files: number; bytes: number; failures: { path: string; reason: string }[] }> {
  const folders = (await api.lockedFolders()).filter((folder) => !folder.deletedAt);
  const result = { folders: 0, files: 0, bytes: 0, failures: [] as { path: string; reason: string }[] };
  if (folders.length === 0) return result;
  const base = join(root, LOCKED_EXPORT_DIR);
  mkdirSync(base, { recursive: true });
  writeIfChanged(join(base, 'README.txt'), lockedExportReadme());
  for (const folder of folders) {
    const directory = join(base, lockedExportFolder(folder));
    mkdirSync(directory, { recursive: true });
    writeIfChanged(
      join(directory, LOCKED_FOLDER_FILE),
      `${JSON.stringify(await api.lockedKeyFile(folder.id), null, 2)}\n`,
    );
    result.folders += 1;
    for (const file of await api.lockedFiles(folder.id)) {
      const relativePath = join(LOCKED_EXPORT_DIR, lockedExportFolder(folder), `${file.id}.mvlk`);
      try {
        await fetchVerified(
          () => api.lockedContentUrl(file.id),
          join(root, relativePath),
          { size: file.objectSize },
          {
            ...(options.fetch ? { fetch: options.fetch } : {}),
            ...(options.verify ? { verify: options.verify } : {}),
            ...(options.onBytes ? { onBytes: options.onBytes } : {}),
          },
        );
        result.files += 1;
        result.bytes += file.objectSize;
      } catch (error) {
        result.failures.push({
          path: relativePath,
          reason: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }
  return result;
}
