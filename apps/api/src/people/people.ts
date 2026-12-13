import type { PersonFacesPage, PersonSummary, SimilarPeople } from '@memory-vault/shared';
import { MAX_RELATIONSHIPS } from '@memory-vault/shared';
import type { AppContext } from '../context';
import { Prisma, withUser, type Tx } from '../db';
import { badRequest, notFound } from '../http/errors';
import { visible } from '../library/browse';
import { MediaUrlSigner } from '../library/media-urls';
import { coverCandidates, refreshCovers } from './faces';

/** People whose faces are on average at least this alike are suggested as maybe one person. */
export const SUGGEST_SIMILARITY = 0.5;
/** At most this many suggestions per person. */
const SUGGESTIONS = 8;

interface PersonRow {
  id: string;
  name: string | null;
  hidden: boolean;
  favorite: boolean;
  relationships: string[];
  cover_chosen: boolean;
  count: number;
  first: string | null;
  last: string | null;
  x: number | null;
  y: number | null;
  w: number | null;
  h: number | null;
  sha256: string | null;
  md_width: number | null;
  md_height: number | null;
}

interface FaceRow {
  id: string;
  asset_id: string;
  x: number;
  y: number;
  w: number;
  h: number;
  sha256: string;
  md_width: number;
  md_height: number;
}

/**
 * People found in the library: naming, favourites, relationships, covers, hiding, merging,
 * "Not this person" and "Not the same person".
 */
export class PeopleService {
  private readonly urls: MediaUrlSigner;

  constructor(private readonly ctx: Pick<AppContext, 'db' | 's3' | 'env'>) {
    this.urls = new MediaUrlSigner(ctx);
  }

  private async crop(userId: string, row: { sha256: string; md_width: number; md_height: number } & Box) {
    return {
      src: await this.urls.derivative(userId, row.sha256, 'md'),
      width: row.md_width,
      height: row.md_height,
      box: [row.x, row.y, row.w, row.h] as [number, number, number, number],
    };
  }

  private async summaries(tx: Tx, userId: string, where: Prisma.Sql): Promise<PersonSummary[]> {
    const rows = await tx.$queryRaw<PersonRow[]>`
      SELECT p.id, p.name, p.hidden, p.favorite_at IS NOT NULL AS favorite, p.relationships,
        p.cover_chosen, s.count,
        to_char(s.first, 'YYYY-MM-DD"T"HH24:MI:SS.MS') AS first,
        to_char(s.last, 'YYYY-MM-DD"T"HH24:MI:SS.MS') AS last,
        c.x, c.y, c.w, c.h, ca.sha256, d.width AS md_width, d.height AS md_height
      FROM people p
      CROSS JOIN LATERAL (
        SELECT count(DISTINCT f.asset_id)::int AS count, min(a.local_at) AS first, max(a.local_at) AS last
        FROM faces f JOIN assets a ON a.id = f.asset_id
        WHERE f.person_id = p.id AND ${visible(userId)}) s
      LEFT JOIN faces c ON c.id = p.cover_face_id
      LEFT JOIN assets ca ON ca.id = c.asset_id AND ca.deleted_at IS NULL
      LEFT JOIN derivatives d ON d.asset_id = ca.id AND d.variant = 'md'
      WHERE p.user_id = ${userId}::uuid AND s.count > 0 AND ${where}`;
    const people = await Promise.all(
      rows.map(async (row): Promise<PersonSummary> => ({
        id: row.id,
        name: row.name,
        hidden: row.hidden,
        favorite: row.favorite,
        relationships: row.relationships,
        count: row.count,
        cover:
          row.sha256 && row.md_width && row.md_height
            ? await this.crop(userId, {
                sha256: row.sha256,
                md_width: row.md_width,
                md_height: row.md_height,
                x: row.x!,
                y: row.y!,
                w: row.w!,
                h: row.h!,
              })
            : null,
        coverChosen: row.cover_chosen,
        span: row.first && row.last ? { from: row.first, to: row.last } : null,
      })),
    );
    // Named people first, alphabetically; then everyone else, most photos first.
    return people.sort((a, b) =>
      a.name && b.name
        ? a.name.localeCompare(b.name)
        : a.name
          ? -1
          : b.name
            ? 1
            : b.count - a.count || a.id.localeCompare(b.id),
    );
  }

