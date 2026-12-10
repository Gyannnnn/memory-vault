import { z } from 'zod';
import { stepUpRequest } from './auth';
import { MAX_FILE_BYTES, sha256Base64Schema, uploadedPartSchema } from './uploads';

/**
 * Locked folders: end-to-end encrypted. The server keeps only what the owner's browser
 * encrypted (see `@memory-vault/shared/locked`), plus each folder's name and sizes.
 */

const base64 = (max: number) =>
  z
    .string()
    .min(1)
    .max(max)
    .regex(/^[A-Za-z0-9+/]+={0,2}$/, 'expected base64');

export const lockedKeyBundleSchema = z
  .object({
    v: z.literal(1),
    kdf: z
      .object({
        alg: z.literal('argon2id'),
        // At least OWASP's minimum (19 MiB, 2 passes); at most what a phone can do.
        memoryKiB: z.number().int().min(19_456).max(1_048_576),
        iterations: z.number().int().min(2).max(20),
        parallelism: z.number().int().min(1).max(8),
        salt: base64(64),
      })
      .strict(),
    byPassphrase: base64(200),
    byRecoveryKey: base64(200),
    recoverySalt: base64(64),
  })
  .strict();
export type LockedKeyBundle = z.infer<typeof lockedKeyBundleSchema>;

/** Proof that the request comes from someone holding the folder key (see `keyProof`). */
export const lockedProofSchema = z.string().regex(/^[A-Za-z0-9+/]{43}=$/, 'expected a base64 key proof');

/** The dedup tag: an HMAC of the content's SHA-256 under the folder key, so it says nothing. */
export const lockedTagSchema = z.string().regex(/^[0-9a-f]{64}$/, 'expected a hex tag');

export const lockedFolderNameSchema = z.string().trim().min(1).max(120);

export const createLockedFolderRequest = z
  .object({
    /** Made by the browser: the key bundle is bound to it. */
    id: z.uuid(),
    name: lockedFolderNameSchema,
    bundle: lockedKeyBundleSchema,
    proof: lockedProofSchema,
  })
  .strict();
export type CreateLockedFolderRequest = z.input<typeof createLockedFolderRequest>;

export const renameLockedFolderRequest = z.object({ name: lockedFolderNameSchema }).strict();

export const changeLockedBundleRequest = z
  .object({
    bundle: lockedKeyBundleSchema,
    proof: lockedProofSchema,
    change: z.enum(['passphrase', 'recovery-key']),
    stepUp: stepUpRequest,
  })
  .strict();
export type ChangeLockedBundleRequest = z.input<typeof changeLockedBundleRequest>;

export interface LockedFolderSummary {
  id: string;
  name: string;
  /** Files stored, not counting Recently deleted. */
  files: number;
  /** Bytes stored, encrypted, including Recently deleted. */
  bytes: number;
  /** In Recently deleted. */
  deletedFiles: number;
  createdAt: string;
  /** When the passphrase or recovery key last changed (a printed kit older than this is out of date). */
  bundleChangedAt: string;
  deletedAt: string | null;
  /** The encrypted key bundle: only the owner gets it, never emergency access. */
  bundle?: LockedKeyBundle;
}

export interface LockedFoldersResponse {
  folders: LockedFolderSummary[];
}

export const checkLockedTagsRequest = z.object({ tags: z.array(lockedTagSchema).min(1).max(1000) }).strict();
export interface CheckLockedTagsResponse {
  /** Already stored in this folder. */
  existing: string[];
  /** The part of `existing` that is in Recently deleted. */
  deleted: string[];
}

export const LOCKED_THUMB_MAX_BYTES = 2 * 1024 * 1024;

export const createLockedUploadRequest = z
  .object({
    fileId: z.uuid(),
    tag: lockedTagSchema,
    /** Plaintext bytes. */
    size: z.number().int().nonnegative().max(MAX_FILE_BYTES),
    wrappedKey: base64(200),
    meta: base64(16_384),
    proof: lockedProofSchema,
  })
  .strict();
export type CreateLockedUploadRequest = z.input<typeof createLockedUploadRequest>;

export type CreateLockedUploadResponse =
  | {
      mode: 'exists';
      fileId: string;
      /** In this folder's Recently deleted. */
      deleted: boolean;
    }
  | {
      mode: 'upload';
      /** On a resumed upload these are the first attempt's, so the encryption comes out the same. */
      fileId: string;
      wrappedKey: string;
      meta: string;
      resumed: boolean;
      /** The encrypted object: its size and how it is split (see `lockedLayout`). */
      objectSize: number;
      partCount: number;
      expiresAt: string;
    };

export const presignLockedThumbRequest = z
  .object({ size: z.number().int().min(1).max(LOCKED_THUMB_MAX_BYTES), sha256: sha256Base64Schema })
  .strict();

export const completeLockedUploadRequest = z
  .object({ parts: z.array(uploadedPartSchema).min(1).max(10_000) })
  .strict();

export interface LockedFileSummary {
  id: string;
  folderId: string;
  /** Plaintext bytes. */
  size: number;
  /** Bytes stored (encrypted). */
  objectSize: number;
  wrappedKey: string;
  meta: string;
  /** A presigned URL for the encrypted thumbnail, if there is one. */
  thumbUrl: string | null;
  storedAt: string;
  deletedAt: string | null;
}

export const lockedFilesQuery = z.object({ view: z.enum(['stored', 'deleted']).default('stored') });
export interface LockedFilesResponse {
  files: LockedFileSummary[];
}

export interface LockedContentResponse {
  url: string;
  objectSize: number;
}

export const lockedFileIdsRequest = z.object({ ids: z.array(z.uuid()).min(1).max(5000) }).strict();
export type LockedFileIdsRequest = z.input<typeof lockedFileIdsRequest>;

/** What is written next to the files, in S3 and in exports: enough to decrypt with only the recovery key. */
export const LOCKED_FOLDER_FILE = 'folder.json';
export const lockedFolderFileSchema = z.object({
  format: z.literal('memory-vault locked folder'),
  v: z.literal(1),
  folderId: z.uuid(),
  name: z.string(),
  createdAt: z.string(),
  bundle: lockedKeyBundleSchema,
  /** SHA-256 of the key proof, so a rebuilt index still knows it; it says nothing about the key. */
  keyVerifier: z.string().regex(/^[0-9a-f]{64}$/),
});
export type LockedFolderFile = z.infer<typeof lockedFolderFileSchema>;
