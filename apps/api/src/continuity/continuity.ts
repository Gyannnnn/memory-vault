import { GetCallerIdentityCommand, STSClient } from '@aws-sdk/client-sts';
import {
  DRILL_INTERVAL_DAYS,
  DRILL_SNOOZE_DAYS,
  KIT_MAX_AGE_DAYS,
  type ContinuityStatus,
  type DrillCheck,
  type DrillConfirmRequest,
  type DrillStatus,
  type ExportFinishedRequest,
  type ExportRecord,
  type KitResponse,
  type RecoveryCodeCheckResponse,
  type RestoreDrillSummary,
  type StepUpRequest,
} from '@memory-vault/shared';
import { audit, type RequestMeta } from '../auth/audit';
import { consume } from '../auth/rate-limits';
import { normalizeRecoveryCode, verifySecret } from '../auth/secrets';
import { AuthService } from '../auth/service';
import type { AppContext } from '../context';
import { newId, withUser, type Prisma } from '../db';
import { conflict, HttpError, notFound } from '../http/errors';
import { pendingChecks } from './drill';
import { EmergencyService } from './emergency';

const DAY = 24 * 60 * 60 * 1000;
/**
 * A drill whose checks haven't finished after this long has stopped (the worker restarted, or
 * the laptop was off): it shows as failed and a new one can start. On a slow home line the
 * checks can take an hour or two (the whole backup and the sample originals are downloaded).
 */
const DRILL_STUCK_MS = 3 * 60 * 60 * 1000;
const DRILL_STOPPED =
  'Stopped before it finished: the worker was restarted or the computer was off. Start the checks again.';

let accountId: Promise<string | null> | undefined;

/** The AWS account the bucket is in, for the kit (asked once; null against a local S3). */
function awsAccountId(ctx: Pick<AppContext, 'env'>): Promise<string | null> {
  if (ctx.env.S3_ENDPOINT || ctx.env.NODE_ENV === 'test') return Promise.resolve(null);
  accountId ??= new STSClient({
    region: ctx.env.AWS_REGION,
    credentials: {
      accessKeyId: ctx.env.AWS_ACCESS_KEY_ID,
      secretAccessKey: ctx.env.AWS_SECRET_ACCESS_KEY,
    },
  })
    .send(new GetCallerIdentityCommand({}))
    .then((identity) => identity.Account ?? null)
    .catch(() => {
      accountId = undefined; // ask again next time
      return null;
    });
  return accountId;
}

interface DrillRow {
  id: string;
  startedAt: Date;
  finishedAt: Date | null;
  completedAt: Date | null;
  status: string;
  checks: Prisma.JsonValue;
  confirmed: Prisma.JsonValue;
}

export function drillSummary(row: DrillRow, now = Date.now()): RestoreDrillSummary {
  const checks = row.checks as unknown as DrillCheck[];
  const stopped = !row.finishedAt && now - row.startedAt.getTime() > DRILL_STUCK_MS;
  return {
    id: row.id,
    startedAt: row.startedAt.toISOString(),
    finishedAt: row.finishedAt?.toISOString() ?? null,
    completedAt: row.completedAt?.toISOString() ?? null,
    status: stopped ? 'failed' : (row.status as DrillStatus),
    checks: stopped
      ? checks.map((check) =>
          check.status === 'running' ? { ...check, status: 'failed', detail: DRILL_STOPPED } : check,
        )
      : checks,
    confirmed: (row.confirmed as DrillConfirmRequest | null) ?? null,
  };
}

/**
 * Account continuity: can the owner (or someone they trust) get everything back? Tracks
 * exports, the printed kit, the yearly restore drill and emergency access.
 */
export class ContinuityService {
  private readonly auth: AuthService;
  readonly emergency: EmergencyService;

  constructor(private readonly ctx: AppContext) {
    this.auth = new AuthService(ctx);
    this.emergency = new EmergencyService(ctx);
  }

