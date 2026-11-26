import type { AppContext } from '../context';
import { newId, withUser } from '../db';
import { GOOD_FACE, refreshCovers, searchSettings } from './faces';

/** Two faces are linked when at least this similar (cosine, ArcFace)… */
export const EDGE_SIMILARITY = 0.5;
/** …among each face's nearest this many. */
export const NEIGHBOURS = 20;
/** A group needs this many faces to become a person. */
export const MIN_GROUP = 3;
/** A new group whose average face is this close to a kept person's joins them. */
export const MERGE_SIMILARITY = 0.6;

/**
 * Chinese Whispers (Biemann 2006, used by dlib for faces): every node repeatedly takes the
 * label its neighbours hold most strongly, until nothing changes. Linear in the edges, no
 * number of groups to guess. Seeded, so the same input gives the same groups.
 */
export function chineseWhispers(
  nodes: string[],
  edges: [string, string, number][],
  rounds = 25,
  seed = 1,
): Map<string, string> {
  const index = new Map(nodes.map((node, position) => [node, position]));
  const neighbours: [number, number][][] = nodes.map(() => []);
  for (const [a, b, weight] of edges) {
    const i = index.get(a);
    const j = index.get(b);
    if (i === undefined || j === undefined || i === j) continue;
    neighbours[i]!.push([j, weight]);
    neighbours[j]!.push([i, weight]);
  }
  const labels = nodes.map((_, position) => position);
  const order = nodes.map((_, position) => position);
  let state = seed >>> 0;
  const random = () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
  for (let round = 0; round < rounds; round += 1) {
    for (let i = order.length - 1; i > 0; i -= 1) {
      const j = Math.floor(random() * (i + 1));
      [order[i], order[j]] = [order[j]!, order[i]!];
    }
    let changed = 0;
    for (const node of order) {
      if (neighbours[node]!.length === 0) continue;
      const strength = new Map<number, number>();
      for (const [other, weight] of neighbours[node]!)
        strength.set(labels[other]!, (strength.get(labels[other]!) ?? 0) + weight);
      let best = labels[node]!;
      let bestStrength = -1;
      for (const [label, weight] of strength) {
        if (weight > bestStrength || (weight === bestStrength && label < best)) {
          best = label;
          bestStrength = weight;
        }
      }
      if (best !== labels[node]) {
        labels[node] = best;
        changed += 1;
      }
    }
    if (changed === 0) break;
  }
  return new Map(nodes.map((node, position) => [node, nodes[labels[position]!]!]));
}

export interface ClusterSummary {
  /** Faces regrouped (those not with a named, hidden or hand-placed person). */
  faces: number;
  /** People made or kept from this run's groups. */
  people: number;
  created: number;
  removed: number;
  /** Groups that joined a person you named or hid. */
  merged: number;
}

/**
 * Regroups every face that isn't settled. Settled: faces with a person the owner named or hid,
 * and faces the owner placed. Unsettled faces are grouped afresh; groups keep the id of the
 * unnamed person most of them had before (so links to them hold), groups too small are left
 * ungrouped, a group that looks like a settled person joins them, and "Not this person" is
 * always respected.
 */
