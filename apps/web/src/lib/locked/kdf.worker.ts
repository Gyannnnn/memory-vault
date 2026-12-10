/// <reference lib="webworker" />
// The slow part of a locked folder: Argon2id over the passphrase (64 MiB, a second or so),
// here so the page stays responsive. Only the folder key's bytes go back to the page.
import type { LockedKeyBundle } from '@memory-vault/shared';
import {
  changePassphrase,
  createFolderKeys,
  keysFrom,
  LockedKeyError,
  unlockWith,
} from '@memory-vault/shared/locked';

export type KdfRequest =
  | { id: number; op: 'create'; folderId: string; passphrase: string }
  | { id: number; op: 'unlock'; folderId: string; bundle: LockedKeyBundle; secret: string }
  | {
      id: number;
      op: 'passphrase';
      folderId: string;
      raw: Uint8Array<ArrayBuffer>;
      bundle: LockedKeyBundle;
      passphrase: string;
    };

export type KdfResponse =
  | { id: number; ok: true; raw?: Uint8Array<ArrayBuffer>; bundle?: LockedKeyBundle; recoveryKey?: string }
  | { id: number; ok: false; wrongKey: boolean; message: string };

self.onmessage = async (event: MessageEvent<KdfRequest>) => {
  const request = event.data;
  let response: KdfResponse;
  try {
    if (request.op === 'create') {
      const created = await createFolderKeys(request.folderId, request.passphrase);
      response = {
        id: request.id,
        ok: true,
        raw: created.keys.raw,
        bundle: created.bundle,
        recoveryKey: created.recoveryKey,
      };
    } else if (request.op === 'unlock') {
      const keys = await unlockWith(request.folderId, request.bundle, request.secret);
      response = { id: request.id, ok: true, raw: keys.raw };
    } else {
      const keys = await keysFrom(request.folderId, request.raw);
      response = {
        id: request.id,
        ok: true,
        bundle: await changePassphrase(keys, request.bundle, request.passphrase),
      };
    }
  } catch (error) {
    response = {
      id: request.id,
      ok: false,
      wrongKey: error instanceof LockedKeyError,
      message: error instanceof Error ? error.message : String(error),
    };
  }
  self.postMessage(response);
};
