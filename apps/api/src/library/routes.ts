import { Router } from 'express';
import { z } from 'zod';
import {
  albumItemsRequest,
  assetSearchQuery,
  createAlbumRequest,
  dismissDuplicatesRequest,
  duplicatesQuery,
  favoriteRequest,
  mergeManyPeopleRequest,
  mergePeopleRequest,
  notSamePersonRequest,
  personFacesQuery,
  removeFromPersonRequest,
  updatePeopleRequest,
  updatePersonRequest,
  updateAlbumRequest,
  onThisDayQuery,
  exportPageQuery,
  pendingOriginalsQuery,
  processingStatusRequest,
  recordOriginsRequest,
  timelineMonthParam,
  trashPageQuery,
  setTripHomeRequest,
  trashRequest,
  verifyAssetsRequest,
  type ExploreResponse,
} from '@memory-vault/shared';
import { audit } from '../auth/audit';
import type { AppContext } from '../context';
import { withUser } from '../db';
import { authOf, requestMeta } from '../http/auth-middleware';
import { notFound, parse } from '../http/errors';
import { UploadService } from '../uploads/service';
import { setHome } from '../trips/trips';
import { AlbumService } from './albums';
import { PeopleService } from '../people/people';
import { BrowseService } from './browse';
import { DuplicateService } from './duplicates';
import { MediaUrlSigner } from './media-urls';
import { ExportService } from './export';
import { ProcessingService } from './processing';
import { PLAYLIST_TYPE, StreamService } from './streams';
import { TrashService } from './trash';

const folderQuery = z.object({
  cursor: z.string().max(300).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(200),
});

