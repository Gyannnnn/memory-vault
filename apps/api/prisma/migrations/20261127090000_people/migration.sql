-- People (Phase 2, M4): faces with ArcFace fingerprints, people, and text read in photos. Additive only.

ALTER TABLE "assets" ADD COLUMN "analyzed_at" TIMESTAMPTZ(3);
ALTER TABLE "assets" ADD COLUMN "analysis_error" TEXT;
ALTER TABLE "assets" ADD COLUMN "text_score" REAL;
ALTER TABLE "assets" ADD COLUMN "ocr_text" TEXT;

CREATE TABLE "people" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "name" TEXT,
    "hidden" BOOLEAN NOT NULL DEFAULT false,
    "cover_face_id" UUID,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "people_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "people_name_length" CHECK ("name" IS NULL OR char_length("name") BETWEEN 1 AND 100)
);
CREATE INDEX "people_user_id_idx" ON "people"("user_id");

CREATE TABLE "faces" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "asset_id" UUID NOT NULL,
    "person_id" UUID,
    "x" REAL NOT NULL,
    "y" REAL NOT NULL,
    "w" REAL NOT NULL,
    "h" REAL NOT NULL,
    "score" REAL NOT NULL,
    "quality" REAL NOT NULL,
    "embedding" vector(512) NOT NULL,
    "assigned" TEXT NOT NULL DEFAULT 'auto',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "faces_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "faces_assigned" CHECK ("assigned" IN ('auto', 'user'))
);
CREATE INDEX "faces_asset_id_idx" ON "faces"("asset_id");
CREATE INDEX "faces_user_id_person_id_idx" ON "faces"("user_id", "person_id");
-- Nearest faces by cosine distance (ArcFace fingerprints are unit vectors).
CREATE INDEX "faces_embedding_idx" ON "faces" USING hnsw ("embedding" vector_cosine_ops);

CREATE TABLE "face_rejections" (
    "user_id" UUID NOT NULL,
    "face_id" UUID NOT NULL,
    "person_id" UUID NOT NULL,

    CONSTRAINT "face_rejections_pkey" PRIMARY KEY ("face_id", "person_id")
);

ALTER TABLE "people" ADD CONSTRAINT "people_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "people" ADD CONSTRAINT "people_cover_face_id_fkey" FOREIGN KEY ("cover_face_id") REFERENCES "faces"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "faces" ADD CONSTRAINT "faces_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "faces" ADD CONSTRAINT "faces_asset_id_fkey" FOREIGN KEY ("asset_id") REFERENCES "assets"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "faces" ADD CONSTRAINT "faces_person_id_fkey" FOREIGN KEY ("person_id") REFERENCES "people"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "face_rejections" ADD CONSTRAINT "face_rejections_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "face_rejections" ADD CONSTRAINT "face_rejections_face_id_fkey" FOREIGN KEY ("face_id") REFERENCES "faces"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "face_rejections" ADD CONSTRAINT "face_rejections_person_id_fkey" FOREIGN KEY ("person_id") REFERENCES "people"("id") ON DELETE CASCADE ON UPDATE CASCADE;

DO $$
DECLARE
  tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY['people', 'faces', 'face_rejections'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I
         USING (user_id = NULLIF(current_setting(''app.user_id'', true), '''')::uuid)
         WITH CHECK (user_id = NULLIF(current_setting(''app.user_id'', true), '''')::uuid)',
      tbl
    );
  END LOOP;
END $$;
