import { createHash, randomUUID } from 'node:crypto';
import { PutObjectCommand } from '@aws-sdk/client-s3';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  AssetDetail,
  AssetPage,
  ExploreResponse,
  FacetsResponse,
  PeopleList,
  PersonSummary,
} from '@memory-vault/shared';
import { bearer, createHarness, signUp, type Harness, type SignedInUser } from '../../test/helpers';
import { newId, withUser } from '../db';
import { originalKey, thumbKey } from '../storage/keys';
import { processAnalyze } from './analyze';
import { clusterPeople } from './cluster';

let harness: Harness;
let alice: SignedInUser;
let bob: SignedInUser;

const as = (user: SignedInUser) => ({
  get: (path: string) => request(harness.app).get(path).set(bearer(user.accessToken)),
  post: (path: string, body: object) =>
    request(harness.app).post(path).set(bearer(user.accessToken)).send(body),
  patch: (path: string, body: object) =>
    request(harness.app).patch(path).set(bearer(user.accessToken)).send(body),
});

/** A seeded random unit vector, and noisy copies of it: synthetic fingerprints of one "person". */
function seeded(seed: number) {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    return state / 2 ** 32 - 0.5;
  };
}
const unit = (values: number[]) => {
  const norm = Math.hypot(...values);
  return values.map((value) => value / norm);
};
const centre = (seed: number) => {
  const random = seeded(seed);
  return unit(Array.from({ length: 512 }, () => random()));
};
const near = (base: number[], seed: number) => {
  const random = seeded(seed);
  return unit(base.map((value) => value + random() * 0.03));
};

const ANITA = centre(1);
const RAHUL = centre(2);

