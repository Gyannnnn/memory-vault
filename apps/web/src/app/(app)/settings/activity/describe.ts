import { formatBytes, type ActivityEvent, type ActivityPage } from '@memory-vault/shared';
import { deviceName } from '@/lib/server/session';

export type ActivityKind = 'signin' | 'alert' | 'sharing' | 'download' | 'deletion' | 'other';

const items = (count: unknown) => {
  const n = typeof count === 'number' ? count : 0;
  return `${n.toLocaleString()} ${n === 1 ? 'item' : 'items'}`;
};
const files = (count: unknown) => {
  const n = typeof count === 'number' ? count : 0;
  return `${n.toLocaleString()} ${n === 1 ? 'file' : 'files'}`;
};
const text = (value: unknown, fallback: string) => (typeof value === 'string' && value ? value : fallback);
const lockedFolder = (name: unknown) =>
  typeof name === 'string' && name ? `the locked folder “${name}”` : 'a locked folder';

const METHOD: Record<string, string> = {
  'password+totp': 'password and code',
  'recovery-code': 'a recovery code',
  passkey: 'a passkey',
};
const DRILL: Record<string, string> = {
  passed: 'passed',
  warnings: 'passed with warnings',
  failed: 'failed',
};
const days = (value: unknown) => {
  const n = typeof value === 'number' ? value : 0;
  return n === 7 ? 'a week' : n === 14 ? 'two weeks' : `${n} ${n === 1 ? 'day' : 'days'}`;
};
const FAILED_STEP: Record<string, string> = {
  password: 'wrong password',
  totp: 'wrong code',
  recovery: 'wrong recovery code',
  passkey: 'passkey not accepted',
  'passkey-counter': 'passkey looked copied',
};
const KIND: Record<string, string> = { photo: 'a photo', album: 'an album', folder: 'a folder' };

/** One plain sentence per event, and what kind of event it is. */
export function describe(
  event: ActivityEvent,
  links: ActivityPage['links'],
): { sentence: string; kind: ActivityKind } {
  const described = sentence(event, links);
  // Done by someone with emergency access: say who.
  const emergency = event.metadata.emergency as { contactName?: unknown } | undefined;
  if (!emergency) return described;
  return {
    kind: described.kind,
    sentence: `${text(emergency.contactName, 'Emergency access')} (emergency access): ${described.sentence.charAt(0).toLowerCase()}${described.sentence.slice(1)}`,
  };
}

