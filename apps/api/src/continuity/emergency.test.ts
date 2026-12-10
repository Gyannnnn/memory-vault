import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ContinuityStatus, EmergencyCode } from '@memory-vault/shared';
import { bearer, createHarness, PASSWORD, signUp, type Harness, type SignedInUser } from '../../test/helpers';
import { emergencyMayRequest } from '../http/auth-middleware';

let harness: Harness;
let user: SignedInUser;
let codesUsed = 0;
const api = () => request(harness.app);
const DAY = 24 * 3600 * 1000;
const stepUp = () => ({ password: PASSWORD, recoveryCode: user.recoveryCodes[codesUsed++]! });

async function addContact(name = 'Asha', waitDays = 7): Promise<EmergencyCode> {
  const added = await api()
    .post('/v1/continuity/emergency/contacts')
    .set(bearer(user.accessToken))
    .send({ name, waitDays, stepUp: stepUp() })
    .expect(201);
  return added.body as EmergencyCode;
}

const ask = (code: string) => api().post('/v1/auth/emergency').send({ code, deviceName: 'Their phone' });

const status = async () =>
  (await api().get('/v1/continuity').set(bearer(user.accessToken)).expect(200)).body as ContinuityStatus;

/** Moves a request's dates as if time had passed. */
async function age(contactId: string, change: { opensAt?: Date; deniedAt?: Date; endedAt?: Date }) {
  const latest = await harness.owner.emergencyRequest.findFirstOrThrow({
    where: { contactId },
    orderBy: { requestedAt: 'desc' },
  });
  await harness.owner.emergencyRequest.update({ where: { id: latest.id }, data: change });
  return latest.id;
}

/** Asks, then lets the whole wait pass: the contact is signed in. */
async function openAccess(code: EmergencyCode) {
  await ask(code.code).expect(202);
  await age(code.contactId, { opensAt: new Date(Date.now() - 1000) });
  const signedIn = await ask(code.code).expect(200);
  return signedIn.body as { accessToken: string; refreshToken: string; sessionId: string };
}

beforeAll(async () => {
  harness = await createHarness();
});
afterAll(async () => {
  await harness.close();
});
beforeEach(async () => {
  await harness.reset();
  codesUsed = 0;
  user = await signUp(harness, 'owner@example.com');
});

describe('emergency contacts', () => {
  it('need the password and a code to add; the code is shown once', async () => {
    await api()
      .post('/v1/continuity/emergency/contacts')
      .set(bearer(user.accessToken))
      .send({ name: 'Asha', waitDays: 7, stepUp: { password: 'wrong', recoveryCode: user.recoveryCodes[0] } })
      .expect(403);
    const code = await addContact();
    expect(code.code).toMatch(/^MVEA(-[0-9A-HJKMNP-TV-Z]{5}){5}$/);
    const { emergency } = await status();
    expect(emergency.contacts).toHaveLength(1);
    expect(emergency.contacts[0]).toMatchObject({ name: 'Asha', waitDays: 7, request: null, sessions: 0 });
    expect(JSON.stringify(emergency)).not.toContain(code.code.slice(5));
  });

  it('can be renamed freely, but a shorter wait needs the password and a code', async () => {
    const code = await addContact('Asha', 14);
    const path = `/v1/continuity/emergency/contacts/${code.contactId}`;
    await api()
      .patch(path)
      .set(bearer(user.accessToken))
      .send({ name: 'Asha Rao', waitDays: 30 })
      .expect(204);
    const refused = await api().patch(path).set(bearer(user.accessToken)).send({ waitDays: 3 });
    expect(refused.status).toBe(403);
    expect(refused.body.error.code).toBe('step_up_required');
    await api().patch(path).set(bearer(user.accessToken)).send({ waitDays: 3, stepUp: stepUp() }).expect(204);
    expect((await status()).emergency.contacts[0]).toMatchObject({ name: 'Asha Rao', waitDays: 3 });
  });
});

