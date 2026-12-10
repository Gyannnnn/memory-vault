import { Router } from 'express';
import { z } from 'zod';
import {
  changeLockedBundleRequest,
  checkLockedTagsRequest,
  completeLockedUploadRequest,
  createLockedFolderRequest,
  createLockedUploadRequest,
  lockedFileIdsRequest,
  lockedFilesQuery,
  presignLockedThumbRequest,
  presignPartsRequest,
  renameLockedFolderRequest,
} from '@memory-vault/shared';
import type { AppContext } from '../context';
import { authOf, ownerOf, requestMeta } from '../http/auth-middleware';
import { parse } from '../http/errors';
import { LockedService } from './service';

/**
 * Locked folders. Emergency access reaches only the list (names and sizes, no key bundle):
 * the auth middleware hides the rest, and every other route checks for the owner again.
 */
export function lockedRoutes(ctx: AppContext): Router {
  const router = Router();
  const locked = new LockedService(ctx);
  const id = (value: unknown) => parse(z.uuid(), value);

  router.get('/folders', async (request, response) => {
    const auth = authOf(request);
    response.json({ folders: await locked.folders(auth.userId, { owner: !auth.emergencyContactId }) });
  });

  router.post('/folders', async (request, response) => {
    const { userId } = ownerOf(request);
    const input = parse(createLockedFolderRequest, request.body);
    response.status(201).json(await locked.createFolder(userId, input, requestMeta(request)));
  });

  router.get('/folders/:id', async (request, response) => {
    response.json(await locked.folder(ownerOf(request).userId, id(request.params.id)));
  });

  router.get('/folders/:id/key-file', async (request, response) => {
    response.json(await locked.keyFile(ownerOf(request).userId, id(request.params.id)));
  });

  router.patch('/folders/:id', async (request, response) => {
    const { userId } = ownerOf(request);
    const { name } = parse(renameLockedFolderRequest, request.body);
    response.json(await locked.renameFolder(userId, id(request.params.id), name, requestMeta(request)));
  });

  router.put('/folders/:id/bundle', async (request, response) => {
    const { userId } = ownerOf(request);
    const input = parse(changeLockedBundleRequest, request.body);
    response.json(await locked.changeBundle(userId, id(request.params.id), input, requestMeta(request)));
  });

  router.delete('/folders/:id', async (request, response) => {
    await locked.deleteFolder(ownerOf(request).userId, id(request.params.id), requestMeta(request));
    response.status(204).end();
  });

  router.post('/folders/:id/restore', async (request, response) => {
    response.json(
      await locked.restoreFolder(ownerOf(request).userId, id(request.params.id), requestMeta(request)),
    );
  });

  router.post('/folders/:id/check', async (request, response) => {
    const { tags } = parse(checkLockedTagsRequest, request.body);
    response.json(await locked.checkTags(ownerOf(request).userId, id(request.params.id), tags));
  });

  router.get('/folders/:id/files', async (request, response) => {
    const { view } = parse(lockedFilesQuery, request.query);
    response.json({ files: await locked.files(ownerOf(request).userId, id(request.params.id), view) });
  });

  router.post('/folders/:id/uploads', async (request, response) => {
    const input = parse(createLockedUploadRequest, request.body);
    response.json(await locked.createUpload(ownerOf(request).userId, id(request.params.id), input));
  });

  router.post('/uploads/:id/parts', async (request, response) => {
    const { parts } = parse(presignPartsRequest, request.body);
    response.json({
      parts: await locked.presignParts(ownerOf(request).userId, id(request.params.id), parts),
    });
  });

  router.get('/uploads/:id/parts', async (request, response) => {
    response.json({ parts: await locked.listParts(ownerOf(request).userId, id(request.params.id)) });
  });

  router.post('/uploads/:id/thumb', async (request, response) => {
    const thumb = parse(presignLockedThumbRequest, request.body);
    response.json(await locked.presignThumb(ownerOf(request).userId, id(request.params.id), thumb));
  });

  router.post('/uploads/:id/complete', async (request, response) => {
    const { parts } = parse(completeLockedUploadRequest, request.body);
    response.json(await locked.complete(ownerOf(request).userId, id(request.params.id), parts));
  });

  router.delete('/uploads/:id', async (request, response) => {
    await locked.abort(ownerOf(request).userId, id(request.params.id));
    response.status(204).end();
  });

  router.get('/files/:id/content', async (request, response) => {
    response.json(await locked.content(ownerOf(request).userId, id(request.params.id)));
  });

  router.post('/files/delete', async (request, response) => {
    const { ids } = parse(lockedFileIdsRequest, request.body);
    response.json(await locked.deleteFiles(ownerOf(request).userId, ids, requestMeta(request)));
  });

  router.post('/files/restore', async (request, response) => {
    const { ids } = parse(lockedFileIdsRequest, request.body);
    response.json(await locked.restoreFiles(ownerOf(request).userId, ids, requestMeta(request)));
  });

  return router;
}
