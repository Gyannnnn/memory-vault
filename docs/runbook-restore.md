# Restore runbook

What to do when something is lost. In every scenario the original files in S3 are the source of truth: the database is an index of them, and it can be rebuilt.

## What protects what

| Layer                                                                                     | Protects against                        | Where                                                           |
| ----------------------------------------------------------------------------------------- | --------------------------------------- | --------------------------------------------------------------- |
| S3 (11 nines durability, 3+ availability zones)                                           | Disk and hardware failure               | `users/{userId}/originals/…`                                    |
| S3 versioning + 30-day noncurrent retention                                               | Accidental overwrite or delete          | Older versions of the same key                                  |
| App IAM policy: deleting only adds a delete marker; versions can't be deleted             | A leaked app key wiping the archive     | `memory-vault-app` user                                         |
| S3 Object Lock, governance mode, 30 days (from M3)                                        | Anyone deleting a version early         | Every object version written since it was turned on             |
| Trash: 30 days in the app before anything is deleted                                      | Deleting the wrong photo                | Trash page; `assets.deleted_at`                                 |
| Object metadata on every original (`sha256`, `source`, `original-path`, `original-mtime`) | Losing the database                     | Each object's `x-amz-meta-*` headers                            |
| Nightly catalogue export                                                                  | Losing the database                     | `system/catalog/{userId}/latest.jsonl.gz` (+ dated copies)      |
| Nightly `pg_dump`                                                                         | Losing the database                     | `system/db-backups/daily/…`, `system/db-backups/monthly/…`      |
| Weekly integrity check                                                                    | Silent drift between database and S3    | `system/integrity/{date}.json`                                  |
| Optional cross-region replica                                                             | Losing a whole AWS region               | Second bucket (off by default; see the setup guide)             |
| Yearly restore drill                                                                      | Backups that wouldn't actually restore  | Settings › Backup & recovery › Restore drill; `system/drills/…` |
| Printed emergency kit                                                                     | Losing your password, phone or this app | On paper, somewhere safe                                        |
| Emergency access (opt-in)                                                                 | You being unable to get in yourself     | Settings › Backup & recovery › Emergency access                 |
| Locked folders: a printed recovery key per folder, and `folder.json` beside the files     | A forgotten passphrase; losing the app  | Printed key; `users/{userId}/locked/{folderId}/folder.json`     |

## 1. Restore the database from a backup

1. List backups (with an admin profile):

   ```bash
   aws s3 ls s3://BUCKET/system/db-backups/daily/ --profile <admin>
   ```

2. Download the newest:

   ```bash
   aws s3 cp s3://BUCKET/system/db-backups/daily/2026-11-24.dump ./vault.dump --profile <admin>
   ```

3. Restore into an empty database (local Docker shown; use the RDS endpoint in production):

   ```bash
   docker compose up -d postgres
   docker compose exec -T postgres dropdb -U vault --if-exists vault_restored
   docker compose exec -T postgres createdb -U vault vault_restored
   docker compose exec -T postgres pg_restore -U vault -d vault_restored --no-owner < vault.dump
   ```

4. Point `DATABASE_URL`/`DATABASE_MIGRATE_URL` at `vault_restored`, run `pnpm --filter @memory-vault/api db:migrate`, then `pnpm vault-admin integrity`. Place names are part of the dump; if a dump predates them, run `pnpm vault-admin load-places`.
5. Anything uploaded after the dump is picked up automatically: the integrity check lists it as "unrecorded in S3", and the S3 event consumer adopts originals from their own metadata. Old SQS messages are kept for 14 days.

## 2. Rebuild the index without any database backup

Every original carries its SHA-256, source and original path as object metadata, and the catalogue export lists every location of every file.

1. Start from an empty, migrated database (`pnpm --filter @memory-vault/api db:migrate`).
2. Find the user ID: it is the folder name under `users/` in the bucket.
3. Rebuild:

   ```bash
   pnpm vault-admin rebuild-index --user-id <uuid> --email you@example.com
   ```

   This re-creates the account with the same ID (new password, authenticator and recovery codes), adopts every original from its own metadata, then restores every other location from the newest catalogue export. Thumbnails are regenerated by the worker.

