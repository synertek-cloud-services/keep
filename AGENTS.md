# Keep — Agent Instructions

Single source of truth for Claude Code, Codex and any other agent. This is the only instruction file in the repo (no `CLAUDE.md`). Rules and invariants come first; the architecture reference follows under "Project reference".

## Start here

1. Read `~/projects/estate/ESTATE.md` (private repo `synertek-cloud-services/estate`; `git pull` first) for the GitHub org, Cloudflare account and deploy path. If this file disagrees with it, flag the disagreement instead of choosing a side. Never put account IDs, tokens or secrets in docs.
2. Read the newest entry in `PROJECT_LOG.md` (current status and open work) and `STYLE.md` before changing UI patterns.
3. Commits carry Jeremy identity only: no `Co-Authored-By` or other AI attribution. Work on a branch and open a PR.

## Architecture and workflow

- Keep is one SvelteKit app deployed to Cloudflare Workers, with Cloudflare D1 accessed through Drizzle and a private Cloudflare R2 bucket for ticket attachment bytes. Do not introduce a separate browser API/client layer: browser-facing features normally use colocated `load` functions and form actions.
- Use the repository's actual package manager (`pnpm`). Do not use `make` (the owner does not run it): use `pnpm check`, `pnpm test`, `pnpm build`, `pnpm exec drizzle-kit generate`, and `pnpm exec wrangler d1 migrations apply keep --local`. Do not create `package-lock.json`.
- Access D1 from request context through `platform.env.DB`/`getDb(platform)`, never through a global or module-level connection.
- Keep `worker-configuration.d.ts` wired into `src/app.d.ts`; a clean type-check can otherwise hide missing Cloudflare ambient types.
- Never commit `wrangler.jsonc`, `.dev.vars`, `ADMIN_SECRET`, `CONFIG_ENCRYPTION_KEY`, raw session tokens, or raw API keys.

## Database and migrations

- Follow the schema conventions in `src/lib/server/db/schema.ts`: app-assigned UUID text primary keys, integer Unix timestamps, integer booleans, and explicit joins rather than Drizzle's `relations()` API.
- After editing `schema.ts`, **always** generate a migration with `pnpm exec drizzle-kit generate`. Never use `drizzle-kit push`.
- Never hand-edit a migration that may already have been applied. Make the next schema change and generate a new migration.
- Generated migrations contain DDL only. For new required baseline/reference data, append deterministic `INSERT` statements to the newly generated migration before applying it.
- Required product data belongs in migrations. Fictional/demo data belongs only in `scripts/demo-worlds.mjs` and `scripts/seed-demo.mjs`, invoked explicitly.
- `node scripts/seed-demo.mjs --world <name> --local --reset --yes` is destructive: it rebuilds local D1 and deletes real users, including the bootstrapped admin. Do not run it without explicit authorization.
- Stop `pnpm dev` gracefully. Force-killing `workerd` can corrupt/lock local D1 state. Removing `.wrangler/state` is destructive and requires re-migration and admin bootstrap.

## Authentication and authorization

- `src/hooks.server.ts` is the single session-resolution path and sets `locals.user`. Session-gated routes belong under `(app)/`; admin-only routes belong under `(admin)/`. Rely on their `+layout.server.ts` gates rather than adding parallel auth checks.
- Browser sessions use the `keep_session` httpOnly cookie. Do not add bearer-token or `localStorage` session auth.
- `/api/tickets/ingest` is the deliberate exception: it authenticates external systems with hashed API keys from `src/lib/server/auth/apiKeys.ts`, not Keep users. Do not route it through session auth.
- Store only `sha256hex(token)`/`sha256hex(key)`, in columns named `*Hash`. Raw credentials may exist only transiently in a cookie or reveal-once response.
- Keep the two roles (`admin` and `tech`) unless requirements explicitly change.

## Ticket lifecycle, SLA, and numbering

