# One base for every stage, so the build and the runtime share its layers.
FROM node:24-alpine@sha256:d32cdf619f63fe0471182d08996dd516c6275bb5fd31ae06e55a570bd9e1ad43 AS base

WORKDIR /app

# Build stage
FROM base AS builder

# Copy package files and prisma schema/config
COPY package*.json ./
COPY tsconfig*.json ./
COPY nest-cli.json ./
COPY prisma ./prisma
COPY prisma.config.ts ./

# Install dependencies, once (postinstall runs `prisma generate`). The npm
# download cache is a BuildKit cache mount, so it is in no layer.
RUN --mount=type=cache,target=/root/.npm npm ci

# Generate Prisma client
RUN npx prisma generate

# Copy source
COPY src ./src
COPY scripts ./scripts
# The OAuth client manifests: `npm run build` copies them into dist/cli/clients/
# beside dist/cli/scripts/clients-apply.js (docs/CLIENTS.md).
COPY clients ./clients

# Build
RUN npm run build

# Drop devDependencies but keep the generated Prisma client + its runtime
# deps (@prisma/client, @prisma/client-runtime-utils, @prisma/adapter-pg, pg)
# correctly linked. The prisma CLI is a runtime dependency: the container
# migrates its own database at boot (scripts/migrate.js), with the CLI version
# the lockfile pins rather than whatever `npx prisma` would download.
# --ignore-scripts so the root postinstall (prisma generate) doesn't re-run.
#
# Then drop what the production tree still carries and nothing loads at run
# time: the TypeScript compiler and type packages (peers of the prisma
# packages), and the parts of the prisma CLI that serve `prisma dev` and
# `prisma studio` — the embedded Postgres, the MySQL driver, the Studio UI's
# libraries. The CLI loads @prisma/dev and @prisma/studio-core at start, so
# those two stay. The last command starts the CLI, so a prisma release that
# begins to load one of the removed packages at start fails the build here;
# the image smoke test (scripts/ci/smoke-image.sh) runs the real migration.
RUN npm prune --omit=dev --ignore-scripts && \
    rm -rf node_modules/typescript node_modules/@types \
           node_modules/@electric-sql node_modules/mysql2 \
           node_modules/react node_modules/react-dom \
           node_modules/elkjs node_modules/@visx node_modules/@radix-ui && \
    node node_modules/prisma/build/index.js --version

# Production stage
FROM base

# Create non-root user. /app is its own, as before.
RUN addgroup -g 1001 -S nodejs && \
    adduser -S nestjs -u 1001 && \
    chown nestjs:nodejs /app

# Copy the pruned production node_modules (incl. the generated client) and the
# runtime files straight from the builder — no reinstall, no regeneration, so
# the Prisma 7 driver-adapter client keeps its exact dependency linkage.
# --chown on each copy: a separate `chown -R /app` layer stores every file a
# second time, which doubled this image.
COPY --from=builder --chown=nestjs:nodejs /app/node_modules ./node_modules
COPY --from=builder --chown=nestjs:nodejs /app/package*.json ./
COPY --from=builder --chown=nestjs:nodejs /app/prisma ./prisma
COPY --from=builder --chown=nestjs:nodejs /app/prisma.config.ts ./
COPY --from=builder --chown=nestjs:nodejs /app/dist ./dist
COPY --from=builder --chown=nestjs:nodejs /app/scripts ./scripts

USER nestjs

EXPOSE 3002

# No update checks / telemetry from the prisma CLI at boot.
ENV CHECKPOINT_DISABLE=1 PRISMA_HIDE_UPDATE_MESSAGE=1

# Bring the database to the current schema — empty, tracked or `db push`-built
# alike (see scripts/migrate.js, docs/MIGRATIONS.md) — then start the app.
# Idempotent: on an up-to-date database it applies nothing.
CMD ["sh", "-c", "node scripts/migrate.js && exec node dist/main"]
