# Progress

Status legend: `todo` · `in progress` · `done` · `blocked`

## Phase 0 — Prerequisites

| Task                                                         | Status | Notes                                                              |
| ------------------------------------------------------------ | ------ | ------------------------------------------------------------------ |
| Node 24 + pnpm via corepack                                  | done   | `.nvmrc` pins 24                                                   |
| adb (Android platform-tools)                                 | done   | Installed at `~/.local/opt/platform-tools`; the CLI finds it there |
| Docker Desktop running                                       | done   |                                                                    |
| Local secrets and `.env` files                               | done   | `pnpm secrets:init`                                                |
| USB debugging on the S21 FE                                  | done   | Phone connected and authorised                                     |
| AWS account hardening (root MFA, contacts, budget)           | todo   | Owner: setup guide §A (recommended before the import)              |
| S3 bucket, SQS queue, IAM user `memory-vault-app`            | done   | `pnpm aws:verify`: all 18 checks pass                              |
| Paste AWS values into `apps/api/.env`, run `pnpm aws:verify` | done   | `pnpm test:aws` also passes against the real bucket                |

## Phase 1 — Backend, auth, upload everything

| #   | Task                                                                      | Status | Notes                                                                                                                                                                     |
| --- | ------------------------------------------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Monorepo scaffold (pnpm, Turborepo, TS, ESLint, Prettier)                 | done   |                                                                                                                                                                           |
| 2   | Docker Compose (Postgres 17 + pgvector, Redis 8, S3 test gateway)         | done   | Postgres on 5433 to avoid another local Postgres                                                                                                                          |
| 3   | Dry-run scanner + manifest + junk rules                                   | done   | Laptop: 15,537 files / 86.9 GB; source unchanged afterwards (verified)                                                                                                    |
| 3b  | Phone inventory + on-phone hashing (adb, read-only allowlist)             | done   | Waiting for USB debugging to run it                                                                                                                                       |
| C1  | **Checkpoint:** show both dry runs + phone inventory                      | done   | Laptop and phone dry runs reviewed; phone listing bug found and fixed                                                                                                     |
| 4   | AWS setup guide + `pnpm aws:verify`                                       | done   | `docs/setup/phase-0-aws-setup.md`                                                                                                                                         |
| 5   | Prisma schema, migrations, row-level security                             | done   |                                                                                                                                                                           |
| 6   | API: auth (password + TOTP, recovery codes, passkeys, rotating sessions)  | done   | Passkey UI comes with the web app                                                                                                                                         |
| 6b  | API: uploads (check, presign, multipart, complete, verify)                | done   | SHA-256 enforced by S3 per request/part                                                                                                                                   |
| 7   | CLI: login, resumable upload engine, progress, phone pull, reconciliation | done   | End-to-end test covers resume and reconciliation                                                                                                                          |
| 8   | Workers: ingest, S3 events, integrity, backups, catalogue, rebuild-index  | done   | Smoke-tested in the Docker image on real HEIC, DNG, MP4, JPG, PNG and WhatsApp files                                                                                      |
| 8b  | Python junk classifier (CLIP, CPU)                                        | done   | Model pinned to a commit; image builds with the other services                                                                                                            |
| 9   | Junk review page (`vault review`)                                         | done   | Built with ui-ux-pro-max + shared tokens; checked in light and dark                                                                                                       |
| 10  | Tests for critical paths                                                  | done   | 140+ tests: auth, uploads, checksums, isolation, e2e, rebuild                                                                                                             |
| 11  | Docs: restore runbook, architecture, costs, credentials                   | done   |                                                                                                                                                                           |
| 12  | Run the import: laptop → phone → review → reconciliation                  | done   | 65,900 files found, each counted once: 20,346 uploaded (119 GB, all verified in S3), 12,543 duplicates, 22,576 skipped in review, 10,425 excluded, 10 undecided, 0 failed |
| C5  | **Checkpoint:** Phase 1 summary + feature suggestions                     | done   | Reviewed 2026-11-24: all 16 suggested features accepted; Phase 2 plan approved                                                                                            |

## Phase 2 — Web app

Runs on localhost for now; media via short-lived presigned S3 URLs (CloudFront and a domain come with deployment). Plan agreed 2026-11-24: milestones M0 (foundation and security screens) → M1 (browse) → M2 (upload, video, downloads) → M3 (organise, share, protect) → M4 (people, OCR, trips) → M5 (account continuity) → M6 (stats, encrypted folders).

