import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { DeleteObjectCommand, GetObjectCommand, HeadObjectCommand } from '@aws-sdk/client-s3';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  lockedFolderFileSchema,
  type CreateLockedUploadResponse,
  type EmergencyCode,
  type LockedFileSummary,
  type LockedFolderSummary,
  type StatsResponse,
} from '@memory-vault/shared';
import {
  changePassphrase,
  createFolderKeys,
  decryptLockedObject,
  dedupTag,
  openFile,
  openThumb,
  sealFile,
  sealThumb,
  unlockWithPassphrase,
  LockedObjectWriter,
  type FolderKeys,
} from '@memory-vault/shared/locked';
import {
  bearer,
  createHarness,
  createLockedS3,
  PASSWORD,
  signUp,
  type Harness,
  type SignedInUser,
} from '../../test/helpers';
import { withUser } from '../db';
import { env } from '../env';
import { runIntegrityCheck } from '../workers/maintenance';
import { rebuildIndex } from '../workers/rebuild';
import { runUsage } from '../stats/usage';
import { purgeLocked } from './maintenance';

let harness: Harness;
let user: SignedInUser;
let codesUsed = 0;
const api = () => request(harness.app);
const as = () => bearer(user.accessToken);
const FAST = { memoryKiB: 19_456, iterations: 2, parallelism: 1 };
const MiB = 1024 * 1024;
const DAY = 24 * 3600 * 1000;
const stepUp = () => ({ password: PASSWORD, recoveryCode: user.recoveryCodes[codesUsed++]! });
const sha256Hex = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const sha256B64 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('base64');

const put = (target: { url: string; headers: Record<string, string> }, body: Uint8Array) =>
  fetch(target.url, { method: 'PUT', headers: target.headers, body });

async function getObject(key: string): Promise<Buffer | null> {
  try {
    const object = await harness.ctx.s3.send(new GetObjectCommand({ Bucket: env().S3_BUCKET, Key: key }));
    return Buffer.from(await object.Body!.transformToByteArray());
  } catch (error) {
    if ((error as { name?: string }).name === 'NoSuchKey') return null;
    throw error;
  }
}

async function newFolder(name = 'Private', passphrase = 'a long and private passphrase') {
  const id = randomUUID();
  const created = await createFolderKeys(id, passphrase, FAST);
  const response = await api()
    .post('/v1/locked/folders')
    .set(as())
    .send({ id, name, bundle: created.bundle, proof: created.keys.proof })
    .expect(201);
  return { id, passphrase, ...created, folder: response.body as LockedFolderSummary };
}

/** What the browser does: hash, tag, seal, encrypt part by part, upload, complete. */
async function store(
  keys: FolderKeys,
  plain: Buffer,
  options: { thumb?: Buffer; stopAfterParts?: number; name?: string } = {},
) {
  const sha256 = sha256Hex(plain);
  const tag = await dedupTag(keys, sha256);
  const fileId = randomUUID();
  const sealed = await sealFile(keys, fileId, {
    name: options.name ?? 'IMG_0001.jpg',
    type: 'image/jpeg',
    size: plain.length,
    sha256,
  });
  const created = await api()
    .post(`/v1/locked/folders/${keys.folderId}/uploads`)
    .set(as())
    .send({
      fileId,
      tag,
      size: plain.length,
      wrappedKey: sealed.wrappedKey,
      meta: sealed.meta,
      proof: keys.proof,
    })
    .expect(200);
  const upload = created.body as CreateLockedUploadResponse;
  if (upload.mode === 'exists') return { upload, tag, completed: null };
  return { upload, tag, completed: await send(keys, upload, tag, plain, options) };
}

