import { newId, type Db, type Prisma, type Tx } from '../db';

export interface RequestMeta {
  ip?: string | undefined;
  userAgent?: string | undefined;
  /** Set when someone with emergency access did it: the log names them. */
  emergencyContactId?: string | null | undefined;
}

export type AuditType =
  | 'auth.login'
  | 'auth.login_failed'
  | 'auth.recovery_code_used'
  | 'auth.refresh_reuse_detected'
  | 'auth.session_revoked'
  | 'auth.totp_enrolled'
  | 'auth.recovery_codes_generated'
  | 'auth.passkey_added'
  | 'auth.passkey_removed'
  | 'user.created'
  | 'asset.trashed'
  | 'asset.restored'
  | 'asset.purge_requested'
  | 'asset.purged'
  | 'share.created'
  | 'share.revoked'
  | 'share.opened'
  | 'share.unlock_failed'
  | 'share.downloaded'
  | 'download.zip'
  | 'download.original'
  | 'export.started'
  | 'export.finished'
  | 'continuity.kit_made'
  | 'continuity.drill_completed'
  | 'emergency.contact_added'
  | 'emergency.contact_changed'
  | 'emergency.contact_removed'
  | 'emergency.code_changed'
  | 'emergency.requested'
  | 'emergency.allowed'
  | 'emergency.denied'
  | 'emergency.ended'
  | 'locked.folder_created'
  | 'locked.folder_renamed'
  | 'locked.passphrase_changed'
  | 'locked.recovery_key_changed'
  | 'locked.folder_deleted'
  | 'locked.folder_restored'
  | 'locked.files_deleted'
  | 'locked.files_restored'
  | 'locked.files_purged';

export async function audit(
  db: Db | Tx,
  event: { userId?: string | null; type: AuditType; meta?: RequestMeta; metadata?: Prisma.InputJsonObject },
): Promise<void> {
  let metadata = event.metadata ?? {};
  const contactId = event.meta?.emergencyContactId;
  if (contactId) {
    const contact = await db.emergencyContact.findUnique({
      where: { id: contactId },
      select: { name: true },
    });
    metadata = { ...metadata, emergency: { contactId, contactName: contact?.name ?? null } };
  }
  await db.auditEvent.create({
    data: {
      id: newId(),
      userId: event.userId ?? null,
      type: event.type,
      ipAddress: event.meta?.ip ?? null,
      userAgent: event.meta?.userAgent?.slice(0, 500) ?? null,
      metadata,
    },
  });
}
