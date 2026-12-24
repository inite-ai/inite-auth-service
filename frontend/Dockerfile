# One base for every stage, so the build and the runtime share its layers.
FROM node:20-alpine@sha256:fb4cd12c85ee03686f6af5362a0b0d56d50c58a04632e6c0fb8363f609372293 AS base

WORKDIR /app

# All dependencies, once: the build needs the dev ones (tailwind, typescript).
# The npm download cache is a BuildKit cache mount, so it is in no layer.
FROM base AS deps

COPY package*.json ./
RUN --mount=type=cache,target=/root/.npm npm ci

FROM deps AS builder

# Build args
ARG NEXT_PUBLIC_API_URL=http://localhost:3002
ENV NEXT_PUBLIC_API_URL=$NEXT_PUBLIC_API_URL

# Copy source
COPY . .

# Build. next.config.js sets `output: 'standalone'`, so .next/standalone holds
# server.js and exactly the node_modules files the server loads.
RUN npm run build

# Production image: the traced server, the static assets and public/. No
# node_modules install, no devDependencies, no build cache.
FROM base

# Create non-root user. /app is its own, as before.
RUN addgroup -g 1001 -S nodejs && \
    adduser -S nextjs -u 1001 && \
    chown nextjs:nodejs /app

# --chown on the copy: a separate `chown -R` layer would store every file twice.
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static
COPY --from=builder --chown=nextjs:nodejs /app/public ./public

USER nextjs

EXPOSE 3003

ENV NODE_ENV=production
ENV PORT=3003
# server.js binds to $HOSTNAME, which Docker sets to the container's own name,
# so it has to be said. `next start` listened on every interface, IPv6 and
# IPv4: `::` where the kernel has IPv6, 0.0.0.0 where it has none. Not 0.0.0.0
# everywhere: the health checks ask for http://localhost, which busybox wget
# resolves to ::1 first, and an IPv4-only listener refuses it.
CMD ["sh", "-c", "if grep -q . /proc/net/if_inet6 2>/dev/null; then HOSTNAME=::; else HOSTNAME=0.0.0.0; fi; export HOSTNAME; exec node server.js"]
