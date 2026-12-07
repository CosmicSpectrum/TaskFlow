# Design brief: Knowledge Brain UI

You are the UI designer for **Knowledge Brain**, an internal tool for a fictional work-management SaaS called **TaskFlow**. Please design the screens below. Your output will be implemented by an engineer in **React + Ant Design (antd)**, so design with antd components and theming in mind.

## 1. Product in one paragraph

TaskFlow's support relies on ~30 help-center articles that go stale every week as the product changes. Knowledge Brain (a) answers support questions only from those articles, with citations, and honestly declines when the answer isn't there, and (b) keeps the articles up to date: when a product change arrives (automatically from a release-notes feed, or typed in by a person), an AI agent proposes article edits, new articles, or archivals. A human reviewer accepts, edits, or rejects each proposal; accepted changes go live immediately. Rejections teach the system ("lessons") so future proposals improve.

## 2. Users and what they need

- **Enablement reviewer** (primary): reviews AI proposals quickly and confidently. Needs to see *exactly* what changes, *why*, and *what triggered it*, then decide in seconds.
- **Support agent**: asks questions in a chat, trusts answers because every claim is cited, and is never given a confident wrong answer.

Design goal: **save the reviewer time and build trust in the AI.** Clarity of flow matters more than visual flourish.

## 3. Constraints

- **Ant Design** components and tokens (`ConfigProvider` theme). Prefer stock antd patterns: Layout + Sider, Table, Card, List, Tag, Badge, Drawer, Modal, Timeline, Tabs, Alert, Result, Empty, Skeleton, notification, Descriptions, Steps.
- **Responsive**: design for desktop (1280–1440px) and show how each screen adapts to tablet and mobile using antd's grid and breakpoints (e.g. sidebar collapses to a menu, tables become lists, the proposal diff switches from side-by-side to inline).
- Calm, neutral, professional work-tool feel; one accent color.
- Light theme required; a dark variant is a nice-to-have.
- Markdown is the article format (rendered view + a side-by-side Markdown editor with preview).

## 4. Navigation (left sidebar)

