-- People: favourites, relationships, chosen covers, and "not the same person".

-- favorite_at: when the owner made them a favourite (null: not one).
-- relationships: labels the owner gave, e.g. Friend, Classmate (at most 8).
-- cover_chosen: the owner picked the cover face, so it is never replaced automatically.
ALTER TABLE "people"
    ADD COLUMN "favorite_at" TIMESTAMPTZ(3),
    ADD COLUMN "relationships" TEXT[] NOT NULL DEFAULT '{}',
    ADD COLUMN "cover_chosen" BOOLEAN NOT NULL DEFAULT false,
    ADD CONSTRAINT "people_relationships_max" CHECK (cardinality("relationships") <= 8);

-- Two people the owner said are different, so they aren't suggested as the same again.
-- Each pair is stored once, smaller id first.
CREATE TABLE "person_not_same" (
    "user_id" UUID NOT NULL,
    "person_id" UUID NOT NULL,
    "other_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
    CONSTRAINT "person_not_same_pkey" PRIMARY KEY ("person_id", "other_id"),
    CONSTRAINT "person_not_same_order" CHECK ("person_id" < "other_id")
);

CREATE INDEX "person_not_same_other_id_idx" ON "person_not_same"("other_id");

ALTER TABLE "person_not_same" ADD CONSTRAINT "person_not_same_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "person_not_same" ADD CONSTRAINT "person_not_same_person_id_fkey" FOREIGN KEY ("person_id") REFERENCES "people"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "person_not_same" ADD CONSTRAINT "person_not_same_other_id_fkey" FOREIGN KEY ("other_id") REFERENCES "people"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "person_not_same" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "person_not_same"
  USING (user_id = NULLIF(current_setting('app.user_id', true), '')::uuid)
  WITH CHECK (user_id = NULLIF(current_setting('app.user_id', true), '')::uuid);