  async status(userId: string): Promise<ContinuityStatus> {
    const now = new Date();
    const [library, settings, drills, lastExport, contacts, codes, accountIdValue] = await Promise.all([
      withUser(this.ctx.db, userId, (tx) =>
        tx.asset.aggregate({
          where: { status: 'verified', deletedAt: null },
          _count: true,
          _sum: { sizeBytes: true },
        }),
      ),
      withUser(this.ctx.db, userId, (tx) => tx.userSettings.findUnique({ where: { userId } })),
      withUser(this.ctx.db, userId, (tx) =>
        tx.restoreDrill.findMany({ orderBy: { startedAt: 'desc' }, take: 20 }),
      ),
      this.lastExport(userId),
      this.emergency.list(userId),
      this.ctx.db.recoveryCode.findMany({ where: { userId }, select: { createdAt: true, usedAt: true } }),
      awsAccountId(this.ctx),
    ]);

    const kitMadeAt = settings?.kitMadeAt ?? null;
    const outdated: string[] = [];
    if (kitMadeAt) {
      if (now.getTime() - kitMadeAt.getTime() > KIT_MAX_AGE_DAYS * DAY)
        outdated.push('It is over a year old');
      if (codes.some((code) => code.createdAt > kitMadeAt))
        outdated.push('Your recovery codes changed since');
      for (const contact of contacts) {
        if (new Date(contact.createdAt) > kitMadeAt) outdated.push(`${contact.name} was added since`);
        else if (new Date(contact.codeMadeAt) > kitMadeAt)
          outdated.push(`${contact.name}’s code changed since`);
      }
    }

    const last = drills[0] ? drillSummary(drills[0]) : null;
    const lastCompleted = drills.find((drill) => drill.completedAt);
    const dueAt = lastCompleted?.completedAt
      ? new Date(lastCompleted.completedAt.getTime() + DRILL_INTERVAL_DAYS * DAY)
      : now;
    const due = dueAt <= now;
    const snoozedUntil =
      settings?.drillSnoozedUntil && settings.drillSnoozedUntil > now ? settings.drillSnoozedUntil : null;
    const inProgress = Boolean(last && !last.completedAt && now.getTime() - Date.parse(last.startedAt) < DAY);
    const remind = due && !snoozedUntil && !inProgress;

    const active = contacts
      .map((contact) => contact.request)
      .filter((request) => request && (request.state === 'waiting' || request.state === 'open'))
      .map((request) => request!);

    return {
      library: { files: library._count, bytes: Number(library._sum.sizeBytes ?? 0) },
      lastExport,
      kit: { madeAt: kitMadeAt?.toISOString() ?? null, outdated },
      drill: {
        last,
        dueAt: dueAt.toISOString(),
        due,
        snoozedUntil: snoozedUntil?.toISOString() ?? null,
        remind,
      },
      emergency: { contacts, active },
      storage: {
        bucket: this.ctx.env.S3_BUCKET,
        region: this.ctx.env.AWS_REGION,
        userId,
        accountId: accountIdValue,
      },
      recoveryCodesLeft: codes.filter((code) => !code.usedAt).length,
      attention:
        (remind ? 1 : 0) +
        (!kitMadeAt || outdated.length ? 1 : 0) +
        active.filter((request) => request.state === 'waiting').length,
    };
  }

  private async lastExport(userId: string): Promise<ExportRecord | null> {
    const events = await this.ctx.db.auditEvent.findMany({
      where: { userId, type: 'export.finished' },
      orderBy: { createdAt: 'desc' },
      take: 20,
    });
    for (const event of events) {
      const data = event.metadata as Partial<ExportFinishedRequest>;
      if (data.sample) continue;
      return {
        at: event.createdAt.toISOString(),
        files: data.files ?? 0,
        bytes: data.bytes ?? 0,
        failed: data.failed ?? 0,
        method: data.method ?? 'cli',
        folder: data.folder ?? '',
      };
    }
    return null;
  }

  async recordExport(userId: string, input: ExportFinishedRequest, meta: RequestMeta): Promise<void> {
    await audit(this.ctx.db, {
      userId,
      type: 'export.finished',
      meta,
      metadata: { ...input },
    });
  }