export async function clusterPeople(
  ctx: Pick<AppContext, 'db' | 'logger'>,
  userId: string,
): Promise<ClusterSummary> {
  const { free, settled } = await withUser(ctx.db, userId, async (tx) => ({
    settled: (
      await tx.$queryRaw<{ id: string }[]>`
        SELECT p.id FROM people p
        WHERE p.user_id = ${userId}::uuid AND (p.name IS NOT NULL OR p.hidden
          OR EXISTS (SELECT 1 FROM faces f WHERE f.person_id = p.id AND f.assigned = 'user'))`
    ).map((row) => row.id),
    free: await tx.$queryRaw<{ id: string; person_id: string | null }[]>`
      SELECT f.id, f.person_id FROM faces f
      WHERE f.user_id = ${userId}::uuid AND f.quality >= ${GOOD_FACE} AND f.assigned = 'auto'
        AND (f.person_id IS NULL OR f.person_id NOT IN (
          SELECT p.id FROM people p WHERE p.user_id = ${userId}::uuid AND (p.name IS NOT NULL OR p.hidden
            OR EXISTS (SELECT 1 FROM faces u WHERE u.person_id = p.id AND u.assigned = 'user'))))`,
  }));
  const summary: ClusterSummary = { faces: free.length, people: 0, created: 0, removed: 0, merged: 0 };
  const freeIds = free.map((face) => face.id);

  // Links between unsettled faces, a batch at a time (each its own short transaction).
  const edges: [string, string, number][] = [];
  for (let start = 0; start < freeIds.length; start += 200) {
    const batch = freeIds.slice(start, start + 200);
    const rows = await withUser(ctx.db, userId, async (tx) => {
      await searchSettings(tx, NEIGHBOURS * 5);
      return tx.$queryRaw<{ a: string; b: string; similarity: number }[]>`
        SELECT f.id AS a, near.id AS b, near.similarity
        FROM faces f
        CROSS JOIN LATERAL (
          SELECT n.id, 1 - (n.embedding <=> f.embedding) AS similarity
          FROM faces n
          WHERE n.user_id = ${userId}::uuid AND n.id <> f.id AND n.quality >= ${GOOD_FACE}
            AND n.assigned = 'auto' AND (n.person_id IS NULL OR n.person_id <> ALL(${settled}::uuid[]))
          ORDER BY n.embedding <=> f.embedding
          LIMIT ${NEIGHBOURS}
        ) near
        WHERE f.id = ANY(${batch}::uuid[]) AND near.similarity >= ${EDGE_SIMILARITY}`;
    });
    for (const row of rows) edges.push([row.a, row.b, row.similarity]);
  }

  const labels = chineseWhispers(freeIds, edges);
  const groups = new Map<string, string[]>();
  for (const [face, label] of labels) groups.set(label, [...(groups.get(label) ?? []), face]);
  const kept = [...groups.values()]
    .filter((group) => group.length >= MIN_GROUP)
    .sort((a, b) => b.length - a.length);

  // Each group keeps the unnamed person most of its faces had, if that person isn't taken yet.
  const before = new Map(free.map((face) => [face.id, face.person_id]));
  const taken = new Set<string>();
  const assignments: { faces: string[]; personId: string; isNew: boolean }[] = [];
  for (const group of kept) {
    const counts = new Map<string, number>();
    for (const face of group) {
      const person = before.get(face);
      if (person && !taken.has(person)) counts.set(person, (counts.get(person) ?? 0) + 1);
    }
    const previous = [...counts].sort((a, b) => b[1] - a[1])[0]?.[0];
    const personId = previous ?? newId();
    taken.add(personId);
    assignments.push({ faces: group, personId, isNew: !previous });
  }

  await withUser(ctx.db, userId, async (tx) => {
    const faceIds = assignments.flatMap((assignment) => assignment.faces);
    const personIds = assignments.flatMap((assignment) => assignment.faces.map(() => assignment.personId));
    for (const assignment of assignments.filter((item) => item.isNew))
      await tx.person.create({ data: { id: assignment.personId, userId } });
    summary.created = assignments.filter((item) => item.isNew).length;
    await tx.$executeRaw`UPDATE faces SET person_id = NULL WHERE id = ANY(${freeIds}::uuid[])`;
    await tx.$executeRaw`
      UPDATE faces f SET person_id = v.person_id
      FROM unnest(${faceIds}::uuid[], ${personIds}::uuid[]) AS v(face_id, person_id)
      WHERE f.id = v.face_id
        AND NOT EXISTS (SELECT 1 FROM face_rejections r WHERE r.face_id = f.id AND r.person_id = v.person_id)`;

    // A group that looks like someone settled (named or hidden) joins them.
    if (settled.length && assignments.length) {
      const pairs = await tx.$queryRaw<{ group_id: string; person_id: string; similarity: number }[]>`
        WITH groups AS (
          SELECT person_id, avg(embedding) AS centre FROM faces
          WHERE person_id = ANY(${assignments.map((item) => item.personId)}::uuid[]) GROUP BY person_id),
        settled AS (
          SELECT person_id, avg(embedding) AS centre FROM faces
          WHERE person_id = ANY(${settled}::uuid[]) GROUP BY person_id)
        SELECT DISTINCT ON (g.person_id) g.person_id AS group_id, s.person_id,
               1 - (g.centre <=> s.centre) AS similarity
        FROM groups g CROSS JOIN settled s
        ORDER BY g.person_id, g.centre <=> s.centre`;
      for (const pair of pairs.filter((item) => item.similarity >= MERGE_SIMILARITY)) {
        await tx.$executeRaw`
          UPDATE faces f SET person_id = ${pair.person_id}::uuid
          WHERE f.person_id = ${pair.group_id}::uuid
            AND NOT EXISTS (SELECT 1 FROM face_rejections r WHERE r.face_id = f.id AND r.person_id = ${pair.person_id}::uuid)`;
        summary.merged += 1;
      }
    }

    // Unsettled people left with no faces go; everyone gets a cover that is theirs.
    const removed = await tx.$executeRaw`
      DELETE FROM people p
      WHERE p.user_id = ${userId}::uuid AND p.name IS NULL AND NOT p.hidden
        AND NOT EXISTS (SELECT 1 FROM faces f WHERE f.person_id = p.id)`;
    summary.removed = removed;
    await refreshCovers(tx, userId);
    const [count] = await tx.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM people WHERE user_id = ${userId}::uuid AND name IS NULL AND NOT hidden`;
    summary.people = count?.n ?? 0;
  });
  ctx.logger.info({ userId, ...summary }, 'people grouped');
  return summary;
}