| Milestone                                  | Status                                 |
| ------------------------------------------ | -------------------------------------- |
| M0 Web foundation and security screens     | done (checked by the owner 2026-11-24) |
| M1 Browse                                  | done (checked by the owner 2026-11-25) |
| M2 Upload, video, downloads, motion photos | done (owner moved on 2026-11-25)       |
| M3 Organise, share and protect             | done (owner moved on 2026-11-27)       |
| M4 People, OCR, trips                      | done (owner moved on 2026-12-05)       |
| M5 Account continuity                      | done (owner moved on 2026-12-10)       |
| M6 Stats, cost, encrypted folders          | built, awaiting check-in               |

M0 delivered: `apps/web` (Next.js 16, Tailwind 4 with the shared design tokens, light/dark/system themes); sign-in with password + authenticator code, recovery code or passkey; tokens only in httpOnly cookies, renewed by `src/proxy.ts`; the app shell with every section in place; Settings › Security (passkeys and security keys: add, rename, remove; authenticator replacement and new recovery codes, both behind a fresh password + second-factor check; signed-in devices with sign out). Checked end to end in headless Chrome with a virtual authenticator against a throwaway API and test database.

M1 delivered: the Photos timeline (months laid out before they load, small days packed side by side, a year/month scrubber that works with the keyboard), "On this day", the photo viewer (zoom, pan, swipe, arrow keys, deep links, and details: capture time and where it came from, place with a mini map, camera settings, file, original locations), folders mirrored from each source, a map of every photo with GPS (clusters, plus the photos in view), and search (word prefixes over file names, original folders, places and cameras; filters for type, year, place, camera and source). Place names come from GeoNames inside Postgres (`pnpm vault-admin load-places`; loaded 2026-11-24, all 8,545 files with GPS named). Database backed up to `reports/db-before-m1-2026-11-24.dump` before the migration.

M1 follow-up (2026-11-24, after the first look at the real library): many 2026 photos had no preview because about 5,900 phone files were still waiting for the worker. Their staging copies had been deleted right after upload, so the worker re-downloaded each from S3 at the line's ~0.5 MB/s. The laptop then slept from 17:44 to 21:51; on waking, the worker's open S3 downloads hung with no timeout.

