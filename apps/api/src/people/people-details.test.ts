import { createHash } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PersonFacesPage, PersonSummary, SimilarPeople } from '@memory-vault/shared';
import { bearer, createHarness, signUp, type Harness, type SignedInUser } from '../../test/helpers';
import { newId, withUser } from '../db';
import { originalKey, thumbKey } from '../storage/keys';
import { clusterPeople } from './cluster';
import { refreshCovers, vectorLiteral } from './faces';

let harness: Harness;
let dana: SignedInUser;
let eve: SignedInUser;

const as = (user: SignedInUser) => ({
  get: (path: string) => request(harness.app).get(path).set(bearer(user.accessToken)),
  post: (path: string, body: object) =>
    request(harness.app).post(path).set(bearer(user.accessToken)).send(body),
  patch: (path: string, body: object) =>
    request(harness.app).patch(path).set(bearer(user.accessToken)).send(body),
});

let state = 7;
const random = () => (state = (Math.imul(state, 1103515245) + 12345) >>> 0) / 2 ** 32 - 0.5;
const unit = (values: number[]) => {
  const length = Math.hypot(...values);
  return values.map((value) => value / length);
};
const randomFace = () => unit(Array.from({ length: 512 }, random));
const near = (base: number[]) => unit(base.map((value) => value + random() * 0.03));
/** A fingerprint `similarity` alike to `base` (a random direction is nearly unrelated in 512-d). */
const alike = (base: number[], similarity: number) => {
  const other = randomFace();
  const rest = Math.sqrt(1 - similarity ** 2);
  return unit(base.map((value, index) => similarity * value + rest * other[index]!));
};

type Box = [number, number, number, number];
interface PlannedFace {
  embedding: number[];
  box?: Box;
  quality?: number;
  personId?: string | null;
}

/** A photo (with its 1080 × 810 preview) holding these faces; returns the face ids. */
async function photo(user: SignedInUser, day: string, faces: PlannedFace[]): Promise<string[]> {
  const id = newId();
  const sha256 = createHash('sha256').update(id).digest('hex');
  return withUser(harness.ctx.db, user.userId, async (tx) => {
    await tx.asset.create({
      data: {
        id,
        userId: user.userId,
        sha256,
        sizeBytes: 1000n,
        mimeType: 'image/jpeg',
        kind: 'photo',
        extension: 'jpg',
        originalName: `${id}.jpg`,
        s3Key: originalKey(user.userId, sha256, 'jpg'),
        status: 'verified',
        verifiedAt: new Date(),
        takenAt: new Date(`${day}T10:00:00Z`),
        takenAtOffsetMinutes: 0,
        processedAt: new Date(),
      },
    });
    await tx.derivative.create({
      data: {
        id: newId(),
        userId: user.userId,
        assetId: id,
        variant: 'md',
        s3Key: thumbKey(user.userId, sha256, 'md'),
        mimeType: 'image/webp',
        width: 1080,
        height: 810,
        sizeBytes: 10,
      },
    });
    const ids: string[] = [];
    for (const face of faces) {
      const faceId = newId();
      const [x, y, w, h] = face.box ?? [0.4, 0.3, 0.1, 0.13];
      await tx.$executeRaw`
        INSERT INTO faces (id, user_id, asset_id, person_id, x, y, w, h, score, quality, embedding)
        VALUES (${faceId}::uuid, ${user.userId}::uuid, ${id}::uuid, ${face.personId ?? null}::uuid,
                ${x}, ${y}, ${w}, ${h}, 0.9, ${face.quality ?? 0.8}, ${vectorLiteral(face.embedding)}::vector)`;
      ids.push(faceId);
    }
    return ids;
  });
}

async function person(user: SignedInUser, name: string | null = null): Promise<string> {
  const id = newId();
  await withUser(harness.ctx.db, user.userId, (tx) =>
    tx.person.create({ data: { id, userId: user.userId, name } }),
  );
  return id;
}

const SRINI = randomFace();
const RAHUL = randomFace();
/** Srinibas from the side: alike enough to suggest (0.5), not to join on its own (0.6). */
const SIDE = alike(SRINI, 0.56);

const ids = {} as {
  srini: string;
  side: string;
  rahul: string;
  portrait: string;
  group: string;
  plain: string[];
  rahulFace: string;
  eveFace: string;
  evePerson: string;
};

