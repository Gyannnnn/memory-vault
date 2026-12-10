import { createHash, randomBytes } from 'node:crypto';
import { ListObjectsV2Command, PutObjectCommand } from '@aws-sdk/client-s3';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ContinuityStatus, RestoreDrillSummary } from '@memory-vault/shared';
import {
  bearer,
  createHarness,
  createLockedS3,
  PASSWORD,
  signUp,
  type Harness,
  type SignedInUser,
} from '../../test/helpers';
import { createDb, withUser } from '../db';
import { env } from '../env';
import { runCatalogExport, runIntegrityCheck } from '../workers/maintenance';
import { runRestoreDrill, type RestoreBackup } from './drill';

let harness: Harness;
let user: SignedInUser;
let codesUsed = 0;
const api = () => request(harness.app);
/** Password and an unused recovery code: a step-up that works any number of times in a row. */
const stepUp = () => ({ password: PASSWORD, recoveryCode: user.recoveryCodes[codesUsed++]! });

async function upload(content: Buffer, path: string, sourceId = 'laptop:test', mimeType = 'image/jpeg') {
  const created = await api()
    .post('/v1/uploads')
    .set(bearer(user.accessToken))
    .send({
      sha256: createHash('sha256').update(content).digest('hex'),
      size: content.length,
      mimeType,
      origin: { sourceId, path, modifiedAt: '2024-05-06T07:08:09.000Z' },
    });
  if (created.body.mode === 'single') {
    await fetch(created.body.request.url, {
      method: 'PUT',
      headers: created.body.request.headers,
      body: content,
    });
    await api().post(`/v1/uploads/${created.body.uploadId}/complete`).set(bearer(user.accessToken)).send({});
  }
  return created.body.assetId as string;
}

const status = async (as = user) =>
  (await api().get('/v1/continuity').set(bearer(as.accessToken)).expect(200)).body as ContinuityStatus;

/** A pretend pg_restore: the backup holds these assets (all of the user's by default). */
const restoreOf =
  (drop: string[] = []): RestoreBackup =>
  async (_file, userId) => {
    const assets = await withUser(harness.ctx.db, userId, (tx) =>
      tx.asset.findMany({ select: { id: true, createdAt: true }, orderBy: { createdAt: 'asc' } }),
    );
    const kept = assets.filter((asset) => !drop.includes(asset.id));
    return {
      assetIds: new Set(kept.map((asset) => asset.id)),
      newestAssetAt: assets.at(-1)?.createdAt ?? null,
      counts: { assets: kept.length, locations: kept.length, namedPeople: 0, albums: 0 },
      warnings: 0,
    };
  };

async function putBackup() {
  await harness.ctx.s3.send(
    new PutObjectCommand({
      Bucket: env().S3_BUCKET,
      Key: `system/db-backups/daily/${new Date().toISOString().slice(0, 10)}.dump`,
      Body: randomBytes(1000),
    }),
  );
}

async function startDrill(): Promise<RestoreDrillSummary> {
  const started = await api().post('/v1/continuity/drills').set(bearer(user.accessToken)).expect(202);
  return started.body as RestoreDrillSummary;
}

beforeAll(async () => {
  harness = await createHarness();
});
afterAll(async () => {
  await harness.close();
});
beforeEach(async () => {
  await harness.reset();
  harness.jobs.drills.length = 0;
  codesUsed = 0;
  user = await signUp(harness, 'continuity@example.com');
});