async function send(
  keys: FolderKeys,
  upload: Extract<CreateLockedUploadResponse, { mode: 'upload' }>,
  tag: string,
  plain: Buffer,
  options: { thumb?: Buffer; stopAfterParts?: number } = {},
) {
  // Whatever this attempt sealed, the server's record decides: that's what makes resuming work.
  const { fileKey } = await openFile(keys, upload.fileId, upload.wrappedKey, upload.meta);
  const writer = await LockedObjectWriter.create(fileKey, {
    folderId: keys.folderId,
    fileId: upload.fileId,
    tag,
    size: plain.length,
    wrappedKey: upload.wrappedKey,
    meta: upload.meta,
  });
  expect(writer.layout.objectSize).toBe(upload.objectSize);
  expect(writer.layout.partCount).toBe(upload.partCount);
  if (options.thumb) {
    const sealedThumb = await sealThumb(fileKey, upload.fileId, new Uint8Array(options.thumb));
    const target = await api()
      .post(`/v1/locked/uploads/${upload.fileId}/thumb`)
      .set(as())
      .send({ size: sealedThumb.length, sha256: sha256B64(sealedThumb) })
      .expect(200);
    expect((await put(target.body, sealedThumb)).status).toBe(200);
  }
  const listed = await api().get(`/v1/locked/uploads/${upload.fileId}/parts`).set(as()).expect(200);
  const done = new Map<number, { partNumber: number; etag: string; sha256: string }>(
    (listed.body.parts as { partNumber: number; etag: string; sha256: string }[]).map((part) => [
      part.partNumber,
      { partNumber: part.partNumber, etag: part.etag, sha256: part.sha256 },
    ]),
  );
  const last = Math.min(upload.partCount, options.stopAfterParts ?? upload.partCount);
  for (let partNumber = 1; partNumber <= last; partNumber += 1) {
    if (done.has(partNumber)) continue;
    const bytes = await writer.part(partNumber, (start, end) => plain.subarray(start, end));
    const sha256 = sha256B64(bytes);
    const signed = await api()
      .post(`/v1/locked/uploads/${upload.fileId}/parts`)
      .set(as())
      .send({ parts: [{ partNumber, sha256 }] })
      .expect(200);
    const response = await put(signed.body.parts[0], bytes);
    expect(response.status).toBe(200);
    done.set(partNumber, { partNumber, etag: response.headers.get('etag')!, sha256 });
  }
  if (last < upload.partCount) return null;
  const completed = await api()
    .post(`/v1/locked/uploads/${upload.fileId}/complete`)
    .set(as())
    .send({ parts: [...done.values()] });
  return completed;
}

async function files(folderId: string, view: 'stored' | 'deleted' = 'stored') {
  const listed = await api().get(`/v1/locked/folders/${folderId}/files?view=${view}`).set(as()).expect(200);
  return listed.body.files as LockedFileSummary[];
}

async function download(keys: FolderKeys, fileId: string) {
  const content = await api().get(`/v1/locked/files/${fileId}/content`).set(as()).expect(200);
  const bytes = new Uint8Array(await (await fetch(content.body.url)).arrayBuffer());
  return decryptLockedObject(keys, bytes, { fileId });
}

const usedBytes = async () =>
  (await harness.ctx.db.user.findUniqueOrThrow({ where: { id: user.userId } })).storageUsedBytes;

beforeAll(async () => {
  harness = await createHarness();
});
afterAll(async () => {
  await harness.close();
});
beforeEach(async () => {
  await harness.reset();
  codesUsed = 0;
  user = await signUp(harness, 'locked@example.com');
});