describe('asking for access', () => {
  it('waits, can be declined, can ask again after another wait, then opens', async () => {
    const code = await addContact();
    const unknown = await ask('MVEA-00000-00000-00000-00000-00000');
    expect(unknown.status).toBe(401);

    const waiting = await ask(code.code.toLowerCase().replace(/-/g, ' ')).expect(202);
    expect(waiting.body).toMatchObject({ status: 'waiting', ownerName: user.email, contactName: 'Asha' });
    expect(Date.parse(waiting.body.opensAt) - Date.now()).toBeGreaterThan(6.9 * DAY);
    // Asking again is the same request.
    expect((await ask(code.code).expect(202)).body.requestedAt).toBe(waiting.body.requestedAt);

    const owner = await status();
    expect(owner.emergency.active).toHaveLength(1);
    expect(owner.emergency.active[0]).toMatchObject({ contactName: 'Asha', state: 'waiting' });
    expect(owner.attention).toBe(3); // kit, drill and this request
    const activity = await api().get('/v1/activity?group=signins').set(bearer(user.accessToken));
    expect(activity.body.items.map((item: { type: string }) => item.type)).toContain('emergency.requested');

    const requestId = owner.emergency.active[0]!.id;
    const denied = await api()
      .post(`/v1/continuity/emergency/requests/${requestId}/deny`)
      .set(bearer(user.accessToken))
      .expect(200);
    expect(denied.body.state).toBe('denied');

    const declined = await ask(code.code).expect(403);
    expect(declined.body.error.code).toBe('emergency_declined');
    expect(Date.parse(declined.body.error.details.opensAt) - Date.now()).toBeGreaterThan(6.9 * DAY);

    // A week after the "no", the same code can ask again: a new wait starts.
    await age(code.contactId, { deniedAt: new Date(Date.now() - 8 * DAY) });
    const again = await ask(code.code).expect(202);
    expect(again.body.requestedAt).not.toBe(waiting.body.requestedAt);

    await age(code.contactId, { opensAt: new Date(Date.now() - 1000) });
    const signedIn = await ask(code.code).expect(200);
    const me = await api().get('/v1/auth/me').set(bearer(signedIn.body.accessToken)).expect(200);
    expect(me.body.access).toEqual({ kind: 'emergency', contactName: 'Asha', ownerName: user.email });

    const sessions = await api().get('/v1/auth/sessions').set(bearer(user.accessToken)).expect(200);
    expect(sessions.body.sessions.map((session: { deviceName: string }) => session.deviceName)).toContain(
      'Emergency access · Asha',
    );
  });

  it('opens at once when the owner allows it (with the password and a code)', async () => {
    const code = await addContact();
    await ask(code.code).expect(202);
    const requestId = (await status()).emergency.active[0]!.id;
    await api()
      .post(`/v1/continuity/emergency/requests/${requestId}/allow`)
      .set(bearer(user.accessToken))
      .send({ stepUp: { password: 'wrong', recoveryCode: user.recoveryCodes[0] } })
      .expect(403);
    await api()
      .post(`/v1/continuity/emergency/requests/${requestId}/allow`)
      .set(bearer(user.accessToken))
      .send({ stepUp: stepUp() })
      .expect(200);
    await ask(code.code).expect(200);
  });

  it('is limited per address', async () => {
    for (let attempt = 0; attempt < 10; attempt += 1)
      await ask('MVEA-00000-00000-00000-00000-00000').expect(401);
    await ask('MVEA-00000-00000-00000-00000-00000').expect(429);
  });
});