describe('status', () => {
  it('starts with the kit and the drill to do, and no one else able to get in', async () => {
    await upload(randomBytes(400), 'Camera/a.jpg');
    const first = await status();
    expect(first.library).toEqual({ files: 1, bytes: 400 });
    expect(first.lastExport).toBeNull();
    expect(first.kit).toEqual({ madeAt: null, outdated: [] });
    expect(first.drill).toMatchObject({ last: null, due: true, remind: true, snoozedUntil: null });
    expect(first.emergency).toEqual({ contacts: [], active: [] });
    expect(first.storage).toMatchObject({ bucket: env().S3_BUCKET, userId: user.userId, accountId: null });
    expect(first.recoveryCodesLeft).toBe(10);
    expect(first.attention).toBe(2);
  });

  it('shows the last whole export, from the browser or the CLI, and logs each', async () => {
    await api()
      .post('/v1/continuity/exports')
      .set(bearer(user.accessToken))
      .send({ files: 12, bytes: 3456, failed: 0, method: 'cli', folder: '/media/drive/vault' })
      .expect(204);
    // The drill's sample export is logged but isn't "the last export".
    await api()
      .post('/v1/continuity/exports')
      .set(bearer(user.accessToken))
      .send({ files: 20, bytes: 99, failed: 0, method: 'browser', folder: 'Sample', sample: true })
      .expect(204);
    const now = await status();
    expect(now.lastExport).toMatchObject({
      files: 12,
      bytes: 3456,
      method: 'cli',
      folder: '/media/drive/vault',
    });
    const activity = await api()
      .get('/v1/activity?group=downloads')
      .set(bearer(user.accessToken))
      .expect(200);
    expect(
      activity.body.items.filter((item: { type: string }) => item.type === 'export.finished'),
    ).toHaveLength(2);
  });
});

describe('emergency kit', () => {
  it('needs the password and a code to put new recovery codes in it; the old ones stop working', async () => {
    const refused = await api()
      .post('/v1/continuity/kit')
      .set(bearer(user.accessToken))
      .send({ recoveryCodes: true });
    expect(refused.status).toBe(403);
    expect(refused.body.error.code).toBe('step_up_required');

    const old = user.recoveryCodes[5]!;
    const kit = await api()
      .post('/v1/continuity/kit')
      .set(bearer(user.accessToken))
      .send({ recoveryCodes: true, stepUp: stepUp() })
      .expect(200);
    expect(kit.body.recoveryCodes).toHaveLength(10);
    expect(kit.body.letters).toEqual([]);
    const check = await api()
      .post('/v1/continuity/recovery-code/check')
      .set(bearer(user.accessToken))
      .send({ code: old })
      .expect(200);
    expect(check.body).toEqual({ valid: false, left: 10 });

    const made = await status();
    expect(made.kit.madeAt).toBe(kit.body.madeAt);
    expect(made.kit.outdated).toEqual([]);
    expect(made.attention).toBe(1); // only the drill now

    // New codes made elsewhere make the printed ones useless: time for a new kit.
    await api()
      .post('/v1/auth/recovery-codes')
      .set(bearer(user.accessToken))
      .send({ password: PASSWORD, recoveryCode: kit.body.recoveryCodes[0] })
      .expect(200);
    expect((await status()).kit.outdated).toEqual(['Your recovery codes changed since']);
  });

  it('can be made without any secrets, with no check', async () => {
    await api()
      .post('/v1/continuity/kit')
      .set(bearer(user.accessToken))
      .send({ recoveryCodes: false })
      .expect(200);
    expect((await status()).kit.madeAt).not.toBeNull();
  });

  it('checks a printed recovery code without using it up', async () => {
    const code = user.recoveryCodes[9]!;
    for (let round = 0; round < 2; round += 1) {
      const check = await api()
        .post('/v1/continuity/recovery-code/check')
        .set(bearer(user.accessToken))
        .send({ code: code.toLowerCase() })
        .expect(200);
      expect(check.body).toEqual({ valid: true, left: 10 });
    }
    const wrong = await api()
      .post('/v1/continuity/recovery-code/check')
      .set(bearer(user.accessToken))
      .send({ code: 'AAAAA-BBBBB-CCCCC-DDDDD' })
      .expect(200);
    expect(wrong.body.valid).toBe(false);
    // Still good for signing in.
    await api()
      .post('/v1/auth/login/recovery')
      .send({ email: user.email, recoveryCode: code, deviceName: 'test' })
      .expect(200);
  });
});

