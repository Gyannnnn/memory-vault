import type { Tx } from '../db';

/** Faces at least this good (sharp, big, confidently detected) are used to form groups. */
export const GOOD_FACE = 0.25;
/** A new face joins a person when this many of its nearest placed faces are theirs… */
export const JOIN_VOTES = 3;
/** …out of this many nearest… */
export const JOIN_NEIGHBOURS = 10;
/** …each at least this similar (cosine, ArcFace). */
export const JOIN_SIMILARITY = 0.55;

/** Gives everyone whose cover is missing or no longer theirs their best visible face. */
export async function refreshCovers(tx: Tx, userId: string): Promise<void> {
  await tx.$executeRaw`
    UPDATE people p SET cover_face_id = (
      SELECT f.id FROM faces f
      JOIN assets a ON a.id = f.asset_id AND a.deleted_at IS NULL
      WHERE f.person_id = p.id ORDER BY f.quality DESC, f.id LIMIT 1), updated_at = now()
    WHERE p.user_id = ${userId}::uuid AND (p.cover_face_id IS NULL OR NOT EXISTS (
      SELECT 1 FROM faces c JOIN assets ca ON ca.id = c.asset_id AND ca.deleted_at IS NULL
      WHERE c.id = p.cover_face_id AND c.person_id = p.id))`;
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
