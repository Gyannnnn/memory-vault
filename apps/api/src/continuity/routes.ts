import { Router } from 'express';
import { z } from 'zod';
import {
  addEmergencyContactRequest,
  drillConfirmRequest,
  exportFinishedRequest,
  makeKitRequest,
  recoveryCodeCheckRequest,
  stepUpOnlyRequest,
  updateEmergencyContactRequest,
} from '@memory-vault/shared';
import type { AppContext } from '../context';
import { ownerOf, requestMeta } from '../http/auth-middleware';
import { parse } from '../http/errors';
import { ContinuityService } from './continuity';

/** Settings › Backup & recovery. The owner's alone: emergency access never reaches these. */
export function continuityRoutes(ctx: AppContext): Router {
  const router = Router();
  const continuity = new ContinuityService(ctx);
  const emergency = continuity.emergency;
  const id = (value: unknown) => parse(z.uuid(), value);

  router.get('/', async (request, response) => {
    response.json(await continuity.status(ownerOf(request).userId));
  });

  router.post('/exports', async (request, response) => {
    const { userId } = ownerOf(request);
    await continuity.recordExport(userId, parse(exportFinishedRequest, request.body), requestMeta(request));
    response.status(204).end();
  });

  router.post('/kit', async (request, response) => {
    const { userId } = ownerOf(request);
    response.json(
      await continuity.makeKit(userId, parse(makeKitRequest, request.body), requestMeta(request)),
    );
  });

  router.post('/recovery-code/check', async (request, response) => {
    const { code } = parse(recoveryCodeCheckRequest, request.body);
    response.json(await continuity.checkRecoveryCode(ownerOf(request).userId, code));
  });

  // ─── Restore drill ─────────────────────────────────────────────────────────

  router.post('/drills', async (request, response) => {
    response.status(202).json(await continuity.startDrill(ownerOf(request).userId));
  });

  router.get('/drills/latest', async (request, response) => {
    response.json({ drill: await continuity.latestDrill(ownerOf(request).userId) });
  });

  router.post('/drills/:id/complete', async (request, response) => {
    const { userId } = ownerOf(request);
    response.json(
      await continuity.completeDrill(
        userId,
        id(request.params.id),
        parse(drillConfirmRequest, request.body),
        requestMeta(request),
      ),
    );
  });

  router.post('/drill/snooze', async (request, response) => {
    response.json(await continuity.snoozeDrill(ownerOf(request).userId));
  });

  // ─── Emergency access ──────────────────────────────────────────────────────

  router.post('/emergency/contacts', async (request, response) => {
    const { userId } = ownerOf(request);
    response
      .status(201)
      .json(
        await emergency.add(userId, parse(addEmergencyContactRequest, request.body), requestMeta(request)),
      );
  });

  router.patch('/emergency/contacts/:id', async (request, response) => {
    const { userId } = ownerOf(request);
    await emergency.update(
      userId,
      id(request.params.id),
      parse(updateEmergencyContactRequest, request.body),
      requestMeta(request),
    );
    response.status(204).end();
  });

  router.delete('/emergency/contacts/:id', async (request, response) => {
    await emergency.remove(ownerOf(request).userId, id(request.params.id), requestMeta(request));
    response.status(204).end();
  });

  router.post('/emergency/contacts/:id/code', async (request, response) => {
    const { userId } = ownerOf(request);
    const { stepUp } = parse(stepUpOnlyRequest, request.body);
    response.json(await emergency.newCode(userId, id(request.params.id), stepUp, requestMeta(request)));
  });

  router.post('/emergency/requests/:id/deny', async (request, response) => {
    response.json(await emergency.deny(ownerOf(request).userId, id(request.params.id), requestMeta(request)));
  });

  router.post('/emergency/requests/:id/allow', async (request, response) => {
    const { userId } = ownerOf(request);
    const { stepUp } = parse(stepUpOnlyRequest, request.body);
    response.json(await emergency.allow(userId, id(request.params.id), stepUp, requestMeta(request)));
  });

  router.post('/emergency/requests/:id/end', async (request, response) => {
    response.json(await emergency.end(ownerOf(request).userId, id(request.params.id), requestMeta(request)));
  });

  return router;
}
