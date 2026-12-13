# Architecture

```
            ┌──────────────┐   presigned PUTs (SHA-256 checked by S3)    ┌──────────────────────────┐
 vault CLI ─┤  API (Express)├──────────── never carries file bytes ────▶│ S3 bucket (ap-south-1)    │
 web/mobile │  stateless    │◀───────── ObjectCreated events ──── SQS ──┤ users/{id}/originals/…    │
            └──────┬────────┘                                           │ users/{id}/thumbs/…       │
                   │ Prisma (app role, row-level security)              │ users/{id}/inbox/…        │
              ┌────▼─────┐      ┌────────┐      ┌───────────────┐       │ system/…                  │
              │ Postgres │      │ Redis  │◀────▶│ Worker        │──────▶└──────────────────────────┘
              │ +pgvector│      │ BullMQ │      │ ingest, S3     │  thumbnails, backups, catalogue
              └──────────┘      └────────┘      │ events, upkeep │
                                                └───────────────┘
```

## Principles

- **The bucket is the source of truth.** Originals are stored once per user under a content-addressed key and carry their SHA-256, source and original path as metadata. The database is an index that can be rebuilt from the bucket (`vault-admin rebuild-index`).
- **File bytes never pass through the API.** Clients upload straight to S3 with presigned URLs. Each URL signs the expected SHA-256, so S3 itself rejects corrupted bytes. Multipart uploads sign a checksum per part, and the composite checksum is compared after completion.
- **Nothing is skipped silently.** Every scanned file ends in exactly one state (uploaded, already stored, awaiting review, skipped by you, excluded, failed, not yet attempted). The reconciliation report asserts that the counts add up.
- **Sources are read-only.** The source reader has no write operations (enforced by a test). The adb wrapper allows only `find`, `stat`, `sha256sum`, `df`, `getprop` and `pull -a`. Workers mount sources read-only.
- **Tenant isolation twice.** Every library query runs inside `withUser`, which sets `app.user_id` for the transaction, and Postgres row-level security restricts the app's role to that user's rows.

## Storage layout

| Key                                                   | Contents                                                   | Storage class                       |
| ----------------------------------------------------- | ---------------------------------------------------------- | ----------------------------------- |
| `users/{userId}/originals/{sha[0:2]}/{sha256}.{ext}`  | Untouched originals                                        | Intelligent-Tiering (instant tiers) |
| `users/{userId}/thumbs/{sha256}/{sm,md,lg}.webp`      | 400/1080/2048 px previews, metadata stripped               | Intelligent-Tiering                 |
| `users/{userId}/streams/{sha256}/{360,720,1080}p.mp4` | Video renditions for streaming (fragmented MP4, HLS)       | Intelligent-Tiering                 |
| `users/{userId}/streams/{sha256}/motion.mp4`          | A motion photo's clip, H.264                               | Intelligent-Tiering                 |
| `users/{userId}/inbox/…`                              | Files dropped in directly; indexed and moved by the worker | —                                   |
| `users/{userId}/locked/{folderId}/folder.json`        | A locked folder's name and wrapped key (its key bundle)    | Intelligent-Tiering                 |
| `users/{userId}/locked/{folderId}/{fileId}.mvlk`      | A locked file, encrypted in the browser (MVLK1)            | Intelligent-Tiering                 |
| `users/{userId}/locked/{folderId}/{fileId}.thumb`     | Its thumbnail, encrypted with the file's key               | Intelligent-Tiering                 |
| `system/db-backups/{daily,monthly}/…`                 | `pg_dump` custom-format backups                            | Intelligent-Tiering                 |
| `system/catalog/{userId}/…jsonl.gz`                   | Every file, its locations and origins                      | Intelligent-Tiering                 |
| `system/integrity/{date}.json`                        | Weekly database ↔ S3 check results                         | Intelligent-Tiering                 |
| `system/drills/{userId}/{date}-{drillId}.json`        | Restore drill reports                                      | Intelligent-Tiering                 |
| `system/inventory/{bucket}/vault-daily/…`             | Daily S3 Inventory reports, written by S3                  | As S3 writes them                   |

## Data model

