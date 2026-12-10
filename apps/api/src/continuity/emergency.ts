import {
  MAX_EMERGENCY_CONTACTS,
  type AddEmergencyContactRequest,
  type EmergencyCode,
  type EmergencyContactSummary,
  type EmergencyRequestSummary,
  type StepUpRequest,
  type UpdateEmergencyContactRequest,
} from '@memory-vault/shared';
import { audit, type RequestMeta } from '../auth/audit';
import { AuthService } from '../auth/service';
import type { AppContext } from '../context';
import { newId } from '../db';
import { conflict, HttpError, notFound } from '../http/errors';
import {
  emergencyCodeHash,
  generateEmergencyCode,
  normalizeEmergencyCode,
  requestState,
} from './emergency-state';

type EmergencyContext = Pick<AppContext, 'db' | 'redis' | 'keys' | 'env' | 'limits'>;

interface RequestRow {
  id: string;
  contactId: string;
  requestedAt: Date;
  opensAt: Date;
  allowedAt: Date | null;
  deniedAt: Date | null;
  endedAt: Date | null;
  userAgent: string | null;
}

const stepUpRequired = () =>
  new HttpError(403, 'step_up_required', 'Confirm with your password and a code first');

/** A short "Chrome on Linux" from a user agent, for the owner to recognise a request. */
function deviceOf(userAgent: string | null): string | null {
  if (!userAgent) return null;
  const browser = /Edg\//.test(userAgent)
    ? 'Edge'
    : /Chrome\//.test(userAgent)
      ? 'Chrome'
      : /Firefox\//.test(userAgent)
        ? 'Firefox'
        : /Safari\//.test(userAgent)
          ? 'Safari'
          : null;
  const system = /Android/.test(userAgent)
    ? 'Android'
    : /iPhone|iPad/.test(userAgent)
      ? 'iOS'
      : /Mac OS X/.test(userAgent)
        ? 'macOS'
        : /Windows/.test(userAgent)
          ? 'Windows'
          : /Linux/.test(userAgent)
            ? 'Linux'
            : null;
  return browser && system ? `${browser} on ${system}` : (browser ?? system);
}

/** The owner's side of emergency access: who may ask, and the answer to each request. */
export class EmergencyService {
  private readonly auth: AuthService;

  constructor(private readonly ctx: EmergencyContext) {
    this.auth = new AuthService(ctx);
  }

  private summary(request: RequestRow, contactName: string, now = new Date()): EmergencyRequestSummary {
    return {
      id: request.id,
      contactId: request.contactId,
      contactName,
      requestedAt: request.requestedAt.toISOString(),
      opensAt: request.opensAt.toISOString(),
      allowedAt: request.allowedAt?.toISOString() ?? null,
      deniedAt: request.deniedAt?.toISOString() ?? null,
      endedAt: request.endedAt?.toISOString() ?? null,
      state: requestState(request, now),
      device: deviceOf(request.userAgent),
    };
  }

  async list(userId: string): Promise<EmergencyContactSummary[]> {
    const now = new Date();
    const contacts = await this.ctx.db.emergencyContact.findMany({
      where: { userId },
      orderBy: { createdAt: 'asc' },
      include: {
        requests: { orderBy: { requestedAt: 'desc' }, take: 1 },
        _count: { select: { sessions: { where: { revokedAt: null, expiresAt: { gt: now } } } } },
      },
    });
    return contacts.map((contact) => ({
      id: contact.id,
      name: contact.name,
      waitDays: contact.waitDays,
      codeMadeAt: contact.codeMadeAt.toISOString(),
      createdAt: contact.createdAt.toISOString(),
      request: contact.requests[0] ? this.summary(contact.requests[0], contact.name, now) : null,
      sessions: contact._count.sessions,
    }));
  }

  private async contactOf(userId: string, contactId: string) {
    const contact = await this.ctx.db.emergencyContact.findFirst({ where: { id: contactId, userId } });
    if (!contact) throw notFound('Contact not found');
    return contact;
  }

  /** A fresh code, unused anywhere (a clash is astronomically unlikely, but checked). */
  private async freshCode(): Promise<{ code: string; hash: string }> {
    for (;;) {
      const code = generateEmergencyCode();
      const hash = emergencyCodeHash(normalizeEmergencyCode(code)!);
      if (!(await this.ctx.db.emergencyContact.findUnique({ where: { codeHash: hash } })))
        return { code, hash };
    }
  }

  async add(userId: string, input: AddEmergencyContactRequest, meta: RequestMeta): Promise<EmergencyCode> {
    await this.auth.verifyStepUp(userId, input.stepUp, meta);
    const count = await this.ctx.db.emergencyContact.count({ where: { userId } });
    if (count >= MAX_EMERGENCY_CONTACTS)
      throw conflict(`You can have at most ${MAX_EMERGENCY_CONTACTS} emergency contacts`);
    const { code, hash } = await this.freshCode();
    const waitDays = input.waitDays ?? 7;
    const contact = await this.ctx.db.emergencyContact.create({
      data: { id: newId(), userId, name: input.name, codeHash: hash, waitDays },
    });
    await audit(this.ctx.db, {
      userId,
      type: 'emergency.contact_added',
      meta,
      metadata: { contactName: contact.name, waitDays },
    });
    return { contactId: contact.id, name: contact.name, waitDays, code };
  }