function sentence(
  event: ActivityEvent,
  links: ActivityPage['links'],
): { sentence: string; kind: ActivityKind } {
  const m = event.metadata;
  const contact = text(m.contactName, 'An emergency contact');
  const link = typeof m.shareId === 'string' ? links[m.shareId] : undefined;
  const target = link?.title
    ? `“${link.title}”`
    : text(m.title, '')
      ? `“${text(m.title, '')}”`
      : (KIND[String(link?.kind ?? m.kind)] ?? 'something');
  switch (event.type) {
    case 'auth.login':
      return m.method === 'emergency'
        ? { kind: 'alert', sentence: `${contact} signed in with emergency access` }
        : { kind: 'signin', sentence: `Signed in with ${METHOD[String(m.method)] ?? 'your account'}` };
    case 'auth.login_failed':
      return { kind: 'alert', sentence: `Sign-in failed: ${FAILED_STEP[String(m.step)] ?? 'not accepted'}` };
    case 'auth.recovery_code_used':
      return {
        kind: 'alert',
        sentence: `Used a recovery code${typeof m.remaining === 'number' ? ` (${m.remaining} left)` : ''}`,
      };
    case 'auth.refresh_reuse_detected':
      return { kind: 'alert', sentence: 'A sign-in was ended because its key was used twice' };
    case 'auth.session_revoked':
      return { kind: 'signin', sentence: 'Signed out a device' };
    case 'auth.totp_enrolled':
      return {
        kind: 'signin',
        sentence: m.replaced ? 'Replaced the authenticator app' : 'Set up the authenticator app',
      };
    case 'auth.recovery_codes_generated':
      return { kind: 'signin', sentence: 'Made new recovery codes' };
    case 'auth.passkey_added':
      return { kind: 'signin', sentence: `Added the passkey “${text(m.nickname, 'passkey')}”` };
    case 'auth.passkey_removed':
      return { kind: 'signin', sentence: 'Removed a passkey' };
    case 'user.created':
      return { kind: 'signin', sentence: 'Account created' };
    case 'asset.trashed':
      return { kind: 'deletion', sentence: `Moved ${items(m.count)} to Trash` };
    case 'asset.restored':
      return { kind: 'deletion', sentence: `Restored ${items(m.count)} from Trash` };
    case 'asset.purge_requested':
      return { kind: 'deletion', sentence: `Chose to delete ${items(m.count)} now` };
    case 'asset.purged':
      return { kind: 'deletion', sentence: `Deleted ${text(m.name, 'a file')} for good` };
    case 'share.created':
      return { kind: 'sharing', sentence: `Made a link to ${target}` };
    case 'share.revoked':
      return { kind: 'sharing', sentence: `Turned off the link to ${target}` };
    case 'share.opened':
      return { kind: 'sharing', sentence: `Someone opened your link to ${target}` };
    case 'share.unlock_failed':
      return { kind: 'alert', sentence: `Wrong password on your link to ${target}` };
    case 'share.downloaded':
      return {
        kind: 'sharing',
        sentence: `Someone downloaded ${files(m.files)} from your link to ${target}`,
      };
    case 'download.zip':
      return {
        kind: 'download',
        sentence: `Downloaded ${text(m.name, 'a zip')} (${files(m.files)}${typeof m.bytes === 'number' ? `, ${formatBytes(m.bytes)}` : ''})`,
      };
    case 'download.original':
      return { kind: 'download', sentence: `Downloaded ${text(m.name, 'an original')}` };
    case 'export.started':
      return m.sample
        ? { kind: 'download', sentence: `Exported a sample of ${files(m.files)} for the restore drill` }
        : { kind: 'download', sentence: `Started an export of ${files(m.files)}` };
    case 'export.finished':
      return {
        kind: 'download',
        sentence: `${m.sample ? 'Finished the drill’s sample export' : 'Finished an export'}: ${files(m.files)}${
          typeof m.failed === 'number' && m.failed ? `, ${m.failed} not exported` : ''
        }${m.method === 'cli' ? ' (vault CLI)' : ''}`,
      };
    case 'continuity.kit_made': {
      const letters = Array.isArray(m.letters) ? m.letters.filter((name) => typeof name === 'string') : [];
      const parts = [
        m.recoveryCodes ? 'new recovery codes' : null,
        letters.length ? `letters for ${letters.join(', ')}` : null,
      ];
      const what = parts.filter(Boolean).join(' and ');
      return { kind: 'signin', sentence: `Made an emergency kit${what ? ` with ${what}` : ''}` };
    }
    case 'continuity.drill_completed':
      return { kind: 'other', sentence: `Did the restore drill: ${DRILL[String(m.status)] ?? 'done'}` };
    case 'emergency.contact_added':
      return {
        kind: 'alert',
        sentence: `Added ${contact} as an emergency contact (waits ${days(m.waitDays)})`,
      };
    case 'emergency.contact_changed':
      return {
        kind: 'signin',
        sentence:
          typeof m.waitDays === 'number'
            ? `Changed ${contact}’s waiting period to ${days(m.waitDays)}`
            : `Renamed the emergency contact ${text(m.was, '')} to ${contact}`.replace('  ', ' '),
      };
    case 'emergency.contact_removed':
      return { kind: 'signin', sentence: `Removed ${contact} as an emergency contact` };
    case 'emergency.code_changed':
      return { kind: 'signin', sentence: `Made a new emergency code for ${contact}` };
    case 'emergency.requested':
      return { kind: 'alert', sentence: `${contact} asked for emergency access` };
    case 'emergency.allowed':
      return { kind: 'alert', sentence: `Let ${contact} in with emergency access` };
    case 'emergency.denied':
      return { kind: 'signin', sentence: `Denied ${contact}’s emergency access request` };
    case 'emergency.ended':
      return { kind: 'signin', sentence: `Ended ${contact}’s emergency access` };
    case 'locked.folder_created':
      return { kind: 'other', sentence: `Made ${lockedFolder(m.name)}` };
    case 'locked.folder_renamed':
      return {
        kind: 'other',
        sentence: `Renamed ${lockedFolder(m.previousName)} to “${text(m.name, '')}”`,
      };
    case 'locked.passphrase_changed':
      return { kind: 'alert', sentence: `Changed the passphrase of ${lockedFolder(m.name)}` };
    case 'locked.recovery_key_changed':
      return { kind: 'alert', sentence: `Made a new recovery key for ${lockedFolder(m.name)}` };
    case 'locked.folder_deleted':
      return { kind: 'deletion', sentence: `Deleted ${lockedFolder(m.name)}` };
    case 'locked.folder_restored':
      return { kind: 'deletion', sentence: `Restored ${lockedFolder(m.name)}` };
    case 'locked.files_deleted':
      return { kind: 'deletion', sentence: `Deleted ${files(m.count)} from locked folders` };
    case 'locked.files_restored':
      return { kind: 'deletion', sentence: `Restored ${files(m.count)} in locked folders` };
    case 'locked.files_purged':
      return {
        kind: 'deletion',
        sentence: `Removed ${files(m.count)} from locked folders for good${typeof m.bytes === 'number' ? ` (${formatBytes(m.bytes)})` : ''}`,
      };
    default:
      return { kind: 'other', sentence: event.type };
  }
}

/** "Chrome on Linux", or the command-line tool. */
export function deviceOf(userAgent: string | null): string | null {
  if (!userAgent) return null;
  if (userAgent.startsWith('memory-vault-cli')) return 'vault CLI';
  return deviceName(userAgent);
}
