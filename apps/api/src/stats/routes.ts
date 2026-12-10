import { Router } from 'express';
import type { AppContext } from '../context';
import { ownerOf } from '../http/auth-middleware';
import { StatsService } from './stats';

/** The Storage page. The owner's alone: emergency access never reaches it. */
export function statsRoutes(ctx: AppContext): Router {
  const router = Router();
  const stats = new StatsService(ctx);
  router.get('/', async (request, response) => {
    response.json(await stats.get(ownerOf(request).userId));
  });
  return router;
}