/** Stands in for the ML service: answers with the faces planned for each photo. */
function fakeMl(plan: Map<string, number[][]>, text: Map<string, string> = new Map()): typeof fetch {
  let current = '';
  const call = (() =>
    Promise.resolve(
      new Response(
        JSON.stringify({
          width: 2048,
          height: 1536,
          faces: (plan.get(current) ?? []).map((embedding, index) => ({
            box: [0.1 + index * 0.3, 0.2, 0.15, 0.2],
            landmarks: [],
            score: 0.9,
            quality: 0.8,
            embedding,
          })),
          textScore: text.has(current) ? 0.9 : 0.1,
          text: text.get(current) ?? null,
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    )) as typeof fetch;
  return Object.assign(call, { set: (id: string) => (current = id) });
}

async function photo(user: SignedInUser, name: string, day: string): Promise<string> {
  const id = newId();
  const sha256 = createHash('sha256').update(id).digest('hex');
  await withUser(harness.ctx.db, user.userId, async (tx) => {
    await tx.asset.create({
      data: {
        id,
        userId: user.userId,
        sha256,
        sizeBytes: 1000n,
        mimeType: 'image/heic',
        kind: 'photo',
        extension: 'heic',
        originalName: name,
        s3Key: originalKey(user.userId, sha256, 'heic'),
        status: 'verified',
        verifiedAt: new Date(),
        takenAt: new Date(`${day}T10:00:00Z`),
        takenAtOffsetMinutes: 0,
        processedAt: new Date(),
      },
    });
    for (const [variant, width, height] of [
      ['md', 1080, 810],
      ['lg', 2048, 1536],
    ] as const)
      await tx.derivative.create({
        data: {
          id: newId(),
          userId: user.userId,
          assetId: id,
          variant,
          s3Key: thumbKey(user.userId, sha256, variant),
          mimeType: 'image/webp',
          width,
          height,
          sizeBytes: 10,
        },
      });
  });
  await harness.ctx.s3.send(
    new PutObjectCommand({
      Bucket: harness.ctx.env.S3_BUCKET,
      Key: thumbKey(user.userId, sha256, 'lg'),
      Body: 'webp',
    }),
  );
  return id;
}

const ids: Record<string, string> = {};

beforeAll(async () => {
  harness = await createHarness();
  await harness.reset();
  alice = await signUp(harness, 'alice@example.com');
  bob = await signUp(harness, 'bob@example.com');
  const plan = new Map<string, number[][]>();
  const text = new Map<string, string>();
  // Anita alone in 4 photos, Rahul alone in 3, both together in 2, a receipt with no one.
  for (let index = 0; index < 4; index += 1) {
    ids[`anita${index}`] = await photo(alice, `anita${index}.jpg`, `2025-12-0${index + 1}`);
    plan.set(ids[`anita${index}`]!, [near(ANITA, 100 + index)]);
  }
  for (let index = 0; index < 3; index += 1) {
    ids[`rahul${index}`] = await photo(alice, `rahul${index}.jpg`, `2025-11-0${index + 1}`);
    plan.set(ids[`rahul${index}`]!, [near(RAHUL, 200 + index)]);
  }
  for (let index = 0; index < 2; index += 1) {
    ids[`both${index}`] = await photo(alice, `both${index}.jpg`, `2025-10-0${index + 1}`);
    plan.set(ids[`both${index}`]!, [near(ANITA, 300 + index), near(RAHUL, 400 + index)]);
  }
  ids.receipt = await photo(alice, 'receipt.jpg', '2025-09-01');
  text.set(ids.receipt, 'GST INVOICE\nTotal 1250');
  ids.bobs = await photo(bob, 'bob.jpg', '2025-12-01');
  plan.set(ids.bobs, [near(ANITA, 999)]);

  const ml = fakeMl(plan, text) as typeof fetch & { set: (id: string) => void };
  for (const [key, assetId] of Object.entries(ids)) {
    ml.set(assetId);
    const user = key === 'bobs' ? bob : alice;
    expect(await processAnalyze(harness.ctx, { userId: user.userId, assetId }, ml)).toBe('analyzed');
  }
  await clusterPeople(harness.ctx, alice.userId);
  await clusterPeople(harness.ctx, bob.userId);
});

afterAll(() => harness.close());

const list = async (user: SignedInUser) => ((await as(user).get('/v1/people')).body as PeopleList).people;
const assetIdsOf = (page: AssetPage) => page.items.map((item) => item.id).sort();

describe('people', () => {
  let anita: PersonSummary;
  let rahul: PersonSummary;

  it('groups the faces into two people, with the photos each is in', async () => {
    const people = await list(alice);
    expect(people.map((person) => person.count)).toEqual([6, 5]);
    [anita, rahul] = people as [PersonSummary, PersonSummary];
    expect(anita.cover).toMatchObject({ width: 1080, height: 810 });
    expect(anita.cover!.src).toContain('/thumbs/');
    // Bob's look-alike of Anita never joins Alice's people.
    expect((await list(bob)).map((person) => person.count)).toEqual([]);
  });

  it('names, finds by name, and filters by everyone in the photo', async () => {
    await as(alice).patch(`/v1/people/${anita.id}`, { name: 'Anita Das' });
    await as(alice).patch(`/v1/people/${rahul.id}`, { name: 'Rahul' });
    const byName = (await as(alice).get('/v1/assets?q=das')).body as AssetPage;
    expect(byName.items).toHaveLength(6);
    const both = (await as(alice).get(`/v1/assets?person=${anita.id},${rahul.id}`)).body as AssetPage;
    expect(assetIdsOf(both)).toEqual([ids.both0, ids.both1].sort());
    const detail = (await as(alice).get(`/v1/assets/${ids.both0}`)).body as AssetDetail;
    expect(detail.faces.map((face) => face.name)).toEqual(['Anita Das', 'Rahul']);
    const facets = (await as(alice).get('/v1/search/facets')).body as FacetsResponse;
    expect(facets.people.map((person) => [person.name, person.count])).toEqual([
      ['Anita Das', 6],
      ['Rahul', 5],
    ]);
    // The Search page shows them with their faces: a favourite first, then most photos.
    await as(alice).patch(`/v1/people/${rahul.id}`, { favorite: true });
    const explore = (await as(alice).get('/v1/search/explore')).body as ExploreResponse;
    expect(explore.people.map((person) => [person.name, person.count])).toEqual([
      ['Rahul', 5],
      ['Anita Das', 6],
    ]);
    expect(explore.people[0]!.cover?.src).toContain('/thumbs/');
    expect(((await as(bob).get('/v1/search/explore')).body as ExploreResponse).people).toEqual([]);
    await as(alice).patch(`/v1/people/${rahul.id}`, { favorite: false });
  });

  it('keeps text read in a photo with it, and finds the photo by that text', async () => {
    const detail = (await as(alice).get(`/v1/assets/${ids.receipt}`)).body as AssetDetail;
    expect(detail.text).toBe('GST INVOICE\nTotal 1250');
    expect(detail.faces).toEqual([]);
    for (const q of ['invoice', 'INVO', '1250', 'gst total']) {
      const found = (await as(alice).get(`/v1/assets?q=${encodeURIComponent(q)}`)).body as AssetPage;
      expect(assetIdsOf(found), q).toEqual([ids.receipt]);
    }
    // Bob's search never reaches Alice's receipt.
    expect(((await as(bob).get('/v1/assets?q=invoice')).body as AssetPage).items).toEqual([]);
  });

  it('"Not this person" sticks, even after regrouping', async () => {
    const removed = await as(alice).post(`/v1/people/${anita.id}/remove`, { assetIds: [ids.anita0] });
    expect(removed.body).toEqual({ removed: 1 });
    await clusterPeople(harness.ctx, alice.userId);
    const page = (await as(alice).get(`/v1/assets?person=${anita.id}`)).body as AssetPage;
    expect(page.items.map((item) => item.id)).not.toContain(ids.anita0);
    expect(page.items).toHaveLength(5);
  });

  it('merges two people into one, and keeps another user out', async () => {
    expect((await as(bob).get(`/v1/people/${anita.id}`)).status).toBe(404);
    expect((await as(bob).patch(`/v1/people/${anita.id}`, { name: 'mine' })).status).toBe(404);
    expect((await as(bob).post(`/v1/people/${rahul.id}/merge`, { into: anita.id })).status).toBe(404);
    expect(((await as(bob).get(`/v1/assets?person=${anita.id}`)).body as AssetPage).items).toEqual([]);

    const merged = (await as(alice).post(`/v1/people/${rahul.id}/merge`, { into: anita.id }))
      .body as PersonSummary;
    // 5 of Anita's + 5 of Rahul's, 2 of them shared.
    expect(merged).toMatchObject({ id: anita.id, name: 'Anita Das', count: 8 });
    expect((await as(alice).get(`/v1/people/${rahul.id}`)).status).toBe(404);
  });

  it('hides someone, and row-level security keeps faces and people private', async () => {
    const hidden = (await as(alice).patch(`/v1/people/${anita.id}`, { hidden: true })).body as PersonSummary;
    expect(hidden.hidden).toBe(true);
    const asBob = await withUser(harness.ctx.db, bob.userId, async (tx) => ({
      faces: await tx.$queryRaw<
        { n: bigint }[]
      >`SELECT count(*) AS n FROM faces WHERE user_id = ${alice.userId}::uuid`,
      people: await tx.$queryRaw<
        { n: bigint }[]
      >`SELECT count(*) AS n FROM people WHERE user_id = ${alice.userId}::uuid`,
    }));
    expect([asBob.faces[0]!.n, asBob.people[0]!.n]).toEqual([0n, 0n]);
    await expect(
      withUser(harness.ctx.db, bob.userId, (tx) =>
        tx.person.create({ data: { id: randomUUID(), userId: alice.userId, name: 'planted' } }),
      ),
    ).rejects.toThrow();
  });
});