- All status changes go through the operations in `src/lib/server/tickets.ts`, such as `triageTicket` and `setStatus`; never issue a bare status update.
- `setStatus` must enforce `TRANSITIONS` from `src/lib/sla.ts`. Update that transition table when deliberately changing the state machine rather than bypassing it.
- A ticket cannot leave `triage` without a priority. `triage` intentionally has no ordinary transition; use `triageTicket`.
- Integration tickets may start outside triage only because their priority is trusted and their SLA clocks begin at creation.
- `responseDueAt` and `resolutionDueAt` are snapshots taken at triage exit or integration creation. SLA policy edits must never recalculate existing ticket deadlines.
- `tickets.contractId` is selected at creation or explicit ticket edit and is never recomputed when a company's default changes. A new assignment must be Active, in term, and belong to the ticket's company; the existing assignment may remain after expiry.
- Time entries snapshot the ticket's `contractId`, billing model, and hourly/overage rate at entry creation. Contract edits must not update historical time-entry billing fields.
- New time entries persist organization-local start/end input as exact UTC `startAt`/`endAt` instants and derive `durationMinutes` server-side. Never trust a client-supplied duration. `notes` is the potentially customer-facing work summary; `internalNotes` must remain separate.
- `billingOffsetMinutes` is signed and time-to-bill is `durationMinutes + billingOffsetMinutes`; validation must keep the result between zero and 24 hours. `tickets.estimatedMinutes` is optional and Time Summary derives remaining work rather than storing it.
- Keep SLA-state math in the pure shared `src/lib/sla.ts` so server decisions and `SlaCountdown.svelte` cannot diverge.
- Ticket-number claims must remain one atomic `INSERT ... ON CONFLICT ... RETURNING` statement in `src/lib/server/ticketNumber.ts`. Never replace it with read-then-write logic. The format is per-day `T-YYYYMMDD-XXXX`.
- The ticket-number date key uses the validated IANA timezone from the singleton `organization_settings` row. Keep timestamps stored in UTC; use the setting only for business-calendar boundaries/presentation. Never rewrite existing numbers after a timezone change.

## Routes and data flow

- `src/routes/api/` is for machine-to-machine endpoints. Do not place browser pages there.
- Prefer SvelteKit `load`/actions for browser workflows. A small JSON helper under a page route is acceptable only for page-local interactivity, such as dashboard drag/resize.
- Keep static path segments distinct from parameterized route usage when adding nested routes.
- Ticket sort, filter, and page state stays in URL query parameters. Only column visibility and page-size defaults are persisted per user in D1, never in `localStorage`.
- Ticket workspace layouts use the versioned contract in `src/lib/ticketWorkspace.ts`. The organization layout is the default and a nullable user layout is an override; null must continue to mean “follow the current organization default.” Validate all saved JSON through `parseTicketWorkspaceLayout` and never permit core workflow widgets to be hidden.
- Ticket detail routes belong under the standalone authenticated `(workspace)` group, not the main `(app)` shell. Ticket links should use `openTicketWorkspace()` so operational work opens separately while direct URLs remain session-gated.
- Stable pagination requires SQL filtering, `LIMIT`/`OFFSET`, a matching `COUNT(*)`, and a deterministic final order term. Ticket sorting always uses `ticketNumber` as its tiebreaker; priority uses severity order rather than alphabetic order.
- The ticket column catalog's `sortable` flags and `TicketSortKey` resolver are deliberately hand-synchronized. Do not derive one automatically from the other. SLA remains non-sortable because it is client-computed.

## Attachments

- Ticket attachment bytes live only in the private `ATTACHMENTS` R2 binding; D1's `attachments` table stores metadata, ownership, visibility, and an opaque unique `storageKey`. Never store file bodies in D1 or expose direct/public R2 URLs.
- Uploads are ticket Activity actions. Validate non-empty size, the organization-wide byte limit, and normalized MIME allowlist before writing R2. Sanitize the display filename, generate the object key server-side, and remove the R2 object if the subsequent D1 insert fails.
- Attachment downloads use the session-gated `(workspace)` route and must match both `ticketId` and `attachmentId`. Always force `Content-Disposition: attachment`, use `Cache-Control: private, no-store`, and set `X-Content-Type-Options: nosniff`.
- Internal is the safe default, matching notes. The uploader may delete their attachment; an admin may delete any. Keep both upload and delete authorization server-side even when the UI hides unavailable actions.
- Organization attachment policy lives in the singleton `organization_settings` row. Defaults are 25 MB and the MIME list in `src/lib/attachmentPolicy.ts`; parsing must fall back safely if stored JSON is malformed.
- `wrangler.jsonc.example` contains the committed R2 binding template; real `wrangler.jsonc` remains gitignored. Demo worlds do not seed attachment rows because they cannot provide matching R2 objects.

## Navigation and styling

- There is no component library or Tailwind. Use the tokens and generic classes in `src/app.css`, and keep shared token values synchronized with Beacon's `style.css`.
- Consult `STYLE.md` and the reference implementation before extending an established pattern: list cards, full-page forms, modals, accordion navigation, column chooser, sortable headers, or pagination.
- Prefer scoped, page-local CSS duplication for one-off variations over creating premature shared components. Promote only genuine reusable patterns, then document them in `STYLE.md`.
- Navigation is catalog-driven by `NAV_SECTIONS` in `src/lib/navigation.ts`. Add a top-level module there and add its routes; do not hard-code it into `Sidebar.svelte`.
- Sidebar sections can use flat links or labeled groups and can be open simultaneously. Do not convert the established accordion into a single-open accordion.
- Icons are statically authored in `Icon.svelte`; do not add an icon-library dependency or inject SVG with `{@html}`.
- For list customization, follow the ticket list: stable typed catalogs, defensive preference parsing with safe defaults, server persistence, and render-by-key switching.

