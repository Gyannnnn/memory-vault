-- Storage page: what S3 reports about each account's objects, from the daily S3 Inventory.

-- One imported inventory report, per account: objects and bytes per kind of object and S3
-- access tier, plus older versions that Object Lock still keeps. "system" (database backups,
-- catalogues, reports) is shared by every account and repeated in each.
CREATE TABLE "storage_reports" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "taken_at" TIMESTAMPTZ(3) NOT NULL,
    "manifest_key" TEXT NOT NULL,
    "totals" JSONB NOT NULL,
    "imported_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
    CONSTRAINT "storage_reports_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "storage_reports_user_id_taken_at_key" ON "storage_reports"("user_id", "taken_at");
ALTER TABLE "storage_reports" ADD CONSTRAINT "storage_reports_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "storage_reports" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "storage_reports"
  USING (user_id = NULLIF(current_setting('app.user_id', true), '')::uuid)
  WITH CHECK (user_id = NULLIF(current_setting('app.user_id', true), '')::uuid);
