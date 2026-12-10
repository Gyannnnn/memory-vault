-- Account continuity: the emergency kit, the yearly restore drill and emergency access.

-- kit_made_at: when the owner last made (printed) an emergency kit; no secret is kept.
-- drill_snoozed_until: "Not now" on the restore-drill reminder.
ALTER TABLE "user_settings"
    ADD COLUMN "kit_made_at" TIMESTAMPTZ(3),
    ADD COLUMN "drill_snoozed_until" TIMESTAMPTZ(3);

-- One restore drill: automatic checks against the backups, then the owner's own steps.
CREATE TABLE "restore_drills" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "started_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
    "finished_at" TIMESTAMPTZ(3),
    "status" TEXT NOT NULL DEFAULT 'running',
    "checks" JSONB NOT NULL DEFAULT '[]',
    "confirmed" JSONB,
    "completed_at" TIMESTAMPTZ(3),
    CONSTRAINT "restore_drills_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "restore_drills_status" CHECK ("status" IN ('running', 'passed', 'warnings', 'failed'))
);

CREATE INDEX "restore_drills_user_id_started_at_idx" ON "restore_drills"("user_id", "started_at" DESC);
ALTER TABLE "restore_drills" ADD CONSTRAINT "restore_drills_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "restore_drills" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "restore_drills"
  USING (user_id = NULLIF(current_setting('app.user_id', true), '')::uuid)
  WITH CHECK (user_id = NULLIF(current_setting('app.user_id', true), '')::uuid);

-- Someone the owner trusts to see the vault if something happens to them. Their code is
-- random (125 bits) and shown once; only its SHA-256 is kept, and it is looked up by that,
-- before anyone is signed in (like share links and sessions, so no row-level security).
CREATE TABLE "emergency_contacts" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "code_hash" TEXT NOT NULL,
    "wait_days" INTEGER NOT NULL DEFAULT 7,
    "code_made_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
    CONSTRAINT "emergency_contacts_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "emergency_contacts_wait_days" CHECK ("wait_days" BETWEEN 1 AND 30)
);

CREATE UNIQUE INDEX "emergency_contacts_code_hash_key" ON "emergency_contacts"("code_hash");
CREATE INDEX "emergency_contacts_user_id_idx" ON "emergency_contacts"("user_id");
ALTER TABLE "emergency_contacts" ADD CONSTRAINT "emergency_contacts_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- A contact asking for access. It opens at opens_at (or when the owner allows it early)
-- unless the owner says no; the owner can end it at any time.
CREATE TABLE "emergency_requests" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "contact_id" UUID NOT NULL,
    "requested_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
    "opens_at" TIMESTAMPTZ(3) NOT NULL,
    "allowed_at" TIMESTAMPTZ(3),
    "denied_at" TIMESTAMPTZ(3),
    "ended_at" TIMESTAMPTZ(3),
    "ip_address" TEXT,
    "user_agent" TEXT,
    CONSTRAINT "emergency_requests_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "emergency_requests_contact_id_requested_at_idx" ON "emergency_requests"("contact_id", "requested_at" DESC);
CREATE INDEX "emergency_requests_user_id_idx" ON "emergency_requests"("user_id");
ALTER TABLE "emergency_requests" ADD CONSTRAINT "emergency_requests_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "emergency_requests" ADD CONSTRAINT "emergency_requests_contact_id_fkey" FOREIGN KEY ("contact_id") REFERENCES "emergency_contacts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- A session opened with an emergency code: view-only, and gone with its contact.
ALTER TABLE "sessions" ADD COLUMN "emergency_contact_id" UUID;
CREATE INDEX "sessions_emergency_contact_id_idx" ON "sessions"("emergency_contact_id");
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_emergency_contact_id_fkey" FOREIGN KEY ("emergency_contact_id") REFERENCES "emergency_contacts"("id") ON DELETE CASCADE ON UPDATE CASCADE;