  private async owned(tx: Tx, userId: string, id: string) {
    const person = await tx.person.findFirst({ where: { id, userId } });
    if (!person) throw notFound('Person not found');
    return person;
  }

  list(userId: string): Promise<{ people: PersonSummary[] }> {
    return withUser(this.ctx.db, userId, async (tx) => ({
      people: await this.summaries(tx, userId, Prisma.sql`true`),
    }));
  }

  /** The people most worth showing first: not hidden; favourites, then named, then most photos. */
  top(userId: string, limit: number): Promise<PersonSummary[]> {
    return withUser(this.ctx.db, userId, async (tx) => {
      const rows = await tx.$queryRaw<{ id: string }[]>`
        SELECT p.id FROM people p
        JOIN faces f ON f.person_id = p.id JOIN assets a ON a.id = f.asset_id
        WHERE p.user_id = ${userId}::uuid AND NOT p.hidden AND ${visible(userId)}
        GROUP BY p.id
        ORDER BY (p.favorite_at IS NOT NULL) DESC, (p.name IS NOT NULL) DESC,
                 count(DISTINCT a.id) DESC, p.id
        LIMIT ${limit}`;
      const ids = rows.map((row) => row.id);
      if (ids.length === 0) return [];
      const people = new Map(
        (await this.summaries(tx, userId, Prisma.sql`p.id = ANY(${ids}::uuid[])`)).map((person) => [
          person.id,
          person,
        ]),
      );
      return ids.map((id) => people.get(id)).filter((person): person is PersonSummary => Boolean(person));
    });
  }

  get(userId: string, id: string): Promise<PersonSummary> {
    return withUser(this.ctx.db, userId, async (tx) => {
      const owned = await this.owned(tx, userId, id);
      const [person] = await this.summaries(tx, userId, Prisma.sql`p.id = ${id}::uuid`);
      return (
        person ?? {
          id,
          name: owned.name,
          hidden: owned.hidden,
          favorite: owned.favoriteAt !== null,
          relationships: owned.relationships,
          count: 0,
          cover: null,
          coverChosen: false,
          span: null,
        }
      );
    });
  }

  async update(
    userId: string,
    id: string,
    input: {
      name?: string | null | undefined;
      hidden?: boolean | undefined;
      favorite?: boolean | undefined;
      relationships?: string[] | undefined;
      coverFaceId?: string | null | undefined;
    },
  ): Promise<PersonSummary> {
    await withUser(this.ctx.db, userId, async (tx) => {
      const person = await this.owned(tx, userId, id);
      if (input.coverFaceId) {
        const face = await tx.face.findFirst({
          where: { id: input.coverFaceId, personId: id, asset: { deletedAt: null } },
        });
        if (!face) throw badRequest('The cover must be one of their faces');
      }
      await tx.person.update({
        where: { id },
        data: {
          ...(input.name === undefined ? {} : { name: input.name }),
          ...(input.hidden === undefined ? {} : { hidden: input.hidden }),
          // A favourite keeps the time it first became one.
          ...(input.favorite === undefined
            ? {}
            : { favoriteAt: input.favorite ? (person.favoriteAt ?? new Date()) : null }),
          ...(input.relationships === undefined ? {} : { relationships: input.relationships }),
          ...(input.coverFaceId === undefined
            ? {}
            : input.coverFaceId === null
              ? { coverChosen: false }
              : { coverFaceId: input.coverFaceId, coverChosen: true }),
        },
      });
      if (input.coverFaceId === null) await refreshCovers(tx, userId, [id]);
    });
    return this.get(userId, id);
  }