- **Identity** (no row-level security, because sign-in must find users): `users`, `password_credentials`, `totp_credentials` (secret encrypted with AES-256-GCM), `recovery_codes` (argon2id), `passkeys`, `sessions` + `refresh_tokens` (single-use, reuse revokes the session), `audit_events`, `share_links` (a visitor's link is looked up by its token before anyone is known; every owner query filters on `user_id`), and `emergency_contacts` + `emergency_requests` (looked up by an emergency code before anyone is signed in, the same way).
- **Library** (row-level security on `user_id`): `assets` (one per unique content per user), `file_entries` (an asset placed in a folder; an asset can appear in many), `folders` (tree under a per-user root), `asset_origins` (every source path it was found at), `derivatives`, `upload_sessions`, `usage_snapshots`, `albums` + `album_items` (an album is one you made or a trip), `deleted_content` (content deleted for good), `duplicate_dismissals`, `people`, `faces` (512-d embeddings, HNSW cosine index), `face_rejections`, `user_settings`, `restore_drills`, `storage_reports` (an account's share of each S3 Inventory report), `locked_folders` + `locked_files` (only names, sizes and ciphertext: see Locked folders).
- **Reference data** (no user data, read-only for the app role): `places`, GeoNames "cities1000" (CC BY 4.0), loaded with `pnpm vault-admin load-places`.

## Browsing (Phase 2)

- **Capture time.** `assets.local_at` is the wall-clock time a photo was taken (EXIF time with its offset, or the owner's time zone when that is all there is). A trigger keeps it current, so the timeline groups by the day the photo was actually taken wherever it was taken.
- **Places.** The nearest GeoNames place within about 150 km of a photo's GPS position, found inside Postgres (pgvector nearest-neighbour on unit vectors). Coordinates are never sent to an online geocoder.
- **Search.** `assets.search_tsv` holds the file name, place, every original path (so folder names like WhatsApp or Screenshots match), camera and kind. Triggers on `assets` and `asset_origins` keep it current. Queries match word prefixes ("kora" finds Koraput) plus a trigram match on file names; filters cover type, dates, place, camera, source and map area.
- **Map.** MapLibre with OpenFreeMap vector tiles when the browser has WebGL2. Without it (graphics acceleration off, or a lost graphics context that isn't back within 4 s), or when the vector style or tile index doesn't download within 15 s, Leaflet draws the same clusters (supercluster) on OpenStreetMap's raster tiles. The viewer's place map is a still picture made of those tiles. Only tile requests for the area shown leave the browser; no photo or position is sent.
- **Media links.** Thumbnails and originals are fetched straight from S3 with presigned GET links. They are signed against the start of the hour, so the same image keeps the same link for an hour and the browser cache works, and expire within three hours.
- **Endpoints.** `GET /v1/timeline` (months with per-day counts, so the web app lays out the whole timeline before loading it), `/v1/timeline/{YYYY-MM}`, `/v1/assets` (search, keyset pages), `/v1/assets/{id}`, `/v1/search/facets`, `/v1/search/explore` (people, places, years and collections with a cover photo, recent uploads), `/v1/folders[/{id}]`, `/v1/map/points`, `/v1/memories/on-this-day`.

## Sign-in

| Path                                | Needs                          | Notes                                                            |
| ----------------------------------- | ------------------------------ | ---------------------------------------------------------------- |
| Passkey (fingerprint/face, YubiKey) | A registered authenticator     | Primary on web and mobile (Phase 2/3); bound to the app's domain |
| Password + TOTP                     | Password and authenticator app | CLI sign-in in Phase 1                                           |
| Recovery code                       | One of 10 printed codes        | Works without password, phone or email; each code works once     |

Access tokens are EdDSA JWTs valid for 10 minutes. Refresh tokens rotate on every use and are stored only as hashes. Signing a device out takes effect immediately.

## Video, motion photos, downloads (Phase 2, M2)

- **Streaming versions.** A `transcode` job (after ingest; `vault-admin transcode-backfill` for older videos) makes 360p, 720p and 1080p H.264/AAC renditions, named by their short side and never larger than the original. One ffmpeg run decodes once, applies rotation and tone-maps HDR (PQ, HLG) to BT.709 after shrinking. Threads are capped so 4K HDR fits the Docker VM's memory, and ffmpeg runs at low CPU priority. Each rendition is a single fragmented MP4 that its HLS playlist addresses by byte range; the playlist, bandwidth and codecs are kept on the derivative row (`details`).
- **Playback.** `GET /v1/assets/{id}/stream.m3u8` lists the renditions; `/stream/{quality}.m3u8` returns a rendition's playlist with a presigned link to its file, which the player reads by range straight from S3 (the bucket's CORS rule allows it). The web player is Vidstack with hls.js bundled (never loaded from a CDN) and no Cast button. Until a stream exists, the original plays.
- **Queue order.** Transcode-queue priorities: 1 motion clips (seconds each), 2 videos with a local copy, 3 videos that must be downloaded. The worker looks for a local copy at each of the file's origins (laptop mount, `staging/{device}-{label}/`) before downloading.
- **Motion photos.** The clip Samsung and Google append to a photo is found by its own `ftyp` box, measured by walking the MP4's top-level boxes (so a HEIC image or Samsung's trailer around it doesn't matter), and turned into an H.264 clip of up to 720p.
- **Downloads.** Originals download under their own names (a presigned link with `Content-Disposition: attachment`). Zips of chosen files or a folder are prepared with `POST /v1/downloads` (files checked against the caller's library), then streamed by `GET /v1/downloads/{id}` straight from S3. The zip writer stores rather than compresses, so the exact size is known up front and sent as `Content-Length` (real progress in the browser). Zip64 takes over where needed, and a file that isn't its recorded size cuts the download off rather than leaving a corrupt archive.
- **Uploads from the browser.** The web app uses the same upload API as the CLI. Each file is hashed in a Web Worker (hash-wasm, streaming); known content only gets its location recorded; new files go to S3 through presigned requests (parts with their own SHA-256). Choosing a file again after a reload continues from the parts S3 already has. Files are recorded under the source `web:browser`.
- **Export.** `vault export <folder>` writes every original back into its source folders with its name and date (extra locations as hard links), checks each against its SHA-256, resumes with range requests, and adds `catalogue.json` and a README. It reads `GET /v1/export` (the library a page at a time, with presigned links).

## Organise, share and protect (Phase 2, M3)

- **Favourites and albums.** `assets.favorite_at`; `albums` and `album_items` hold references, never files, so a photo can be in any number of albums and deleting an album leaves its photos alone. Every list goes through the same `visible()` condition, so trashed items never count or show.
- **Trash.** Moving to Trash sets `assets.deleted_at`. The nightly `trash-purge` job (03:30 India time), or "Delete now" (`purge_requested_at`), deletes what is due: each S3 object (original, previews, streams) gets a delete marker, the original first, so if S3 refuses nothing of the item is touched and the reason is kept in `purge_error`. Then the rows go and `deleted_content` records the content. The versions stay recoverable for 30 more days: Object Lock (governance, 30 days) stops early deletion and the `expire-old-versions` rule removes them later ([setup](setup/phase-2-aws-setup.md), [recovery](runbook-restore.md#3b-recover-a-file-deleted-from-trash)).
- **Deleted content stays deleted.** `POST /v1/uploads/check` also answers `trashed` and `deleted`. The CLI records such files as "In your Trash" or "Deleted by you" and uploads them again only with `--include-deleted`; the browser offers "Upload anyway". Uploading on purpose clears the record. The nightly catalogue carries Trash state, favourites and albums, so `rebuild-index` restores them.
- **Share links.** A link covers a photo, an album or a folder subtree. Its token is 32 random bytes; the table keeps its SHA-256 for lookups and an AES-256-GCM copy so the owner can copy it again. Passwords are argon2id; the right one gives a 12-hour HMAC-signed session bound to the link and its password, kept by the web app in an httpOnly cookie scoped to that link's gateway path (`/api/share/{token}`), which never carries the owner's tokens. The public API (`/v1/public/shares/{token}/…`) reads with the owner's row-level security and checks every asset against the link's scope in SQL. It shows capture dates and previews only (no places, camera details, folder paths, or names unless downloads are allowed), gives one answer for unknown, expired and turned-off links, rate-limits per address and per password guess, and ties zips made through a link to that link.
- **Near-duplicates.** `GET /v1/duplicates` groups visible photos (and videos within a second of the same length) by the 64-bit perceptual hash. The hash is cut into 7 bands, so any pair within 6 bits shares a band (pigeonhole); candidates are compared with integer popcounts, joined with union-find, then split around centres taken best copy first (most pixels, then largest file), so every member is within 6 bits of the copy it is grouped with. About 0.2 s for 20,000 items. "Not duplicates" stores the pairs in `duplicate_dismissals`.
- **Activity.** `audit_events` also records Trash, restores and deletions, links (made, opened at most hourly per visitor, turned off, wrong passwords, downloads), zip and original downloads (originals go through a logged redirect, `GET /v1/assets/{id}/original`) and exports. `GET /v1/activity` pages the caller's own events by time.

## People, text in photos and trips (Phase 2, M4)

- **Local ML, nothing leaves the laptop.** `services/face-worker` runs in the `ml` container: InsightFace buffalo_l (SCRFD detection at 640 px, ArcFace 512-d embeddings) and CLIP ViT-B/32 through onnxruntime, plus RapidOCR (PP-OCR, English). Models are downloaded once into the `models` volume and checked against pinned SHA-256s; the service then runs with `ML_OFFLINE=1`, onnxruntime and Hugging Face telemetry off, and the telemetry host pointed at 127.0.0.1. Memory is capped at 1.5 GB, 4 threads, 2 photos at a time. The buffalo_l models are licensed for non-commercial use only (see Decisions).
- **Analysis.** Each new photo is queued on `analyze` after ingest; `vault-admin analyze-backfill` queues existing ones, newest first. The worker sends the ML service the original from a local copy when there is one (resized to 2,048 px), otherwise the 2,048 px preview from S3, and gets back faces (box, landmarks, detection score, quality from size, score and sharpness, embedding), a text-likeness score and, for text-like photos only, the OCR text (long, thin images in pieces no more than 3:1, since OCR scales the short side up to 736 px). Faces go in `faces`; text in `assets.ocr_text`. A photo whose job runs out of attempts gets `analysis_error`, and `analyze-backfill` retries it.
- **People.** A good new face (quality ≥ 0.25) joins a person when at least 3 of its 10 nearest assigned faces belong to them with similarity ≥ 0.55, unless you said it isn't them. The nightly `people-cluster` job (04:00 India time) groups the rest: a 20-nearest-neighbour graph from pgvector (edges ≥ 0.5), Chinese Whispers, then groups whose mean faces are at least 0.7 alike are combined (bursts of near-identical photos otherwise split one person into many: each copy's nearest neighbours are copies of itself), groups of 3 or more become people, and a group whose average face is within 0.6 of someone you named or hid joins them. People you have made your own (named, hidden, a favourite, given a relationship or a cover you chose) and faces you placed are never regrouped; "Not this person" is stored in `face_rejections` and always respected. Face circles in the app are CSS crops of the existing 1,080 px preview, so no face images are stored; they load only near the screen. A person's cover is the face you chose, else their best avatar: quality × size on that preview (up to 160 px) × alone in the photo (1, 0.85 with one other, 0.6 in a group) × not cut off at an edge × similarity to their average face. People whose average faces are at least 0.5 alike are suggested on a person's page as maybe the same person (often a side view); merging is yours to do, and "Not the same" is kept in `person_not_same`. Favourites and relationships (up to 8 labels) are columns on `people`. The nightly catalogue records each photo's named people and face boxes.
- **Text in photos.** `ocr_text` is part of the search document at weight B (after names and places), so searching "invoice" or a PNR finds the receipt or ticket. The viewer shows the text under "Text in the photo".
- **Trips.** The nightly `trips` job (04:15) walks each library in time order from home (`user_settings.home_place_id`, else the place with the most photos): photos more than 100 km away form a trip until a photo at home or a week with no photo away, together with photos from the same camera taken during it that have no location. A trip needs 5 items, 2 of them located. Each becomes an album of kind `trip` named after its main one or two places and its months, matched to the existing trip album sharing the most time with it, so ids, links and covers hold. A name you give it is kept (`name_kept`); a trip you delete is kept empty (`dismissed_at`) so it isn't made again; a renamed trip that no longer happens becomes an ordinary album. Trips aren't in the catalogue's album list, since they are found again after a rebuild.

## Account continuity (Phase 2, M5)

- **Status.** `GET /v1/continuity` gathers everything for Settings › Backup & recovery:
  - **Library:** its size.
  - **Last export:** the newest `export.finished` audit event. Both the browser and `vault export` record one with `POST /v1/continuity/exports`.
  - **Kit:** when it was made, and why it's out of date (over a year old, recovery codes or a contact's code changed since, or a contact added since).
  - **Drill:** the last run, its result, when the next is due, and any snooze.
  - **Emergency access:** contacts and their open requests.
  - **For the kit's "if the app is gone" page:** the bucket, region and AWS account (asked once with STS).
- **Export in the browser.** `apps/web/src/lib/export/engine.ts` writes to a folder chosen with the File System Access API (Chrome, Edge).
  - **Layout:** shared with the CLI (`packages/shared/src/export-layout.ts`). Each file goes once, under its first location; the others are listed in `catalogue.json`.
  - **Writing a file:** it is streamed from its presigned link through the browser's writable stream, which keeps it in a temporary file until it is closed. It is hashed on the way (hash-wasm), and the stream is closed only when the size and SHA-256 match; otherwise it is aborted and removed. A bad hash is retried 3 times, then reported.
  - **Resume:** a file already there at the right size is kept, and a different file at the same path is listed in `export-problems.txt`, never overwritten.
  - **Dates:** browsers can't set file dates; `vault export` run into the same folder sets them and adds the other locations as hard links.
- **Restore drill.** `POST /v1/continuity/drills` queues `restore-drill` on the maintenance queue. The worker saves each check (ok, warning or failed, with facts) as it goes and writes the report to S3:
  1. **Backup:** the newest `system/db-backups/daily/*.dump` must be under 2 days old. It is `pg_restore`d (tables and rows only) into a throwaway `vault_drill_*` database, which is dropped after. Every file recorded up to the backup's newest must be in it.
  2. **Catalogue:** the newest catalogue must be under 2 days old and list every file recorded before it.
  3. **Originals:** 25 random originals (photos up to 10 MB, one video up to 50 MB, every source) are downloaded and SHA-256 checked.
  4. **Integrity:** the weekly report must be under 8 days old and healthy.

  The owner's own steps follow: a recovery code checked without using it up (`POST /v1/continuity/recovery-code/check`, 5 tries per 15 minutes), and a 20-file sample export. Finishing records `completed_at`, and the next drill is due a year later. Checks unfinished after 3 hours are shown as stopped (the worker restarted or the laptop was off), and a new drill can start.

- **Emergency access.** A contact's code is 125 random bits (`MVEA-XXXXX-…`), shown once, stored as a SHA-256 and looked up by it.
  - **Asking:** `POST /v1/auth/emergency` (rate-limited per address and per code) opens a request that waits `wait_days` (1–30, default 7). The owner can deny, allow it early, or end it; each answer needs the password and a second factor, and each is an audit event.
  - **Once open:** the same call returns a session whose access token carries `ecid` (the contact). Refresh keeps it, and it ends when the request is ended or the contact removed (`sessions.emergency_contact_id` cascades).
  - **View-only:** `requireAuth` allows such a session GET and HEAD, `POST /v1/downloads` and logout. It refuses Activity, sharing, continuity, security settings, uploads and processing entirely; a test sweeps the router so new routes are covered. The web app hides the controls too (`useAccess()`) and keeps emergency sessions off the owner-only pages in `src/proxy.ts`.
  - **Activity:** events from such a session carry `metadata.emergency` with the contact's name.
- **Scheduled maintenance.** The schedules live in `apps/api/src/workers/schedule.ts`: the backup, catalogue, Trash purge, people, trips and usage nightly, the inventory import at noon, and integrity weekly. A scheduler keeps only its next run, so on start the worker also queues any job whose last completed run is older than its period: the laptop is usually off at night.

## Storage and cost (Phase 2, M6)

- **`GET /v1/stats`** feeds the Storage page:
  - the library by kind, taken year and source;
  - what de-duplication saved: every extra copy found in the sources, at its size;
  - Trash, previews and streams, locked folders (totals only) and the quota;
  - growth by month, from `usage_snapshots`;
  - S3 tiers and the monthly cost.
- **Space used.** Uploads add to `users.storage_used_bytes` as before. The daily `usage` job (04:30 India time) recounts it from the library: verified and missing originals, Trash included, plus stored locked files. It also records the day's size in `usage_snapshots`; its first run fills in a size per month from upload dates. Trash purge and the locked-folder purge take what they delete off the total.
- **Tiers.** S3 Inventory delivers a daily CSV report of every object version, with its size and Intelligent-Tiering access tier, to `system/inventory/{bucket}/vault-daily/` ([setup](setup/phase-2-aws-m6.md)). `S3_INVENTORY_BUCKET` and `S3_INVENTORY_PREFIX` move it elsewhere.
  - **Reading it:** the `inventory-import` job (noon India time) finds the newest `manifest.json` and checks it against `manifest.checksum`. It streams each `.csv.gz` (each checked against its MD5) using the manifest's column list.
  - **What it keeps:** for each account, bytes and objects per kind (originals, previews, locked, other) × tier, with older versions apart. They go in `storage_reports`, once per report.
  - **Before the first report:** tiers are estimated from upload dates (30 and 90 days), and the page says so.
- **Cost.** `packages/shared/src/pricing.ts` holds the ap-south-1 prices: Intelligent-Tiering per tier, monitoring per 1,000 objects of 128 KB or more, and S3 Inventory. The monthly estimate is each tier's GB × its price, plus monitoring and the older versions. The settled figure assumes everything has moved to Archive Instant.
- **`pnpm aws:verify`** also checks that the `vault-daily` inventory exists and how old its newest report is.

## Locked folders (Phase 2, M6)

Opt-in, end-to-end encrypted folders. Files are encrypted in the browser before upload, so the API, Postgres, S3 and the backups never see a file's contents or name; only folder names are plain text. They are a separate area: search, People, text in photos, the map, the timeline and share links never see them.

- **Keys** (`packages/shared/src/locked/`, WebCrypto plus hash-wasm, the same code in the browser and Node):
  - **Folder key:** 32 random bytes, sealed (AES-256-GCM) twice into the folder's key bundle:
    - by Argon2id of the passphrase (64 MiB, 3 passes, 16-byte salt);
    - by HKDF of the recovery key, 32 random bytes shown as `MVRK-` and 52 Crockford base32 characters.
  - **Derived keys:** HKDF from the folder key gives the key that seals each file's own random key, the dedup key, and a proof. The API keeps only the proof's SHA-256, and a key change must present the proof, so only someone who opened the folder can change its keys.
  - **Per file:** a random file key, and its metadata (name, type, size, SHA-256, date, dimensions) sealed with it. Its dedup tag is an HMAC of its SHA-256, so the same file isn't added to a folder twice without the server learning which file it is.
- **MVLK1 objects:** `MVLK`, a version byte, and a JSON header (folder, file, wrapped key, sealed metadata, chunk size). The file follows in 4 MiB AES-GCM chunks.
  - **Nonce:** the chunk number.
  - **Additional data:** the header's SHA-256, the chunk number and a last-chunk flag. Cutting, reordering or swapping chunks between files fails to decrypt.
  - **Resuming:** the same file under the same key gives the same bytes, so an interrupted multipart upload resumes.
  - **Format notes:** the export README documents the format fully, so the files can be decrypted without this code.
- **Storage.** Each folder's `folder.json` (its name and key bundle) is written to S3 before any of its files, beside them. With the recovery key, S3 alone is enough. Each file is `{fileId}.mvlk` and `{fileId}.thumb` (a browser-made thumbnail, encrypted).
- **Tables** (row-level security):
  - **`locked_folders`:** name (plain text, so lists, the kit and Activity can show it), key bundle, deleted.
  - **`locked_files`:** tag, sizes, S3 keys, wrapped key, sealed metadata, header SHA-256, upload state, deleted.
- **API** (`/v1/locked`):
  - **Folders:** list, create, rename, delete and restore (delete only once a folder holds no files).
  - **Key bundle:** a passphrase or recovery-key change needs the proof and a step-up (password and second factor), and rewrites `folder.json`.
  - **Uploads:** check tags; uploads that check the quota and resume by tag, with presigned parts and a thumbnail. Completion checks the size, the S3 checksum and the stored header, then adds to space used.
  - **Files:** list (with thumbnail links), content links, delete and restore.
  - **Emergency sessions:** the folder list only, names and counts, never a bundle.
- **Web** (`/locked`, `/locked/{id}`, `src/components/locked/`, `src/lib/locked/`):
  - **Unlocking:** Argon2id runs in a Web Worker. Keys stay in a React context in memory, never stored. They are dropped on Lock now, on leaving the locked pages, after 10 idle minutes (paused while uploads run) and on reload.
  - **Showing files:** thumbnails and metadata are decrypted 4 at a time. The viewer decrypts files up to 1 GiB into a Blob for photos, video, audio and PDF. Downloads are decrypted and SHA-256 checked.
  - **Uploads:** each file is hashed, tagged, encrypted part by part and sent straight to S3, 2 at a time. Each ends as added, already in the folder, or failed with its reason.
- **Upkeep:**
  - Recently deleted is purged after 30 days by `trash-purge`: delete markers, as with Trash. Unfinished uploads are aborted.
  - The integrity check lists `locked/` and checks every stored file and `folder.json`.
  - `rebuild-index` restores them from `folder.json` and each `.mvlk` header.
  - Activity records creation, renames, key changes, deletions and restores.
- **CLI.** `vault export` writes `Locked folders (encrypted)/{name} ({id[0:8]})/` with `folder.json`, the `.mvlk` files and a README; the browser export does the same. `vault decrypt <folder>` asks for each folder's passphrase or recovery key and writes the files, under their names and dates, into `Decrypted/` inside it. Each file is SHA-256 checked, and the run resumes. It also works on an `aws s3 sync` copy of `users/{id}/locked/`.

## Local development

`pnpm dev` (`scripts/dev.ts`) does every step in order, and stops before changing anything if the API or the web app is already running:

1. It starts Docker Desktop if it isn't running.
2. It starts Postgres and Redis. Migrations not yet applied are applied, after a `pg_dump` to `reports/`.
3. It updates the worker's image if the code changed. A fingerprint of the API, CLI and package sources is stored as an image label. When it differs, `docker/api-refresh.Dockerfile` copies the source onto a fixed base image (`memory-vault-api:base`); only new packages are fetched, and those once, from a build cache.
4. It starts the ML service and the worker, and stops the API container if it is running.
5. It runs the API (`tsx watch`) and the web app (`next dev`) in the terminal.

`pnpm dev:stop` stops the Docker services. A full image build is `docker compose --profile app build api`.

## Upload flow

1. The CLI scans a source: walk, SHA-256, junk rules, manifest (SQLite).
2. `POST /v1/uploads/check` finds content already stored. Its locations are recorded with `POST /v1/assets/origins`.
3. For new content, `POST /v1/uploads` returns either a presigned single PUT (≤ 16 MiB) or a multipart upload. Parts are presigned with their SHA-256 (`POST /v1/uploads/{id}/parts`).
4. `POST /v1/uploads/{id}/complete` makes the API check size and checksum with S3, then mark the asset verified, record its origin and mirrored folder entry, and queue `ingest`.
5. The worker extracts EXIF, generates WebP previews and computes a perceptual hash. It prefers a local copy, trusted only if its size and SHA-256 match: the uploader's file (read-only mount) or, for a phone, a copy `vault phone stage-pending` put in staging. Otherwise it downloads the original from S3. S3 requests give up after 10 s connecting or 2 minutes without data, so a stalled download fails and is retried instead of holding a worker slot.

Files waiting for the worker: `GET /v1/processing/pending?source=…` lists them with their paths in that source, and `POST /v1/processing/status` reports which are done. `vault phone stage-pending` uses both: it pulls those files from the phone (read-only) a few GB ahead of the worker, at the path each waiting job already looks at, and deletes each copy once its file is processed. The viewer shows the original of a waiting photo when the browser can display it.

Resume: re-running finds the open upload session and asks S3 which parts it already has.
