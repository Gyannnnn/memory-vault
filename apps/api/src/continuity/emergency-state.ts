import { randomInt } from 'node:crypto';
import type { EmergencyRequestState } from '@memory-vault/shared';
import { sha256Hex } from '../auth/secrets';

const DAY = 24 * 60 * 60 * 1000;
const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const PREFIX = 'MVEA';

/**
 * An emergency access code: 25 Crockford base32 characters (125 bits), shown once as
 * MVEA-XXXXX-XXXXX-XXXXX-XXXXX-XXXXX. Random enough that its SHA-256 is all that is kept.
 */
export function generateEmergencyCode(): string {
  const characters = Array.from({ length: 25 }, () => CROCKFORD[randomInt(CROCKFORD.length)]!).join('');
  return `${PREFIX}-${characters.match(/.{5}/g)!.join('-')}`;
}

/** The 25 characters of a code as typed (any case, spaces or dashes, O for 0, I or L for 1), or null. */
export function normalizeEmergencyCode(input: string): string | null {
  let value = input
    .toUpperCase()
    .replace(/[\s-]/g, '')
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1')
    .replace(/U/g, 'V');
  if (value.startsWith('MVEA') && value.length === 29) value = value.slice(4);
  return /^[0-9A-HJKMNP-TV-Z]{25}$/.test(value) ? value : null;
}

export const emergencyCodeHash = (normalized: string) => sha256Hex(`emergency:${normalized}`);

export interface RequestTimes {
  opensAt: Date;
  allowedAt: Date | null;
  deniedAt: Date | null;
  endedAt: Date | null;
}

/** Waiting for its date, open (the date came, or the owner allowed it), or closed by the owner. */
export function requestState(request: RequestTimes, now = new Date()): EmergencyRequestState {
  if (request.deniedAt) return 'denied';
  if (request.endedAt) return 'ended';
  if (request.allowedAt || request.opensAt <= now) return 'open';
  return 'waiting';
}

/** After the owner says no (or ends access), the same code can ask again only after one more wait. */
export function askAgainAt(request: RequestTimes, waitDays: number): Date | null {
  const closed = request.deniedAt ?? request.endedAt;
  return closed ? new Date(closed.getTime() + waitDays * DAY) : null;
}

export const opensAfter = (from: Date, waitDays: number) => new Date(from.getTime() + waitDays * DAY);
