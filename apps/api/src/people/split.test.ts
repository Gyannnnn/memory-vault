import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHarness, signUp, type Harness, type SignedInUser } from '../../test/helpers';
import { newId, withUser } from '../db';
import { originalKey } from '../storage/keys';
import { clusterPeople, NEIGHBOURS } from './cluster';
import { vectorLiteral } from './faces';

let harness: Harness;
let carol: SignedInUser;
let state = 11;
const random = () => (state = (Math.imul(state, 1103515245) + 12345) >>> 0) / 2 ** 32 - 0.5;
const unit = (values: number[]) => {
  const length = Math.hypot(...values);
  return values.map((value) => value / length);
};
const noisy = (base: number[], amount: number) => unit(base.map((value) => value + random() * amount));

/** A photo with one face. */
async function photoWithFace(user: SignedInUser, embedding: number[]): Promise<string> {
  const id = newId();
  const sha256 = createHash('sha256').update(id).digest('hex');
  await withUser(harness.ctx.db, user.userId, async (tx) => {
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
        processedAt: new Date(),
      },
    });
    await tx.$executeRaw`
      INSERT INTO faces (id, user_id, asset_id, x, y, w, h, score, quality, embedding)
      VALUES (${newId()}::uuid, ${user.userId}::uuid, ${id}::uuid, 0.3, 0.3, 0.2, 0.2, 0.9, 0.8,
              ${vectorLiteral(embedding)}::vector)`;
  });
  return id;
}

beforeAll(async () => {
  harness = await createHarness();
  await harness.reset();
  carol = await signUp(harness, 'carol@example.com');
});

afterAll(() => harness.close());

describe('people split apart by bursts of near-identical photos', () => {
  it('are put back together as one person', async () => {
    // Two bursts of the same person, each larger than the neighbour graph's reach, so every
    // face's nearest neighbours are copies from its own burst: the graph alone makes two groups.
    const person = unit(Array.from({ length: 512 }, random));
    const angleA = noisy(person, 0.06);
    const angleB = noisy(person, 0.06);
    for (const angle of [angleA, angleB])
      for (let copy = 0; copy < NEIGHBOURS + 5; copy += 1) await photoWithFace(carol, noisy(angle, 0.002));
    // Someone else, also in a burst.
    const other = unit(Array.from({ length: 512 }, random));
    for (let copy = 0; copy < 6; copy += 1) await photoWithFace(carol, noisy(other, 0.002));

    const summary = await clusterPeople(harness.ctx, carol.userId);
    expect(summary.combined).toBe(1);
    const sizes = await withUser(
      harness.ctx.db,
      carol.userId,
      (tx) =>
        tx.$queryRaw<{ n: number }[]>`
        SELECT count(*)::int AS n FROM faces WHERE person_id IS NOT NULL GROUP BY person_id ORDER BY 1 DESC`,
    );
    expect(sizes.map((row) => row.n)).toEqual([2 * (NEIGHBOURS + 5), 6]);
  });
});