/** Every route that changes something, from the route files themselves, with where each is mounted. */
function mutatingRoutes(): { method: string; path: string }[] {
  const src = join(dirname(fileURLToPath(import.meta.url)), '..');
  const mounts: Record<string, string> = {
    'auth/routes.ts': '/v1/auth',
    'uploads/routes.ts': '/v1/uploads',
    'downloads/routes.ts': '/v1/downloads',
    'sharing/routes.ts': '/v1/shares',
    'continuity/routes.ts': '/v1/continuity',
    'locked/routes.ts': '/v1/locked',
    'library/routes.ts': '/v1',
  };
  // Reached without a session at all, so emergency access changes nothing there.
  const open = [/^\/v1\/auth\/(login|refresh|emergency)/, /^\/v1\/shares\/:token/];
  const files = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter(
    (file) => file.endsWith('.ts') && !file.endsWith('.test.ts'),
  );
  const routes: { method: string; path: string }[] = [];
  for (const file of files) {
    const text = readFileSync(join(src, file), 'utf8');
    const found = [...text.matchAll(/router\.(post|put|patch|delete)\(\s*'([^']*)'/g)];
    if (!found.length) continue;
    const mount = mounts[relative(src, join(src, file))];
    if (mount === undefined) throw new Error(`${file} has routes: add where it is mounted to this test`);
    for (const [, method, path] of found) {
      const full = `${mount}${path === '/' ? '' : path}`;
      if (!open.some((pattern) => pattern.test(full)))
        routes.push({ method: method!.toUpperCase(), path: full });
    }
  }
  // Signing out ends the session the sweep uses: last.
  return routes.sort((a, b) => Number(a.path.endsWith('/logout')) - Number(b.path.endsWith('/logout')));
}

describe('emergency access is view-only', () => {
  it('reads the library, but changes nothing and sees none of the owner’s private pages', async () => {
    const code = await addContact();
    const contact = await openAccess(code);
    const as = bearer(contact.accessToken);

    for (const path of ['/v1/auth/me', '/v1/people', '/v1/albums', '/v1/export'])
      await api().get(path).set(as).expect(200);
    for (const path of [
      '/v1/activity',
      '/v1/shares',
      '/v1/continuity',
      '/v1/auth/sessions',
      '/v1/auth/passkeys',
      '/v1/me',
      '/v1/processing/pending?source=laptop:test',
    ]) {
      const refused = await api().get(path).set(as);
      expect(refused.status, path).toBe(403);
    }

    const routes = mutatingRoutes();
    expect(routes.length).toBeGreaterThan(40);
    let allowed = 0;
    for (const route of routes) {
      const path = route.path.replace(/:\w+/g, randomUUID());
      const answer = await api()[route.method.toLowerCase() as 'post'](path).set(as).send({});
      if (emergencyMayRequest(route.method, route.path)) {
        allowed += 1;
        expect(answer.status, `${route.method} ${route.path}`).not.toBe(403);
      } else {
        expect(answer.status, `${route.method} ${route.path}`).toBe(403);
        expect(answer.body.error.message).toBe('Emergency access is view-only');
      }
    }
    // A zip of what they see, and signing out (last: it ends this session).
    expect(allowed).toBe(2);
    await api().get('/v1/auth/me').set(as).expect(401);
  });

  it('is named in the owner’s activity for what it does', async () => {
    const code = await addContact('Asha');
    const contact = await openAccess(code);
    await api().get('/v1/export?limit=10').set(bearer(contact.accessToken)).expect(200);
    await api().get('/v1/export?limit=10').set(bearer(user.accessToken)).expect(200);

    const exports = await harness.owner.auditEvent.findMany({
      where: { userId: user.userId, type: 'export.started' },
      orderBy: { createdAt: 'asc' },
    });
    expect(exports).toHaveLength(2);
    expect(exports[0]!.metadata).toMatchObject({
      emergency: { contactId: code.contactId, contactName: 'Asha' },
    });
    expect(exports[1]!.metadata).not.toHaveProperty('emergency');
  });

  it('stays view-only after a refresh, and stops when the owner ends it', async () => {
    const code = await addContact();
    const contact = await openAccess(code);
    const refreshed = await api()
      .post('/v1/auth/refresh')
      .send({ refreshToken: contact.refreshToken })
      .expect(200);
    await api().post('/v1/albums').set(bearer(refreshed.body.accessToken)).send({ name: 'x' }).expect(403);

    const requestId = (await status()).emergency.active[0]!.id;
    const ended = await api()
      .post(`/v1/continuity/emergency/requests/${requestId}/end`)
      .set(bearer(user.accessToken))
      .expect(200);
    expect(ended.body.state).toBe('ended');
    await api().get('/v1/people').set(bearer(refreshed.body.accessToken)).expect(401);
    await api().post('/v1/auth/refresh').send({ refreshToken: refreshed.body.refreshToken }).expect(401);
    // Ending is a "no" too: asking again has to wait.
    await ask(code.code).expect(403);
  });

  it('stops when the code is replaced or the contact removed', async () => {
    const code = await addContact();
    const contact = await openAccess(code);
    const fresh = await api()
      .post(`/v1/continuity/emergency/contacts/${code.contactId}/code`)
      .set(bearer(user.accessToken))
      .send({ stepUp: stepUp() })
      .expect(200);
    expect(fresh.body.code).not.toBe(code.code);
    await ask(code.code).expect(401);
    await api().get('/v1/people').set(bearer(contact.accessToken)).expect(401);

    // The new code: its request is still open, so it signs in; removing the contact ends that.
    const again = await ask(fresh.body.code).expect(200);
    await api()
      .delete(`/v1/continuity/emergency/contacts/${code.contactId}`)
      .set(bearer(user.accessToken))
      .expect(204);
    await api().get('/v1/people').set(bearer(again.body.accessToken)).expect(401);
    await ask(fresh.body.code).expect(401);
    expect((await status()).emergency.contacts).toEqual([]);
  });

  it("is per account: someone else can't see or answer the owner's contacts", async () => {
    const code = await addContact();
    await ask(code.code).expect(202);
    const requestId = (await status()).emergency.active[0]!.id;
    const bob = await signUp(harness, 'bob@example.com');
    const bobStatus = (await api().get('/v1/continuity').set(bearer(bob.accessToken)).expect(200))
      .body as ContinuityStatus;
    expect(bobStatus.emergency.contacts).toEqual([]);
    await api()
      .post(`/v1/continuity/emergency/requests/${requestId}/deny`)
      .set(bearer(bob.accessToken))
      .expect(404);
    await api()
      .delete(`/v1/continuity/emergency/contacts/${code.contactId}`)
      .set(bearer(bob.accessToken))
      .expect(404);
    await api()
      .patch(`/v1/continuity/emergency/contacts/${code.contactId}`)
      .set(bearer(bob.accessToken))
      .send({ name: 'Mine now' })
      .expect(404);
  });

  it('puts letter codes in a kit behind one check, replacing the old codes', async () => {
    const asha = await addContact('Asha');
    const ravi = await addContact('Ravi', 14);
    await api()
      .post('/v1/continuity/kit')
      .set(bearer(user.accessToken))
      .send({ recoveryCodes: false, contactIds: [asha.contactId] })
      .expect(403);
    const kit = await api()
      .post('/v1/continuity/kit')
      .set(bearer(user.accessToken))
      .send({ recoveryCodes: false, contactIds: [asha.contactId, ravi.contactId], stepUp: stepUp() })
      .expect(200);
    expect(kit.body.recoveryCodes).toBeNull();
    expect(kit.body.letters.map((letter: EmergencyCode) => [letter.name, letter.waitDays])).toEqual([
      ['Asha', 7],
      ['Ravi', 14],
    ]);
    await ask(asha.code).expect(401);
    await ask(kit.body.letters[0].code).expect(202);
    expect((await status()).kit.outdated).toEqual([]);

    const bob = await signUp(harness, 'bob@example.com');
    await api()
      .post('/v1/continuity/kit')
      .set(bearer(bob.accessToken))
      .send({
        recoveryCodes: false,
        contactIds: [ravi.contactId],
        stepUp: { password: PASSWORD, recoveryCode: bob.recoveryCodes[0] },
      })
      .expect(404);
  });
});