  /** Hides or shows, or (un)favourites, several people at once. */
  updateMany(
    userId: string,
    input: { ids: string[]; hidden?: boolean | undefined; favorite?: boolean | undefined },
  ): Promise<{ updated: number }> {
    return withUser(this.ctx.db, userId, async (tx) => {
      const ids = [...new Set(input.ids)];
      const found = await tx.person.count({ where: { id: { in: ids }, userId } });
      if (found !== ids.length) throw notFound('Person not found');
      if (input.hidden !== undefined)
        await tx.person.updateMany({ where: { id: { in: ids }, userId }, data: { hidden: input.hidden } });
      if (input.favorite === true)
        await tx.person.updateMany({
          where: { id: { in: ids }, userId, favoriteAt: null },
          data: { favoriteAt: new Date() },
        });
      if (input.favorite === false)
        await tx.person.updateMany({ where: { id: { in: ids }, userId }, data: { favoriteAt: null } });
      return { updated: ids.length };
    });
  }

  merge(userId: string, id: string, into: string): Promise<PersonSummary> {
    return this.mergeMany(userId, [id], into);
  }

  /**
   * Everyone in `from` becomes `into`. `into` keeps its name, or takes the name of the one
   * of them with the most faces; it keeps its favourite, relationships and chosen cover and
   * gains theirs.
   */
  async mergeMany(userId: string, from: string[], into: string): Promise<PersonSummary> {
    const sources = [...new Set(from)];
    if (sources.includes(into)) throw badRequest('Choose someone else to merge with');
    await withUser(this.ctx.db, userId, async (tx) => {
      const target = await this.owned(tx, userId, into);
      const people = await tx.person.findMany({
        where: { id: { in: sources }, userId },
        include: { _count: { select: { faces: true } } },
        orderBy: [{ faces: { _count: 'desc' } }, { id: 'asc' }],
      });
      if (people.length !== sources.length) throw notFound('Person not found');

      // Placed by the owner now: never regrouped.
      await tx.$executeRaw`
        UPDATE faces SET person_id = ${into}::uuid, assigned = 'user'
        WHERE person_id = ANY(${sources}::uuid[])`;
      await tx.faceRejection.deleteMany({ where: { personId: { in: sources } } });
      const relationships = [...target.relationships];
      for (const label of people.flatMap((person) => person.relationships))
        if (!relationships.some((have) => have.toLowerCase() === label.toLowerCase()))
          relationships.push(label);
      const favoriteAt =
        target.favoriteAt ??
        people.map((person) => person.favoriteAt).find((time): time is Date => time !== null) ??
        null;
      await tx.person.update({
        where: { id: into },
        data: {
          name: target.name ?? people.find((person) => person.name)?.name ?? null,
          relationships: relationships.slice(0, MAX_RELATIONSHIPS),
          favoriteAt,
        },
      });
      await tx.person.deleteMany({ where: { id: { in: sources }, userId } });
      await refreshCovers(tx, userId, [into]);
    });
    return this.get(userId, into);
  }

  /** "Not this person": their faces in these photos leave them, and never come back to them. */
  removeAssets(userId: string, id: string, assetIds: string[]): Promise<{ removed: number }> {
    return withUser(this.ctx.db, userId, async (tx) => {
      await this.owned(tx, userId, id);
      const faces = await tx.face.findMany({
        where: { personId: id, assetId: { in: assetIds } },
        select: { id: true },
      });
      if (faces.length === 0) return { removed: 0 };
      await tx.faceRejection.createMany({
        data: faces.map((face) => ({ userId, faceId: face.id, personId: id })),
        skipDuplicates: true,
      });
      await tx.face.updateMany({
        where: { id: { in: faces.map((face) => face.id) } },
        data: { personId: null },
      });
      await refreshCovers(tx, userId, [id]);
      return { removed: faces.length };
    });
  }

