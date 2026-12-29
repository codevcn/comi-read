# Comi Read — Standalone NestJS/TypeScript Backend
# Zero .NET runtime required.

FROM node:24-bookworm-slim AS builder
WORKDIR /app/server-nest

COPY server-nest/package.json server-nest/package-lock.json ./
RUN npm ci

COPY server-nest/tsconfig.json server-nest/nest-cli.json ./
COPY server-nest/src ./src
RUN npm run build && npm prune --omit=dev

FROM node:24-bookworm-slim AS runtime
WORKDIR /app

ENV NODE_ENV=production \
    PORT=5000 \
    COMI_CONFIG_DIR=/app/config \
    COMI_WWWROOT_DIR=/app/wwwroot

RUN apt-get update && apt-get install -y --no-install-recommends curl tzdata \
    && rm -rf /var/lib/apt/lists/* \
    && useradd -m -u 1000 comi

COPY --from=builder /app/server-nest/node_modules ./server-nest/node_modules
COPY --from=builder /app/server-nest/dist ./server-nest/dist
COPY --from=builder /app/server-nest/package.json ./server-nest/package.json
COPY LICENSE ./LICENSE

RUN mkdir -p /app/config /app/wwwroot && chown -R comi:comi /app
USER comi

EXPOSE 5000
HEALTHCHECK --interval=30s --timeout=10s --start-period=20s --retries=3 \
  CMD curl -fsS http://localhost:5000/api/Health || exit 1

WORKDIR /app/server-nest
CMD ["node", "dist/main.js"]
