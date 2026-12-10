-- Locked folders: end-to-end encrypted. Everything about the files except their sizes is
-- encrypted by the owner's browser; the server can't read the files, their names or dates.

CREATE TYPE "LockedFileStatus" AS ENUM ('uploading', 'stored');

-- The name is in plain text (the create dialog says so). The key bundle is the folder key,
-- wrapped by the passphrase and by the recovery key. key_verifier is the SHA-256 of a value
-- derived from the folder key: changes that need the key must show that value.
CREATE TABLE "locked_folders" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "bundle" JSONB NOT NULL,
    "key_verifier" TEXT NOT NULL,
    "bundle_changed_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
    "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
    "deleted_at" TIMESTAMPTZ(3),
    CONSTRAINT "locked_folders_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "locked_folders_user_id_idx" ON "locked_folders"("user_id");
ALTER TABLE "locked_folders" ADD CONSTRAINT "locked_folders_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- One encrypted file. tag is an HMAC of the content under the folder key: the same content
-- twice in a folder is stored once, and the tag says nothing about what it is.
CREATE TABLE "locked_files" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "folder_id" UUID NOT NULL,
    "tag" TEXT NOT NULL,
    "size_bytes" BIGINT NOT NULL,
    "object_bytes" BIGINT NOT NULL,
    "wrapped_key" TEXT NOT NULL,
    "meta" TEXT NOT NULL,
    "s3_key" TEXT NOT NULL,
    "s3_upload_id" TEXT,
    "part_count" INTEGER NOT NULL,
    "s3_checksum_sha256" TEXT,
    "s3_version_id" TEXT,
    "thumb_key" TEXT,
    "thumb_bytes" INTEGER,
    "thumb_sha256" TEXT,
    "status" "LockedFileStatus" NOT NULL DEFAULT 'uploading',
    "expires_at" TIMESTAMPTZ(3) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT now(),
    "stored_at" TIMESTAMPTZ(3),
    "last_seen_in_s3_at" TIMESTAMPTZ(3),
    "deleted_at" TIMESTAMPTZ(3),
    CONSTRAINT "locked_files_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "locked_files_folder_id_tag_key" ON "locked_files"("folder_id", "tag");
CREATE INDEX "locked_files_user_id_status_idx" ON "locked_files"("user_id", "status");
ALTER TABLE "locked_files" ADD CONSTRAINT "locked_files_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
-- A folder is removed only after its files are: never silently with them.
ALTER TABLE "locked_files" ADD CONSTRAINT "locked_files_folder_id_fkey" FOREIGN KEY ("folder_id") REFERENCES "locked_folders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "locked_folders" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "locked_folders"
  USING (user_id = NULLIF(current_setting('app.user_id', true), '')::uuid)
  WITH CHECK (user_id = NULLIF(current_setting('app.user_id', true), '')::uuid);

ALTER TABLE "locked_files" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "locked_files"
  USING (user_id = NULLIF(current_setting('app.user_id', true), '')::uuid)
  WITH CHECK (user_id = NULLIF(current_setting('app.user_id', true), '')::uuid);
