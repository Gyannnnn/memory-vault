import { existsSync, statSync } from 'node:fs';
import { GetObjectCommand } from '@aws-sdk/client-s3';
import sharp from 'sharp';
import type { AppContext } from '../context';
import { newId, withUser } from '../db';
import { localCandidates } from '../workers/originals';
import { GOOD_FACE, autoJoin, searchSettings, vectorLiteral } from './faces';

export interface AnalyzeJob {
  userId: string;
  assetId: string;
  /** Where the uploader had the file, if it is still there. */
  localPath?: string;
  /** Look again even if it was analysed before (its faces are found afresh). */
  force?: boolean;
}

interface AnalyzeResult {
  width: number;
  height: number;
  faces: { box: number[]; score: number; quality: number; embedding: number[] }[] | null;
  textScore: number;
  text: string | null;
}

/** Formats sharp decodes reliably; anything else uses the stored preview. */
const DECODABLE = new Set(['jpg', 'jpeg', 'png', 'webp']);
const SIDE = 2048;

type Context = Pick<AppContext, 'db' | 's3' | 'env' | 'logger'>;

/**
 * The photo to analyse, at most 2,048 px: the original from a local copy when there is one
 * (no download), else its 2,048 px preview from S3.
 */
async function imageFor(
  ctx: Context,
  asset: { extension: string; sizeBytes: bigint; origins: { sourceId: string; originalPath: string }[] },
  previewKey: string | undefined,
  localPath: string | undefined,
): Promise<{ data: Buffer; from: 'local' | 's3' } | null> {
  if (DECODABLE.has(asset.extension.toLowerCase())) {
    const where = {
      ...(localPath ? { localPath } : {}),
      origins: asset.origins.map((origin) => ({ sourceId: origin.sourceId, path: origin.originalPath })),
    };
    for (const candidate of localCandidates(where, ctx.env.LOCAL_PATH_MAP)) {
      try {
        if (!existsSync(candidate) || statSync(candidate).size !== Number(asset.sizeBytes)) continue;
        const data = await sharp(candidate, { failOn: 'none' })
          .rotate()
          .resize(SIDE, SIDE, { fit: 'inside', withoutEnlargement: true })
          .jpeg({ quality: 90 })
          .toBuffer();
        return { data, from: 'local' };
      } catch {
        // e.g. a HEIC saved as .jpg: the preview below has it upright and decoded.
      }
    }
  }
  if (!previewKey) return null;
  const object = await ctx.s3.send(new GetObjectCommand({ Bucket: ctx.env.S3_BUCKET, Key: previewKey }));
  return { data: Buffer.from(await object.Body!.transformToByteArray()), from: 's3' };
}

/**
 * Finds the faces and text in one photo with the local ML service, stores them, and puts each
 * new face with a person when it clearly belongs to one. Nothing leaves this machine.
 */
export async function processAnalyze(
  ctx: Context,
  job: AnalyzeJob,
  fetchImpl: typeof fetch = fetch,
): Promise<'analyzed' | 'skipped'> {
  const asset = await withUser(ctx.db, job.userId, (tx) =>
    tx.asset.findFirst({
      where: { id: job.assetId, userId: job.userId },
      include: { origins: true, derivatives: { where: { variant: 'lg' }, select: { s3Key: true } } },
    }),
  );
  if (
    !asset ||
    asset.status !== 'verified' ||
    asset.deletedAt ||
    (asset.kind !== 'photo' && asset.kind !== 'raw') ||
    (asset.analyzedAt && !job.force)
  )
    return 'skipped';

  const image = await imageFor(ctx, asset, asset.derivatives[0]?.s3Key, job.localPath);
  if (!image) {
    await withUser(ctx.db, job.userId, (tx) =>
      tx.asset.update({ where: { id: asset.id }, data: { analysisError: 'no preview to analyse yet' } }),
    );
    return 'skipped';
  }
  const response = await fetchImpl(`${ctx.env.ML_URL}/analyze`, {
    method: 'POST',
    headers: { 'content-type': 'application/octet-stream' },
    body: new Uint8Array(image.data),
    signal: AbortSignal.timeout(120_000),
  });
  if (response.status === 422) {
    await withUser(ctx.db, job.userId, (tx) =>
      tx.asset.update({ where: { id: asset.id }, data: { analysisError: 'the image could not be read' } }),
    );
    return 'skipped';
  }
  if (!response.ok) throw new Error(`the ML service answered ${response.status}`);
  const result = (await response.json()) as AnalyzeResult;
  // Retried later: the service is up but its face models aren't fetched yet.
  if (result.faces === null) throw new Error('the ML service has no face models yet');

  await withUser(ctx.db, job.userId, async (tx) => {
    if (job.force) await tx.$executeRaw`DELETE FROM faces WHERE asset_id = ${asset.id}::uuid`;
    const good: string[] = [];
    for (const face of result.faces!) {
      const id = newId();
      const [x, y, w, h] = face.box as [number, number, number, number];
      await tx.$executeRaw`
        INSERT INTO faces (id, user_id, asset_id, x, y, w, h, score, quality, embedding)
        VALUES (${id}::uuid, ${job.userId}::uuid, ${asset.id}::uuid, ${x}, ${y}, ${w}, ${h},
                ${face.score}, ${face.quality}, ${vectorLiteral(face.embedding)}::vector)`;
      if (face.quality >= GOOD_FACE) good.push(id);
    }
    await tx.asset.update({
      where: { id: asset.id },
      data: {
        analyzedAt: new Date(),
        analysisError: null,
        textScore: result.textScore,
        ocrText: result.text?.trim() || null,
      },
    });
    if (good.length) {
      await searchSettings(tx);
      for (const id of good) await autoJoin(tx, job.userId, id);
    }
  });
  ctx.logger.debug({ assetId: asset.id, faces: result.faces.length, from: image.from }, 'analyzed');
  return 'analyzed';
}