  /** Renaming is free; a shorter wait gives access sooner, so it needs the password and a code. */
  async update(
    userId: string,
    contactId: string,
    input: UpdateEmergencyContactRequest,
    meta: RequestMeta,
  ): Promise<void> {
    const contact = await this.contactOf(userId, contactId);
    if (input.waitDays !== undefined && input.waitDays < contact.waitDays) {
      if (!input.stepUp) throw stepUpRequired();
      await this.auth.verifyStepUp(userId, input.stepUp, meta);
    }
    await this.ctx.db.emergencyContact.update({
      where: { id: contact.id },
      data: {
        ...(input.name !== undefined ? { name: input.name } : {}),
        ...(input.waitDays !== undefined ? { waitDays: input.waitDays } : {}),
      },
    });
    await audit(this.ctx.db, {
      userId,
      type: 'emergency.contact_changed',
      meta,
      metadata: {
        contactName: input.name ?? contact.name,
        ...(input.name !== undefined && input.name !== contact.name ? { was: contact.name } : {}),
        ...(input.waitDays !== undefined ? { waitDays: input.waitDays } : {}),
      },
    });
  }

  async remove(userId: string, contactId: string, meta: RequestMeta): Promise<void> {
    const contact = await this.contactOf(userId, contactId);
    // Their sessions go with the contact; sign them out first so their tokens stop at once.
    await this.auth.revokeEmergencySessions(userId, contact.id, 'emergency_contact_removed');
    await this.ctx.db.emergencyContact.delete({ where: { id: contact.id } });
    await audit(this.ctx.db, {
      userId,
      type: 'emergency.contact_removed',
      meta,
      metadata: { contactName: contact.name },
    });
  }

  /**
   * New codes for these contacts (for a new kit, or a lost letter): the old codes stop working,
   * and anyone signed in with them is signed out. The caller has checked the step-up.
   */
  async newCodes(userId: string, contactIds: string[], meta: RequestMeta): Promise<EmergencyCode[]> {
    const codes: EmergencyCode[] = [];
    for (const contactId of [...new Set(contactIds)]) {
      const contact = await this.contactOf(userId, contactId);
      const { code, hash } = await this.freshCode();
      await this.ctx.db.emergencyContact.update({
        where: { id: contact.id },
        data: { codeHash: hash, codeMadeAt: new Date() },
      });
      await this.auth.revokeEmergencySessions(userId, contact.id, 'emergency_code_changed');
      await audit(this.ctx.db, {
        userId,
        type: 'emergency.code_changed',
        meta,
        metadata: { contactName: contact.name },
      });
      codes.push({ contactId: contact.id, name: contact.name, waitDays: contact.waitDays, code });
    }
    return codes;
  }

  async newCode(
    userId: string,
    contactId: string,
    stepUp: StepUpRequest,
    meta: RequestMeta,
  ): Promise<EmergencyCode> {
    await this.contactOf(userId, contactId);
    await this.auth.verifyStepUp(userId, stepUp, meta);
    return (await this.newCodes(userId, [contactId], meta))[0]!;
  }

  private async requestOf(userId: string, requestId: string) {
    const request = await this.ctx.db.emergencyRequest.findFirst({
      where: { id: requestId, userId },
      include: { contact: { select: { name: true } } },
    });
    if (!request) throw notFound('Request not found');
    return request;
  }

  /** "No": the request closes, and the same code can ask again only after another wait. */
  async deny(userId: string, requestId: string, meta: RequestMeta): Promise<EmergencyRequestSummary> {
    const request = await this.requestOf(userId, requestId);
    if (requestState(request) !== 'waiting')
      throw conflict('Only a request that is still waiting can be declined; end access instead');
    const updated = await this.ctx.db.emergencyRequest.update({
      where: { id: request.id },
      data: { deniedAt: new Date() },
    });
    await audit(this.ctx.db, {
      userId,
      type: 'emergency.denied',
      meta,
      metadata: { contactName: request.contact.name },
    });
    return this.summary(updated, request.contact.name);
  }

  /** Opens a waiting request now, instead of at the end of the wait. */
  async allow(
    userId: string,
    requestId: string,
    stepUp: StepUpRequest,
    meta: RequestMeta,
  ): Promise<EmergencyRequestSummary> {
    const request = await this.requestOf(userId, requestId);
    if (requestState(request) !== 'waiting') throw conflict('This request is not waiting');
    await this.auth.verifyStepUp(userId, stepUp, meta);
    const updated = await this.ctx.db.emergencyRequest.update({
      where: { id: request.id },
      data: { allowedAt: new Date() },
    });
    await audit(this.ctx.db, {
      userId,
      type: 'emergency.allowed',
      meta,
      metadata: { contactName: request.contact.name },
    });
    return this.summary(updated, request.contact.name);
  }

  /** Takes access back: the request closes and their sessions are signed out. */
  async end(userId: string, requestId: string, meta: RequestMeta): Promise<EmergencyRequestSummary> {
    const request = await this.requestOf(userId, requestId);
    if (requestState(request) !== 'open') throw conflict('This request is not open');
    const updated = await this.ctx.db.emergencyRequest.update({
      where: { id: request.id },
      data: { endedAt: new Date() },
    });
    const sessions = await this.auth.revokeEmergencySessions(
      userId,
      request.contactId,
      'emergency_access_ended',
    );
    await audit(this.ctx.db, {
      userId,
      type: 'emergency.ended',
      meta,
      metadata: { contactName: request.contact.name, sessions },
    });
    return this.summary(updated, request.contact.name);
  }
}
