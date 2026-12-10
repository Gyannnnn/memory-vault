# Puts the current source into an existing API/worker image without starting from scratch:
# `pnpm dev` uses it when the code has changed since the image was made. The base keeps its
# installed packages; only new or changed dependencies are fetched, once (the store is a
# build cache). A full build is still `docker compose --profile app build api`.
ARG BASE=memory-vault-api:base
FROM ${BASE}
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages packages
COPY apps/api apps/api
COPY apps/cli apps/cli
RUN --mount=type=cache,id=memory-vault-pnpm-store,target=/root/.local/share/pnpm/store \
  pnpm install --frozen-lockfile --prefer-offline --filter "@memory-vault/api..." \
  && pnpm --filter @memory-vault/api exec prisma generate
WORKDIR /app/apps/api