## Testing and verification

- Add Vitest coverage in the same change for new business logic without a Beacon precedent, especially state machines, SLA/date math, routing, and concurrency-sensitive behavior.
- Pure CRUD work generally requires `pnpm check` plus proportionate manual verification; it does not need tests solely for coverage.
- Run `pnpm test` when changing shared business logic and `pnpm check` for code changes. Run `pnpm build` when changing deployment/runtime integration or before claiming production readiness.
- Migration changes require generation, local application, type-checking, and—when risk warrants—a fresh-database migration check.
- Do not claim Entra SSO or production deployment is verified based only on compilation or dry-run. The outstanding live checks are a real Entra token exchange and a real Cloudflare deployment.

## Current direction

- V1 plus operational Contracts, organization timezone/time-entry policy, Work Types, Resource Roles, the configurable three-column ticket workspace, and secure R2-backed ticket attachments is implemented. Local demo worlds, dashboard widgets, admin CRUD, ticket ingestion, configurable ticket lists, and curated Companies/Contracts directories are also in place.
- Contract money is integer cents, included time is integer minutes, and contract dates are UTC date-only epoch seconds. Preserve those representations and the one-default-per-company unique-index invariant.
- The attachment milestone is commit `2202e09`; migration `0013_misty_eddie_brock.sql` is applied locally. At the 2026-09-14 handoff (re-verify before relying on it), 68 tests pass, `pnpm check` reports 0 errors/0 warnings, the production build passes, and no dev server is running.
- Likely next work is attachment polish (preview/virus-scanning or richer client-visible delivery only if requirements justify it), then contract consumption/invoicing rules. Timesheets v1 (internal time entries with submit/approve/reject/reopen) shipped 2026-09-14; see its section under Project reference.
- Treat `PROJECT_LOG.md` as the current handoff record and add a new newest-first entry after substantial project work or an important decision.

# Project reference

PSA/helpdesk platform for small MSPs, built for Synertek Cloud Services (developed by CodeNexus). Sibling product to Beacon (RMM) and Sanctum, under the same org. Single SvelteKit app on Cloudflare Workers — not a split API+SPA like Beacon. See `README.md` for the human-facing overview — this file is the AI-assistant-facing architecture/convention reference.

For current session-by-session status, recent decisions, and open follow-ups, see `PROJECT_LOG.md`.

### Why SvelteKit, not Beacon's Hono+Vue split

