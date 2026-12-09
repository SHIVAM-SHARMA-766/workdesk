# Workdesk — Roadmap

Each phase ends with something usable on `desk.dev2ops.in`. Deploy early, then iterate.
Tick items as they merge.

## Phase 0 — Foundation & deploy pipeline
- [x] Repo skeleton (Go module, Vite SPA, Makefile, docker-compose for dev)
- [x] Config, structured logging, `/healthz`, `/metrics` (loopback only)
- [x] Postgres + embedded goose migrations
- [x] Auth: owner bootstrap command, Argon2id, mandatory TOTP 2FA, recovery codes, sessions, rate limit, lockout
- [x] App shell: sidebar, routing, `Ctrl+K` palette, dark/light
- [x] Core: tags (API + UI), links table, activity log (API + My Day feed)
- [x] Global search (FTS): tickets/messages in Phase 1
- [x] Deploy assets written: systemd unit (hardened), Caddyfile, Postgres tuning, bootstrap, deploy with rollback, backup timer
- [x] OCI: NSG 80/443, backup bucket + lifecycle IAM policy + write-only PAR (`scripts/oci-phoenix-setup.sh`)
- [x] DNS: `desk` A record → 129.146.47.130 at Hostinger
- [x] `make bootstrap` on e2-micro-1, then `make deploy` (live 2026-12-08, Let's Encrypt cert)
- [x] First backup lands in the bucket
- [x] Restore drill: monthly timer takes a fresh backup, restores it into a scratch DB, compares row counts
- **Done when:** login with 2FA works at `https://desk.dev2ops.in`, backup lands in bucket.

## Phase 1 — Helpdesk (4 Gmail inboxes)
- [x] Mailbox setup UI + admin CLI (`workdesk mailbox add|list|test|sync`), encrypted app passwords, AI on/off per mailbox
- [x] Verified against real Gmail (support.dev2ops@gmail.com, 2026-12-08): 29 imported, re-sync 0, Sent folder discovered, newsletters → Updates
- [x] IMAP poller (60 s, read-only, `BODY.PEEK`), first-sync history window, UID checkpoints, UIDVALIDITY reset
- [x] Threading on `In-Reply-To`/`References` (go-imap v2 has no `X-GM-THRID`), Message-ID dedupe
- [x] Tickets: statuses, priority, snooze with wake-up, internal notes, tags
- [x] Reply via SMTP with threading headers, Cc, signature
- [x] HTML sanitise + sandboxed iframe, remote images blocked, inline `cid:` images, safe attachment downloads
- [x] Automated mail (lists, bounces, auto-replies) filed under **Updates**
- [x] Views (Inbox, Waiting on them, Snoozed, Updates, Resolved, All, Spam), per-mailbox filter, keyboard triage (j/k, e, r, /, Esc)
- [x] Search: FTS over subject, requester and message bodies
- [x] Compose new email (opens a ticket in Waiting on them; the answer threads back)
- [x] Remote images load through the proxy by default (Preferences toggle); wide newsletters scale to the pane
- [x] Verified in a real browser (headless Chromium E2E): login + 2FA, images, compose with real Gmail SMTP
- [x] Outbound attachments (upload endpoint, 20 MB per reply)
- [x] Sync Gmail "Sent" folder (replies written in Gmail itself; only mail that threads into an existing ticket)
- [x] Remote-image proxy ("show images" per message; signed URLs, public IPs only, images only)
- [x] SLA timer (first response: urgent 1h, high 4h, normal 24h, low 72h) + Overdue view
- [x] Saved filters (saved views)
- [x] Reply templates with variables
- [x] Automation rules v1 (on mail received)
- [x] Follow-up reminders ("no reply in N days")
- **Done when:** a real email to any of the 4 addresses becomes a ticket and an in-app reply lands in the same Gmail thread.

## Phase 2 — Boards
- [x] Projects with permanent keys (WD-12), default columns, archive
- [x] Issues: types, priority, due date, estimate, one level of subtasks, checklists, comments, tags
- [x] Kanban with drag & drop (fractional positions, automatic renumbering), soft WIP limits
- [x] List and calendar views; My Day "due today or overdue"
- [x] Sprints: planned -> active (one per project) -> closed (leftovers to backlog or next sprint); board follows the active sprint
- [x] Ticket -> issue conversion, linked both ways (core links API + entity registry)
- [x] Time tracking on tickets and issues: one running timer (sidebar badge), manual entries, totals
- [x] Verified in a real browser (headless Chromium): create project, quick add, drag & drop, drawer, timer, calendar, settings, ticket -> issue
- [ ] Markdown preview for descriptions/comments (lands with the KB editor in Phase 3)
- [ ] Burndown / sprint report
- **Done when:** day-to-day tasks run from the board.

## Phase 3 — Knowledge Hub
- [x] Spaces (Notes, Journal, Clipped + your own) and page tree with subpages, move, delete
- [x] CodeMirror Markdown editor (lazy) with live preview, toolbar, autosave, conflict detection
- [x] `[[wiki-links]]`, backlinks, missing-page links (click to create), links survive renames
- [x] `[[ticket:N]]` / `[[issue:KEY-N]]` mentions linked both ways; Mermaid diagrams (lazy)
- [x] Clickable task checkboxes in view mode
- [x] Version history (autosaves coalesce for 10 min) with restore
- [x] Page templates (Runbook, Postmortem, ADR, Interview notes, Meeting notes, KB article)
- [x] Daily log / journal (one page per day)
- [x] Web clipper bookmarklet (Settings) -> Clipped space
- [x] Ticket -> KB article draft (problem from first message, solution from last reply)
- [x] Read-only share links (hashed token, expiry, revoke, views; server-rendered, strict CSP)
- [x] Global search in Ctrl+K across tickets, issues and pages (prefix matching)
- [x] Verified in a real browser (headless Chromium): templates, autosave, Mermaid, checkboxes, backlinks, history, public share, daily, search, two-tab conflict, clip, ticket -> article
- [ ] Drag & drop in the page tree
- [ ] Image paste/upload into pages
- **Done when:** runbooks and notes live here, linked to tickets.

## Phase 4 — Canvas (Excalidraw base + draw.io features)
- 4a **Embed & persist**
  - [x] Excalidraw (lazy-loaded), autosave with version check (409 → load latest / keep mine), page history with restore
  - [x] Multi-page drawings (add, rename, delete, switch)
  - [x] Images stored server-side by Excalidraw file id; PNG thumbnails
  - [x] Sketch ↔ Clean style (defaults + restyle existing shapes)
  - [x] Embed in KB pages with `[[drawing:N]]`; drawings in Ctrl+K search
  - [x] Fonts self-hosted; CDN fallbacks stripped (no third-party requests, no CSP violations)
- 4b **draw.io features**
  - [x] Shape library: infra & network icons (our own SVGs), Kubernetes, flowchart, UML, BPMN, containers; search
  - [x] Elbow connectors (native) and connector shape
  - [x] Arrange panel: exact X/Y/width/height, rotation, lock
  - [x] Auto-layout (elk.js layered, left→right or top→bottom; selection or whole page)
  - [ ] Layers panel (show/hide/lock groups)
  - [ ] Official AWS/Azure/GCP icon packs (licensing: import your own as Excalidraw libraries)
- 4c **Interop**
  - [x] `.drawio` import (compressed and plain, multi-page, groups/swimlanes, colours, bound connectors) and export (all pages)
  - [x] `.excalidraw` import/export
  - [x] Mermaid → canvas
  - [x] Export PNG/SVG
  - [ ] PDF export (use the browser's print-to-PDF on the SVG for now)
- [x] Verified in a real browser (headless Chromium): library, arrange, Mermaid, auto-layout, restyle, pages, PNG/.drawio export, round-trip import, compressed draw.io import, thumbnail, KB embed, zero CSP violations
- **Done when:** an infra architecture diagram can be drawn clean, with infra icons and auto-layout, and an existing `.drawio` file opens. ✅

## Phase 5 — Contacts & Interviews CRM
- [x] Companies (domain-aware) and contacts with several emails; one email belongs to one contact
- [x] Ticket → contact (company derived from non-free-mail domains); contact chip on tickets
- [x] Timeline: notes, calls, meetings plus helpdesk email matched by address
- [x] Applications pipeline (Kanban with drag & drop): Wishlist → Applied → Screening → Interviewing → Offer → Closed
- [x] Rounds (type, time, interviewers, link, outcome, feedback); scheduling a round moves to Interviewing
- [x] JD snapshot, posting URL, resume version per application (PDF/Word)
- [x] Question bank (topic, my answer, better answer, confidence stars; weakest first)
- [x] Offer comparison table (first-year totals, deadlines)
- [x] Calendar view (interviews, follow-ups, offer deadlines, issue due dates) + private ICS feed (rotate/revoke, 30-min reminders)
- [x] My Day: upcoming interviews, overdue follow-ups first; CRM records in Ctrl+K
- [x] Verified in a real browser (headless Chromium): ticket → contact with email timeline, application lifecycle, drag & drop, offers, question confidence, calendar, ICS fetched without login, My Day, search
- **Done when:** every active application and its emails are tracked in one place. ✅

## Phase 6 — AI (Gemini)
- [ ] AI service: queue, per-key limits, daily cap, cache, model in config
- [ ] Per-mailbox key mapping + AI on/off per mailbox and per feature
- [ ] Ticket summary + category/priority/tag suggestions
- [ ] Draft reply (templates + KB context)
- [ ] Ticket → KB article draft
- [ ] Embeddings (pgvector) → semantic search + related items
- [ ] Interview prep from JD + question bank
- [ ] Text → diagram
- **Done when:** triage of a new ticket takes one click to accept AI suggestions.

## Polish pass A — Mobile (2026-12-09)
- [x] Phone shell: top bar (menu, running timer pill, search), slide-over menu, bottom tabs (Today, Inbox, Boards, Notes, People), safe-area insets
- [x] Inbox: chip row for views + mailbox picker, full-screen ticket with back arrow, compact actions (Status, Resolve, ⋯), collapsible composer, "New email" button
- [x] Knowledge: page tree as a drawer, Edit/Preview toggle instead of split view
- [x] Boards and pipeline: snap-scrolling columns sized to the screen; list and calendar views scroll sideways
- [x] Contacts: people as cards, interview calendar as an agenda list, sticky labels in the offers table
- [x] Canvas: side panels become overlays; shorter header on phones
- [x] Settings: mailbox row wraps cleanly; proper 404 page
- [x] Verified at iPhone 13 size (390×844): no horizontal overflow on any page; desktop E2E suites still pass
- [x] Collapsible sidebar: full or icon rail with hover labels, remembered per device, `[` to toggle; open-ticket badge on Inbox (dot when collapsed, red if anything is overdue)
- [x] Settings hub: areas on the left, search (`/`), recent, cards with live status and "x of y configured"; every setting has its own page at `/settings/:key` with prev/next; settings also show up in Ctrl+K
- [x] New settings pages: Appearance (light / dark / system), Keyboard shortcuts, About (version, health, backups); Calendar feed moved in from the CRM calendar
- Touch has no HTML5 drag-and-drop; status/stage dropdowns in the drawers do the same job on phones.

## Ticketing pass (2026-12-09) — a ticketing tool, not a mail client
- [x] Ticket projects (separate from board projects) with groups inside; each mailbox feeds a default project; no cap on mailboxes
- [x] Routing rules: move to group/project on new tickets (replies never undo a manual move), match any/all, "contains any of", run a rule on existing tickets
- [x] Tickets page: views + project/group tree with counts, table with status/priority/project/due, Freshdesk-style filter panel, chips, sort, saved views, bulk status/priority/move/tag/resolve/spam
- [x] Ticket page at /tickets/:id: conversation plus a properties panel (status, priority, project and group transfer, tags, requester, time, links); a ticket can optionally become a board issue or a knowledge article
- [x] Emails always render in full, images through the privacy proxy; old /inbox links redirect
- [x] Fix: partial mailbox updates no longer blank the name, colour or signature
- [x] Triage flow: prev/next ticket (j/k) with a position counter, Resolve/Spam opens the next ticket, Send & resolve, inline status/priority in the list, bulk read/unread, a "new tickets" pill instead of silent reshuffles
- [x] Thread: rule and change activity shown between messages; long threads fold; email frames re-measure as images load (no cut-off mail)
- [x] Backlog: mail from over a day before a mailbox was connected gets no response target (no instant "Overdue" flood)
- [x] Settings: help panel on each page, rules numbered with up/down ordering and a Preview (dry run), mailbox status badges
- [x] Ops: `workdesk rules apply -f triage.json` (idempotent groups + rules) and `workdesk rules run [-ungrouped]`
- [x] Freshdesk-style tickets list: view switcher menu, card rows (avatar, state badges, timing) with priority/group/status editable in place, staged Filters panel (keywords, projects, groups, status, priority, response due, created, Gmail tab, mailbox, tag, unread) with Apply
- [x] No popups: New ticket is a page (/tickets/new) with properties; search is a page (/search) reached from a global header search box (Ctrl+K focuses it); "+ New" menu in the header
- [x] Automation rules, Freshdesk-style: list page (order, plain-words summary, on/off switch, stats, duplicate, run, delete) and a dedicated editor page (/settings/rules/new, /settings/rules/:id) with templates, Basics/When/Then/Options sections, live preview of matching tickets, inline validation and a sticky save bar; two-step buttons replace confirm() popups there
- [x] Fixes found while testing: j/k and e acted on the previous ticket when pressed quickly (stale key handler); wide email frames could loop on resize; the "new tickets" pill blocked clicks on the top rows; the "template" query param defaulted to the first template
- [x] Backend ready, UI pending: Gmail tabs read at sync (rule field "category", non-primary counts as automated; high/urgent automated mail still shows in Open), per-group response target and auto-resolve, shared group rules (`set_group_by_name`), `workdesk mailbox backfill`
- [x] Ticket page, Freshdesk-style: action bar (Reply, Add note, Resolve/Reopen, Snooze with custom time, two-step Spam, Unsubscribe, More: mark unread, board issue, knowledge article); Properties panel where status, priority, project, group and tags are staged and saved together with Update (Ctrl+S), with changed fields marked and Discard; leaving with unsaved changes asks inline (Update and continue / Discard and continue / Stay), closing the tab gets the browser check; Resolve saves staged changes first
- [x] Reply editor opens inline under the conversation (r / n), shows To/Cc/From, drafts saved per ticket and restored after moving away or reloading; Discard is two-step
- [x] Unsubscribe from the ticket (one-click POST, unsubscribe email, or the sender's page in a new tab), recorded in activity and shown as "Unsubscribed" afterwards; Gmail tab badge in the header; group response target / auto-resolve shown under Group
- [x] Tag changes are recorded in the ticket's activity; phones get Conversation / Properties tabs instead of an overlay drawer
- [x] Fixes: email tables no longer break words one letter per line; "updated Dec 1 ago" style dates read "on 1 Dec" across the app
- [x] Ticket page split view (Freshdesk layout): optional ticket list pane on the left (the list the ticket came from, live, with response-due chips; hidden by default under 1600 px, remembered), one toolbar row, breadcrumb and subject above the thread, Properties as its own column (status and response target on top, sticky Update), and a context column with Contact info (copy email, save/open contact), Recent timeline (their other tickets with status), and folding Time logs / Linked items / Ticket info; under 1280 px the two right columns stack
- [x] Message cards: "reported via email / replied · 17 hours ago (Tue, 8 Dec 2026, 5:17 PM)", To/Cc with "+N more", avatars in a gutter; a "Type your response here…" box with Reply / Note tabs sits under the thread; Activities is a toolbar toggle
- [x] Tickets list views column (Freshdesk-style): search for a view, My views (saved views with live counts; create from + or "Save as view" with an inline name form, rename inline, move up/down, two-step delete in the row menu) and Default views with counts, Resolved/Spam set apart; folding sections remembered; the column hides (remembered) and phones switch views from a menu
- [x] List header: view name with total count, "*Name · Unsaved" when a saved view's filters change, with Save (update the view) and Revert; "Sort by", "1–50 of 312"; the views menu's prompt()/confirm() popups are gone
- [x] API: list first page returns `total`; counts cover every default view; saved views return `count` and can be renamed, re-filtered or moved (`PATCH /api/saved-views/{id}`); list, totals and view counts share one filter builder

## Commercial product — Team (2026-12-09)
Direction: a professional, self-hosted ticket and task product (one company, many clients), not a personal tool.
- [x] Roles (owner, admin, agent, viewer) and per-module access; one server-side gate for all API routes
- [x] Settings → Agents: list (active / invited / deactivated, 2FA status, last sign-in), invite page, edit page with history; resend, cancel, deactivate, reactivate
- [x] Invitations from the primary mailbox; accept page (name + password) then mandatory 2FA; fallback link when mail fails
- [x] Forgot / reset password by email (1-hour link, signs out everywhere, 2FA stays)
- [x] Settings → Organisation (company name in sidebar and emails, primary mailbox, Journal switch) and Profile
- [x] Menu, My Day, New menu, search and routes follow the person's modules; activity hides others' sign-ins from non-admins
- [x] Assignment (2026-12-09): Agent field on tickets (staged, list row, bulk), Assignee on tasks (drawer, card avatar, board "My tasks" filter); "Assigned to me" and "Unassigned" views with counts; Agent filter; only people who can see the ticket's project / the board can be assigned (no viewers)
- [x] In-app notifications: bell with unread count, notifications page, read one / read all; sent when work is assigned to you
- [x] Email copies of notifications from the primary mailbox, background with retries; per-person switch in Profile, admins can set it per agent (2026-12-09)
- [x] Rules assign tickets: one person or round-robin between picked people; after routing, never over a manual owner, skipping people who cannot take it (2026-12-09)
- [x] Ticket ↔ task sync: task comments become private notes on linked tickets (with author and a link back); the task's "Ticket thread" tab shows the linked tickets' emails, only to people who may see them (2026-12-09)
- [x] Authors on task comments, ticket notes and replies
- [ ] Task gets its own page (today a drawer)
- [x] SLA policies, business hours and holidays (2026-12-09): per-client/group/type policies, first/next/resolution targets, pause while waiting, reminders, escalation levels, live countdowns
- [x] Settings → Ticket fields (2026-12-09): built-in Type and custom fields in seven kinds, per project, required when resolving, filters, bulk Type, rule action “Set field”
- [ ] Interview CRM becomes a "Job hunt" board (company per task, linked tickets from 3 mailboxes, KB page per company)
- [ ] Calendar in the left rail (meetings)
- [ ] Hide write controls for viewers in the UI (the API already refuses)
- [x] Item scopes: limit an agent to some ticket projects (clients), boards and knowledge spaces; enforced on every list and by-id endpoint (2026-12-09)
- [x] Browser checks live in the repo (`e2e/`), not in a scratch folder
- [x] "My views" and the journal are personal: views belong to their maker; journal pages have an owner and are private to them, admins included (2026-12-09)
- [ ] Time entries list across scopes (time logs on items outside a person's scope)

## Polish pass B — Small gaps
- [x] Knowledge images: paste, drag & drop or toolbar upload; large photos shrunk to 2400 px in the browser, HEIC/BMP converted; type checked against the bytes on the server; click to zoom; shared pages serve their own images through the share link (2026-12-09)
- [ ] Markdown preview in issue descriptions and comments
- [ ] Drag & drop in the Knowledge page tree
- [ ] Clean up uploaded files nothing refers to any more

## Phase 7 — Growth & polish
- [ ] Goals/skills tracker with milestones and links
- [ ] Weekly review (activity-based) + AI narrative
- [ ] In-app notifications + Web Push, daily digest email
- [ ] PWA (installable, offline read of KB)
- [ ] Full export (Markdown + JSON + files)
- [ ] IMAP IDLE (push) instead of polling

## Excluded (decided)
- Telegram bot notifications.

## Decisions (2026-12-08)
- Name: **workdesk**.
- Host: Phoenix `e2-micro-1` (129.146.47.130), domain `desk.dev2ops.in`.
- Gemini: one key per Gmail account, used only for that mailbox; no key pooling.
- AI on/off switch per mailbox (Gemini free tier may use prompt data).
- 2-Step Verification is on for all 4 Gmail accounts, so app passwords work.
- Order: Helpdesk before CRM (CRM's email timeline and contacts come from helpdesk ingest).
