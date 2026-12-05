import type { AppContext } from '../context';
import { newId, withUser } from '../db';
import { GOOD_FACE, refreshCovers, searchSettings, SETTLED } from './faces';

/** Two faces are linked when at least this similar (cosine, ArcFace)… */
export const EDGE_SIMILARITY = 0.5;
/** …among each face's nearest this many. */
export const NEIGHBOURS = 20;
/** A group needs this many faces to become a person. */
export const MIN_GROUP = 3;
/** A new group whose average face is this close to a kept person's joins them. */
export const MERGE_SIMILARITY = 0.6;
/** Groups whose average faces are this alike are one person split apart (see combineLookalikes). */
export const COMBINE_SIMILARITY = 0.7;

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

export interface GroupCentre {
  id: string;
  /** Faces in the group. */
  faces: number;
  /** Their mean embedding. */
  centre: number[];
}

const dot = (a: Float64Array, b: Float64Array) => {
  let sum = 0;
  for (let index = 0; index < a.length; index += 1) sum += a[index]! * b[index]!;
  return sum;
};
const unit = (vector: Float64Array) => {
  const length = Math.sqrt(dot(vector, vector)) || 1;
  return vector.map((value) => value / length);
};

/**
 * Puts back together a person the graph split apart. Over a nearest-neighbour graph, someone
 * with many near-identical photos (bursts, forwarded copies) falls apart: each copy's nearest
 * neighbours are all copies of itself, so each burst becomes its own group. In the owner's
 * library 464 of 1,214 groups had another group 0.8–0.98 alike, while different people were
 * 0.3–0.5 apart. Centroid linkage: the most alike pair of groups is merged while their mean
 * faces are at least `threshold` alike, the merged mean being that of all its faces, so a
 * chain of look-alikes can't pull in someone else. Returns group id → the id it joins (the
 * larger group's).
 */
export function combineLookalikes(
  groups: GroupCentre[],
  threshold = COMBINE_SIMILARITY,
): Map<string, string> {
  const count = groups.length;
  const sums = groups.map((group) => Float64Array.from(group.centre, (value) => value * group.faces));
  const units = sums.map(unit);
  const faces = groups.map((group) => group.faces);
  const alive = groups.map(() => true);
  // Each group's most alike other group, so a merge only recomputes the rows it affects.
  const best = new Int32Array(count).fill(-1);
  const bestSimilarity = new Float64Array(count).fill(-Infinity);
  const refresh = (row: number) => {
    best[row] = -1;
    bestSimilarity[row] = -Infinity;
    for (let other = 0; other < count; other += 1) {
      if (other === row || !alive[other]) continue;
      const similarity = dot(units[row]!, units[other]!);
      if (similarity > bestSimilarity[row]) {
        best[row] = other;
        bestSimilarity[row] = similarity;
      }
    }
  };
  for (let row = 0; row < count; row += 1) refresh(row);

  const joined = new Map<number, number>();
  for (;;) {
    let row = -1;
    for (let index = 0; index < count; index += 1)
      if (alive[index] && (row < 0 || bestSimilarity[index]! > bestSimilarity[row]!)) row = index;
    if (row < 0 || best[row]! < 0 || bestSimilarity[row]! < threshold) break;
    let keep = row;
    let gone = best[row]!;
    if (faces[gone]! > faces[keep]! || (faces[gone] === faces[keep] && groups[gone]!.id < groups[keep]!.id))
      [keep, gone] = [gone, keep];
    sums[keep] = sums[keep]!.map((value, index) => value + sums[gone]![index]!);
    units[keep] = unit(sums[keep]!);
    faces[keep] = faces[keep]! + faces[gone]!;
    alive[gone] = false;
    joined.set(gone, keep);
    refresh(keep);
    for (let other = 0; other < count; other += 1) {
      if (!alive[other] || other === keep) continue;
      if (best[other] === keep || best[other] === gone) refresh(other);
      else {
        const similarity = dot(units[other]!, units[keep]!);
        if (similarity > bestSimilarity[other]!) {
          best[other] = keep;
          bestSimilarity[other] = similarity;
        }
      }
    }
  }
  const result = new Map<string, string>();
  for (const from of joined.keys()) {
    let to = joined.get(from)!;
    while (joined.has(to)) to = joined.get(to)!;
    result.set(groups[from]!.id, groups[to]!.id);
  }
  return result;
}