1. **Library** (articles), the **default landing page**
2. **Ask** (support chat), also reachable from a prominent "Ask Knowledge Brain" bar at the top of the Library page
3. **Review queue**, with a badge showing pending proposals count
4. **Changes** (incoming product changes feed)
5. **Knowledge gaps** (questions the system couldn't answer)

Top bar: product name, the current reviewer's name (set via a small first-visit modal: "What's your name?"; no login), and a global status indicator (see 6.10).

## 5. Semantic colors (please define tokens)

- Proposal type: **Create** / **Update** / **Archive**, each with a distinct tag color.
- Proposal status: **Pending**, **Accepted**, **Rejected**, **Outdated** (warning), **Superseded** (muted).
- Change status: **Received**, **Processing** (animated), **Proposed (N)**, **No impact**, **Failed**.
- Change type: **Update**, **New feature**, **Deprecation**.
- Answer outcome: **Answered**, **Partial**, **Declined**. Declined must look honest and calm, *not* like an error.

## 6. Screens

For each screen, design the default state plus the listed states (empty, loading, error, special).

### 6.1 Review queue
List of pending proposals, grouped by the product change that triggered them.
- Group header: change ID + title (e.g. "CHG-001 · Higher monthly automation limits"), source (Feed / Manual), published date.
- Proposal card: type tag, article title + ID (e.g. "kb-024 · Automation actions and monthly limits"), one-line rationale, number of edits, flags (Outdated / Superseded), "Applied 2 lessons" chip if any, time created.
- Filters: status, type, change. Optional keyboard hints (J/K to move, A accept, R reject).
- States: empty ("All caught up"), loading (skeleton cards).

### 6.2 Proposal detail (Drawer from the queue, or full page; your call)
- Header: type tag, article title, triggering change (link), status.
- **Rationale**: why this proposal exists.
- **Update proposals: the diff is the hero.** Before/after diff of the article (side-by-side or inline, your call), where **each changed hunk carries its own short "reason" annotation** (e.g. "Standard limit raised from 250 to 1,500 per CHG-001 as corrected by CHG-004").
- **Create proposals**: full rendered preview of the new article + its title, category, tags.
- **Archive proposals**: current article preview + reason + optional "replaced by" link.
- **Evidence**: quotes from the release note and from the article that justify it.
- **Applied lessons**: the reviewer rules this proposal followed (rule text, e.g. "When a feature is renamed, update existing articles; don't archive them.").
- **"Why?" panel** (collapsible, for the curious): pipeline steps the agent took: candidate articles found, per-article verdict (affected / not affected + reason), and per-step latency/tokens.
- **Actions**: Accept · Edit & accept (opens the Markdown editor prefilled with the proposed text; the diff updates live) · Reject (modal with optional reason, hint text: "Your reason teaches Knowledge Brain to make better proposals").
- **Special states**:
  - **Outdated**: warning banner "This article changed after the proposal was drafted", a small diff of what changed since, a primary **Regenerate against latest** button; Accept disabled.
  - **Superseded**: muted banner "Superseded by CHG-004 (a correction)", link to the new proposals; actions disabled.
  - **Accepted / Rejected**: read-only with reviewer, time, reason, link to the resulting article version.
  - Regenerating (in progress), error.

### 6.3 Changes feed
Live feed of product changes, newest first (feels like release-note threads arriving in a channel).
- Top: **"Describe a product change"** text area + Submit (free text, e.g. "Guests can now comment on boards on the Pro plan.").
- Each item: change ID, title, change type tag, plans affected (tags), source (Feed / Manual), published date, status; when Proposed, "3 proposals →" link to the queue filtered by this change; when it corrects another change: "Corrects CHG-001" link; when Failed: error text.
- New items should visibly arrive (subtle highlight/animation). Processing shows an in-progress indicator.
- States: empty, loading.

### 6.4 Library (landing page)
- At the top, a prominent **"Ask Knowledge Brain"** input: typing a question and pressing Enter opens the Ask chat with that question.
- Search box (full-text) + filters: category (Boards, Views, Automations, Integrations, Plans & Billing), status (Active / Archived).
- Table: title, category, tags, last updated, version number, status, "N pending proposals" indicator.
- Row → Article page. States: empty search result, loading.

### 6.5 Article page
- Title, category, tags, help-center URL, version N, last updated, last author.
- Rendered Markdown body.
- **Citation landing state**: when opened from a chat citation, the cited sentence is **highlighted and scrolled into view**; if the article changed since that answer, a notice: "This article was updated after the answer that cited it."
- Banner if pending proposals exist for this article (link to them).
- Actions: Edit · History · Archive (confirm modal). Archived articles show an "Archived" state with Restore (via rollback).

### 6.6 Article editor
- Fields: title, category, tags, change note; side-by-side Markdown editor with live preview.
- Save / Cancel.
- **Conflict state**: "Someone else changed this article while you were editing" with a diff of their changes and options to reload or copy your text.

### 6.7 Version history
- Timeline of versions: version number, source tag (Seed / Manual edit / Accepted proposal / Rollback), author, date, note, link to the proposal/change that caused it.
- Pick any two versions to compare (diff).
- **Roll back to this version** (confirm modal: "This creates a new version with this content. History is kept.").

### 6.8 Ask (support chat)
- Conversation thread with follow-up questions ("New conversation" button).
- **Answered**: answer text with inline citation markers [1] [2]; source cards beneath (article title, quoted snippet, link to the article page landing on the highlighted quote; tag "Updated since" when applicable).
- **Partial**: the answered part, then a clearly separated "Not in the knowledge base" note for the missing part.
- **Declined**: calm, honest message ("I couldn't find this in the knowledge base, so I won't guess.") + "Flagged as a knowledge gap".
- **Conflicting sources**: answer notes that an older article disagrees (e.g. "kb-009 (2024) says guests are view-only; newer articles say they can edit assigned items").
- Progress indicator while working, ideally showing steps: Searching → Checking sources → Verifying.
- Rate-limited state ("Too many questions, try again in a minute"), error state.

### 6.9 Knowledge gaps
Simple list of declined questions: question, times asked, last asked, reason ("not covered" / "couldn't verify"). Empty state.

### 6.10 Global states
- **"AI not configured"**: the app runs without an API key. Library, editor and history work; Ask and proposal generation show a clear explanation of how to add a key. Show as a top banner + disabled AI actions.
- Toast notification when new proposals arrive ("2 new proposals from CHG-002").
- First-visit reviewer-name modal.

## 7. Key flows to illustrate (storyboard or numbered frames)

1. **Full loop**: a change arrives in the feed → toast → reviewer opens the proposal → reads per-hunk reasons → Accept → article shows new version → asking a question now returns the updated answer with a citation.
2. **Outdated**: a proposal becomes outdated after a manual edit → Regenerate against latest.
3. **Rollback** from version history.

## 8. Sample data (use real-looking content)

If the files `taskflow-kb-articles.json` (the 30 articles) and `taskflow-product-changes.csv` (the 4 changes) are attached, use them for mock content (library table, article pages, changes feed). The examples below are the key ones to show.

- Change **CHG-001** (Feed, Update, plans Standard; Pro): "Higher monthly automation limits. Standard: 250 → 1,000 actions/month. Pro: 25,000 → 50,000."
- Change **CHG-004** (Feed, Update): "Correction to CHG-001: Standard rises to 1,500, not 1,000." → CHG-001's pending proposals become Superseded.
- Change **CHG-002** (Feed, New feature): "Automation Run History": every board lists automation runs incl. failures, retry with one click; 30 days on Standard, 90 on Pro/Enterprise.
- Proposal: **Update kb-024 "Automation actions and monthly limits"**, 2 edits:
  - "**Standard:** 250 actions per month" → "**Standard:** 1,500 actions per month" (reason: limit raised per CHG-004)
  - "**Pro:** 25,000 actions per month" → "**Pro:** 50,000 actions per month" (reason: limit raised per CHG-001)
- Proposal: **Create "View and retry automation runs"** (Automations) from CHG-002.
- Proposal: **Update kb-026 "Troubleshoot automations that didn't run"**: replaces "TaskFlow doesn't keep a history of automation runs." with guidance to use Automate > Run history.
- Chat: "What's the monthly automation limit on the Standard plan?" → answered with citation to kb-024. "Can I export a Timeline view to PDF?" → answered "not yet available", citing the updated article. "Does TaskFlow integrate with Salesforce?" → declined.

## 9. Out of scope (don't design)

Login/auth screens, user management, a lessons management page, settings pages, marketing pages.

## 10. What to deliver

1. **Theme tokens** as an antd `ConfigProvider` theme object (colorPrimary, semantic colors from section 5, border radius, font sizes, spacing).
2. For **each screen in section 6**: a high-fidelity mockup image of the default state, plus the special states listed for it (can be smaller frames).
3. **Storyboards** for the 3 flows in section 7.
4. A **component map**: for each screen, which antd components you used for each region.
5. Optional but very welcome: **React + antd JSX** for each screen with hardcoded mock data (no data fetching), so the engineer can lift layout directly.
6. Short notes on any interaction details not obvious from the images (animations, keyboard shortcuts, empty-state copy).

Package everything as **one zip file** (images, theme file, JSX files, notes).