export function libraryRoutes(ctx: AppContext): Router {
  const router = Router();
  const uploads = new UploadService(ctx);
  const browse = new BrowseService(ctx);
  const processing = new ProcessingService(ctx);
  const streams = new StreamService(ctx);
  const exports = new ExportService(ctx);
  const albums = new AlbumService(ctx);
  const trash = new TrashService(ctx);
  const duplicates = new DuplicateService(ctx);
  const urls = new MediaUrlSigner(ctx);
  const people = new PeopleService(ctx);

  router.post('/assets/origins', async (request, response) => {
    const { items } = parse(recordOriginsRequest, request.body);
    response.json(await uploads.recordOrigins(authOf(request).userId, items));
  });

  router.post('/assets/verify', async (request, response) => {
    const { sha256s } = parse(verifyAssetsRequest, request.body);
    response.json({ results: await uploads.verify(authOf(request).userId, sha256s) });
  });

  router.post('/assets/favorite', async (request, response) => {
    const { ids, favorite } = parse(favoriteRequest, request.body);
    response.json(await albums.setFavorite(authOf(request).userId, ids, favorite));
  });

  router.post('/assets/trash', async (request, response) => {
    const { ids } = parse(trashRequest, request.body);
    response.json(await trash.trash(authOf(request).userId, ids, requestMeta(request)));
  });

  router.post('/assets/restore', async (request, response) => {
    const { ids } = parse(trashRequest, request.body);
    response.json(await trash.restore(authOf(request).userId, ids, requestMeta(request)));
  });

  router.get('/trash', async (request, response) => {
    const { cursor, limit } = parse(trashPageQuery, request.query);
    response.json(await trash.list(authOf(request).userId, cursor, limit));
  });

  router.post('/trash/delete', async (request, response) => {
    const { ids } = parse(trashRequest, request.body);
    response.json(await trash.requestPurge(authOf(request).userId, ids, requestMeta(request)));
  });

  router.get('/duplicates', async (request, response) => {
    const { offset, limit } = parse(duplicatesQuery, request.query);
    response.json(await duplicates.list(authOf(request).userId, offset, limit));
  });

  router.post('/duplicates/dismiss', async (request, response) => {
    const { assetIds } = parse(dismissDuplicatesRequest, request.body);
    response.json(await duplicates.dismiss(authOf(request).userId, assetIds));
  });

  router.get('/people', async (request, response) => {
    response.json(await people.list(authOf(request).userId));
  });

  router.patch('/people', async (request, response) => {
    const { ids, hidden, favorite } = parse(updatePeopleRequest, request.body);
    response.json(await people.updateMany(authOf(request).userId, { ids, hidden, favorite }));
  });

  router.post('/people/merge', async (request, response) => {
    const { from, into } = parse(mergeManyPeopleRequest, request.body);
    response.json(await people.mergeMany(authOf(request).userId, from, into));
  });

  router.get('/people/:id', async (request, response) => {
    response.json(await people.get(authOf(request).userId, parse(z.uuid(), request.params.id)));
  });

  router.patch('/people/:id', async (request, response) => {
    const input = parse(updatePersonRequest, request.body);
    response.json(await people.update(authOf(request).userId, parse(z.uuid(), request.params.id), input));
  });

  router.post('/people/:id/merge', async (request, response) => {
    const { into } = parse(mergePeopleRequest, request.body);
    response.json(await people.merge(authOf(request).userId, parse(z.uuid(), request.params.id), into));
  });

  router.get('/people/:id/faces', async (request, response) => {
    const { offset, limit } = parse(personFacesQuery, request.query);
    response.json(
      await people.faces(authOf(request).userId, parse(z.uuid(), request.params.id), offset, limit),
    );
  });

  router.get('/people/:id/similar', async (request, response) => {
    response.json(await people.similar(authOf(request).userId, parse(z.uuid(), request.params.id)));
  });

  router.post('/people/:id/not-same', async (request, response) => {
    const { other } = parse(notSamePersonRequest, request.body);
    response.json(await people.notSame(authOf(request).userId, parse(z.uuid(), request.params.id), other));
  });

  router.post('/people/:id/remove', async (request, response) => {
    const { assetIds } = parse(removeFromPersonRequest, request.body);
    response.json(
      await people.removeAssets(authOf(request).userId, parse(z.uuid(), request.params.id), assetIds),
    );
  });

  router.get('/albums', async (request, response) => {
    response.json(await albums.list(authOf(request).userId));
  });

  router.post('/albums', async (request, response) => {
    const input = parse(createAlbumRequest, request.body);
    response.status(201).json(await albums.create(authOf(request).userId, input));
  });

  router.get('/albums/:id', async (request, response) => {
    response.json(await albums.get(authOf(request).userId, parse(z.uuid(), request.params.id)));
  });

  router.patch('/albums/:id', async (request, response) => {
    const input = parse(updateAlbumRequest, request.body);
    response.json(await albums.update(authOf(request).userId, parse(z.uuid(), request.params.id), input));
  });

  router.delete('/albums/:id', async (request, response) => {
    await albums.remove(authOf(request).userId, parse(z.uuid(), request.params.id));
    response.status(204).end();
  });

  router.post('/albums/:id/items', async (request, response) => {
    const { assetIds } = parse(albumItemsRequest, request.body);
    response.json(
      await albums.addItems(authOf(request).userId, parse(z.uuid(), request.params.id), assetIds),
    );
  });

  // Home for trips; trips are found again from it before this answers.
  router.put('/trips/home', async (request, response) => {
    const { placeId } = parse(setTripHomeRequest, request.body);
    await setHome(ctx, authOf(request).userId, placeId);
    response.json(await albums.list(authOf(request).userId));
  });

  router.post('/albums/:id/items/remove', async (request, response) => {
    const { assetIds } = parse(albumItemsRequest, request.body);
    response.json(
      await albums.removeItems(authOf(request).userId, parse(z.uuid(), request.params.id), assetIds),
    );
  });

  router.get('/assets', async (request, response) => {
    response.json(await browse.search(authOf(request).userId, parse(assetSearchQuery, request.query)));
  });

  // HLS: the master playlist, then one playlist per rendition (relative to the master).
  router.get('/assets/:id/stream.m3u8', async (request, response) => {
    const playlist = await streams.master(authOf(request).userId, parse(z.uuid(), request.params.id));
    if (!playlist) throw notFound('No streaming version yet');
    response.type(PLAYLIST_TYPE).set('cache-control', 'private, max-age=300').send(playlist);
  });

  router.get('/assets/:id/stream/:quality.m3u8', async (request, response) => {
    const quality = parse(z.coerce.number().int().min(16).max(4320), request.params.quality);
    const playlist = await streams.media(authOf(request).userId, parse(z.uuid(), request.params.id), quality);
    if (!playlist) throw notFound('No such streaming version');
    response.type(PLAYLIST_TYPE).set('cache-control', 'private, max-age=300').send(playlist);
  });

  router.get('/assets/:id', async (request, response) => {
    response.json(await browse.detail(authOf(request).userId, parse(z.uuid(), request.params.id)));
  });

  router.get('/timeline', async (request, response) => {
    response.json(await browse.timeline(authOf(request).userId));
  });

  router.get('/timeline/:month', async (request, response) => {
    const month = parse(timelineMonthParam, request.params.month);
    response.json({ items: await browse.month(authOf(request).userId, month) });
  });

  router.get('/search/facets', async (request, response) => {
    response.json(await browse.facets(authOf(request).userId));
  });

  router.get('/search/explore', async (request, response) => {
    const { userId } = authOf(request);
    const [library, top] = await Promise.all([browse.explore(userId), people.top(userId, 12)]);
    const body: ExploreResponse = { people: top, ...library };
    response.json(body);
  });

  router.get(['/folders', '/folders/:id'], async (request, response) => {
    const id = request.params.id ? parse(z.uuid(), request.params.id) : null;
    const { cursor, limit } = parse(folderQuery, request.query);
    response.json(await browse.folder(authOf(request).userId, id, cursor, limit));
  });

  router.get('/map/points', async (request, response) => {
    response.json(await browse.mapPoints(authOf(request).userId));
  });

  router.get('/memories/on-this-day', async (request, response) => {
    const { date } = parse(onThisDayQuery, request.query);
    response.json(await browse.onThisDay(authOf(request).userId, date));
  });

  router.get('/export/summary', async (request, response) => {
    response.json(await exports.summary(authOf(request).userId));
  });

  router.get('/export', async (request, response) => {
    const { cursor, limit, sample } = parse(exportPageQuery, request.query);
    const { userId } = authOf(request);
    const page = await exports.page(userId, cursor, limit, sample);
    if (!cursor)
      await audit(ctx.db, {
        userId,
        type: 'export.started',
        meta: requestMeta(request),
        metadata: { files: page.total, bytes: page.totalBytes, ...(sample ? { sample: true } : {}) },
      });
    response.json(page);
  });

  // The original under its own name, through here so the download is in the activity log.
  router.get('/assets/:id/original', async (request, response) => {
    const { userId } = authOf(request);
    const assetId = parse(z.uuid(), request.params.id);
    const asset = await withUser(ctx.db, userId, (tx) =>
      tx.asset.findFirst({ where: { id: assetId, userId, status: 'verified' } }),
    );
    if (!asset) throw notFound('Photo not found');
    await audit(ctx.db, {
      userId,
      type: 'download.original',
      meta: requestMeta(request),
      metadata: { name: asset.originalName, bytes: Number(asset.sizeBytes) },
    });
    response.set('cache-control', 'no-store').redirect(302, await urls.original(asset, 'attachment'));
  });

  router.get('/processing/pending', async (request, response) => {
    response.json(
      await processing.pending(authOf(request).userId, parse(pendingOriginalsQuery, request.query)),
    );
  });

  router.post('/processing/status', async (request, response) => {
    const body = parse(processingStatusRequest, request.body);
    response.json(await processing.status(authOf(request).userId, body.ids, body.for));
  });

  return router;
}