describe('locked folders', () => {
  it('creates a folder with its key bundle beside it in S3, and lists it for the owner', async () => {
    const { id, bundle, keys } = await newFolder('Documents');
    const listed = await api().get('/v1/locked/folders').set(as()).expect(200);
    expect(listed.body.folders).toEqual([
      expect.objectContaining({ id, name: 'Documents', files: 0, bytes: 0, deletedAt: null, bundle }),
    ]);
    const file = lockedFolderFileSchema.parse(
      JSON.parse((await getObject(`users/${user.userId}/locked/${id}/folder.json`))!.toString('utf8')),
    );
    expect(file).toMatchObject({ folderId: id, name: 'Documents', bundle });
    // A retry after a lost response is the same folder; someone else's proof is not.
    await api()
      .post('/v1/locked/folders')
      .set(as())
      .send({ id, name: 'Documents', bundle, proof: keys.proof })
      .expect(201);
    const other = await createFolderKeys(id, 'something else', FAST);
    await api()
      .post('/v1/locked/folders')
      .set(as())
      .send({ id, name: 'Documents', bundle: other.bundle, proof: other.keys.proof })
      .expect(409);
  });

  it('stores a file and its thumbnail encrypted, and gives them back decryptable only with the key', async () => {
    const { id, keys } = await newFolder();
    const plain = randomBytes(300_000);
    const thumb = randomBytes(5000);
    const before = await usedBytes();
    const { upload, completed } = await store(keys, plain, { thumb, name: 'Passport.jpg' });
    expect(upload.mode).toBe('upload');
    expect(completed!.status).toBe(200);
    const [file] = await files(id);
    expect(file).toMatchObject({ size: plain.length, deletedAt: null });
    const decrypted = await download(keys, file!.id);
    expect(sha256Hex(decrypted.plain)).toBe(sha256Hex(plain));
    expect(decrypted.meta.name).toBe('Passport.jpg');

    // The thumbnail: fetched by its presigned link, opened with the file key.
    const opened = await openFile(keys, file!.id, file!.wrappedKey, file!.meta);
    const sealedThumb = new Uint8Array(await (await fetch(file!.thumbUrl!)).arrayBuffer());
    expect(sha256Hex(await openThumb(opened.fileKey, file!.id, sealedThumb))).toBe(sha256Hex(thumb));

    // What S3 holds is not the file.
    const stored = (await getObject(`users/${user.userId}/locked/${id}/${file!.id}.mvlk`))!;
    expect(stored.includes(plain.subarray(1000, 1064))).toBe(false);
    expect(stored.toString('latin1')).not.toContain('Passport');
    expect(await usedBytes()).toBe(before + BigInt(file!.objectSize));

    // The same content again is recognised, not stored twice.
    const again = await store(keys, plain);
    expect(again.upload).toEqual({ mode: 'exists', fileId: file!.id, deleted: false });
    const checked = await api()
      .post(`/v1/locked/folders/${id}/check`)
      .set(as())
      .send({ tags: [again.tag, 'f'.repeat(64)] })
      .expect(200);
    expect(checked.body).toEqual({ existing: [again.tag], deleted: [] });
  });

  it('carries on an interrupted multipart upload with the first attempt’s key, so the bytes match', async () => {
    const { id, keys } = await newFolder();
    const plain = randomBytes(20 * MiB + 123);
    const first = await store(keys, plain, { stopAfterParts: 1 });
    expect(first.upload).toMatchObject({ mode: 'upload', partCount: 2, resumed: false });
    expect(first.completed).toBeNull();

    // A fresh attempt (another tab, after a reload) seals its own key: the server hands back the first.
    const second = await store(keys, plain);
    expect(second.upload).toMatchObject({ mode: 'upload', resumed: true });
    if (first.upload.mode !== 'upload' || second.upload.mode !== 'upload') throw new Error('unreachable');
    expect(second.upload.fileId).toBe(first.upload.fileId);
    expect(second.upload.wrappedKey).toBe(first.upload.wrappedKey);
    expect(second.completed!.status).toBe(200);

    const [file] = await files(id);
    expect(sha256Hex((await download(keys, file!.id)).plain)).toBe(sha256Hex(plain));
  });

  it('refuses an upload whose header isn’t the one recorded, and one without the folder key', async () => {
    const { id, keys } = await newFolder();
    const plain = randomBytes(1000);
    const sha256 = sha256Hex(plain);
    const fileId = randomUUID();
    const sealed = await sealFile(keys, fileId, { name: 'a.jpg', type: 'image/jpeg', size: 1000, sha256 });
    const body = {
      fileId,
      tag: await dedupTag(keys, sha256),
      size: 1000,
      wrappedKey: sealed.wrappedKey,
      meta: sealed.meta,
    };

    const stranger = await createFolderKeys(id, 'not the passphrase', FAST);
    await api()
      .post(`/v1/locked/folders/${id}/uploads`)
      .set(as())
      .send({ ...body, proof: stranger.keys.proof })
      .expect(403);

    const created = await api()
      .post(`/v1/locked/folders/${id}/uploads`)
      .set(as())
      .send({ ...body, proof: keys.proof })
      .expect(200);
    // Encrypted under another header (different metadata) than the one the server recorded.
    const other = await sealFile(keys, fileId, { name: 'b.jpg', type: 'image/jpeg', size: 1000, sha256 });
    const writer = await LockedObjectWriter.create(sealed.fileKey, {
      folderId: id,
      fileId,
      tag: body.tag,
      size: 1000,
      wrappedKey: sealed.wrappedKey,
      meta: other.meta,
    });
    const bytes = await writer.part(1, (start, end) => plain.subarray(start, end));
    expect(writer.layout.objectSize).toBe(created.body.objectSize);
    const signed = await api()
      .post(`/v1/locked/uploads/${fileId}/parts`)
      .set(as())
      .send({ parts: [{ partNumber: 1, sha256: sha256B64(bytes) }] })
      .expect(200);
    const response = await put(signed.body.parts[0], bytes);
    const refused = await api()
      .post(`/v1/locked/uploads/${fileId}/complete`)
      .set(as())
      .send({ parts: [{ partNumber: 1, etag: response.headers.get('etag'), sha256: sha256B64(bytes) }] })
      .expect(422);
    expect(refused.body.error.message).toContain('header');
    expect(await files(id)).toEqual([]);
  });

  it('keeps to the storage quota, counting the encrypted size', async () => {
    const { id, keys } = await newFolder();
    await harness.owner.user.update({ where: { id: user.userId }, data: { storageQuotaBytes: 5000n } });
    const plain = randomBytes(4900);
    const sha256 = sha256Hex(plain);
    const fileId = randomUUID();
    const sealed = await sealFile(keys, fileId, {
      name: 'a.jpg',
      type: 'image/jpeg',
      size: plain.length,
      sha256,
    });
    const refused = await api()
      .post(`/v1/locked/folders/${id}/uploads`)
      .set(as())
      .send({
        fileId,
        tag: await dedupTag(keys, sha256),
        size: plain.length,
        wrappedKey: sealed.wrappedKey,
        meta: sealed.meta,
        proof: keys.proof,
      })
      .expect(413);
    expect(refused.body.error.code).toBe('quota_exceeded');
  });

  it('deletes to Recently deleted, restores, and purges after 30 days', async () => {
    const { id, keys } = await newFolder();
    const { completed } = await store(keys, randomBytes(2000), { thumb: randomBytes(100) });
    const file = completed!.body as LockedFileSummary;
    const afterUpload = await usedBytes();

    await api().delete(`/v1/locked/folders/${id}`).set(as()).expect(409);
    await api()
      .post('/v1/locked/files/delete')
      .set(as())
      .send({ ids: [file.id] })
      .expect(200);
    expect(await files(id)).toEqual([]);
    expect((await files(id, 'deleted')).map((entry) => entry.id)).toEqual([file.id]);
    await api()
      .post('/v1/locked/files/restore')
      .set(as())
      .send({ ids: [file.id] })
      .expect(200);
    expect((await files(id)).map((entry) => entry.id)).toEqual([file.id]);

    await api()
      .post('/v1/locked/files/delete')
      .set(as())
      .send({ ids: [file.id] })
      .expect(200);
    await api().delete(`/v1/locked/folders/${id}`).set(as()).expect(204);
    expect((await api().get('/v1/locked/folders').set(as())).body.folders[0].deletedAt).not.toBeNull();

    // Not yet due: nothing happens.
    expect((await purgeLocked(harness.ctx, { userId: user.userId })).purged).toBe(0);
    await harness.owner.lockedFile.update({
      where: { id: file.id },
      data: { deletedAt: new Date(Date.now() - 31 * DAY) },
    });
    await harness.owner.lockedFolder.update({
      where: { id },
      data: { deletedAt: new Date(Date.now() - 31 * DAY) },
    });
    const summary = await purgeLocked(harness.ctx, { userId: user.userId });
    expect(summary).toMatchObject({ purged: 1, failed: 0, foldersRemoved: 1 });
    expect(await usedBytes()).toBe(afterUpload - BigInt(file.objectSize));
    for (const key of [`${file.id}.mvlk`, `${file.id}.thumb`, 'folder.json'])
      expect(await getObject(`users/${user.userId}/locked/${id}/${key}`), key).toBeNull();
    expect((await api().get('/v1/locked/folders').set(as())).body.folders).toEqual([]);
  });

  it('changes the passphrase only with the folder key and the account’s step-up, and rewrites folder.json', async () => {
    const { id, keys, bundle, recoveryKey } = await newFolder();
    const next = await changePassphrase(keys, bundle, 'the new passphrase', FAST);
    await api()
      .put(`/v1/locked/folders/${id}/bundle`)
      .set(as())
      .send({
        bundle: next,
        proof: keys.proof,
        change: 'passphrase',
        stepUp: { password: 'wrong', recoveryCode: user.recoveryCodes[0] },
      })
      .expect(403);
    const stranger = await createFolderKeys(id, 'x', FAST);
    await api()
      .put(`/v1/locked/folders/${id}/bundle`)
      .set(as())
      .send({ bundle: stranger.bundle, proof: stranger.keys.proof, change: 'passphrase', stepUp: stepUp() })
      .expect(403);
    const changed = await api()
      .put(`/v1/locked/folders/${id}/bundle`)
      .set(as())
      .send({ bundle: next, proof: keys.proof, change: 'passphrase', stepUp: stepUp() })
      .expect(200);
    const listed = changed.body as LockedFolderSummary;
    expect((await unlockWithPassphrase(id, listed.bundle!, 'the new passphrase')).proof).toBe(keys.proof);
    const file = lockedFolderFileSchema.parse(
      JSON.parse((await getObject(`users/${user.userId}/locked/${id}/folder.json`))!.toString('utf8')),
    );
    expect(file.bundle).toEqual(next);
    expect(recoveryKey).toMatch(/^MVRK-/);
    const activity = await api().get('/v1/activity').set(as()).expect(200);
    expect(JSON.stringify(activity.body)).toContain('locked.passphrase_changed');
  });

  it('keeps each account’s folders to itself', async () => {
    const { id, keys } = await newFolder();
    await store(keys, randomBytes(500));
    const [file] = await files(id);
    const other = await signUp(harness, 'someone@example.com');
    const theirs = bearer(other.accessToken);
    expect((await api().get('/v1/locked/folders').set(theirs).expect(200)).body.folders).toEqual([]);
    await api().get(`/v1/locked/folders/${id}`).set(theirs).expect(404);
    await api().get(`/v1/locked/folders/${id}/files`).set(theirs).expect(404);
    await api().get(`/v1/locked/files/${file!.id}/content`).set(theirs).expect(404);
    const deleted = await api()
      .post('/v1/locked/files/delete')
      .set(theirs)
      .send({ ids: [file!.id] })
      .expect(200);
    expect(deleted.body).toEqual({ deleted: 0 });
  });

  it('shows emergency access that locked folders exist, and nothing that opens them', async () => {
    const { id, keys } = await newFolder('Medical');
    await store(keys, randomBytes(500));
    const added = await api()
      .post('/v1/continuity/emergency/contacts')
      .set(as())
      .send({ name: 'Asha', waitDays: 7, stepUp: stepUp() })
      .expect(201);
    const code = added.body as EmergencyCode;
    await api().post('/v1/auth/emergency').send({ code: code.code, deviceName: 'Their phone' }).expect(202);
    const latest = await harness.owner.emergencyRequest.findFirstOrThrow({
      where: { contactId: code.contactId },
    });
    await harness.owner.emergencyRequest.update({
      where: { id: latest.id },
      data: { opensAt: new Date(Date.now() - 1000) },
    });
    const signedIn = await api()
      .post('/v1/auth/emergency')
      .send({ code: code.code, deviceName: 'Their phone' })
      .expect(200);
    const contact = bearer(signedIn.body.accessToken);

    const listed = await api().get('/v1/locked/folders').set(contact).expect(200);
    expect(listed.body.folders).toEqual([expect.objectContaining({ id, name: 'Medical', files: 1 })]);
    expect(listed.body.folders[0].bundle).toBeUndefined();
    const [file] = await files(id);
    for (const path of [
      `/v1/locked/folders/${id}`,
      `/v1/locked/folders/${id}/files`,
      `/v1/locked/files/${file!.id}/content`,
    ])
      await api().get(path).set(contact).expect(403);
  });

  it('counts in usage and the Storage page, is checked by the integrity check, and is rebuilt from S3', async () => {
    const { id, keys } = await newFolder('Papers');
    await store(keys, randomBytes(4000), { thumb: randomBytes(200) });
    await store(keys, randomBytes(3000));
    const stored = await files(id);
    const objectBytes = stored.reduce((sum, file) => sum + file.objectSize, 0);

    await harness.owner.user.update({ where: { id: user.userId }, data: { storageUsedBytes: 0n } });
    await runUsage(harness.ctx);
    expect(await usedBytes()).toBe(BigInt(objectBytes));
    const stats = (await api().get('/v1/stats').set(as()).expect(200)).body as StatsResponse;
    expect(stats.locked).toEqual({ folders: 1, files: 2, bytes: objectBytes });

    const locked = { ...harness.ctx, s3: createLockedS3() };
    const healthy = await runIntegrityCheck(locked);
    expect(healthy.healthy).toBe(true);
    expect(healthy.users[0]!.locked).toMatchObject({ filesInDatabase: 2, objectsInS3: 2, missingInS3: [] });

    // Lose the database rows: S3 alone brings the folder and its files back, still decryptable.
    await harness.owner.$executeRawUnsafe('TRUNCATE locked_files, locked_folders CASCADE');
    const broken = await runIntegrityCheck(locked);
    expect(broken.users[0]!.locked.unrecordedInS3).toHaveLength(2);
    const result = await rebuildIndex({ ...harness.ctx, jobs: harness.jobs }, user.userId, () => undefined);
    expect(result.locked).toEqual({ folders: 1, files: 2, skipped: [] });
    const rebuilt = await files(id);
    expect(rebuilt.map((file) => file.id).sort()).toEqual(stored.map((file) => file.id).sort());
    expect(rebuilt.find((file) => file.thumbUrl)).toBeDefined();
    const again = await unlockWithPassphrase(
      id,
      ((await api().get(`/v1/locked/folders/${id}`).set(as()).expect(200)).body as LockedFolderSummary)
        .bundle!,
      'a long and private passphrase',
    );
    for (const file of rebuilt) expect((await download(again, file.id)).meta.size).toBe(file.size);

    // An object deleted behind the app's back is flagged.
    await harness.ctx.s3.send(
      new DeleteObjectCommand({
        Bucket: env().S3_BUCKET,
        Key: `users/${user.userId}/locked/${id}/${rebuilt[0]!.id}.mvlk`,
      }),
    );
    const missing = await runIntegrityCheck(locked);
    expect(missing.healthy).toBe(false);
    expect(missing.users[0]!.locked.missingInS3).toHaveLength(1);
    await withUser(harness.ctx.db, user.userId, async (tx) => expect(await tx.lockedFolder.count()).toBe(1));
    expect(
      await harness.ctx.s3
        .send(
          new HeadObjectCommand({
            Bucket: env().S3_BUCKET,
            Key: `users/${user.userId}/locked/${id}/folder.json`,
          }),
        )
        .then(() => true),
    ).toBe(true);
  });
});
