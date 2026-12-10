import type { LockedKeyBundle } from '@memory-vault/shared';
import { keysFrom, LockedKeyError, type FolderKeys } from '@memory-vault/shared/locked';
import type { KdfRequest, KdfResponse } from './kdf.worker';

type Pending = { resolve: (response: KdfResponse & { ok: true }) => void; reject: (error: Error) => void };

let worker: Worker | null = null;
let nextId = 1;
const pending = new Map<number, Pending>();

type Without<T, K extends keyof T> = T extends unknown ? Omit<T, K> : never;

/** One worker for the page's lifetime, started the first time it is needed. */
function run(request: Without<KdfRequest, 'id'>): Promise<KdfResponse & { ok: true }> {
  if (!worker) {
    worker = new Worker(new URL('./kdf.worker.ts', import.meta.url), { type: 'module' });
    worker.onmessage = (event: MessageEvent<KdfResponse>) => {
      const response = event.data;
      const waiting = pending.get(response.id);
      pending.delete(response.id);
      if (!waiting) return;
      if (response.ok) waiting.resolve(response);
      else
        waiting.reject(
          response.wrongKey ? new LockedKeyError(response.message) : new Error(response.message),
        );
    };
    worker.onerror = (event) => {
      for (const waiting of pending.values())
        waiting.reject(new Error(event.message || 'The key worker stopped'));
      pending.clear();
      worker?.terminate();
      worker = null;
    };
  }
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    worker!.postMessage({ ...request, id });
  });
}

/** A new folder key, wrapped by the passphrase and a new recovery key (shown once, to print). */
export async function createKeys(folderId: string, passphrase: string) {
  const created = await run({ op: 'create', folderId, passphrase });
  return {
    bundle: created.bundle!,
    recoveryKey: created.recoveryKey!,
    keys: await keysFrom(folderId, created.raw!),
  };
}

/** Opens a folder with its passphrase or recovery key; a wrong one throws LockedKeyError. */
export async function unlockKeys(
  folderId: string,
  bundle: LockedKeyBundle,
  secret: string,
): Promise<FolderKeys> {
  const opened = await run({ op: 'unlock', folderId, bundle, secret });
  return keysFrom(folderId, opened.raw!);
}

/** The folder key under a new passphrase. */
export async function rewrapPassphrase(keys: FolderKeys, bundle: LockedKeyBundle, passphrase: string) {
  const changed = await run({ op: 'passphrase', folderId: keys.folderId, raw: keys.raw, bundle, passphrase });
  return changed.bundle!;
}
