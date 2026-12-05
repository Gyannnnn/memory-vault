import { Prisma, type Tx } from '../db';

/** Faces at least this good (sharp, big, confidently detected) are used to form groups. */
export const GOOD_FACE = 0.25;
/** A new face joins a person when this many of its nearest placed faces are theirs… */
export const JOIN_VOTES = 3;
/** …out of this many nearest… */
export const JOIN_NEIGHBOURS = 10;
/** …each at least this similar (cosine, ArcFace). */
export const JOIN_SIMILARITY = 0.55;

/**
 * People the owner has made their own (named, hidden, a favourite, given a relationship or a
 * cover): their faces are never regrouped and they are never removed. Needs `people p`.
 */
export const SETTLED = Prisma.sql`(p.name IS NOT NULL OR p.hidden OR p.favorite_at IS NOT NULL
  OR cardinality(p.relationships) > 0 OR p.cover_chosen)`;

/** A face this many pixels across on the 1,080 px preview fills a face circle sharply. */
export const COVER_FACE_PX = 160;

/**
 * Every visible face of these people (all of the owner's when null) with how good a cover
 * it makes, best first per person: `id, person_id, asset_id, score`. Quality alone stops
 * growing at 100 px, so a small face in a group photo used to tie with a close-up; this
 * also wants the face big on the preview the crop is cut from, alone or nearly so in the
 * photo, not cut off at an edge, and typical of the person.
 */
export function coverCandidates(userId: string, personIds: string[] | null): Prisma.Sql {
  const only = personIds ? Prisma.sql`AND f.person_id = ANY(${personIds}::uuid[])` : Prisma.empty;
  return Prisma.sql`
    WITH mine AS (
      SELECT f.id, f.person_id, f.asset_id, f.quality, f.x, f.y, f.w, f.h, f.embedding
      FROM faces f JOIN assets a ON a.id = f.asset_id AND a.deleted_at IS NULL
      WHERE f.user_id = ${userId}::uuid AND f.person_id IS NOT NULL ${only}),
    centres AS (SELECT person_id, avg(embedding) AS centre FROM mine GROUP BY person_id),
    crowds AS (
      SELECT asset_id, count(*)::int AS faces FROM faces
      WHERE asset_id IN (SELECT asset_id FROM mine) GROUP BY asset_id)
    SELECT m.id, m.person_id, m.asset_id,
      m.quality
      * least(1, least(m.w * d.width, m.h * d.height) / ${COVER_FACE_PX})
      * CASE WHEN c.faces <= 1 THEN 1 WHEN c.faces = 2 THEN 0.85 ELSE 0.6 END
      * CASE WHEN m.x > 0.01 AND m.y > 0.01 AND m.x + m.w < 0.99 AND m.y + m.h < 0.99 THEN 1 ELSE 0.6 END
      * least(1, greatest(0, 1 - (m.embedding <=> ce.centre)) / 0.75) AS score
    FROM mine m
    JOIN derivatives d ON d.asset_id = m.asset_id AND d.variant = 'md'
    JOIN crowds c ON c.asset_id = m.asset_id
    JOIN centres ce ON ce.person_id = m.person_id`;
}

/**
 * Gives these people (everyone when null) the best cover face they have, unless the owner
 * chose one that is still theirs and visible.
 */
export async function refreshCovers(
  tx: Tx,
  userId: string,
  personIds: string[] | null = null,
): Promise<void> {
  const only = personIds ? Prisma.sql`AND p.id = ANY(${personIds}::uuid[])` : Prisma.empty;
  // A chosen cover that left the person (or went to Trash) stops being chosen.
  await tx.$executeRaw`
    UPDATE people p SET cover_chosen = false
    WHERE p.user_id = ${userId}::uuid AND p.cover_chosen ${only} AND NOT EXISTS (
      SELECT 1 FROM faces c JOIN assets ca ON ca.id = c.asset_id AND ca.deleted_at IS NULL
      WHERE c.id = p.cover_face_id AND c.person_id = p.id)`;
  await tx.$executeRaw`
    WITH best AS (
      SELECT DISTINCT ON (person_id) person_id, id
      FROM (${coverCandidates(userId, personIds)}) candidates
      ORDER BY person_id, score DESC, id)
    UPDATE people p SET cover_face_id = best.id, updated_at = now()
    FROM people q LEFT JOIN best ON best.person_id = q.id
    WHERE p.id = q.id AND p.user_id = ${userId}::uuid AND NOT p.cover_chosen ${only}
      AND p.cover_face_id IS DISTINCT FROM best.id`;
}

/** pgvector's text form of a vector. */
export const vectorLiteral = (values: readonly number[]) =>
  `[${values.map((value) => Number(value).toFixed(6)).join(',')}]`;

/** Nearest-neighbour searches that filter rows still return enough of them (pgvector 0.8). */
export async function searchSettings(tx: Tx, efSearch = 100): Promise<void> {
  await tx.$executeRawUnsafe(
    `SET LOCAL hnsw.ef_search = ${Math.max(10, Math.min(1000, Math.round(efSearch)))}`,
  );
  await tx.$executeRawUnsafe(`SET LOCAL hnsw.iterative_scan = relaxed_order`);
}

/**
 * Puts a new face with a person when enough of its nearest placed faces belong to that person
 * and are close enough, unless the owner said it isn't them. Returns the person, or null.
 */
export async function autoJoin(tx: Tx, userId: string, faceId: string): Promise<string | null> {
  const [vote] = await tx.$queryRaw<{ person_id: string; votes: number }[]>`
    SELECT near.person_id, count(*)::int AS votes
    FROM faces f
    CROSS JOIN LATERAL (
      SELECT n.person_id, 1 - (n.embedding <=> f.embedding) AS similarity
      FROM faces n
      WHERE n.user_id = ${userId}::uuid AND n.person_id IS NOT NULL AND n.id <> f.id
      ORDER BY n.embedding <=> f.embedding
      LIMIT ${JOIN_NEIGHBOURS}
    ) near
    WHERE f.id = ${faceId}::uuid AND near.similarity >= ${JOIN_SIMILARITY}
      AND NOT EXISTS (
        SELECT 1 FROM face_rejections r WHERE r.face_id = f.id AND r.person_id = near.person_id)
    GROUP BY near.person_id
    ORDER BY votes DESC
    LIMIT 1`;
  if (!vote || vote.votes < JOIN_VOTES) return null;
  await tx.$executeRaw`UPDATE faces SET person_id = ${vote.person_id}::uuid WHERE id = ${faceId}::uuid`;
  return vote.person_id;
}
