# @kb/web

React 19 + Vite + antd + TanStack Query + React Router. Talks to the API only through the route map
in `@kb/shared`. Layout and theme are ported from the design package.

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

The app uses the real API unless asked otherwise. Add `?mock=1` to any URL to switch that tab to
sample data (a "Mock data" tag shows in the header); `?mock=0` switches back. State resets on reload.

`&scenario=` shows a particular state: `nokey`, `empty`, `slow`, `error`, `ratelimit`, `conflict`.

`VITE_API_MOCK=1 pnpm --filter @kb/web dev` starts the dev server in mock mode.

## Shortcuts

Review queue: `J`/`K` move, `Enter` opens (`A` opens too, `R` opens with the reject dialog).
Proposal drawer: `A` accept, `R` reject, `Esc` close.