  /** Their visible faces, the best cover first: for choosing a cover. */
  faces(userId: string, id: string, offset: number, limit: number): Promise<PersonFacesPage> {
    return withUser(this.ctx.db, userId, async (tx) => {
      await this.owned(tx, userId, id);
      const [rows, [total]] = await Promise.all([
        tx.$queryRaw<FaceRow[]>`
          SELECT f.id, f.asset_id, f.x, f.y, f.w, f.h, a.sha256, d.width AS md_width, d.height AS md_height
          FROM (${coverCandidates(userId, [id])}) ranked
          JOIN faces f ON f.id = ranked.id
          JOIN assets a ON a.id = f.asset_id
          JOIN derivatives d ON d.asset_id = a.id AND d.variant = 'md'
          ORDER BY ranked.score DESC, f.id
          OFFSET ${offset} LIMIT ${limit}`,
        tx.$queryRaw<{ n: number }[]>`
          SELECT count(*)::int AS n FROM faces f
          JOIN assets a ON a.id = f.asset_id AND a.deleted_at IS NULL
          JOIN derivatives d ON d.asset_id = a.id AND d.variant = 'md'
          WHERE f.person_id = ${id}::uuid`,
      ]);
      return {
        faces: await Promise.all(
          rows.map(async (row) => ({
            faceId: row.id,
            assetId: row.asset_id,
            crop: await this.crop(userId, row),
          })),
        ),
        total: total?.n ?? 0,
      };
    });
  }

  /**
   * People who might be this person too (often the same face from the side): their faces
   * are on average at least SUGGEST_SIMILARITY alike. Leaves out hidden people, pairs the
   * owner said are different, and two people named differently.
   */
  similar(userId: string, id: string): Promise<SimilarPeople> {
    return withUser(this.ctx.db, userId, async (tx) => {
      await this.owned(tx, userId, id);
      const rows = await tx.$queryRaw<{ id: string; similarity: number }[]>`
        WITH centres AS (
          SELECT f.person_id, avg(f.embedding) AS centre
          FROM faces f JOIN assets a ON a.id = f.asset_id
          WHERE f.person_id IS NOT NULL AND ${visible(userId)}
          GROUP BY f.person_id),
        me AS (
          SELECT c.centre, p.name FROM centres c JOIN people p ON p.id = c.person_id
          WHERE c.person_id = ${id}::uuid)
        SELECT c.person_id AS id, (1 - (c.centre <=> me.centre))::float8 AS similarity
        FROM centres c CROSS JOIN me JOIN people p ON p.id = c.person_id
        WHERE c.person_id <> ${id}::uuid AND NOT p.hidden
          AND (p.name IS NULL OR me.name IS NULL OR lower(p.name) = lower(me.name))
          AND 1 - (c.centre <=> me.centre) >= ${SUGGEST_SIMILARITY}
          AND NOT EXISTS (
            SELECT 1 FROM person_not_same n
            WHERE n.person_id = least(c.person_id, ${id}::uuid)
              AND n.other_id = greatest(c.person_id, ${id}::uuid))
        ORDER BY c.centre <=> me.centre
        LIMIT ${SUGGESTIONS}`;
      const ids = rows.map((row) => row.id);
      const people = new Map(
        (await this.summaries(tx, userId, Prisma.sql`p.id = ANY(${ids}::uuid[])`)).map((person) => [
          person.id,
          person,
        ]),
      );
      return {
        people: rows
          .filter((row) => people.has(row.id))
          .map((row) => ({
            person: people.get(row.id)!,
            similarity: Math.round(row.similarity * 100) / 100,
          })),
      };
    });
  }

  /** "Not the same person": these two are never suggested as one again. */
  notSame(userId: string, id: string, other: string): Promise<{ ok: true }> {
    if (id === other) throw badRequest('Choose someone else');
    return withUser(this.ctx.db, userId, async (tx) => {
      await this.owned(tx, userId, id);
      await this.owned(tx, userId, other);
      await tx.$executeRaw`
        INSERT INTO person_not_same (user_id, person_id, other_id)
        VALUES (${userId}::uuid, least(${id}::uuid, ${other}::uuid), greatest(${id}::uuid, ${other}::uuid))
        ON CONFLICT DO NOTHING`;
      return { ok: true as const };
    });
  }
}

type Box = { x: number; y: number; w: number; h: number };