4. Run `pnpm vault-admin integrity` to confirm.
5. Load place names again (they are reference data, not in the catalogue): `pnpm vault-admin load-places`.

## 3. Recover a deleted or overwritten object

Within 30 days, an older version still exists:

```bash
aws s3api list-object-versions --bucket BUCKET --prefix users/{userId}/originals/ab/abcdef… --profile <admin>
aws s3api copy-object --bucket BUCKET --key users/{userId}/originals/ab/abcdef….jpg \
  --copy-source "BUCKET/users/{userId}/originals/ab/abcdef….jpg?versionId=VERSION" --profile <admin>
```

Removing a delete marker (`aws s3api delete-object … --version-id <marker-id>`) also brings the object back.

## 3b. Recover a file deleted from Trash

Something deleted from Trash (after its 30 days, or with **Delete now**) still exists as an older version for 30 more days.

**If you still have the file**, the easiest way is to upload it again: **Upload anyway** in the browser, or `pnpm vault upload <source> --include-deleted`.

**Otherwise:**

1. Find its SHA-256. Each one is recorded when it is deleted:

   ```bash
   docker compose exec postgres psql -U vault -d vault \
     -c "SELECT original_name, sha256, purged_at FROM deleted_content ORDER BY purged_at DESC LIMIT 20;"
   ```

   The same name and SHA-256 are in the `asset.purged` events in `audit_events`.

2. Remove the delete marker on the original, with your admin profile (the app's key can't):

   ```bash
   aws s3api list-object-versions --bucket BUCKET \
     --prefix users/{userId}/originals/ab/abcdef… --profile <admin>
   # In "DeleteMarkers", the one with "IsLatest": true:
   aws s3api delete-object --bucket BUCKET --key users/{userId}/originals/ab/abcdef….jpg \
     --version-id <marker VersionId> --profile <admin>
   ```

3. Let the app adopt it again. This re-adds anything in the bucket that the index is missing, makes its previews again, and clears its "deleted by you" record:

   ```bash
   pnpm vault-admin rebuild-index --user-id {userId}
   ```

   If the last nightly catalogue still listed it as being in Trash, it comes back in Trash: restore it from there.

## 4. Export everything

