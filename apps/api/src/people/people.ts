import type { PersonSummary } from '@memory-vault/shared';
import type { AppContext } from '../context';
import { Prisma, withUser, type Tx } from '../db';
import { badRequest, notFound } from '../http/errors';
import { visible } from '../library/browse';
import { MediaUrlSigner } from '../library/media-urls';
import { refreshCovers } from './faces';

interface PersonRow {
  id: string;
  name: string | null;
  hidden: boolean;
  count: number;
  x: number | null;
  y: number | null;
  w: number | null;
  h: number | null;
  sha256: string | null;
  md_width: number | null;
  md_height: number | null;
}

/** People found in the library: naming, hiding, merging, and "Not this person". */
export class PeopleService {
  private readonly urls: MediaUrlSigner;

  constructor(private readonly ctx: Pick<AppContext, 'db' | 's3' | 'env'>) {
    this.urls = new MediaUrlSigner(ctx);
  }

  private async summaries(tx: Tx, userId: string, where: Prisma.Sql): Promise<PersonSummary[]> {
    const rows = await tx.$queryRaw<PersonRow[]>`
      SELECT p.id, p.name, p.hidden,
        (SELECT count(DISTINCT f.asset_id)::int FROM faces f JOIN assets a ON a.id = f.asset_id
          WHERE f.person_id = p.id AND ${visible(userId)}) AS count,
        c.x, c.y, c.w, c.h, ca.sha256, d.width AS md_width, d.height AS md_height
      FROM people p
      LEFT JOIN faces c ON c.id = p.cover_face_id
      LEFT JOIN assets ca ON ca.id = c.asset_id AND ca.deleted_at IS NULL
      LEFT JOIN derivatives d ON d.asset_id = ca.id AND d.variant = 'md'
      WHERE p.user_id = ${userId}::uuid AND ${where}`;
    const people = await Promise.all(
      rows
        .filter((row) => row.count > 0)
        .map(async (row): Promise<PersonSummary> => ({
          id: row.id,
          name: row.name,
          hidden: row.hidden,
          count: row.count,
          cover:
            row.sha256 && row.md_width && row.md_height
              ? {
                  src: await this.urls.derivative(userId, row.sha256, 'md'),
                  width: row.md_width,
                  height: row.md_height,
                  box: [row.x!, row.y!, row.w!, row.h!],
                }
              : null,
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

  get(userId: string, id: string): Promise<PersonSummary> {
    return withUser(this.ctx.db, userId, async (tx) => {
      await this.owned(tx, userId, id);
      const [person] = await this.summaries(tx, userId, Prisma.sql`p.id = ${id}::uuid`);
      return person ?? { id, name: null, hidden: false, count: 0, cover: null };
    });
  }

  async update(
    userId: string,
    id: string,
    input: {
      name?: string | null | undefined;
      hidden?: boolean | undefined;
      coverFaceId?: string | undefined;
    },
  ): Promise<PersonSummary> {
    await withUser(this.ctx.db, userId, async (tx) => {
      await this.owned(tx, userId, id);
      if (input.coverFaceId) {
        const face = await tx.face.findFirst({ where: { id: input.coverFaceId, personId: id } });
        if (!face) throw badRequest('The cover must be one of their faces');
      }
      await tx.person.update({
        where: { id },
        data: {
          ...(input.name === undefined ? {} : { name: input.name }),
          ...(input.hidden === undefined ? {} : { hidden: input.hidden }),
          ...(input.coverFaceId === undefined ? {} : { coverFaceId: input.coverFaceId }),
        },
      });
    });
    return this.get(userId, id);
  }

  /** Everyone in `id` becomes `into`; `into` keeps its name, or takes `id`'s if it had none. */
  async merge(userId: string, id: string, into: string): Promise<PersonSummary> {
    if (id === into) throw badRequest('Choose someone else to merge with');
    await withUser(this.ctx.db, userId, async (tx) => {
      const from = await this.owned(tx, userId, id);
      const target = await this.owned(tx, userId, into);
      // Placed by the owner now: never regrouped.
      await tx.$executeRaw`
        UPDATE faces SET person_id = ${into}::uuid, assigned = 'user' WHERE person_id = ${id}::uuid`;
      await tx.faceRejection.deleteMany({ where: { personId: id } });
      if (!target.name && from.name)
        await tx.person.update({ where: { id: into }, data: { name: from.name } });
      await tx.person.delete({ where: { id } });
      await refreshCovers(tx, userId);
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
      await refreshCovers(tx, userId);
      return { removed: faces.length };
    });
  }
}
