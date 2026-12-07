# @kb/api

HTTP API (Fastify). A thin layer over `@kb/core`: it validates, calls one core function, and turns
the result or error into a response.

## API docs

Swagger UI, generated from the same zod schemas that validate requests and serialize responses:

| Setup               | URL                                                       |
| ------------------- | --------------------------------------------------------- |
| `docker compose up` | <http://localhost:8080/api/docs>                          |
| `pnpm dev`          | <http://localhost:5173/api/docs> (or port 3000, directly) |

The raw OpenAPI document is at `/api/docs/json`.

## Layout

| File              | What it does                                                     |
| ----------------- | ---------------------------------------------------------------- |
| `src/app.ts`      | `buildApp({ config, db, queue })`: Fastify instance, no `listen` |
| `src/routes.ts`   | registers every entry of `API_ROUTES` (`@kb/shared`)             |
| `src/handlers.ts` | one handler per route; the compiler requires all of them         |
| `src/errors.ts`   | maps everything thrown to the error envelope                     |
| `src/security.ts` | helmet, CORS, rate limits                                        |
| `src/docs.ts`     | OpenAPI and Swagger UI                                           |
| `src/index.ts`    | entrypoint: producer-only job queue, listen, graceful shutdown   |

To add a route: add it to `API_ROUTES` in `@kb/shared`, then add its handler. It does not compile
without one.

## Errors

Every non-2xx response is `{ "error": { "code", "message", "details"? } }`.

| Status   | Code                 | When                                                                 |
| -------- | -------------------- | -------------------------------------------------------------------- |
| 400      | `VALIDATION_ERROR`   | params, query or body rejected; `details.issues[]` has the path      |
| 404      | `NOT_FOUND`          | unknown entity or URL                                                |
| 409      | `OUTDATED`           | the write was based on an old version; `details` has the current one |
| 409      | `NOT_PENDING`        | the proposal was already reviewed; `details.status`                  |
| 413, 415 | `VALIDATION_ERROR`   | body too large, unsupported content type                             |
| 429      | `RATE_LIMITED`       | see `Retry-After` and `details.retryAfterSeconds`                    |
| 500      | `INTERNAL`           | anything else; the cause is logged, never returned                   |
| 503      | `LLM_NOT_CONFIGURED` | an AI feature without `GOOGLE_API_KEY`                               |
| 503      | `INTERNAL`           | `/health` only: database unreachable                                 |

**One exception to `ERROR_HTTP_STATUS` in `@kb/shared`:** it maps `VALIDATION_ERROR` to 400, but a
request Fastify refuses before validation keeps its own status (413 body too large, 415 unsupported
content type) with that code. Clients should branch on `error.code`, not assume 400.

## Limits and security

- Rate limits are per client IP, per minute, in memory, in three budgets:
  - `POST /api/ask`: `RATE_LIMIT_ASK_PER_MIN`
  - `POST /api/changes` and `POST /api/proposals/:id/regenerate`, **together** (both queue LLM work,
    C16): `RATE_LIMIT_CHANGES_PER_MIN`
  - everything else: `RATE_LIMIT_DEFAULT_PER_MIN`
- The client IP comes from `X-Forwarded-For`, trusting `TRUST_PROXY_HOPS` proxies.
- CORS allows `WEB_ORIGIN` only.
- Request bodies are limited to 512 kB.
- There is no authentication (D14).

## Tests

```bash
pnpm vitest run --project api
```

`routes.test.ts` drives every route with core replaced by doubles, `http.test.ts` covers limits,
CORS, headers and docs, and `integration.test.ts` runs `/health` and `/api/status` on real Postgres
(needs Docker).
