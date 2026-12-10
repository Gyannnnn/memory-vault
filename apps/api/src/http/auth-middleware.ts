import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { revokedSessionKey } from '../auth/service';
import type { RequestMeta } from '../auth/audit';
import { verifyAccessToken, type AccessClaims } from '../auth/tokens';
import type { AppContext } from '../context';
import { forbidden, unauthorized } from './errors';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      auth?: AccessClaims;
    }
  }
}

/**
 * What someone signed in with an emergency code may not even look at: the owner's settings,
 * activity, share links, sign-in methods, backups and storage costs, the upload machinery, and
 * anything inside a locked folder.
 */
const EMERGENCY_HIDDEN = [
  /^\/v1\/activity(\/|$)/,
  /^\/v1\/shares(\/|$)/,
  /^\/v1\/continuity(\/|$)/,
  /^\/v1\/stats(\/|$)/,
  // Locked folders stay locked: only the list of them (names and sizes) is visible.
  /^\/v1\/locked(?!\/folders$)(\/|$)/,
  /^\/v1\/auth\/(sessions|passkeys|recovery-codes|totp)(\/|$)/,
  /^\/v1\/uploads(\/|$)/,
  /^\/v1\/processing(\/|$)/,
];

/** The only requests other than reads that emergency access may make. */
const EMERGENCY_WRITES: [method: string, path: RegExp][] = [
  ['POST', /^\/v1\/downloads\/?$/], // a zip of what they're looking at
  ['POST', /^\/v1\/auth\/logout$/],
];

/** Emergency access is view-only: reads (other than the owner's private pages), zips and signing out. */
export function emergencyMayRequest(method: string, path: string): boolean {
  if (EMERGENCY_HIDDEN.some((pattern) => pattern.test(path))) return false;
  if (method === 'GET' || method === 'HEAD') return true;
  return EMERGENCY_WRITES.some(([allowed, pattern]) => allowed === method && pattern.test(path));
}

export function requireAuth(ctx: Pick<AppContext, 'keys' | 'redis'>): RequestHandler {
  return async (request: Request, _response: Response, next: NextFunction) => {
    const header = request.headers.authorization ?? '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : '';
    const claims = token ? await verifyAccessToken(ctx.keys, token) : null;
    if (!claims) throw unauthorized();
    if (await ctx.redis.exists(revokedSessionKey(claims.sessionId)))
      throw unauthorized('This session was signed out');
    if (claims.emergencyContactId) {
      const path = request.originalUrl.split('?')[0]!.replace(/\/+$/, '') || '/';
      if (!emergencyMayRequest(request.method, path)) throw forbidden('Emergency access is view-only');
    }
    request.auth = claims;
    next();
  };
}

export function authOf(request: Request): AccessClaims {
  if (!request.auth) throw unauthorized();
  return request.auth;
}

/** The owner themself, never emergency access (a second guard behind `requireAuth`'s rules). */
export function ownerOf(request: Request): AccessClaims {
  const auth = authOf(request);
  if (auth.emergencyContactId) throw forbidden('Emergency access is view-only');
  return auth;
}

/** Where a request came from, for the audit log; with emergency access, whose access it was. */
export function requestMeta(request: Request): RequestMeta {
  return {
    ip: request.ip,
    userAgent: request.get('user-agent'),
    emergencyContactId: request.auth?.emergencyContactId ?? null,
  };
}