- S3 requests now give up after 10 s connecting or 2 minutes without data, so the job is retried.
- `vault phone stage-pending` copies the waiting phone files over USB (read-only, each checked against the server's SHA-256) to where the jobs look, a few GB ahead of the worker, and deletes each copy once processed. It pauses and waits if the phone is disconnected. Run on 2026-11-24: all 5,499 waiting files processed in about 1.5 hours (most from local copies at ~30 MB/s); staging left empty.
- Photos that are really HEIC but named `.jpg` (Instagram saves these) failed with "bad seek"; the worker now recognises HEIC by content. 16 such files processed after the fix.
- The viewer shows the original of a photo still being processed, and waiting tiles say so.
- Waiting jobs were reordered newest first, so the top of the timeline fills first.
- Result: 0 files waiting, 0 failed jobs; `vault-admin integrity` healthy (20,346 in S3); 11,045 of 11,112 files with GPS have a place name. The other 67 carry a blank (0°, 0°) GPS fix.
- Still to do: `vault upload` should keep a phone file's temporary copy until it is processed, so a big import doesn't leave a backlog again; failed jobs need a retry command, and the app should say when processing has stopped; ignore (0°, 0°) GPS positions.

M2 delivered (2026-11-25):

- **Video:** streaming versions (360p/720p/1080p HLS, single fragmented MP4 per rendition read by byte range, HDR tone-mapped) and the Vidstack player (hls.js bundled, no Cast). `vault-admin transcode-backfill` queued all 1,037 existing videos (572 from the laptop copy first); it runs in the background at low CPU priority, about a day of work, only while the laptop is on and awake.
- **Motion photos:** the embedded clip becomes H.264 and plays on request in the viewer; all 23 in the library are done.
- **Downloads:** each original under its own name from the viewer; zips of selected files or a whole folder (own zip writer: stored, exact size up front, zip64), with selection in Photos, Search and Folders (tick, shift-click range, Esc).
- **Upload from the browser:** drag files or folders anywhere, or choose them; hashed in a Web Worker, known content skipped, multipart with per-part SHA-256, pause/resume/retry, resume after a reload; recorded under "Web uploads · browser".
- **Export:** `vault export <folder>` writes every original into its original folders with name and date, each checked against its SHA-256, resumable, with `catalogue.json` and a README.
- **Fixes on the way:** HEIC photos named `.jpg` (Instagram) now get previews; `stage-pending` waits for a disconnected phone instead of skipping files; motion clips run ahead of the video backlog.
- **Notes:** the laptop restarted twice overnight (2026-11-25 00:21 and 09:42); Docker Desktop has to be started again after a restart, and the worker then carries on from its queue.

M3 delivered (2026-11-26):

- **Favourites and albums:** a heart in the viewer (or `.`), on a selection and on tiles; albums made from a selection or the Albums page, renamed, given a cover, downloaded as a zip. Albums hold references only.
- **Trash:** from a selection or the viewer (Delete key), with Undo; the Trash page shows days left, restores, and deletes now. Deletion for good happens 30 days later (nightly) or on "Delete now": S3 delete markers, versions kept 30 more days. Uploads (CLI and browser) report trashed and deleted content instead of re-adding it. **AWS (done by the owner 2026-11-27):** Object Lock (governance, fixed 30-day retention) and the updated policy from `docs/setup/phase-2-aws-setup.md`; `pnpm aws:verify` passes every check. For a short while the bucket default was the console's newer "variable retention with event hold": object versions written then keep an event hold until it is released with an admin key, so if one of them is later deleted, its old version stays until then (a few files; negligible).
- **Share links** to a photo, an album or a folder: expiry, optional password, downloads on or off, Settings › Sharing to copy or turn off; visitors see `/s/<token>` without signing in. They open only on this laptop until the app is deployed.
- **Duplicates** (Manage › Duplicates): look-alikes side by side with the best copy suggested; keep what you choose, the rest go to Trash. On the real library: 3,114 groups (1,718 pairs, largest 58) among 19,593 hashed items, about 14 GB in the non-best copies.
- **Activity** (Settings › Activity): sign-ins, links, downloads, exports and deletions with time, device and address.
- **Also:** the side menu has coloured icon tiles and page titles are a slim bar (2026-11-25, owner's request).
- **Migrations** `organise`, `trash`, `shares`, `duplicates` applied to the real database, each after a backup in `reports/` (`db-before-m3-*.dump`).

M4 delivered (2026-12-05):

- **People:** faces found in every photo by a local ML service (nothing sent anywhere), grouped into people nightly. The People page shows face circles (named first, small groups under "More people", hidden ones under "Hidden"); name someone once and their new photos join them. A person's page has Rename, "Same person as…" (merge), Hide, and "Not this person" on a selection. The viewer's details list the people in a photo; search finds people by name and filters by several at once (photos with all of them).
- **Text in photos:** receipts, tickets, documents and screenshots are read on the laptop (RapidOCR), shown in the viewer's details and found by search.
- **Trips:** albums made from photos taken more than 100 km from home ("Puri · Feb 2026"), shown under Albums › Trips with "Home: … · Change". They can be shared and downloaded like albums; renaming one keeps your name, deleting one keeps it away.
- **Fixes on the way:** the Year, Place, Camera and Source filters in search didn't open (the chip dropped the menu's props); on phones the viewer's date had no room (Download moved to Details there).
- **Migrations** `people`, `photo_text`, `trips` applied to the real database, each after a backup in `reports/` (`db-before-m4-*.dump`).
- **Real library** (analysed 2026-11-29, about 3½ hours; phone-only photos fetched their 2,048 px preview at ~150 KB/s): all 18,152 photos analysed, 0 errors. 38,544 faces in 12,530 photos, 28,934 clear enough to group, into 725 people (200 in 20+ photos, 40 in 100+), none named yet. Text read in 1,393 photos. 10 trips from home in Burla (2024-10 to 2026-10), the longest May – Jun 2025 with 1,424 items.
- **Fixed after the run:** 54 photos failed while the ML service was unreachable (the laptop was going down); a final failure is now recorded on the photo and `analyze-backfill` retries it. A 264 × 4,160 strip ran OCR out of memory and took other requests down with it; long images are now read in pieces. Grouping had split people with bursts of near-identical photos (1,214 groups, 464 with a near-twin 0.8–0.98 alike); look-alike groups are now combined. Trips first ended after 36 quiet hours, which cut the 2025 stay into ten; now a photo at home or a quiet week ends one.
- **Later:** faces in videos (frames from the 720p streams, once the stream backlog is done); restoring names from the catalogue after `rebuild-index`.

People refinements (2026-12-05, after the M4 check-in):

- **People page redesigned:** compact cards (face, name, photo count, relationships) with a favourite heart and a menu. Favourites come first (two rows, then "Show all", so 100 of them still fit), then Named, Not named yet (48 at a time), More people and Hidden. Search as you type by name or relationship ("/" to start, Enter opens the first match), filter by Favourites or a relationship, sort by name or most photos. Select (or long-press on a phone) to merge several people, favourite or hide them together.
- **Relationships:** up to 8 labels per person, from Family, Friend, Classmate, Colleague, Relative, Partner, Neighbour, Teacher or your own; each becomes a filter.
- **Covers:** chosen automatically as the face that makes the best avatar (big on the preview, alone or nearly so, not cut off, typical of the person), or picked by you from their faces, clearest first. On the real library, for the 200 people in 20+ photos: median cover face 78 → 109 px, covers from group photos 149 → 92, under 80 px 103 → 67.
- **Same person, or not:** a person's page suggests people whose faces are on average ≥ 0.5 alike (often them from the side); "Same person" merges, "Not the same" stops the suggestion. "Same person as…" lists them first. Your largest person gets 5 suggestions (groups of 3–42 photos).
- **Faster page:** face crops load only near the screen; the page used to fetch all ~500 face previews (~100 KB each) on open.
- **Migration** `people_details` applied to the real database after a backup (`reports/db-before-people-details.dump`).

M5 delivered (2026-12-10):

- **Settings › Backup & recovery** has four cards: Export to a drive, Emergency kit, Emergency access and Restore drill. A dot on Settings means something needs you: the drill is due, or the kit is out of date. When the drill is due, a slim banner above Photos offers "Start drill" or "In a week".
- **Export to a drive (in the browser):** in Chrome or Edge you pick a folder on your drive. Before anything starts, the card shows the size and the AWS download cost (the first 100 GB a month are free).
  - **Layout:** the same as `vault export`. Each file is written once, in the first folder it was found in; `catalogue.json` and the README list its other locations and dates. Writing a copy per location would add 78 GB, because 11,445 files are in more than one place and a browser can't make hard links. Running `vault export` into the same folder later adds the other locations as hard links and sets the real file dates.
  - **Checks:** each file is SHA-256 checked as it is written (on the page with hash-wasm, rather than in a Web Worker as planned) and retried 3 times; a file only appears once it is complete.
  - **Resume and conflicts:** running it again carries on where it left off. A different file already at the same path is never overwritten: it is listed in `export-problems.txt` and on the card.
  - **While it runs:** you can keep browsing, with a progress pill in the side menu. Firefox and Safari show the `vault export` command instead.
- **Emergency kit:** a print page, to print or save as a PDF.
  - **Your kit:** the app's address with a QR code, your email, a blank line for your password, and new recovery codes if you chose them.
  - **If the app is gone:** the AWS account, bucket, region and your user ID, what is stored where, and the three ways back.
  - **A letter per emergency contact:** with a new code for them.
  - Codes exist only on that page, in memory; a reload shows "Nothing to print".
- **Restore drill** (yearly, about 10 minutes of your time):
  - **Automatic checks** on the worker: last night's backup restored into a scratch database and compared, the catalogue read, 25 random originals downloaded and SHA-256 checked, and the weekly integrity report read.
  - **Your steps:** one recovery code from the kit, checked but not used up, and a 20-file sample export, each file checked.
  - `pnpm vault-admin restore-drill` runs the checks from a terminal. On a slow home line they take longer than 10 minutes: the whole backup and about 80 MB of originals are downloaded.
- **Emergency access** (off until you add someone):
  - **Contacts:** each gets a code shown once (`MVEA-…`, only its SHA-256 kept) and a waiting period of 1–30 days (default 7).
  - **When they ask:** a banner shows on every page. You can deny, allow now or end access, each after your password and a code; otherwise access opens when the wait is over.
  - **Their access is view-only:** browse, search, download and export. They can't change, share, upload, or see Settings or Activity, and the API refuses everything else (one rule in `requireAuth`, checked by a test that sweeps every route).
  - **Logging:** Activity names them on every event.
  - **Limits for now:** it works only on this laptop until the app is deployed, and you are told in the app, not by email (SES comes with deployment).
- **One command:** `pnpm dev` starts Docker Desktop, the Docker services, the API and the web app. It applies new migrations after a backup and updates the worker's image when its code has changed (from a fixed base image, with a package cache, so no slow full rebuild).
- **Migration** `continuity` applied to the real database after a backup (`reports/db-before-m5-continuity-2026-12-05.dump`).
- **First real drill** (2026-12-10): passed.
  - **Backup:** 84.6 MB, restored into a scratch database with 20,150 files, 32,693 locations and 13 albums, nothing missing.
  - **Catalogue:** 20,150 files.
  - **Originals:** 25 (82.5 MB, 3 sources, including a video), all matching.
  - **Integrity:** 20,150 recorded = 20,150 in S3.
- **Found by the first drill, fixed:**
  - **Nightly jobs that never ran:** they run 01:30–04:15 India time, when the laptop is usually off. Re-registering the schedule on start replaced the overdue run, so the catalogue was 11 days old and the integrity report 16. The worker now runs on start whatever it missed.
  - **Reports refused by Object Lock:** the bucket refuses a write without a checksum, which the integrity and drill reports lacked. Tests now use an S3 client that refuses the same way.
  - **Trash counted as a problem:** the integrity check left Trash out, so its 235 originals (kept 30 days so they can be restored) showed as "not in the library". Trash is now checked like everything else.
- **Later:** email notices for emergency requests (SES, with deployment); the native folder picker to be tried with your drive at check-in.

M6 delivered (2026-12-10):

- **Storage page** (Library › Storage):
  - **Headline figures:** files and size, space used of the quota, the estimated monthly cost, and what de-duplication saved.
  - **Breakdowns:** the library by kind, year and source; S3 tiers with each kind of object's monthly cost; growth by month; Trash and locked folders.
  - **Charts:** plain HTML bars in one validated teal, with a tooltip on hover and keyboard focus, and each chart's numbers as a table.
- **Space used is recounted:** `storage_used_bytes` only ever grew, because deleting for good never took anything off. It read 127.81 GB against 127.51 GB actually stored.
  - A daily `usage` job now recounts it and records the day's size. Its first run fills in earlier months from upload dates.
  - Trash purge now takes what it deletes off the total.
- **Tiers and cost:**
  - A daily `inventory-import` job reads the newest S3 Inventory report into `storage_reports`. The manifest and data files are checked against their MD5s. Totals are kept per kind of object and Intelligent-Tiering tier, with older versions apart.
  - Until the first report arrives, the tiers are estimated from upload dates, and the page says so.
  - Prices are ap-south-1's, from the 2026-12-10 price list.
- **Locked folders** (Library › Locked): end-to-end encrypted, for new uploads.
  - **Making one:** a name and a passphrase. A recovery key (`MVRK-…`) is then shown once, to print or copy, and the dialog stays until you confirm it's saved. Folder names aren't encrypted, and the dialog says so.
  - **Encryption:** files are encrypted in the browser before they leave it, so S3, the server and every backup hold only ciphertext.
  - **Opening one:** with the passphrase or the recovery key. Keys live in memory only. They go on Lock now, on leaving the locked pages, after 10 idle minutes, or on a reload.
  - **Inside:**
    - decrypted thumbnails;
    - a viewer for photos, video, audio and PDF;
    - downloads checked against their SHA-256;
    - add or drop files: resumable, with "Already in this folder" reported rather than dropped silently;
    - delete and restore (Recently deleted, 30 days);
    - change the passphrase, or make a new recovery key (each after your password and a code);
    - rename, and delete a folder once it's empty.
  - **Kept apart:** search, People, text in photos, the map and the timeline never see them. Emergency contacts see folder names and counts only.
  - **Backups:**
    - The browser export and `vault export` write them encrypted, with `folder.json` and a README that documents the format.
    - `vault decrypt` opens them with the passphrase or the recovery key, from an export or a copy of the bucket.
    - The kit says where they are and what opens them.
    - The integrity check, `rebuild-index` and Activity cover them.
- **Polish:**
  - **Accessibility:** axe-core ran on every main page, on desktop and phone, in light and dark. It found one problem (the account button's name), now fixed; there are no violations left.
  - **Keyboard:** buttons and tiles showed no focus, because Tailwind 4's `outline-none` also turns the focus outline off. This is fixed everywhere. Closing the viewer now returns focus to the tile you opened.
  - **Script size:** the video player loads only when a video is opened. Grid pages now load 324 KB of script instead of 590 KB, and the map 616 KB instead of 882 KB (compressed).
  - **Scrubber:** the timeline scrubber starts where the photos start, so it no longer covers a banner.
- **Migrations** `storage_stats` and `locked_folders` applied to the real database, each after a backup in `reports/` (`db-before-20261210090000_storage_stats.dump`, `db-before-20261210120000_locked_folders.dump`).
- **Your steps in AWS** (about 10 minutes, [docs/setup/phase-2-aws-m6.md](docs/setup/phase-2-aws-m6.md)): turn on S3 Inventory and update the app's policy. `pnpm aws:verify` checks both. Until then the tiers are estimates, and locked files 30 days in Recently deleted wait.
- **Still to see on the real library** (Docker Desktop was off at the end): the first `usage` run, which should bring space used to about 127.51 GB, and the refreshed worker image. Both happen on the next `pnpm dev`.

M6 follow-up (2026-12-13):

- **Map never blank.** The blank map was the browser, not the app: Brave had turned graphics acceleration off (WebGL unavailable), so MapLibre couldn't start. The map now checks for WebGL2 first and otherwise draws the same clusters with Leaflet on OpenStreetMap tiles, with a note and "Try the full map". It also switches when the graphics context is lost for good or the vector map's style doesn't download. The viewer's place map is now a still picture of map tiles, so it never needs WebGL.
- **Search.** One Filters button (type, favourites, order, year, people, place, camera, source) opens a side panel; filters in use show as removable chips. With nothing typed the page shows people, places, categories (favourites, videos, screenshots, WhatsApp, documents, camera), years, each with a photo, and recent uploads. New: `GET /v1/search/explore`, and `order=oldest` on search.

Core (from the brief): browse, timeline, map, search and filters, folders, zip download, upload with progress, video playback (HLS + Vidstack), sharing links, statistics, People (faces), passkey sign-in screens.

Accepted feature suggestions (2026-11-24, all yes):

| #   | Feature                                                  | Phase    |
| --- | -------------------------------------------------------- | -------- |
| 1   | Trash with 30-day restore                                | 2        |
| 2   | Favorites and albums                                     | 2        |
| 3   | "On this day" memories                                   | 2        |
| 4   | EXIF viewer                                              | 2        |
| 5   | Near-duplicate finder                                    | 2        |
| 6   | Legacy / emergency access                                | 2        |
| 7   | One-click full export to an external drive               | 2        |
| 8   | Audit log of shares and downloads                        | 2        |
| 9   | Offline favorites on mobile                              | 3        |
| 10  | Opt-in end-to-end encrypted folders                      | 2 (late) |
| 11  | Deletion protection (Object Lock or second-account copy) | 2        |
| 12  | Printable emergency kit (PDF)                            | 2        |
| 13  | Yearly restore-drill reminder                            | 2        |
| 14  | Samsung motion-photo playback                            | 2        |
| 15  | Automatic trip albums                                    | 2        |
| 16  | Local OCR text search                                    | 2        |

## Phase 3 — Mobile app (outline)

Expo dev builds, approval-based sync, trip detection, junk review, native passkeys, offline favorites.

## Decisions

| Date       | Decision                                                                                                 | Why                                                                                                                                            |
| ---------- | -------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| 2026-11-23 | Junk review in Phase 1 is a local page served by the CLI                                                 | Laptop counterpart of the mobile review screen; lets Phase 1 finish                                                                            |
| 2026-11-23 | Local Docker Postgres in Phase 1, RDS in Phase 2                                                         | Free; S3 objects carry their own metadata and a nightly catalogue, so the index is rebuildable (`vault-admin rebuild-index`, tested)           |
| 2026-11-23 | Folders mirror each source; content stored once                                                          | Faithful to the originals without duplicate storage                                                                                            |
| 2026-11-23 | All objects in S3 Intelligent-Tiering, instant tiers only (no Deep Archive)                              | Hot when used, ~80% cheaper after 90 idle days, never a restore wait                                                                           |
| 2026-11-23 | AWS resources created by hand in the console from a guide                                                | Owner's choice; no admin keys used by tooling                                                                                                  |
| 2026-11-23 | AWS SDK credentials come only from `.env`, never the default chain                                       | Prevents silently using an unrelated admin profile on the laptop                                                                               |
| 2026-11-23 | SSE-S3 rather than KMS                                                                                   | Free; no key whose deletion could make the archive unreadable                                                                                  |
| 2026-11-23 | Content-addressed keys `users/{id}/originals/{sha[0:2]}/{sha}.{ext}`                                     | Dedup by construction; renames are metadata-only                                                                                               |
| 2026-11-23 | Hash phone files on the phone, pull only unseen ones, one file at a time                                 | Heavy overlap with the laptop copy; staging never needs more than a few files of disk                                                          |
| 2026-11-23 | Passkey registration UI ships with the web app on the real domain                                        | A passkey is bound to its domain; localhost passkeys would be throwaway                                                                        |
| 2026-11-23 | ffmpeg worker for video, not MediaConvert                                                                | ~$0 vs ~$80–120 one-off for the backlog; full control over HEVC/HDR                                                                            |
| 2026-11-23 | TypeScript 6.0, Prisma 7.10, pnpm with a 7-day minimum release age                                       | typescript-eslint supports TS < 6.1; Prisma 8 is a release candidate; supply-chain guard                                                       |
| 2026-11-23 | Node's built-in `node:sqlite` for the CLI manifest                                                       | No native dependency to build                                                                                                                  |
| 2026-11-23 | Worker runs in Docker (libheif + libde265, ffmpeg, poppler, LibRaw)                                      | sharp's prebuilt binaries can't decode HEVC-based HEIC; the laptop has no ffmpeg                                                               |
| 2026-11-23 | Identity tables outside row-level security; library tables under it                                      | Sign-in must find a user before knowing who they are                                                                                           |
| 2026-11-24 | Capture time: EXIF with zone → EXIF in the account's time zone → file name → file mtime                  | WhatsApp images carry no EXIF; their names carry the date                                                                                      |
| 2026-11-24 | The "taste" skill is used only for marketing pages; app screens use ui-ux-pro-max + `packages/tokens`    | Owner's choice: taste targets marketing sites and runs a Stop hook plus many scripts                                                           |
| 2026-11-24 | Shared design tokens: neutral "gallery" palette, Inter, 4 px spacing, WCAG AA in light and dark (tested) | Photos carry the colour; one system for web, mobile and local tools                                                                            |
| 2026-11-24 | Phase 2 runs on localhost; deploy later (web on Vercel, API/worker on EC2 when load grows)               | Owner's choice; no hosting cost yet. Media via presigned S3 URLs until CloudFront                                                              |
| 2026-11-24 | All 16 suggested features accepted                                                                       | Owner's answers at the Phase 1 checkpoint                                                                                                      |
| 2026-11-24 | Faces: InsightFace buffalo_l                                                                             | Owner's choice for accuracy. **Its pretrained models are non-commercial only: replace (e.g. YuNet + SFace) or license before any paid launch** |
| 2026-11-24 | Email via Amazon SES (sandbox until a domain exists)                                                     | Owner's choice                                                                                                                                 |
| 2026-11-24 | Deletion protection: S3 Object Lock, governance, 30-day default retention                                | Versions can't be deleted for 30 days even with a stolen key; also backs the 30-day trash                                                      |
| 2026-11-24 | Process a phone backlog from USB copies (`vault phone stage-pending`), not S3 downloads                  | ~26 MB/s over USB vs ~0.5 MB/s down the line; copies verified by SHA-256 and deleted once processed                                            |
| 2026-11-25 | HLS renditions as one fragmented MP4 each, addressed by byte range                                       | One object per rendition instead of hundreds of segments; one presigned link per playlist                                                      |
| 2026-11-25 | Our own streaming zip writer (stored, zip64), not a zip library                                          | Exact size known before the first byte, so the browser shows real progress on a slow line; Python's zipfile checks it in tests                 |
| 2026-11-25 | Vidstack with bundled hls.js and no Cast button                                                          | No third-party script or CDN request from the vault pages                                                                                      |
| 2026-11-26 | Purge = S3 delete markers + a `deleted_content` record; Object Lock keeps versions 30 more days          | A deletion can be undone for about 60 days in all, and a deleted file isn't silently uploaded again by the next phone sync                     |
| 2026-11-26 | Share links outside row-level security, token stored hashed (plus an encrypted copy for the owner)       | A visitor is unknown until the link is found; scope is checked in SQL with the owner's row-level security                                      |
| 2026-11-26 | Shared pages show capture dates and previews only; names only when downloads are allowed                 | Owner's choice of privacy defaults: no places, camera details or folder paths leave through a link                                             |
| 2026-11-26 | Near-duplicates: 7-band pHash search, within 6 bits, grouped around the best copy                        | Finds every close pair (tested) without chains of near matches joining unrelated photos; suggestions only, nothing deleted automatically       |
| 2026-11-27 | Faces, text detection and OCR run in a local container, offline, telemetry off                           | Privacy: face data and photos never go to a third party. Models pinned by SHA-256; the container has nothing to phone home to                  |
| 2026-11-27 | People grouped with a pgvector kNN graph and Chinese Whispers, not HDBSCAN                               | HDBSCAN needs several GB for ~30,000 faces, more than the Docker VM has; Chinese Whispers is linear in edges and needs no group count          |
| 2026-11-27 | Names, hiding and "Not this person" are never undone by regrouping                                       | The owner's corrections are the ground truth; the nightly job only regroups faces nobody has touched                                           |
| 2026-11-28 | Face circles are CSS crops of the 1,080 px preview                                                       | No extra objects in S3 and nothing to keep in sync when people change                                                                          |
| 2026-11-29 | OCR only on photos CLIP rates text-like; English only for now                                            | Keeps the backfill to hours, not days; Hindi or Odia models can be added later                                                                 |
| 2026-11-29 | Trips: > 100 km from home, ended by a photo at home or a quiet week; ≥ 5 items, ≥ 2 located              | At 36 hours the real library's two months away in 2025 became ten trips; a week gives 10 that match (home Burla)                               |
| 2026-12-05 | Unnamed groups whose mean faces are ≥ 0.7 alike are combined (centroid linkage)                          | Bursts split one person into many groups; on the real library fragments were 0.8–0.98 alike, different people 0.3–0.5                          |
| 2026-12-05 | Automatic cover: quality × size on the preview (to 160 px) × alone-ness × not cut off × typicality       | Quality stopped growing at 100 px, so small faces in group photos won: 149 of 200 main covers were group photos, median 78 px                  |
| 2026-12-05 | A favourite, a relationship or a chosen cover settles a person like a name: never regrouped              | The owner has made them their own; regrouping must not dissolve them                                                                           |
| 2026-12-05 | People whose mean faces are ≥ 0.5 alike are suggested as maybe one person, never merged on their own     | Side views sit at 0.5–0.7 from the same face; below 0.6 automatic merging would also join different people                                     |
| 2026-12-05 | Browser export writes each file once, in its first folder; other locations listed in the catalogue       | 11,445 files are in more than one place: +78 GB as copies, and browsers can't hard-link. `vault export` adds them as links later               |
| 2026-12-05 | Emergency access: opt-in, a waiting period you can deny (default 7 days), view-only, every step logged   | "Only I can access my files" stays true unless you add someone, and even then you can say no                                                   |
| 2026-12-05 | View-only enforced once, in `requireAuth`, by an allowlist; a test sweeps every route                    | Routes added later are refused for emergency access by default                                                                                 |
| 2026-12-05 | The emergency kit is a print page in the browser; secrets are never stored                               | No PDF dependency; nothing secret at rest                                                                                                      |
| 2026-12-05 | The drill restores the real nightly backup into a scratch database                                       | Proves a backup comes back, not just that it exists                                                                                            |
| 2026-12-10 | Scheduled maintenance catches up when the worker starts                                                  | The laptop is usually off at night, when it is scheduled                                                                                       |
| 2026-12-10 | `pnpm dev`: API on the host (reloads), worker in Docker, image refreshed from a fixed base               | One command; no full image rebuild (packages downloaded again) over a slow line                                                                |
| 2026-12-10 | Locked folders: encrypted in the browser; folder key wrapped by Argon2id(passphrase) and recovery key    | S3, the server and backups hold only ciphertext; a forgotten passphrase isn't the end (owner's choice of a recovery key per folder)            |
| 2026-12-10 | Locked folders take new uploads only                                                                     | Owner's choice. Moving existing photos in would leave their unencrypted versions in S3 for 30 more days (Object Lock)                          |
| 2026-12-10 | Locked folder names aren't encrypted; emergency contacts see names and counts, never a key               | Lists, the kit and Activity can name a folder without its key; contacts stay locked out (owner's choice)                                       |
| 2026-12-10 | `folder.json` (the wrapped folder key) is stored beside the files in S3                                  | With the recovery key, S3 alone is enough to decrypt them, even with the app and database gone                                                 |
| 2026-12-10 | MVLK1: 4 MiB AES-GCM chunks bound to header, number and last flag; same bytes for the same file          | Cut, reordered or swapped chunks are detected; an interrupted upload resumes with identical parts                                              |
| 2026-12-10 | Storage tiers from S3 Inventory (daily, all versions); estimated from upload dates until then            | Owner's choice; S3's only per-object record of the Intelligent-Tiering tier; under 1 cent a month                                              |
| 2026-12-10 | Space used recounted daily from the library, not only added to                                           | Deleting for good never took anything off: 127.81 GB recorded against 127.51 GB stored                                                         |
| 2026-12-10 | No `outline-none` on an element that draws its own focus outline; the video player loaded on demand      | In Tailwind 4 it also turns `focus-visible:outline-*` off; the player was 266 KB of every grid page's script                                   |
| 2026-12-13 | Map: MapLibre when WebGL2 works, else Leaflet on raster tiles; also when the vector style won't load     | With graphics acceleration off (Brave/Chrome after a GPU crash) the map was blank; now there is always a map                                   |
| 2026-12-13 | Raster tiles from tile.openstreetmap.org, toned for light and dark with a CSS filter                     | CARTO's free basemaps now answer "API key required"; OSM allows normal viewing with attribution, no bulk or offline use                        |
| 2026-12-13 | Search: one Filters panel instead of rows of pills; an Explore page when nothing is typed                | The page opened half empty; people, places, categories, years and recent uploads each lead to photos                                           |

## Open questions

- Domain name: owner has or will buy one; passkeys registered on localhost must be re-registered on it.
