# syntax=docker/dockerfile:1

# One image for the Node services (api, worker, migrate, changelog-mock: different commands) and a
# second target for the web UI (nginx serving the Vite build). Build context: the repository root.
#
#   docker build --target app .   docker build --target web .   (compose does both)

# Base images pinned to an exact version and digest (Dependabot keeps both current).
ARG NODE_IMAGE=node:26.13.1-slim@sha256:abe7e5a82b61a8ef67b315b85497c9e65173387ccf2f4a029248184b8e020be5
ARG NGINX_IMAGE=nginxinc/nginx-unprivileged:1.30.6-alpine@sha256:f5116ed4606f3eb015dd4a8e28cb9b351476dc0ad4bc6e9f93b19cec130cdf03

# ---------------------------------------------------------------------------------------------
# base: Node + pinned pnpm (corepack no longer ships with Node 25+).
FROM ${NODE_IMAGE} AS base
ARG PNPM_VERSION=12.23.0
ENV CI=true
RUN npm install --global --no-fund --no-audit "pnpm@${PNPM_VERSION}" && pnpm --version
WORKDIR /app

# ---------------------------------------------------------------------------------------------
# manifests: lockfile + every workspace manifest, so dependency layers only rebuild when they change.
FROM base AS manifests
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
COPY apps/changelog-mock/package.json apps/changelog-mock/
COPY apps/web/package.json apps/web/
COPY apps/worker/package.json apps/worker/
COPY packages/core/package.json packages/core/
COPY packages/db/package.json packages/db/
COPY packages/shared/package.json packages/shared/
COPY eval/package.json eval/

# deps: full install (dev dependencies included) for building.
FROM manifests AS deps
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --store-dir /pnpm/store

# prod-deps: production dependencies of the Node services only (no web, eval, test or build tools).
FROM manifests AS prod-deps
RUN --mount=type=cache,id=pnpm-store,target=/pnpm/store \
    pnpm install --frozen-lockfile --prod --store-dir /pnpm/store \
      --filter "@kb/api..." --filter "@kb/worker..." --filter "@kb/changelog-mock..."

# ---------------------------------------------------------------------------------------------
# build: compile the Node services and the packages they use (tsc → dist/). Test helpers
# (`@kb/core/testing`, `@kb/db/testing`) are deleted so they never reach the runtime image.
FROM deps AS build
COPY . .
RUN pnpm --recursive \
      --filter "@kb/api..." --filter "@kb/worker..." --filter "@kb/changelog-mock..." \
      run build \
 && rm -r packages/core/dist/testing packages/db/dist/testing.*

# web-build: Vite production bundle.
FROM deps AS web-build
COPY . .
RUN pnpm --filter @kb/web run build

# ---------------------------------------------------------------------------------------------
# web: unprivileged nginx (uid 101, port 8080) serving the SPA and proxying /api and /health.
FROM ${NGINX_IMAGE} AS web
COPY docker/nginx.conf /etc/nginx/conf.d/default.conf
COPY docker/nginx-security-headers.conf /etc/nginx/snippets/security-headers.conf
COPY --from=web-build /app/apps/web/dist /usr/share/nginx/html
EXPOSE 8080
HEALTHCHECK --interval=10s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -q --spider http://127.0.0.1:8080/ || exit 1

# ---------------------------------------------------------------------------------------------
# app: pruned workspace (prod node_modules + dist + migrations + data), read-only, non-root.
# Default target. Pick the service with the command, e.g. `node apps/api/dist/index.js`.
FROM ${NODE_IMAGE} AS app
ENV NODE_ENV=production \
    NODE_OPTIONS=--enable-source-maps \
    HOST=0.0.0.0 \
    DATA_DIR=/app/data
WORKDIR /app
COPY --from=prod-deps /app ./
COPY --from=build /app/packages/shared/dist packages/shared/dist
COPY --from=build /app/packages/db/dist packages/db/dist
COPY --from=build /app/packages/db/migrations packages/db/migrations
COPY --from=build /app/packages/core/dist packages/core/dist
COPY --from=build /app/apps/api/dist apps/api/dist
COPY --from=build /app/apps/worker/dist apps/worker/dist
COPY --from=build /app/apps/changelog-mock/dist apps/changelog-mock/dist
COPY data ./data
USER node
EXPOSE 3000 4000
CMD ["node", "apps/api/dist/index.js"]
