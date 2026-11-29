-- Trips (Phase 2, M4): albums made from runs of photos taken far from home.

-- A trip is an album the nightly job fills. Its times are wall-clock (like assets.local_at).
-- name_kept: the owner renamed it, so recomputing never renames it back.
-- dismissed_at: the owner deleted it; the row stays (empty) so the same trip isn't made again.
ALTER TABLE "albums"
    ADD COLUMN "kind" TEXT NOT NULL DEFAULT 'album' CHECK ("kind" IN ('album', 'trip')),
    ADD COLUMN "trip_start" TIMESTAMP(3),
    ADD COLUMN "trip_end" TIMESTAMP(3),
    ADD COLUMN "name_kept" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN "dismissed_at" TIMESTAMPTZ(3),
    ADD CONSTRAINT "albums_trip_times" CHECK ("kind" = 'album' OR ("trip_start" IS NOT NULL AND "trip_end" IS NOT NULL));

CREATE INDEX "albums_user_id_kind_idx" ON "albums"("user_id", "kind");

-- Per-person settings. home_place_id: where "away" is measured from (null: the place with
-- the most photos).
CREATE TABLE "user_settings" (
    "user_id" UUID NOT NULL,
    "home_place_id" INTEGER,
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
    CONSTRAINT "user_settings_pkey" PRIMARY KEY ("user_id")
);

ALTER TABLE "user_settings" ADD CONSTRAINT "user_settings_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "user_settings" ADD CONSTRAINT "user_settings_home_place_id_fkey" FOREIGN KEY ("home_place_id") REFERENCES "places"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "user_settings" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "user_settings"
  USING (user_id = NULLIF(current_setting('app.user_id', true), '')::uuid)
  WITH CHECK (user_id = NULLIF(current_setting('app.user_id', true), '')::uuid);