beforeAll(async () => {
  harness = await createHarness();
  await harness.reset();
  dana = await signUp(harness, 'dana@example.com');
  eve = await signUp(harness, 'eve@example.com');

  ids.srini = await person(dana, 'Srinibas Das');
  ids.side = await person(dana);
  ids.rahul = await person(dana, 'Rahul');
  // A group photo: Srinibas small among three others, with the highest quality of his faces…
  [ids.group] = (await photo(dana, '2019-03-02', [
    { embedding: near(SRINI), personId: ids.srini, quality: 0.85, box: [0.1, 0.4, 0.05, 0.07] },
    { embedding: randomFace(), box: [0.3, 0.4, 0.05, 0.07] },
    { embedding: randomFace(), box: [0.5, 0.4, 0.05, 0.07] },
    { embedding: randomFace(), box: [0.7, 0.4, 0.05, 0.07] },
  ])) as [string];
  // …a close-up of him alone, slightly lower quality…
  [ids.portrait] = (await photo(dana, '2021-06-10', [
    { embedding: near(SRINI), personId: ids.srini, quality: 0.8, box: [0.35, 0.25, 0.3, 0.4] },
  ])) as [string];
  // …and three ordinary photos of him.
  ids.plain = [];
  for (const day of ['2022-01-05', '2023-04-01', '2026-02-11'])
    ids.plain.push(
      ...(await photo(dana, day, [{ embedding: near(SRINI), personId: ids.srini, quality: 0.82 }])),
    );
  for (const day of ['2024-05-01', '2024-05-02', '2024-05-03'])
    await photo(dana, day, [{ embedding: near(SIDE), personId: ids.side }]);
  [ids.rahulFace] = (await photo(dana, '2025-01-01', [{ embedding: near(RAHUL), personId: ids.rahul }])) as [
    string,
  ];
  for (const day of ['2025-01-02', '2025-01-03'])
    await photo(dana, day, [{ embedding: near(RAHUL), personId: ids.rahul }]);

  ids.evePerson = await person(eve, 'Eve’s friend');
  [ids.eveFace] = (await photo(eve, '2025-01-01', [{ embedding: near(SRINI), personId: ids.evePerson }])) as [
    string,
  ];

  await withUser(harness.ctx.db, dana.userId, (tx) => refreshCovers(tx, dana.userId));
  await withUser(harness.ctx.db, eve.userId, (tx) => refreshCovers(tx, eve.userId));
});

afterAll(() => harness.close());

const get = async (id: string) => (await as(dana).get(`/v1/people/${id}`)).body as PersonSummary;
const coverFace = (id: string) =>
  withUser(
    harness.ctx.db,
    dana.userId,
    async (tx) => (await tx.person.findUnique({ where: { id } }))?.coverFaceId,
  );

describe('covers', () => {
  it('picks a big face alone in a photo, not a slightly better small one in a group photo', async () => {
    expect(await coverFace(ids.srini)).toBe(ids.portrait);
    const srini = await get(ids.srini);
    expect(srini.cover?.box).toEqual([0.35, 0.25, 0.3, 0.4]);
    expect(srini.coverChosen).toBe(false);
    expect(srini.span).toEqual({ from: '2019-03-02T10:00:00.000', to: '2026-02-11T10:00:00.000' });
  });

  it('lists their faces best cover first, a page at a time', async () => {
    const first = (await as(dana).get(`/v1/people/${ids.srini}/faces?limit=2`)).body as PersonFacesPage;
    expect(first.total).toBe(5);
    expect(first.faces.map((face) => face.faceId)[0]).toBe(ids.portrait);
    expect(first.faces[0]!.crop).toMatchObject({ width: 1080, height: 810, box: [0.35, 0.25, 0.3, 0.4] });
    const last = (await as(dana).get(`/v1/people/${ids.srini}/faces?offset=4&limit=2`))
      .body as PersonFacesPage;
    expect(last.faces.map((face) => face.faceId)).toEqual([ids.group]);
  });

  it('keeps the cover you chose through regrouping, until you go back to automatic', async () => {
    const chosen = (await as(dana).patch(`/v1/people/${ids.srini}`, { coverFaceId: ids.plain[1] }))
      .body as PersonSummary;
    expect(chosen.coverChosen).toBe(true);
    await clusterPeople(harness.ctx, dana.userId);
    await withUser(harness.ctx.db, dana.userId, (tx) => refreshCovers(tx, dana.userId));
    expect(await coverFace(ids.srini)).toBe(ids.plain[1]);

    const automatic = (await as(dana).patch(`/v1/people/${ids.srini}`, { coverFaceId: null }))
      .body as PersonSummary;
    expect(automatic.coverChosen).toBe(false);
    expect(await coverFace(ids.srini)).toBe(ids.portrait);
  });

  it('takes a cover only from their own faces', async () => {
    for (const faceId of [ids.rahulFace, ids.eveFace])
      expect((await as(dana).patch(`/v1/people/${ids.srini}`, { coverFaceId: faceId })).status).toBe(400);
  });
});

