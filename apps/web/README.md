# @kb/web

React 19 + Vite + antd + TanStack Query + React Router. Talks to the API only through the route map
in `@kb/shared`. Layout and theme are ported from the design package
(light theme only, laid out for desktop).

```
pnpm --filter @kb/web dev      # dev server on :5173, proxies /api to the local API
```

## Where things are

| Path                                | What                                                                                     |
| ----------------------------------- | ---------------------------------------------------------------------------------------- |
| `src/api/`                          | `client.ts`: typed, validating fetcher. `queries.ts`: hooks, polling, cache invalidation |
| `src/pages/`                        | One file per screen; the review queue and proposal drawer are in `pages/review/`         |
| `src/pages/review/proposalState.ts` | Which actions each proposal state allows (pure, tested)                                  |
| `src/lib/diff.ts`                   | Turns proposal edits and text changes into diff hunks                                    |
| `src/lib/rehype.ts`                 | Citation highlighting and `[n]` markers (runs after sanitizing)                          |
| `src/components/Markdown.tsx`       | The only place Markdown is rendered (sanitized)                                          |
| `src/mock/`                         | In-memory API with sample data                                                           |

## Mock mode

Sample data held in memory, for development and for future end-to-end and component tests. It exists
**only** in the dev server and in builds made with `VITE_API_MOCK=1`; a production build (including
`docker compose up`) contains neither the mock server nor its data (C16).

- Dev server: add `?mock=1` to any URL to switch that tab (a "Mock data" tag shows in the header);
  `?mock=0` switches back.
- Mock build: `VITE_API_MOCK=1 pnpm --filter @kb/web build` starts in mock mode.
- `&scenario=` shows a particular state: `nokey`, `empty`, `slow`, `error`, `ratelimit`, `conflict`.
- Tests call `createMockFetch()` from `src/mock/server.ts` directly.

State resets on reload.
