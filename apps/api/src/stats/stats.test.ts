import { createHash, randomBytes } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { PutObjectCommand } from '@aws-sdk/client-s3';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { estimateMonthlyCost, type StatsResponse, type StorageTotals } from '@memory-vault/shared';
import { bearer, createHarness, signUp, type Harness, type SignedInUser } from '../../test/helpers';
import { createDb, withUser } from '../db';
import { env } from '../env';
import { purgeTrash } from '../library/trash';
import { categoryOf, emptyTotals, parseCsvLine, runInventoryImport, tierOf } from './inventory';
import { estimatedTier } from './stats';
import { runUsage } from './usage';

let harness: Harness;
let user: SignedInUser;
const api = () => request(harness.app);
const GB = 1024 ** 3;

async function upload(content: Buffer, path: string, sourceId = 'laptop:test') {
  const created = await api()
    .post('/v1/uploads')
    .set(bearer(user.accessToken))
    .send({
      sha256: createHash('sha256').update(content).digest('hex'),
      size: content.length,
      mimeType: 'image/jpeg',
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

/** Changes rows behind the app's back (as the database owner: no row-level security). */
async function asOwner(sql: string) {
  const owner = createDb(env().DATABASE_MIGRATE_URL!);
  try {
    await owner.$executeRawUnsafe(sql);
  } finally {
    await owner.$disconnect();
  }
}

const stats = async () =>
  (await api().get('/v1/stats').set(bearer(user.accessToken)).expect(200)).body as StatsResponse;

beforeAll(async () => {
  harness = await createHarness();
});
afterAll(async () => {
  await harness.close();
});
beforeEach(async () => {
  await harness.reset();
  user = await signUp(harness, 'stats@example.com');
});

describe('GET /v1/stats', () => {
  it('counts the library by kind, year and source, and what de-duplication saved', async () => {
    const shared = randomBytes(700);
    await upload(shared, 'Camera/a.jpg', 'laptop:test');
    await upload(shared, 'DCIM/a.jpg', 'phone:test');
    await upload(shared, 'Backup/a-copy.jpg', 'laptop:test');
    await upload(randomBytes(300), 'Camera/b.jpg', 'laptop:test');
    const trashed = await upload(randomBytes(200), 'Camera/c.jpg', 'laptop:test');
    await api()
      .post('/v1/assets/trash')
      .set(bearer(user.accessToken))
      .send({ ids: [trashed] })
      .expect(200);

    const body = await stats();
    expect(body.library).toMatchObject({
      files: 2,
      bytes: 1000,
      byKind: [{ kind: 'photo', files: 2, bytes: 1000 }],
      // One file found in three places (two on the laptop): two copies not stored again.
      duplicates: { copies: 2, bytes: 1400 },
    });
    expect(body.library.bySource).toEqual([
      { source: 'laptop:test', files: 2, bytes: 1000 },
      { source: 'phone:test', files: 1, bytes: 700 },
    ]);
    // No capture date in random bytes: the year falls back to the file's own date.
    expect(body.library.byYear).toEqual([{ year: 2024, files: 2, bytes: 1000 }]);
    expect(body.trash).toEqual({ files: 1, bytes: 200 });
    expect(body.quota.usedBytes).toBe(1200);
    expect(body.growth.at(-1)).toEqual({
      month: new Date().toISOString().slice(0, 7),
      files: 3,
      bytes: 1200,
    });
    // No inventory report yet: tiers from upload dates. Small files stay in Frequent.
    expect(body.tiers.source).toBe('estimate');
    expect(body.tiers.totals.current.originals.frequent).toEqual({
      objects: 3,
      bytes: 1200,
      monitored: 0,
      monitoredBytes: 0,
    });
    expect(body.cost.total).toBeGreaterThan(0);
  });

  it('is the owner’s alone', async () => {
    await api().get('/v1/stats').expect(401);
  });
});

describe('usage recount', () => {
  it('corrects a drifted total, records the day and fills in the months before', async () => {
    const first = await upload(randomBytes(1000), 'Camera/old.jpg');
    await upload(randomBytes(500), 'Camera/new.jpg');
    await asOwner(`UPDATE assets SET created_at = '2026-03-15T10:00:00Z' WHERE id = '${first}'`);
    await asOwner(`UPDATE users SET storage_used_bytes = 999999 WHERE id = '${user.userId}'`);

    const [result] = await runUsage(harness.ctx, new Date('2026-06-10T12:00:00Z'));
    expect(result).toMatchObject({ userId: user.userId, before: 999999, after: 1500 });
    const snapshots = await withUser(harness.ctx.db, user.userId, (tx) =>
      tx.usageSnapshot.findMany({ orderBy: { takenOn: 'asc' } }),
    );
    expect(
      snapshots.map((snapshot) => [
        snapshot.takenOn.toISOString().slice(0, 10),
        Number(snapshot.storageBytes),
        snapshot.objectCount,
      ]),
    ).toEqual([
      ['2026-03-31', 1000, 1],
      ['2026-06-10', 1500, 2],
    ]);
    // Again the same day: the day's row is updated, the history isn't filled in twice.
    await runUsage(harness.ctx, new Date('2026-06-10T18:00:00Z'));
    expect(await withUser(harness.ctx.db, user.userId, (tx) => tx.usageSnapshot.count())).toBe(2);
  });

  it('takes what Trash deletes for good off the total', async () => {
    const trashed = await upload(randomBytes(400), 'Camera/gone.jpg');
    await upload(randomBytes(600), 'Camera/kept.jpg');
    await api()
      .post('/v1/assets/trash')
      .set(bearer(user.accessToken))
      .send({ ids: [trashed] })
      .expect(200);
    await asOwner(`UPDATE assets SET deleted_at = now() - interval '31 days' WHERE id = '${trashed}'`);
    expect((await purgeTrash(harness.ctx, { userId: user.userId })).purged).toBe(1);
    const owner = await harness.ctx.db.user.findUniqueOrThrow({ where: { id: user.userId } });
    expect(owner.storageUsedBytes).toBe(600n);
  });
});

describe('S3 inventory import', () => {
  const folder = () => `system/inventory/${env().S3_BUCKET}/vault-daily/2026-12-09T01-00Z/`;
  const put = (Key: string, Body: Buffer | string) =>
    harness.ctx.s3.send(new PutObjectCommand({ Bucket: env().S3_BUCKET, Key, Body }));
  const md5 = (body: Buffer | string) => createHash('md5').update(body).digest('hex');

  async function deliver(rows: string[][], options: { badChecksum?: boolean } = {}) {
    const data = gzipSync(`${rows.map((row) => row.map((field) => `"${field}"`).join(',')).join('\n')}\n`);
    const dataKey = `system/inventory/${env().S3_BUCKET}/vault-daily/data/${randomBytes(4).toString('hex')}.csv.gz`;
    await put(dataKey, data);
    const manifest = JSON.stringify({
      sourceBucket: env().S3_BUCKET,
      destinationBucket: `arn:aws:s3:::${env().S3_BUCKET}`,
      version: '2016-11-30',
      creationTimestamp: String(Date.parse('2026-12-09T01:00:00Z')),
      fileFormat: 'CSV',
      fileSchema:
        'Bucket, Key, VersionId, IsLatest, IsDeleteMarker, Size, LastModifiedDate, StorageClass, IntelligentTieringAccessTier',
      files: [{ key: dataKey, size: data.length, MD5checksum: md5(data) }],
    });
    await put(`${folder()}manifest.json`, manifest);
    await put(
      `${folder()}manifest.checksum`,
      options.badChecksum ? md5('something else') : `${md5(manifest)}\n`,
    );
  }

  const row = (key: string, size: number, tier: string, latest = true, marker = false) => [
    env().S3_BUCKET,
    encodeURIComponent(key).replace(/%2F/g, '/'),
    'v1',
    String(latest),
    String(marker),
    marker ? '' : String(size),
    '2026-12-01T00:00:00.000Z',
    tier === 'STANDARD' ? 'STANDARD' : 'INTELLIGENT_TIERING',
    tier === 'STANDARD' ? '' : tier,
  ];

  it('counts each account’s objects per kind and tier, and is read once', async () => {
    const users = `users/${user.userId}`;
    await deliver([
      row(`${users}/originals/ab/${'a'.repeat(64)}.jpg`, 3 * GB, 'ARCHIVE_INSTANT_ACCESS'),
      row(`${users}/originals/cd/${'c'.repeat(64)}.mp4`, 2 * GB, 'INFREQUENT'),
      row(`${users}/thumbs/${'a'.repeat(64)}/grid.webp`, 40_000, 'FREQUENT'),
      row(`${users}/inbox/My photo.jpg`, 200_000, 'FREQUENT'),
      row(`${users}/originals/ef/${'e'.repeat(64)}.jpg`, GB, 'INFREQUENT', false),
      row(`${users}/originals/ef/${'e'.repeat(64)}.jpg`, 0, 'FREQUENT', true, true),
      row('system/db-backups/daily/2026-12-08.dump', 80_000_000, 'FREQUENT'),
      row('system/integrity/2026-12-06.json', 10_000, 'STANDARD'),
    ]);

    expect(await runInventoryImport(harness.ctx)).toMatchObject({ imported: true, objects: 7, users: 1 });
    const body = await stats();
    expect(body.tiers.source).toBe('inventory');
    expect(body.tiers.asOf).toBe('2026-12-09T01:00:00.000Z');
    expect(body.tiers.totals.current.originals).toEqual({
      archiveInstant: { objects: 1, bytes: 3 * GB, monitored: 1, monitoredBytes: 3 * GB },
      infrequent: { objects: 1, bytes: 2 * GB, monitored: 1, monitoredBytes: 2 * GB },
    });
    expect(body.tiers.totals.current.previews).toEqual({
      frequent: { objects: 1, bytes: 40_000, monitored: 0, monitoredBytes: 0 },
    });
    expect(body.tiers.totals.current.other).toEqual({
      frequent: { objects: 1, bytes: 200_000, monitored: 1, monitoredBytes: 200_000 },
    });
    // The deleted file's older version, still kept by Object Lock; its delete marker costs nothing.
    expect(body.tiers.totals.kept).toEqual({
      infrequent: { objects: 1, bytes: GB, monitored: 1, monitoredBytes: GB },
    });
    expect(body.tiers.totals.system).toEqual({
      frequent: { objects: 1, bytes: 80_000_000, monitored: 1, monitoredBytes: 80_000_000 },
      standard: { objects: 1, bytes: 10_000, monitored: 0, monitoredBytes: 0 },
    });
    expect(body.cost.library).toBeCloseTo(
      3 * 0.005 + 2 * 0.0138 + (40_000 / GB) * 0.025 + (200_000 / GB) * 0.025 + 3 * 0.0000025,
      6,
    );

    expect(await runInventoryImport(harness.ctx)).toMatchObject({
      imported: false,
      reason: 'Already imported.',
    });
  });

  it('refuses a report that does not match its checksum', async () => {
    await deliver([row(`users/${user.userId}/originals/ab/${'a'.repeat(64)}.jpg`, 1000, 'FREQUENT')], {
      badChecksum: true,
    });
    await expect(runInventoryImport(harness.ctx)).rejects.toThrow(/checksum/);
    expect((await stats()).tiers.source).toBe('estimate');
  });
});

describe('inventory parsing and the cost', () => {
  it('reads quoted CSV fields', () => {
    expect(parseCsvLine('"a","b,c","d""e",""')).toEqual(['a', 'b,c', 'd"e', '']);
    expect(parseCsvLine('a,"b",c')).toEqual(['a', 'b', 'c']);
  });

  it('knows the tiers and kinds of object', () => {
    expect(tierOf('INTELLIGENT_TIERING', 'ARCHIVE_INSTANT_ACCESS')).toBe('archiveInstant');
    expect(tierOf('INTELLIGENT_TIERING', '')).toBe('frequent');
    expect(tierOf('STANDARD', '')).toBe('standard');
    expect(tierOf('GLACIER', '')).toBe('other');
    const id = '11111111-2222-4333-8444-555555555555';
    expect(categoryOf(`users/${id}/streams/x/720p.mp4`)).toEqual({ userId: id, category: 'previews' });
    expect(categoryOf(`users/${id}/locked/f/x.mvlk`)).toEqual({ userId: id, category: 'locked' });
    expect(categoryOf('system/catalog/x.jsonl.gz')).toBeNull();
  });

  it('estimates tiers from age the way Intelligent-Tiering moves them', () => {
    const day = 24 * 60 * 60 * 1000;
    expect(estimatedTier(10 * 1024 * 1024, 10 * day)).toBe('frequent');
    expect(estimatedTier(10 * 1024 * 1024, 45 * day)).toBe('infrequent');
    expect(estimatedTier(10 * 1024 * 1024, 120 * day)).toBe('archiveInstant');
    expect(estimatedTier(100 * 1024, 400 * day)).toBe('frequent');
  });

  it('prices a month', () => {
    const totals: StorageTotals = emptyTotals();
    totals.current.originals = {
      frequent: { objects: 1000, bytes: 10 * GB, monitored: 900, monitoredBytes: 9 * GB },
      archiveInstant: { objects: 9000, bytes: 100 * GB, monitored: 9000, monitoredBytes: 100 * GB },
    };
    totals.kept = { infrequent: { objects: 10, bytes: GB, monitored: 10, monitoredBytes: GB } };
    const cost = estimateMonthlyCost(totals);
    expect(cost.byTier).toEqual({ frequent: 0.25, archiveInstant: 0.5, infrequent: 0.0138 });
    expect(cost.monitoring).toBeCloseTo(9_910 * 0.0000025, 8);
    expect(cost.inventory).toBeCloseTo((10_010 * 30 * 0.0028) / 1_000_000, 10);
    expect(cost.total).toBeCloseTo(0.75 + 0.0138 + cost.monitoring + cost.inventory, 8);
    // Settled: the 9 GB of large files in Frequent and the kept 1 GB move to Archive Instant; the small 1 GB stays.
    expect(cost.settled).toBeCloseTo(0.025 + (9 + 100 + 1) * 0.005 + cost.monitoring + cost.inventory, 8);
  });
});
