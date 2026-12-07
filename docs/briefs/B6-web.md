# B6: Web app

Model: Sonnet · Read `docs/briefs/README.md` first.

## Goal
Build the Knowledge Brain UI in `apps/web` from the Grok design package, on our stack (React 19, Vite, TanStack Query, React Router, antd latest), against the `@kb/shared` contracts.

## You own
- `apps/web/**` (incl. `docker/nginx*.conf` only if the CSP must change for antd; explain it)

## Inputs
- **Design package:** `~/knowledge-brain-design.zip` (outside the repo). Extract it into a temporary folder **outside the repo**, read it, and lift layout and components **by hand** into our app. Never run its scripts or `npm install` it, and don't commit the zip or its files. It contains: `theme.ts` (antd theme, light + dark), mockups for desktop/tablet/mobile/dark, `COMPONENT_MAP.md`, `NOTES.md` (motion, shortcuts, empty-state copy, responsive rules), and React 18 + antd 5 JSX with mock data. Port to React 19 + current antd.
- `docs/design-brief-grok.md` (what was asked) and `docs/decisions.md` C12/C13.

## Build
- Screens: Library (landing, with the "Ask Knowledge Brain" bar), Ask (chat with follow-ups, citations as source cards linking to the article page with the quote highlighted and an "updated since" tag, partial / declined / conflict / progress / rate-limited / error states), Review queue (grouped by change, J/K/Enter/A/R shortcuts) + proposal drawer (per-hunk "Why this edit", evidence, applied lessons, collapsible "Why?" trace panel, Accept / Edit & accept with live diff / Reject with optional reason; outdated → "Regenerate against latest"; superseded; accepted/rejected read-only), Changes feed (with "Describe a product change" input), Article page + editor (409 conflict state), Version history (compare two versions, rollback), Knowledge gaps, global "AI not configured" banner, first-visit reviewer-name modal.
- **Data layer:** typed fetchers built from the `@kb/shared` route map + TanStack Query hooks; mutations invalidate the related queries. **Polling only** (`refetchInterval`) for the changes feed, queue badge, new-proposal toast and status indicator (C13); no websockets/SSE.
- Until B5's API is merged, run screens on mock data shaped exactly like the contracts (a small fixture layer you can switch off); the real fetchers are the default.
- **All rendered Markdown sanitized** (`rehype-sanitize`); `@uiw/react-md-editor` for editing, `react-diff-viewer-continued` (or the Grok diff component, ported) for diffs.
- Responsive per `NOTES.md`; light and dark themes.

## Acceptance
- Every screen and state from the design brief renders (mock mode) and works against the real API where routes exist.
- Component tests for the data layer and the proposal drawer's state logic (outdated / superseded / accepted).
- `docker compose up`: the app loads at `localhost:8080`, no console errors, CSP not violated.

## Not yours
API (B5) and all business logic.