describe('restore drill', () => {
  it('runs the checks once, and counts only when the owner finishes it', async () => {
    await upload(randomBytes(500), 'Camera/a.jpg');
    await upload(randomBytes(600), 'DCIM/b.jpg', 'phone:test');
    await upload(randomBytes(700), 'Camera/clip.mp4', 'laptop:test', 'video/mp4');
    await putBackup();
    await runCatalogExport(harness.ctx);
    await runIntegrityCheck(harness.ctx);

    const drill = await startDrill();
    expect(drill.status).toBe('running');
    expect(drill.checks.map((check) => check.status)).toEqual(['pending', 'pending', 'pending', 'pending']);
    expect((await startDrill()).id).toBe(drill.id); // one at a time
    expect(harness.jobs.drills).toEqual([{ userId: user.userId, drillId: drill.id }]);

    // Not finished yet: it can't be completed.
    await api()
      .post(`/v1/continuity/drills/${drill.id}/complete`)
      .set(bearer(user.accessToken))
      .send({ kit: 'code', sampleExport: 'skipped' })
      .expect(409);

    // As against the real bucket, where Object Lock needs a checksum on every write.
    const result = await runRestoreDrill({ ...harness.ctx, s3: createLockedS3() }, user.userId, drill.id, {
      restore: restoreOf(),
    });
    expect(result).toBe('passed');
    const reports = await harness.ctx.s3.send(
      new ListObjectsV2Command({ Bucket: env().S3_BUCKET, Prefix: `system/drills/${user.userId}/` }),
    );
    expect(reports.Contents?.map((object) => object.Key)).toEqual([
      expect.stringContaining(`-${drill.id}.json`),
    ]);
    const latest = (await api().get('/v1/continuity/drills/latest').set(bearer(user.accessToken)).expect(200))
      .body.drill as RestoreDrillSummary;
    expect(latest.status).toBe('passed');
    expect(latest.checks.map((check) => [check.id, check.status])).toEqual([
      ['backup', 'ok'],
      ['catalogue', 'ok'],
      ['originals', 'ok'],
      ['integrity', 'ok'],
    ]);
    const originals = latest.checks.find((check) => check.id === 'originals')!;
    expect(originals.facts).toMatchObject({ checked: 3, of: 3, sources: 2, videos: 1, problems: 0 });
    expect(latest.checks[0]!.facts).toMatchObject({ restoredFiles: 3, missing: 0 });

    // Checks done, but the owner's steps aren't: still due, but no nagging meanwhile.
    expect((await status()).drill).toMatchObject({ due: true, remind: false });

    const done = await api()
      .post(`/v1/continuity/drills/${drill.id}/complete`)
      .set(bearer(user.accessToken))
      .send({ kit: 'code', sampleExport: { files: 3, failed: 0 } })
      .expect(200);
    expect(done.body.completedAt).not.toBeNull();
    const after = await status();
    expect(after.drill.due).toBe(false);
    expect(Date.parse(after.drill.dueAt) - Date.now()).toBeGreaterThan(364 * 24 * 3600 * 1000);
    expect(after.attention).toBe(1); // only the kit
  });

  it('fails on a backup missing files or an original that no longer matches, and warns when old', async () => {
    const kept = await upload(randomBytes(500), 'Camera/a.jpg');
    const damaged = await upload(randomBytes(600), 'Camera/b.jpg');
    await putBackup();
    await runCatalogExport(harness.ctx);
    await runIntegrityCheck(harness.ctx);
    const asset = await withUser(harness.ctx.db, user.userId, (tx) =>
      tx.asset.findUniqueOrThrow({ where: { id: damaged } }),
    );
    await harness.ctx.s3.send(
      new PutObjectCommand({ Bucket: env().S3_BUCKET, Key: asset.s3Key, Body: randomBytes(600) }),
    );

    const drill = await startDrill();
    const in5Days = new Date(Date.now() + 5 * 24 * 3600 * 1000);
    const result = await runRestoreDrill(harness.ctx, user.userId, drill.id, {
      restore: restoreOf([kept]),
      now: () => in5Days,
    });
    expect(result).toBe('failed');
    const latest = (await api().get('/v1/continuity/drills/latest').set(bearer(user.accessToken))).body
      .drill as RestoreDrillSummary;
    const byId = Object.fromEntries(latest.checks.map((check) => [check.id, check]));
    expect(byId.backup!.status).toBe('failed');
    expect(byId.backup!.facts).toMatchObject({ missing: 1 });
    expect(byId.catalogue!.status).toBe('warning'); // five days old by then
    expect(byId.originals!.status).toBe('failed');
    expect(byId.originals!.detail).toContain('does not match its SHA-256');
  });

  it('shows checks that stopped part-way (worker restarted) as failed, and starts afresh', async () => {
    const drill = await startDrill();
    const checks = drill.checks.map((check, index) =>
      index === 0 ? { ...check, status: 'running' } : check,
    );
    await withUser(harness.ctx.db, user.userId, (tx) =>
      tx.restoreDrill.update({
        where: { id: drill.id },
        data: { checks, startedAt: new Date(Date.now() - 2 * 3600 * 1000) },
      }),
    );
    // Two hours in, on a slow line, it may still be going.
    const going = (await api().get('/v1/continuity/drills/latest').set(bearer(user.accessToken))).body
      .drill as RestoreDrillSummary;
    expect(going.status).toBe('running');
    expect((await startDrill()).id).toBe(drill.id);

    await withUser(harness.ctx.db, user.userId, (tx) =>
      tx.restoreDrill.update({
        where: { id: drill.id },
        data: { startedAt: new Date(Date.now() - 4 * 3600 * 1000) },
      }),
    );
    const stopped = (await api().get('/v1/continuity/drills/latest').set(bearer(user.accessToken))).body
      .drill as RestoreDrillSummary;
    expect(stopped.status).toBe('failed');
    expect(stopped.checks.map((check) => check.status)).toEqual(['failed', 'pending', 'pending', 'pending']);
    expect(stopped.checks[0]!.detail).toContain('Stopped before it finished');
    expect((await status()).drill.last?.status).toBe('failed');
    await api()
      .post(`/v1/continuity/drills/${drill.id}/complete`)
      .set(bearer(user.accessToken))
      .send({ kit: 'code', sampleExport: 'skipped' })
      .expect(409);
    const again = await startDrill();
    expect(again.id).not.toBe(drill.id);
    expect(harness.jobs.drills).toHaveLength(2);
  });

  it('can be put off for a week', async () => {
    const snoozed = await api().post('/v1/continuity/drill/snooze').set(bearer(user.accessToken)).expect(200);
    expect(Date.parse(snoozed.body.snoozedUntil) - Date.now()).toBeGreaterThan(6.9 * 24 * 3600 * 1000);
    expect((await status()).drill).toMatchObject({ due: true, remind: false });
  });

  it("is the owner's alone: another account can't see or finish it", async () => {
    const drill = await startDrill();
    const bob = await signUp(harness, 'bob@example.com');
    await api()
      .post(`/v1/continuity/drills/${drill.id}/complete`)
      .set(bearer(bob.accessToken))
      .send({ kit: 'location', sampleExport: 'skipped' })
      .expect(404);
    expect((await status(bob)).drill.last).toBeNull();
    // Row-level security on the table itself.
    const app = createDb(env().DATABASE_URL);
    try {
      const seen = await withUser(app, bob.userId, (tx) => tx.restoreDrill.count());
      expect(seen).toBe(0);
      const own = await withUser(app, user.userId, (tx) => tx.restoreDrill.count());
      expect(own).toBe(1);
    } finally {
      await app.$disconnect();
    }
  });
});