describe('favourites and relationships', () => {
  it('saves them, each label once, within limits', async () => {
    const saved = (
      await as(dana).patch(`/v1/people/${ids.srini}`, {
        favorite: true,
        relationships: [' Friend ', 'friend', 'Classmate'],
      })
    ).body as PersonSummary;
    expect(saved).toMatchObject({ favorite: true, relationships: ['Friend', 'Classmate'] });
    const tooMany = Array.from({ length: 9 }, (_, index) => `Label ${index}`);
    expect((await as(dana).patch(`/v1/people/${ids.srini}`, { relationships: tooMany })).status).toBe(400);
    expect(
      (await as(dana).patch(`/v1/people/${ids.srini}`, { relationships: ['x'.repeat(31)] })).status,
    ).toBe(400);
    expect((await as(dana).patch(`/v1/people/${ids.srini}`, { relationships: [' '] })).status).toBe(400);
    expect((await get(ids.srini)).relationships).toEqual(['Friend', 'Classmate']);
  });

  it('changes several people at once', async () => {
    const both = [ids.srini, ids.rahul];
    expect((await as(dana).patch('/v1/people', { ids: both, favorite: true })).body).toEqual({ updated: 2 });
    expect((await get(ids.rahul)).favorite).toBe(true);
    await as(dana).patch('/v1/people', { ids: [ids.rahul], favorite: false, hidden: true });
    expect(await get(ids.rahul)).toMatchObject({ favorite: false, hidden: true });
    await as(dana).patch('/v1/people', { ids: [ids.rahul], hidden: false });
    expect((await as(dana).patch('/v1/people', { ids: both })).status).toBe(400);
  });

  it('keeps an unnamed favourite, even too small to be a group on its own', async () => {
    const tiny = await person(dana);
    const lone = randomFace();
    for (const day of ['2020-01-01', '2020-01-02'])
      await photo(dana, day, [{ embedding: near(lone), personId: tiny }]);
    await as(dana).patch(`/v1/people/${tiny}`, { favorite: true });
    await clusterPeople(harness.ctx, dana.userId);
    expect(await get(tiny)).toMatchObject({ favorite: true, count: 2 });
  });
});

describe('the same person, or not', () => {
  it('suggests a look-alike group, until told they are different', async () => {
    const similar = (await as(dana).get(`/v1/people/${ids.srini}/similar`)).body as SimilarPeople;
    expect(similar.people.map((item) => item.person.id)).toEqual([ids.side]);
    expect(similar.people[0]!.similarity).toBeGreaterThan(0.5);
    expect((await as(dana).post(`/v1/people/${ids.side}/not-same`, { other: ids.srini })).body).toEqual({
      ok: true,
    });
    expect(((await as(dana).get(`/v1/people/${ids.srini}/similar`)).body as SimilarPeople).people).toEqual(
      [],
    );
    expect(((await as(dana).get(`/v1/people/${ids.side}/similar`)).body as SimilarPeople).people).toEqual([]);
  });

  it('merges several people into one, keeping the name and gaining their labels', async () => {
    const extra = await person(dana);
    await photo(dana, '2018-08-08', [{ embedding: near(SIDE), personId: extra }]);
    await as(dana).patch(`/v1/people/${ids.side}`, { relationships: ['Cousin', 'friend'] });
    expect(
      (await as(dana).post('/v1/people/merge', { from: [ids.side, ids.srini], into: ids.srini })).status,
    ).toBe(400);
    const merged = (await as(dana).post('/v1/people/merge', { from: [ids.side, extra], into: ids.srini }))
      .body as PersonSummary;
    expect(merged).toMatchObject({
      id: ids.srini,
      name: 'Srinibas Das',
      favorite: true,
      relationships: ['Friend', 'Classmate', 'Cousin'],
      count: 9,
    });
    expect(merged.cover).not.toBeNull();
    expect((await as(dana).get(`/v1/people/${ids.side}`)).status).toBe(404);
    expect((await as(dana).get(`/v1/people/${extra}`)).status).toBe(404);
  });
});

describe('privacy', () => {
  it('keeps every new route away from another user’s people', async () => {
    expect((await as(eve).get(`/v1/people/${ids.srini}/faces`)).status).toBe(404);
    expect((await as(eve).get(`/v1/people/${ids.srini}/similar`)).status).toBe(404);
    expect((await as(eve).post(`/v1/people/${ids.evePerson}/not-same`, { other: ids.rahul })).status).toBe(
      404,
    );
    expect((await as(eve).patch('/v1/people', { ids: [ids.rahul], favorite: true })).status).toBe(404);
    expect((await as(eve).post('/v1/people/merge', { from: [ids.rahul], into: ids.evePerson })).status).toBe(
      404,
    );
    expect((await as(eve).patch(`/v1/people/${ids.evePerson}`, { coverFaceId: ids.portrait })).status).toBe(
      400,
    );
    expect((await get(ids.rahul)).favorite).toBe(false);
  });

  it('row-level security keeps "not the same" pairs private', async () => {
    await as(dana).post(`/v1/people/${ids.rahul}/not-same`, { other: ids.srini });
    const seen = await withUser(
      harness.ctx.db,
      eve.userId,
      (tx) => tx.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM person_not_same`,
    );
    expect(seen[0]!.n).toBe(0n);
    await expect(
      withUser(
        harness.ctx.db,
        eve.userId,
        (tx) =>
          tx.$executeRaw`
          INSERT INTO person_not_same (user_id, person_id, other_id)
          VALUES (${dana.userId}::uuid, least(${ids.rahul}::uuid, ${ids.srini}::uuid),
                  greatest(${ids.rahul}::uuid, ${ids.srini}::uuid))`,
      ),
    ).rejects.toThrow();
  });
});