In the app (Chrome or Edge): **Settings › Backup & recovery › Export to a drive**, or **Export everything** in the side menu. Choose a folder on the drive. Each file is written once, in the first folder it was found in, and checked against its SHA-256. Running it again carries on where it left off. Afterwards, `pnpm vault export` into the same folder adds the other locations as hard links and sets the file dates (browsers can't).

While the API runs, `pnpm vault export /path/to/folder` does all of this for you: every original in its original folders, with its name and date, each checked against its SHA-256, plus a `catalogue.json` and a README. It resumes if interrupted.

Without the app, from S3 alone: originals are named by content hash. To get the original folder layout and names back:

```bash
aws s3 cp s3://BUCKET/system/catalog/{userId}/latest.jsonl.gz . --profile <admin>
aws s3 sync s3://BUCKET/users/{userId}/originals/ ./originals --profile <admin>
gunzip -c latest.jsonl.gz | tail -n +2 | python3 -c '
import json, os, shutil, sys
for line in sys.stdin:
    item = json.loads(line)
    source = os.path.join("originals", item["s3Key"].split("/originals/", 1)[1])
    for location in item["locations"]:
        target = os.path.join("export", location)
        os.makedirs(os.path.dirname(target), exist_ok=True)
        shutil.copy2(source, target)
'
```

Files with `takenAt` and `origins[].modifiedAt` keep their original timestamps in the catalogue if you need to restore them with `touch -d`.

Locked folders are written encrypted, under `Locked folders (encrypted)/` in an export. Section 8 decrypts them.

## 5. Check health at any time

```bash
pnpm vault-admin integrity      # database ↔ S3, both directions
pnpm vault report --verify      # every scanned source file ↔ S3, with safe-to-delete lists
```

## 6. The yearly restore drill

The app reminds you once a year (a banner above Photos, and a dot on Settings). **Settings › Backup & recovery › Start drill** takes about 10 minutes of your time:

1. **Automatic checks**, on the worker:
   - last night's database backup is restored into a scratch database and compared with the library;
   - the newest catalogue is read;
   - 25 random originals are downloaded and checked byte for byte;
   - the weekly integrity report is read.

   They take longer on a slow line, since the whole backup and about 80 MB of originals are downloaded. `pnpm vault-admin restore-drill` runs the same checks in a terminal.

2. **Your kit:** type one recovery code from the printed kit. It's checked, not used up.
3. **A small export:** 20 random files to a folder you choose, each checked.

If a check fails or warns, its line says what is wrong:

- **A backup or catalogue more than 2 days old:** the nightly job hasn't run. The worker runs whatever it missed when it starts, so start the app (`pnpm dev`) and run the drill again.
- **Files missing from the backup:** run `pnpm vault-admin backup`, then the drill again.
- **An original that doesn't match:** run `pnpm vault-admin integrity`, then recover the object from its versions (section 3).

The drill rehearses sections 1 and 4 every year. Section 2 is worth reading through at the same time.

## 7. Emergency access

For someone you trust to see and download your library if you can't. It is off until you add a contact.

- **You:** under **Settings › Backup & recovery › Emergency access**, add the person and choose a waiting period (1–30 days, default 7); this needs your password and a code. Their code is shown once: copy it, or print their letter (the kit can include one for each contact). **New code…** makes a new one and the old one stops working.
- **They:** open the app's `/emergency` page and type the code. The request waits for the waiting period. You see a banner on every page and can **Deny** it, **Allow now**, or later **End access**, each after your password and a code.
- **What they get:** a view-only app. They can browse, search, download and export everything. They can't change, delete, share or upload anything, or see your settings or activity, and every step they take is in your Activity under their name.
- **Until the app is deployed** it only works where the app runs, on this laptop, and you are told in the app, not by email. If the app is gone, the kit's "If the app is gone" page and section 4 get the files back from S3.

## 8. Locked folders

A locked folder's files are encrypted in your browser before they are uploaded. S3, the database, the backups and exports hold only ciphertext, apart from folder names. Two things open a folder: its passphrase and its recovery key (`MVRK-…`, printed when you made the folder). **Without one of them, nobody can open it, you included: there is no reset.**

- **Forgot the passphrase:** type the recovery key into the folder's passphrase box (case and spaces don't matter). Then use the folder's menu › **Change passphrase**.
- **Lost the recovery key, still know the passphrase:** open the folder, then menu › **New recovery key**, and print it. The old key stops working.
- **Database lost:** `pnpm vault-admin rebuild-index` (section 2) also restores locked folders and their files, from each folder's `folder.json` and each file's header in S3. Files that were in Recently deleted come back as ordinary files, because that is kept only in the database.
- **A file deleted from a locked folder by mistake:** it stays in that folder's **Recently deleted** for 30 days. After that it is removed like a Trash item, and its S3 versions stay for 30 more days (section 3b, with the key under `users/{userId}/locked/`).
- **The app is gone:** decrypt an export, or a copy of the bucket:

  ```bash
  pnpm vault decrypt "/path/to/export/Locked folders (encrypted)"
  # or, from S3 alone:
  aws s3 sync s3://BUCKET/users/{userId}/locked/ ./locked --profile <admin>
  pnpm vault decrypt ./locked
  ```

  It asks for each folder's passphrase or recovery key (press Enter to skip one). It writes the files, with their names and dates, into a `Decrypted` folder inside each folder, and checks each against its SHA-256. Running it again carries on, and anything that fails is listed in `decrypt-problems.txt`. The README in an export describes the format fully, so the files can be decrypted even without this code.