Beacon runs a decoupled Hono API + Vue SPA because it serves a compiled, non-browser Go agent phoning home independently of any browser client. Keep has no such caller — just techs in a browser, plus structured pushes from other systems (starting with Beacon's ticket-ingestion calls). SvelteKit's server routes (`+page.server.ts` `load`/`actions`, `+server.ts`) *are* the API layer, colocated with the pages that use them — one deploy target, no CORS plumbing, no parallel hand-written API client. Everything else — D1 + Drizzle conventions, hand-rolled session auth + Entra SSO, hand-authored CSS design tokens — is carried over from Beacon deliberately, for consistency across the suite.

### Repository layout

```
migrations/    D1 SQL migrations, sequential from 0000, drizzle-kit generated (see "Migrations" below)
scripts/       Node/ESM ops scripts, run standalone (not part of the SvelteKit build):
                 demo-worlds.mjs/seed-demo.mjs/test-demo-worlds.mjs — fictional demo-data seeding (see "Demo data" below)
src/
  app.d.ts       App.Platform (D1Database + secrets), App.Locals.user
  app.css        Design tokens + shared classes, ported from Beacon's style.css
  hooks.server.ts  Resolves session cookie -> locals.user on every request
  lib/
    sla.ts             PURE — no DB. Shared between server logic and the client-side SLA countdown.
    contracts.ts       Contract catalogs + pure date/currency/hour parsing.
    navigation.ts      NAV_SECTIONS catalog driving the sidebar (see "Navigation" below)
    ticketColumns.ts   TICKET_COLUMNS catalog + per-user column-visibility resolution (see "Ticket list" below)
    ticketPageSize.ts  Shared page-size catalog + per-user page-size resolution
    listPreferences.ts Generic per-list preference parsing for newer list pages
    timesheetPeriod.ts PURE — no DB. Monday-boundary math for the weekly Timesheets period (see "Timesheets" below)
    server/
      db/            schema.ts (Drizzle) + index.ts (getDb(platform))
      auth/           session.ts, password.ts, oidc.ts, apiKeys.ts
      tickets.ts      Shared ticket core: createTicket/triage/setStatus/assign/clientReply/notes/timeEntries
      timesheets.ts   Shared time-entry billing resolution + Timesheets submit/approve/reject/reopen (see "Timesheets" below)
      ticketNumber.ts Atomic per-day sequential numbering
      ticketSort.ts   Validated sort-key set + Drizzle order-by resolution for the ticket list (see "Ticket list" below)
      companySort.ts  Validated company-directory sort resolution
      contractSort.ts Validated Contracts-directory sort resolution
      settings.ts     Singleton organization-setting access/defaults
      users.ts        Per-user list-preference writes
      routing.ts      Issue-type -> queue resolution
      dashboardData.ts Widget aggregation queries
    components/      SlaCountdown.svelte, DonutChart.svelte, Sidebar.svelte, Icon.svelte, ColumnChooserModal.svelte, AddInternalTimeModal.svelte
  routes/
    (auth)/          login, sso-callback — ungated
    (app)/           Service Desk + Dashboard + Timesheets — gated by (app)/+layout.server.ts (any logged-in user)
    (admin)/         Admin module — gated by (admin)/+layout.server.ts (role='admin' only)
    api/tickets/ingest/  External integration endpoint — API-key authenticated, NOT session-gated
```

**Local full-stack testing gotcha**: `vite dev` runs the app inside a real `workerd` process (via adapter-cloudflare's dev integration) backed by a local SQLite file under `.wrangler/state`. Killing that process with `kill -9` (or `pkill -9`) instead of a graceful signal can leave the D1 SQLite file's WAL/lock state inconsistent — the next `vite dev` start then fails immediately with `SQLITE_BUSY` ("database is locked") or `SQLITE_CANTOPEN` on every request touching the DB. Hit and fixed once already in this repo's history. Fix: stop the dev server gracefully where possible; if you're already stuck, `rm -rf .wrangler/state` and re-run `pnpm exec wrangler d1 migrations apply keep --local` (this destroys local data, so re-bootstrap the first admin user afterward — see below).

### Commands

Use `pnpm` and `node` directly; do not use `make`. The owner does not run it, and the `Makefile` wraps `npx` rather than `pnpm`, so it is only a reference for what each target does.

```bash
pnpm dev                                   # vite dev
pnpm build                                 # production build
pnpm check                                 # svelte-kit sync + svelte-check (type-check)
pnpm test                                  # vitest run
pnpm exec drizzle-kit generate             # generate a migration after editing schema.ts
pnpm exec wrangler d1 migrations apply keep --local    # apply migrations locally
pnpm exec wrangler d1 migrations apply keep --remote   # production: only with explicit approval
pnpm exec wrangler deploy                  # after pnpm build; see the estate before deploying
node scripts/seed-demo.mjs --world <matrix|minecraft|holy-grail|fallout|star-trek> --local   # fictional demo data
node scripts/seed-demo.mjs --world <name> --local --reset --yes   # DESTRUCTIVE: rebuilds local D1 and deletes real users (see rules above)
node scripts/test-demo-worlds.mjs          # structural validation of demo-world data, no DB needed
```

### Secrets — never commit these

| Secret | Where it lives |
|---|---|
| `ADMIN_SECRET` | break-glass bootstrap/recovery bearer token — set via `wrangler secret put` |
| `CONFIG_ENCRYPTION_KEY` | 32 random bytes hex, encrypts SSO provider client secrets at rest — `wrangler secret put` |

`wrangler.jsonc` and any local `.dev.vars` are gitignored (org-specific — real account/database IDs). `wrangler.jsonc.example` is the committed template. `worker-configuration.d.ts` (generated via `npx wrangler types`) is also gitignored since it's derived from `wrangler.jsonc`.

#### CI (`.github/workflows/release.yml`)

Fires on merge to `main`. Repo secrets/vars needed (GitHub → Settings → Secrets/Variables):

| Name | Kind | Purpose |
|---|---|---|
| `CLOUDFLARE_API_TOKEN` | secret | `wrangler` auth for migrations + deploy |
| `WRANGLER_JSONC` | secret | Full contents of production `wrangler.jsonc`, written to disk for the ephemeral runner only |
| `PRODUCTION_WORKER_URL` | var | This app's own production origin, used for the post-deploy `/health` check |

Order: install → restore `wrangler.jsonc` → `wrangler types` → apply remote D1 migrations → build → deploy → health check. If migrations fail, deploy never runs and the previous release stays live.

### Database

Cloudflare D1 (SQLite) via Drizzle ORM, `src/lib/server/db/schema.ts` — single flat schema file, mirroring Beacon's conventions: `text('id').primaryKey()` with app-assigned `crypto.randomUUID()`, `text('col', {enum:[...]})` for enum-likes, `integer('col', {mode:'boolean'})` for booleans, all timestamps `integer` Unix-epoch seconds, `.references(..., {onDelete:'cascade'})` only for true child/junction rows, composite-PK junction tables via `primaryKey({columns:[...]})`. No `relations()` API — joins done manually with `eq`/`and`. Access via `platform.env.DB`, never a global/module-level connection.

#### Migrations

**Generated via `drizzle-kit generate`, not hand-written.** This is the opposite of Beacon's current practice — Beacon's migration journal went stale at some point in its history (an artifact of manual edits/out-of-band DDL), so its `AGENTS.md` now forbids running `generate`. Keep starts clean and has no such baggage. Workflow: edit `schema.ts` → `pnpm exec drizzle-kit generate` → hand-append any baseline seed `INSERT`s to the newly generated file (generate only emits DDL, never data) → `pnpm exec wrangler d1 migrations apply keep --local` → `pnpm check`. **Never** `drizzle-kit push`, **never** hand-edit an already-applied migration — that discipline is what keeps the journal from going stale the way Beacon's did.

Baseline seed data (Standard SLA policy, issue-type taxonomy, default "General" queue, default dashboard + 10 widgets) ships as plain `INSERT`s with deterministic IDs inside migration `0000_ambitious_amazoness.sql` itself, so a fresh install is immediately usable. Migrations through `0007` are DDL-only changes for auth cleanup, per-day numbering, preferences, Contracts, and ticket/time-entry contract links. Migration `0008` adds `organization_settings` and appends the required singleton baseline row (`organization-default`, `America/Los_Angeles`).

### Auth system

Hand-rolled, ported from Beacon's `lib/auth.ts`/`lib/password.ts`/`lib/oidc.ts` — not a library like better-auth. Own `users`/`user_sessions` tables, **2-tier role** (`admin`/`tech` — Keep's spec has no readonly/auditor use case, unlike Beacon's 3-tier).

**Transport differs from Beacon on purpose**: httpOnly session cookie, not Bearer-token-in-localStorage. SvelteKit's `load` functions run server-side before any client JS — `hooks.server.ts` needs to read the session on every request including the first SSR render, which a cookie supports and `localStorage` doesn't.

`src/hooks.server.ts` resolves the `keep_session` cookie -> `locals.user` on every request (hash the token, look up `user_sessions` joined to `users`, reject on revoked/expired/inactive). Route-group `+layout.server.ts` files do the actual gating:
- `(app)/+layout.server.ts`: redirect to `/login` if no `locals.user`.
- `(admin)/+layout.server.ts`: same, plus `error(403)` if `role !== 'admin'`.

#### Microsoft Entra ID SSO

Ported from Beacon's `lib/oidc.ts` verbatim — PKCE, `sso_providers`/`sso_group_role_mappings`/`sso_login_state`/`sso_exchange_codes`. Keep authenticates independently against the **same Entra tenant/app registration** Beacon uses — a user in the mapped Entra group gets a session in both apps via their own IdP login. This is true SSO (shared IdP session) without a custom Keep↔Beacon token bridge; either app can deploy/scale/rotate independently.

#### Bootstrapping the first admin

No seed admin user ships in migrations (unlike SLA/taxonomy/dashboard baseline data) — there's no safe default password to bake in. Create the first admin by hand against local/remote D1:

```bash
npx wrangler d1 execute keep --local --command "INSERT INTO users (id, email, display_name, role, is_active, password_hash, auth_source, created_at, updated_at) VALUES (...)"
```

(Generate the password hash via `src/lib/server/auth/password.ts`'s hashing function in a one-off script — never hand-write a hash.)

### Ticket lifecycle & SLA system

See `src/lib/server/tickets.ts` and `src/lib/sla.ts` for the authoritative logic. Summary:

- Manual/Email/Portal-sourced tickets enter `triage` with `priority=null`; `triageDueAt` set from the company's SLA policy. Cannot leave `triage` without a priority — enforced by a dedicated `triage` action, not a bare status PATCH.
- Integration-sourced tickets (via `/api/tickets/ingest`) arrive with a trusted priority and skip `triage` entirely; SLA clocks start immediately.
- `responseDueAt`/`resolutionDueAt` are **snapshotted** from the company's SLA policy at the moment priority is set (or at creation, for Integration tickets) — never recomputed live. Editing an SLA policy later does not retroactively change already-triaged tickets' due dates.
- `slaState()` in `src/lib/sla.ts` is pure (no DB) specifically so it can be imported both server-side and by the client-side `SlaCountdown.svelte` component for a live-ticking badge that matches the server's judgment exactly.
- `contractId` is also a snapshotted ticket association. Manual and Integration tickets created through `createTicket()` select the company's default only when it is Active and in term on that UTC date. Changing the company default later never rewrites existing tickets. Explicit changes must select an eligible contract belonging to the ticket's company; an already-selected contract remains visible/preservable if it later expires.

### Organization settings and timezones

Admin → General Settings owns the singleton `organization_settings` row. Timestamps always remain Unix UTC seconds; `timezone` is a validated IANA identifier used only where an organization-local calendar boundary or presentation is required. The baseline is `America/Los_Angeles`. Ticket numbering is the first consumer: `ticketDateKey()` derives `YYYYMMDD` in this timezone before the existing atomic daily-counter UPSERT. Changing the timezone never rewrites existing ticket numbers. Future date/time presentation, dashboard "today", reporting periods, Timesheets, and business-hours/holiday logic should all read this same setting instead of hard-coding a zone.

### Shared dashboard

One system default dashboard (`is_default=1`), normalized `dashboard_widgets` table (not a JSON blob) — mirrors Beacon's actual dashboard schema shape. Widget aggregation queries live in `src/lib/server/dashboardData.ts`. Admin-only edit (drag/resize/add/remove); techs see the same page with the edit affordance simply absent.

### Navigation

Sidebar is a Beacon-ported accordion (`src/lib/components/Sidebar.svelte`), not a flat link list: every section stays visible as a collapsible header (icon + label + chevron) that toggles independently — multiple sections can be open at once, it's not a single-open accordion. Fully data-driven off `src/lib/navigation.ts`'s `NAV_SECTIONS` catalog (same "const array of typed objects with a stable key" idiom used throughout this codebase — see `WIDGET_TYPES`/`TICKET_COLUMNS`). Current order: Dashboard, Service Desk, Contracts, Timesheets, Admin.

A section's links can be flat (`links`) or organized into labeled sub-clusters (`groups`, e.g. Admin's "Service Desk"/"Access" clusters) — this exists so a section doesn't itself recreate the flat-list-crowding problem as it grows (Admin already mixes cross-cutting settings like Users/SSO/API Keys with what's really per-module config like Queues/SLA Policies/Issue Types/Routing Rules). **Adding a future top-level module is one more `NAV_SECTIONS` entry plus its routes — no `Sidebar.svelte`/`app.css` changes needed.** That extensibility was the explicit design goal, now validated twice over (Contracts, then Timesheets). `NavLink` itself has no per-link role gate — an admin-only link within an otherwise open section (Timesheets' own "All Timesheets" oversight view) is added to an already-admin-gated section instead (it lives under Admin, alongside Companies) rather than extending the type for one case.

Icons are hand-authored inline SVG in `src/lib/components/Icon.svelte` (a `name` prop switching over literal `<svg>` markup, not `{@html}` — keeps everything statically checked), reusing Beacon's exact path data where a concept maps 1:1 (gear, grid, chevron) rather than pulling in an icon library. `IconName` currently lives in `navigation.ts` even though it's used beyond nav (e.g. the ticket list's Columns button, sortable-column chevrons) — noted inline as incidental, not worth relocating yet.

Explicitly **not** built: Beacon's secondary "collapse sidebar to icon-rail width, flyout popover on click" mode (drag-resize handle, `.nav-flyout`/`.flyout-backdrop`). Deferred — would need its own pass mirroring Beacon's `App.vue` `sidebar-resizer`/`openFlyout`/`handleSectionClick` logic.

### Ticket list: columns, sorting, pagination, per-user preferences

The ticket list (`(app)/tickets/+page.server.ts`/`+page.svelte`) is this app's first (and so far only) list page with per-user-customizable columns, click-to-sort headers, and real pagination — no other list page (Companies, Users, Queues, ...) has this yet; they still load their full unpaginated table with a hardcoded sort. If extending one of those, this is the pattern to follow.

- **Column visibility**: `src/lib/ticketColumns.ts`'s `TICKET_COLUMNS` catalog (`{key, label, sortable?}`), a `ColumnChooserModal.svelte` two-pane Available/Selected picker (built on the generic `.modal-*` classes, not a new component pattern), persisted via a `saveColumns` form action to `users.ticketColumnPrefs` (nullable JSON array of column keys, resolved defensively by `resolveVisibleColumns()` — unknown/malformed keys are dropped, empty result falls back to `DEFAULT_TICKET_COLUMNS`, which is exactly today's original 8 columns in today's order so the feature is zero-visual-change until a user opens the chooser). The table itself renders by switching on `column.key` inside the row loop (same idiom as `Icon.svelte` — Svelte can't pass arbitrary render functions through a plain data array).
- **Sorting**: `src/lib/server/ticketSort.ts` maps a validated `TicketSortKey` to the actual Drizzle order-by expression, server-side only (needs real schema/Drizzle imports, can't live in the client-safe `ticketColumns.ts`). Every sortable column gets a real `ORDER BY`; **priority sorts by severity via a SQL `CASE` expression, not alphabetically** (`'critical','high','low','medium'` alphabetical order is meaningless — the CASE ranks critical=1...low=4, NULL/untriaged=5). Every sort always appends `ticketNumber` as a tiebreaker — required for pagination to be stable (without a deterministic final order term, tied rows aren't guaranteed to land on the same page across two requests). `sla` is deliberately **not sortable** — it's a client-computed value (`rowSlaState()`/`slaState()`), not a single stored column, and reimplementing that branching as SQL wasn't worth it for one column. `TicketSortKey`'s member list and `TICKET_COLUMNS`' `sortable` flags are two small hand-synced lists, not derived from each other — deliberately, so a future column addition can't silently claim to be sortable via a type-level default.
- **Pagination**: real SQL `LIMIT`/`OFFSET` plus a separate `COUNT(*)` query (same `conditions` array reused, no joins needed since every filter condition targets `tickets` columns directly). This required moving the app's original "open tickets only" default filter from a **post-query JS `.filter()`** into the SQL `WHERE` clause first — the two can't coexist with accurate paging. Page size is itself a per-user preference (`users.ticketPageSize`, options `15/25/50/100` in `src/lib/ticketPageSize.ts`, same persistence pattern as column prefs) with a URL-param override for one-off views.
- **Per-user preferences, generally**: ticket columns/page size retain their original dedicated nullable columns on `users`; newer list pages use the `listPreferences` JSON object keyed by list name. All preferences are server-side (not `localStorage`/cookies — same cross-device-consistency reasoning as the session-cookie-over-localStorage auth decision). Sort/page/filter *state* stays URL-query-param-driven and ephemeral; only durable view defaults such as page size are sticky.

### Companies directory

Admin → Companies is the second paginated list and deliberately uses a lighter pattern than Tickets: fixed curated columns (company, primary contact, type, SLA policy, status), name/external-reference search, status/type filters, sortable headers, and SQL `COUNT`/`LIMIT`/`OFFSET`. It defaults to active companies sorted alphabetically. URL params hold search/filter/sort/page state; the remembered page size lives under the `companies` key in `users.listPreferences`. This is an Autotask-informed directory workflow, not a copy of its configuration density: there is intentionally no Companies column chooser.

### Contracts

Contracts is an admin-managed top-level module under `(app)/(admin)/contracts`. A contract belongs to one company and records lifecycle status, type, billing model, date-only UTC start/end values, fixed fee, included minutes, hourly/overage rate, and whether it is the company's default. Currency is always stored as integer cents and included time as integer minutes; the partial unique index `contracts_one_default_per_company` enforces at most one default contract per company. The directory uses the same curated search/filter/sort/pagination pattern as Companies, with its page-size preference under the `contracts` key in `users.listPreferences`.

Tickets consume contracts through a nullable `tickets.contractId`. Both manual and Integration creation resolve the eligible company default in the shared ticket core. New time entries copy that ticket association plus `contractBillingModel` and `contractRateCents`; those fields are historical snapshots, so editing contract terms later does not rewrite billing context already recorded. Invoice generation and included-hours consumption math remain deferred.

### Timesheets

`time_entries.ticketId` is nullable: a `null` row is internal (non-ticket) time — meetings, admin work — entered directly on `/timesheets` rather than through a ticket. Internal and ticket-bound time share one ledger and one Work Types catalog for categorization; there is deliberately no separate "Internal Time Codes" table. `src/lib/server/timesheets.ts`'s `resolveTimeEntryBilling()` holds the Work Type / Resource Role / org-settings / `calculateBillableMinutes` resolution shared by both `tickets.ts`'s `addTimeEntry` (ticket-bound, layers on the contract snapshot) and `timesheets.ts`'s `addInternalTimeEntry` (no contract fields) — don't duplicate that resolution logic at a third call site; extend the shared function instead.

A `timesheets` row is keyed by `(resourceId, periodStart)` — `periodStart` is the Monday 00:00 UTC instant of the calendar week (`src/lib/timesheetPeriod.ts`'s `periodStartFor()`, pure/no-DB, same idiom as `sla.ts`). **The row only exists once a week is submitted** — status is `'submitted' | 'approved' | 'rejected'` with no stored `'draft'`; an untouched week has no row and is implicitly open. A period is locked (blocks new/deleted time entries, ticket-bound or internal) only while its `timesheets` row is `submitted` or `approved` — `rejected` is deliberately unlocked, since that's how a tech gets the week back to fix and resubmit (reusing the same row via the `(resourceId, periodStart)` unique index, not inserting a duplicate). `assertPeriodOpen()` is the one lock check, called from `addTimeEntry`, `addInternalTimeEntry`, and `deleteTimeEntry` alike.

**`periodStartFor()` expects a day-aligned (UTC-midnight) input** — same precondition as every other date-only field in this schema (`contracts.startDate`/`endDate`, `time_entries.workDate`). Computing "this week" from `Date.now()` without first flooring through `utcDayStart()` (`lib/server/contracts.ts`) silently produces a period start with a leftover time-of-day component, which then excludes that day's own entries from the `gte`/`lte` date-range query — a real bug hit once already in this repo's history (caught only by live browser testing, not by type-check or unit tests). Always floor first.

No per-resource designated approvers or manager hierarchy — Keep's 2-tier role model (`admin`/`tech`) means any admin can approve/reject/reopen any tech's timesheet. `reopen` (admin-only) deletes the `timesheets` row outright, the escape hatch for correcting an already-approved week without a full reject/resubmit cycle. No time-off requests, PTO entitlements, or missing-day submit validation — deferred, not built, the same way Contracts v1 stopped at term tracking without invoicing.

`(app)/timesheets/+page.server.ts` serves both views off one route: default is the current user's own week (`?week=YYYY-MM-DD` overrides), `?all=1` (admin-only, checked inline — this route isn't under the `(admin)` layout group, same as `/tickets`) is the oversight list with Approve/Reject/Reopen, using the Companies/Contracts curated-pagination pattern with its page-size preference under the `timesheets` key in `users.listPreferences`.

### Ticket ingestion API

`POST /api/tickets/ingest` — API-key authenticated (not session-gated), for internal systems (starting with Beacon) to push tickets in directly. Distinct from and much simpler than the still-deferred email-to-ticket ingestion (the `source` enum already reserves `'email'`/`'portal'` values for that future work). See `src/routes/api/tickets/ingest/+server.ts` and the Admin → API Keys page.

### Demo data

`scripts/demo-worlds.mjs` + `scripts/seed-demo.mjs` — fictional demo-data seeding, mirroring Beacon's `scripts/demo-worlds.mjs`/`seed-demo.mjs` for suite consistency. Same five fictional themes as Beacon (Matrix, Minecraft, Holy Grail, Fallout, Star Trek): each seeds 3 companies + contacts, 3 non-login fictional techs (`password_hash` is `NULL` — login fails cleanly), 3 thematic queues, and a shared 15-row ticket "blueprint" (status/priority/category/assignment/SLA-demo-state) so every dashboard widget has real data regardless of which world is chosen. Departs from Beacon's version in two ways: the non-empty-DB refusal preflight checks `companies`/`tickets`, not `users` (Keep's demo techs are separate fictional fixtures, so seeding coexists with an already-bootstrapped real admin — Beacon's equivalent check on `users` doesn't apply here); and SLA timestamps are expressed as `unixepoch() ± N` SQL expressions rather than JS-computed absolute times, to avoid clock-skew between the seed script's Node process and D1/SQLite. `node scripts/seed-demo.mjs --world <name> --local --reset --yes` is local-only and destructive — it drops and re-migrates everything including `users`, so it wipes a real bootstrapped admin too (re-bootstrap afterward).

### Testing

Unlike Beacon (which has no automated tests at all — a defensible choice there since it's mostly CRUD/device-checkin plumbing), Keep has a narrow `vitest` + `@cloudflare/vitest-pool-workers` suite covering the business logic Beacon has no analog for: `lib/sla.ts`, `lib/server/ticketNumber.ts` (atomic sequential numbering — needs a real Miniflare D1 to test the race-freedom), `lib/server/routing.ts`, and a handful of route-level smoke tests. Everything else (admin CRUD, list/detail routes) relies on `pnpm check` + manual `wrangler dev`/browser verification, same as Beacon.