  /**
   * A kit: new recovery codes and new letter codes for the chosen contacts, behind one
   * password-and-code check. The plain codes are returned once and never kept.
   */
  async makeKit(
    userId: string,
    input: { recoveryCodes: boolean; contactIds?: string[]; stepUp?: StepUpRequest | undefined },
    meta: RequestMeta,
  ): Promise<KitResponse> {
    const contactIds = input.contactIds ?? [];
    const secrets = input.recoveryCodes || contactIds.length > 0;
    if (secrets) {
      if (!input.stepUp)
        throw new HttpError(403, 'step_up_required', 'Confirm with your password and a code first');
      // Every contact must be the owner's before anything changes.
      const owned = await this.ctx.db.emergencyContact.count({ where: { userId, id: { in: contactIds } } });
      if (owned !== new Set(contactIds).size) throw notFound('Contact not found');
      await this.auth.verifyStepUp(userId, input.stepUp, meta);
    }
    const recoveryCodes = input.recoveryCodes ? await this.auth.generateRecoveryCodes(userId) : null;
    const letters = contactIds.length ? await this.emergency.newCodes(userId, contactIds, meta) : [];
    const madeAt = new Date();
    await withUser(this.ctx.db, userId, (tx) =>
      tx.userSettings.upsert({
        where: { userId },
        create: { userId, kitMadeAt: madeAt },
        update: { kitMadeAt: madeAt },
      }),
    );
    await audit(this.ctx.db, {
      userId,
      type: 'continuity.kit_made',
      meta,
      metadata: { recoveryCodes: Boolean(recoveryCodes), letters: letters.map((letter) => letter.name) },
    });
    return { madeAt: madeAt.toISOString(), recoveryCodes, letters };
  }

  /** Is this one of the owner's recovery codes? Checked, not used up: for the restore drill. */
  async checkRecoveryCode(userId: string, code: string): Promise<RecoveryCodeCheckResponse> {
    await consume(this.ctx.limits.recoveryCheckByUser, userId);
    const codes = await this.ctx.db.recoveryCode.findMany({ where: { userId, usedAt: null } });
    const normalized = normalizeRecoveryCode(code);
    for (const candidate of codes)
      if (await verifySecret(candidate.hash, normalized)) return { valid: true, left: codes.length };
    return { valid: false, left: codes.length };
  }

  // ─── Restore drill ─────────────────────────────────────────────────────────

  async startDrill(userId: string): Promise<RestoreDrillSummary> {
    if (!this.ctx.jobs) throw new HttpError(503, 'unavailable', 'The worker queue is not connected');
    const running = await withUser(this.ctx.db, userId, (tx) =>
      tx.restoreDrill.findFirst({
        where: { finishedAt: null, startedAt: { gt: new Date(Date.now() - DRILL_STUCK_MS) } },
        orderBy: { startedAt: 'desc' },
      }),
    );
    if (running) return drillSummary(running);
    const drill = await withUser(this.ctx.db, userId, (tx) =>
      tx.restoreDrill.create({
        data: { id: newId(), userId, checks: pendingChecks() as unknown as Prisma.InputJsonArray },
      }),
    );
    await this.ctx.jobs.drill(userId, drill.id);
    return drillSummary(drill);
  }

  async latestDrill(userId: string): Promise<RestoreDrillSummary | null> {
    const drill = await withUser(this.ctx.db, userId, (tx) =>
      tx.restoreDrill.findFirst({ orderBy: { startedAt: 'desc' } }),
    );
    return drill ? drillSummary(drill) : null;
  }

  /** The owner's own steps are done: the drill counts, and the next one is due in a year. */
  async completeDrill(
    userId: string,
    drillId: string,
    input: DrillConfirmRequest,
    meta: RequestMeta,
  ): Promise<RestoreDrillSummary> {
    const drill = await withUser(this.ctx.db, userId, (tx) =>
      tx.restoreDrill.findFirst({ where: { id: drillId } }),
    );
    if (!drill) throw notFound('Drill not found');
    if (!drill.finishedAt) throw conflict('The automatic checks have not finished yet');
    if (drill.completedAt) return drillSummary(drill);
    const updated = await withUser(this.ctx.db, userId, async (tx) => {
      await tx.userSettings.upsert({
        where: { userId },
        create: { userId, drillSnoozedUntil: null },
        update: { drillSnoozedUntil: null },
      });
      return tx.restoreDrill.update({
        where: { id: drill.id },
        data: { confirmed: input, completedAt: new Date() },
      });
    });
    await audit(this.ctx.db, {
      userId,
      type: 'continuity.drill_completed',
      meta,
      metadata: {
        status: drill.status,
        kit: input.kit,
        sampleExport: input.sampleExport === 'skipped' ? 'skipped' : { ...input.sampleExport },
      },
    });
    return drillSummary(updated);
  }

  async snoozeDrill(userId: string): Promise<{ snoozedUntil: string }> {
    const until = new Date(Date.now() + DRILL_SNOOZE_DAYS * DAY);
    await withUser(this.ctx.db, userId, (tx) =>
      tx.userSettings.upsert({
        where: { userId },
        create: { userId, drillSnoozedUntil: until },
        update: { drillSnoozedUntil: until },
      }),
    );
    return { snoozedUntil: until.toISOString() };
  }
}