export interface ClusterSummary {
  /** Faces regrouped (those not with a settled person, nor placed by hand). */
  faces: number;
  /** People made or kept from this run's groups. */
  people: number;
  created: number;
  removed: number;
  /** Groups that joined a settled person. */
  merged: number;
  /** Groups put back together because they were one person split apart. */
  combined: number;
}

/**
 * Regroups every face that isn't settled. Settled: faces with a person the owner made their
 * own (named, hid, made a favourite, gave a relationship or a cover; see SETTLED) or placed
 * a face with, and faces the owner placed. Unsettled faces are grouped afresh; groups keep the id of the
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
        WHERE p.user_id = ${userId}::uuid AND (${SETTLED}
          OR EXISTS (SELECT 1 FROM faces f WHERE f.person_id = p.id AND f.assigned = 'user'))`
    ).map((row) => row.id),
    free: await tx.$queryRaw<{ id: string; person_id: string | null }[]>`
      SELECT f.id, f.person_id FROM faces f
      WHERE f.user_id = ${userId}::uuid AND f.quality >= ${GOOD_FACE} AND f.assigned = 'auto'
        AND (f.person_id IS NULL OR f.person_id NOT IN (
          SELECT p.id FROM people p WHERE p.user_id = ${userId}::uuid AND (${SETTLED}
            OR EXISTS (SELECT 1 FROM faces u WHERE u.person_id = p.id AND u.assigned = 'user'))))`,
  }));
  const summary: ClusterSummary = {
    faces: free.length,
    people: 0,
    created: 0,
    removed: 0,
    merged: 0,
    combined: 0,
  };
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

  // A person split apart is put back together (pairs too, which may then reach MIN_GROUP).
  const candidates = [...groups].filter(([, faces]) => faces.length >= 2);
  if (candidates.length > 1) {
    const faceIds = candidates.flatMap(([, faces]) => faces);
    const faceLabels = candidates.flatMap(([label, faces]) => faces.map(() => label));
    const centres = await withUser(
      ctx.db,
      userId,
      (tx) =>
        tx.$queryRaw<{ label: string; faces: number; centre: string }[]>`
        SELECT v.label, count(*)::int AS faces, avg(f.embedding)::text AS centre
        FROM unnest(${faceIds}::uuid[], ${faceLabels}::text[]) AS v(face_id, label)
        JOIN faces f ON f.id = v.face_id
        GROUP BY v.label`,
    );
    const joins = combineLookalikes(
      centres.map((row) => ({ id: row.label, faces: row.faces, centre: JSON.parse(row.centre) as number[] })),
    );
    for (const [from, to] of joins) {
      groups.set(to, [...groups.get(to)!, ...groups.get(from)!]);
      groups.delete(from);
    }
    summary.combined = joins.size;
  }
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

    // A group that looks like someone settled joins them.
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
      WHERE p.user_id = ${userId}::uuid AND NOT ${SETTLED}
        AND NOT EXISTS (SELECT 1 FROM faces f WHERE f.person_id = p.id)`;
    summary.removed = removed;
    await refreshCovers(tx, userId);
    const [count] = await tx.$queryRaw<{ n: number }[]>`
      SELECT count(*)::int AS n FROM people p WHERE p.user_id = ${userId}::uuid AND NOT ${SETTLED}`;
    summary.people = count?.n ?? 0;
  });
  ctx.logger.info({ userId, ...summary }, 'people grouped');
  return summary;
}
