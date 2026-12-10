import { z } from 'zod';
import { stepUpRequest } from './auth';

/** A restore drill is due this long after the last one. */
export const DRILL_INTERVAL_DAYS = 365;
/** "Not now" on the drill reminder. */
export const DRILL_SNOOZE_DAYS = 7;
/** A kit older than this is worth making again. */
export const KIT_MAX_AGE_DAYS = 365;
/** How many originals the drill downloads and checks. */
export const DRILL_SAMPLE_SIZE = 25;
/** How many files the drill's sample export writes. */
export const DRILL_SAMPLE_EXPORT_FILES = 20;

export const EMERGENCY_WAIT_DAYS = [1, 3, 7, 14, 30] as const;
export const EMERGENCY_DEFAULT_WAIT_DAYS = 7;
export const MAX_EMERGENCY_CONTACTS = 5;

// ─── Restore drill ──────────────────────────────────────────────────────────

export const drillCheckIds = ['backup', 'catalogue', 'originals', 'integrity'] as const;
export type DrillCheckId = (typeof drillCheckIds)[number];
export type DrillCheckStatus = 'pending' | 'running' | 'ok' | 'warning' | 'failed';

export interface DrillCheck {
  id: DrillCheckId;
  status: DrillCheckStatus;
  /** One plain sentence: what was found. */
  detail: string | null;
  /** Counts and dates behind the sentence. */
  facts?: Record<string, string | number | boolean | null>;
}

export type DrillStatus = 'running' | 'passed' | 'warnings' | 'failed';

export const drillConfirmRequest = z.object({
  /** How the kit was checked: a recovery code typed from it, or just knowing where it is. */
  kit: z.enum(['code', 'location']),
  /** The sample export: files written and checked, or skipped (no folder access in this browser). */
  sampleExport: z.union([
    z.object({ files: z.number().int().min(0).max(1000), failed: z.number().int().min(0).max(1000) }),
    z.literal('skipped'),
  ]),
});
export type DrillConfirmRequest = z.infer<typeof drillConfirmRequest>;

export interface RestoreDrillSummary {
  id: string;
  startedAt: string;
  finishedAt: string | null;
  completedAt: string | null;
  status: DrillStatus;
  checks: DrillCheck[];
  confirmed: DrillConfirmRequest | null;
}

export const recoveryCodeCheckRequest = z.object({ code: z.string().trim().min(16).max(64) });
export interface RecoveryCodeCheckResponse {
  valid: boolean;
  /** Unused codes left. */
  left: number;
}

// ─── Export records ─────────────────────────────────────────────────────────

export const exportMethods = ['browser', 'cli'] as const;
export const exportFinishedRequest = z.object({
  files: z.number().int().min(0),
  bytes: z.number().int().min(0),
  failed: z.number().int().min(0),
  method: z.enum(exportMethods),
  /** The folder's name (a browser only sees that much), or the CLI's path. */
  folder: z.string().trim().max(500).default(''),
  /** A sample (the drill's), not everything. */
  sample: z.boolean().default(false),
});
export type ExportFinishedRequest = z.infer<typeof exportFinishedRequest>;

export interface ExportRecord {
  at: string;
  files: number;
  bytes: number;
  failed: number;
  method: (typeof exportMethods)[number];
  folder: string;
}

// ─── Emergency access ──────────────────────────────────────────────────────

export const emergencyContactName = z.string().trim().min(1).max(60);
export const emergencyWaitDays = z.number().int().min(1).max(30);

export const addEmergencyContactRequest = z.object({
  name: emergencyContactName,
  waitDays: emergencyWaitDays.default(EMERGENCY_DEFAULT_WAIT_DAYS),
  stepUp: stepUpRequest,
});
export type AddEmergencyContactRequest = z.input<typeof addEmergencyContactRequest>;

/** Renaming needs nothing more; a shorter wait needs the password and a code. */
export const updateEmergencyContactRequest = z
  .object({
    name: emergencyContactName.optional(),
    waitDays: emergencyWaitDays.optional(),
    stepUp: stepUpRequest.optional(),
  })
  .refine((value) => value.name !== undefined || value.waitDays !== undefined, {
    message: 'Nothing to change',
  });
export type UpdateEmergencyContactRequest = z.input<typeof updateEmergencyContactRequest>;

export const stepUpOnlyRequest = z.object({ stepUp: stepUpRequest });
export type StepUpOnlyRequest = z.input<typeof stepUpOnlyRequest>;

export type EmergencyRequestState = 'waiting' | 'open' | 'denied' | 'ended';

export interface EmergencyRequestSummary {
  id: string;
  contactId: string;
  contactName: string;
  requestedAt: string;
  opensAt: string;
  allowedAt: string | null;
  deniedAt: string | null;
  endedAt: string | null;
  state: EmergencyRequestState;
  /** Where the request came from, for the owner. */
  device: string | null;
}

export interface EmergencyContactSummary {
  id: string;
  name: string;
  waitDays: number;
  codeMadeAt: string;
  createdAt: string;
  /** Their latest request, if any. */
  request: EmergencyRequestSummary | null;
  /** Signed-in emergency sessions. */
  sessions: number;
}

/** A contact's code, shown once (when added, or made again). */
export interface EmergencyCode {
  contactId: string;
  name: string;
  waitDays: number;
  code: string;
}

/** `POST /v1/auth/emergency`. */
export const emergencyLoginRequest = z.object({
  code: z.string().trim().min(20).max(80),
  deviceName: z.string().trim().min(1).max(100),
});

/** Before access opens, or after the owner said no. */
export interface EmergencyWaiting {
  status: 'waiting' | 'declined';
  ownerName: string;
  contactName: string;
  requestedAt: string;
  /** Waiting: when access opens. Declined: when they may ask again. */
  opensAt: string;
}

// ─── The emergency kit ───────────────────────────────────────────────────────

export const makeKitRequest = z.object({
  /** New recovery codes for the kit (the old ones stop working). */
  recoveryCodes: z.boolean(),
  /** A letter with a new code for each of these contacts (their old codes stop working). */
  contactIds: z.array(z.uuid()).max(MAX_EMERGENCY_CONTACTS).default([]),
  stepUp: stepUpRequest.optional(),
});
export type MakeKitRequest = z.input<typeof makeKitRequest>;

export interface KitResponse {
  madeAt: string;
  recoveryCodes: string[] | null;
  letters: EmergencyCode[];
}

// ─── Status ─────────────────────────────────────────────────────────────────

export interface ContinuityStatus {
  library: { files: number; bytes: number };
  lastExport: ExportRecord | null;
  kit: {
    madeAt: string | null;
    /** Why it should be made again (empty: it's current). */
    outdated: string[];
  };
  drill: {
    last: RestoreDrillSummary | null;
    /** When the next one is due (now if never done). */
    dueAt: string;
    due: boolean;
    snoozedUntil: string | null;
    /** Due and not snoozed: show the reminder. */
    remind: boolean;
  };
  emergency: {
    contacts: EmergencyContactSummary[];
    /** Requests waiting for their date or open now. */
    active: EmergencyRequestSummary[];
  };
  /** For the kit's "if the app is gone" page. */
  storage: { bucket: string; region: string; userId: string; accountId: string | null };
  recoveryCodesLeft: number;
  /** Things that need the owner: the drill is due, the kit is out of date, a request is waiting. */
  attention: number;
}

/** What `/v1/auth/me` says about who is signed in. */
export type AccessInfo = { kind: 'owner' } | { kind: 'emergency'; contactName: string; ownerName: string };
