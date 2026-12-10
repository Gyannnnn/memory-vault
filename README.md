# Memory Vault

A private, long-lived home for photos, videos and files on AWS S3 — with a Node.js API, a `vault` CLI, a Next.js web app and an Expo mobile app. Built multi-tenant from day one.

## Repository layout

| Path                   | What it is                                                                                 |
| ---------------------- | ------------------------------------------------------------------------------------------ |
| `apps/api`             | Express API, background workers and admin scripts (Prisma + PostgreSQL/pgvector)           |
| `apps/cli`             | `vault` CLI: scan, dry-run, phone import over adb, resumable uploads, junk review, reports |
| `apps/web`             | Next.js web app (Phase 2)                                                                  |
| `apps/mobile`          | Expo app (Phase 3)                                                                         |
| `services/face-worker` | Local ML service, offline: junk classifier, faces, text-like photos and OCR                |
| `packages/shared`      | Zod schemas, types and rules shared by every app                                           |
| `packages/media`       | Node-only media utilities: hashing, perceptual hashes, read-only source access             |
| `packages/api-client`  | Typed API client                                                                           |
| `packages/tokens`      | Design tokens shared by web and mobile                                                     |
| `packages/config`      | TypeScript, ESLint and Prettier config                                                     |
| `docs/`                | Setup guides, architecture, costs and runbooks                                             |

## Getting started

```bash
nvm use            # Node 24
corepack enable    # pnpm
pnpm install
pnpm secrets:init  # generates local secrets into .env files
pnpm dev           # starts everything; the app is at http://localhost:3000
```

`pnpm dev` is all you run day to day:

- **Docker:** it starts Docker Desktop if it isn't running.
- **In Docker:** Postgres, Redis, the ML service and the worker. New database migrations are applied after a backup in `reports/`. The worker's image is updated when its code has changed.
- **In the terminal:** the API (reloads when its code changes) and the web app.

Ctrl+C stops the API and the web app. The Docker services keep running, so the worker carries on; `pnpm dev:stop` stops them.

AWS setup: follow [docs/setup/phase-0-aws-setup.md](docs/setup/phase-0-aws-setup.md), then run `pnpm aws:verify`.

## Common commands

```bash
# Look before you upload (read-only)
pnpm vault scan <dir> --source laptop:s21fe --dry-run
pnpm vault phone inventory --source phone:s21fe
pnpm vault phone select --source phone:s21fe --exclude Android/data
pnpm vault phone hash --source phone:s21fe
pnpm vault dry-run

# Account
pnpm vault-admin create-user
pnpm vault login            # or: pnpm vault login --recovery

# Upload, review, reconcile
pnpm vault upload laptop:s21fe phone:s21fe
pnpm vault upload phone:s21fe --include-deleted   # also re-add files you deleted from the vault for good
pnpm vault classify && pnpm vault review
pnpm vault report --verify   # every file checked in S3; writes safe-to-delete lists

# Worker backlog: give it local copies of waiting phone files over USB instead of S3 downloads
pnpm vault phone stage-pending --source phone:s21fe
pnpm vault phone stage-pending --source phone:s21fe --for streams   # phone videos waiting for streaming versions

# Your whole vault in a folder: original folders, names and dates, each file SHA-256 checked (resumable).
# Also in the app (Chrome or Edge): Settings › Backup & recovery › Export to a drive.
pnpm vault export /path/to/folder
pnpm vault decrypt "/path/to/folder/Locked folders (encrypted)"   # locked folders, with each one's passphrase or recovery key

# Upkeep
pnpm vault-admin integrity | backup | catalog | rebuild-index
pnpm vault-admin restore-drill   # the drill's automatic checks now (finish it in Settings › Backup & recovery)
pnpm vault-admin load-places   # place names for photos with GPS (GeoNames, CC BY 4.0)
pnpm vault-admin transcode-backfill [--dry-run] [--limit N]   # streaming versions of existing videos
pnpm vault-admin motion-backfill   # playable clips of existing motion photos
pnpm vault-admin analyze-backfill [--dry-run] [--limit N]   # faces and text in existing photos (local ML)
pnpm vault-admin people-cluster   # group faces into people now (also nightly)
pnpm vault-admin trips            # find trips now (also nightly)
pnpm test        # unit, integration and end-to-end tests (needs `docker compose --profile test up -d`)
pnpm test:aws    # checks presigned checksums against the real bucket
```

Progress and decisions are tracked in [PROGRESS.md](PROGRESS.md).
