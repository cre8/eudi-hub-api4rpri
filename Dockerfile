FROM docker.io/library/node:26-alpine3.24 AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci
COPY tsconfig.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

# The EUDI Hub Monitor (MONITOR_URL): static files, so one build is enough for all platforms
FROM --platform=$BUILDPLATFORM docker.io/library/node:26-alpine3.24 AS site
WORKDIR /app/monitor
COPY monitor/package.json monitor/package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci
# The site takes the types of the answers from the service
COPY src/analysis/contract.ts /app/src/analysis/contract.ts
COPY monitor ./
RUN npm run build

FROM docker.io/library/node:26-alpine3.24 AS production
WORKDIR /app
ARG VERSION=dev
ENV NODE_ENV=production \
    NO_COLOR=1 \
    VERSION=$VERSION \
    PORT=3000 \
    DATA_DIR=/data \
    NOTIFY_DATA_DIR=/notify
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
COPY --chown=node:node package.json LICENSE ./
COPY --chown=node:node assets ./assets
COPY --from=site --chown=node:node /app/monitor/dist ./monitor/dist
# Event log, log identity, sync state and signing keys. Must be a persistent
# volume: losing it starts a new event log (new log_id) and a new trust anchor.
# /notify holds the subscriptions (NOTIFICATIONS_ENABLED). A volume of its own, because it has
# personal data and must not be in the long-term backup of /data.
RUN mkdir -p /data /notify && chown node:node /data /notify && chmod 700 /notify
VOLUME /data /notify
USER node
EXPOSE 3000
# Docker image format only; Podman (OCI format) takes the check from compose/Quadlet.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1:3000/status || exit 1
CMD ["node", "dist/main.js"]
