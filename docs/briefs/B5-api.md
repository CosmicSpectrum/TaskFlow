# B5: HTTP API

Model: Sonnet · Read `docs/briefs/README.md` first.

## Goal
Expose every route in `packages/shared/src/api.ts` from `apps/api`, with validation, errors, security and generated OpenAPI docs. A thin layer: all logic lives in `@kb/core`.

## You own
- `apps/api/**` and its tests

## Build (D1, D14)
- Register all 20 routes from the route map in `@kb/shared` with the zod type provider: request validation and response serialization from the same schemas. Handlers call `@kb/core` (B1 read models and writes, B2 `answerQuestion` / `getConversation` / `listGaps`, B3 `submitManualChange`). Those are stubs until their builders merge: wire them anyway; test with fakes / test doubles.
- **OpenAPI docs** generated from the same schemas, served at **`/api/docs`** (reachable through the nginx proxy at `localhost:8080/api/docs`).
- **Errors:** one error envelope; map `NotFoundError` → 404, `OutdatedError` → 409 (details: current version), `NotPendingError` → 409, `LlmNotConfiguredError` → 503 `LLM_NOT_CONFIGURED`, validation → 400, rate limit → 429, everything else → 500 without leaking internals.
- **Security:** `@fastify/helmet`, CORS restricted to `WEB_ORIGIN`, body-size limits, `@fastify/rate-limit` per IP: `/api/ask` `RATE_LIMIT_ASK_PER_MIN`, `POST /api/changes` `RATE_LIMIT_CHANGES_PER_MIN`, default `RATE_LIMIT_DEFAULT_PER_MIN`, 429 with `Retry-After`. Keep `trustProxy` from `TRUST_PROXY_HOPS` (hop count) as already wired.
- Keep `buildApp({ config, db })` returning Fastify without `listen` (for `inject()`), `/health`, `/api/status` (incl. `changesProcessing`), graceful shutdown, request-id logging. The API must boot and serve non-AI routes without an API key.

## Acceptance
- `inject()` tests for every route: happy path, validation error, each mapped error, rate limit, CORS.
- `/api/docs` renders all routes; documented in `apps/api/README.md`.
- `docker compose up` with no `.env`: `/api/articles` works through `localhost:8080`, `/api/ask` returns 503 `LLM_NOT_CONFIGURED`.

## Not yours
Business logic (B1–B4), UI (B6).
