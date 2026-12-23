# Workdesk — Architecture

> Self-hosted ticket and task management for one company serving many
> clients: a Freshdesk-style helpdesk over connected mailboxes, Jira/Trello-style
> boards, a knowledge hub, a whiteboard/diagram canvas (Excalidraw base +
> draw.io features) and contacts — all cross-linked, used by a team of agents
> with roles and per-module access. (It began as a single-user work OS.)

## 1. Goals and constraints

| Constraint | Decision |
|---|---|
| Users | Exactly one (owner). No multi-tenancy, no roles. |
| Cost | $0. OCI Always Free (Phoenix tenancy), Gemini free tier, Gmail. |
| Host | `e2-micro-1` (`VM.Standard.E2.1.Micro`, `us-phoenix-1`, 129.146.47.130): 1 GB RAM, burstable 1/8 OCPU, 45 GB disk. |
| CI | GitHub Actions unavailable on the personal account → build locally, ship artifacts. |
| Quality bar | Professional DevOps: IaC, TLS, backups, migrations, tests, observability. |
| Growth | Core features are hand-built (email sync, ticketing, boards, KB, CRM, canvas extensions). Only the canvas *renderer* is reused (Excalidraw, MIT). |

## 2. System overview

```
             Browser (React SPA, PWA)
                     │ HTTPS
              ┌──────▼──────┐
              │    Caddy    │  auto TLS (Let's Encrypt), gzip, security headers
              └──────┬──────┘
                     │ :8080
   ┌─────────────────▼──────────────────────────────┐
   │            workdesk  (one Go binary)              │
   │  ┌──────────┬─────────┬──────┬────────┬──────┐  │
   │  │ helpdesk │ boards  │  kb  │ canvas │ crm  │  │  ← feature modules
   │  └──────────┴─────────┴──────┴────────┴──────┘  │
   │  ┌───────────────────────────────────────────┐  │
   │  │ core: auth/2FA, links, tags, activity,    │  │  ← shared kernel
   │  │ search, reminders, automation, files, ai  │  │
   │  └───────────────────────────────────────────┘  │
   │  workers: mail-poller, mail-sender, scheduler,  │
   │           ai-queue, backup                       │
   │  embedded SPA (go:embed)                         │
   └───────┬───────────────┬───────────────┬─────────┘
           │               │               │
     PostgreSQL 17    Gmail IMAP/SMTP   Gemini API
     (+pgvector)      (4 accounts)      (per-account keys)
           │
     pg_dump nightly → OCI Object Storage (Always Free 20 GB)
```

**Modular monolith**, same pattern as Pahredar: one process, one database, hard module
boundaries (each module owns its tables and exposes a Go interface; no cross-module SQL).

## 3. Tech stack

| Layer | Choice | Why |
|---|---|---|
| Backend | Go (latest stable), stdlib `net/http` router, `pgx`, `goose` migrations (embedded) | Low RAM, single 12 MB binary, few deps |
| DB | PostgreSQL 17 + `pgvector` + built-in full-text search | One store for data, search and embeddings |
| Frontend | React + TypeScript + Vite, TanStack Query, React Router, Tailwind v4, cmdk | Excalidraw is React; strong ecosystem |
| Editor (KB) | CodeMirror 6 (Markdown mode) + live preview (marked + DOMPurify), lazy-loaded; Mermaid lazy-loaded | Markdown stays the source of truth (rich-text round-trips are lossy) |
| Canvas | `@excalidraw/excalidraw` 0.18 (lazy route chunk) + `elkjs` + `@excalidraw/mermaid-to-excalidraw` + `pako` (draw.io) | See §6 |
| Mail | `emersion/go-imap` v2, `go-message`, `net/smtp`, `bluemonday` sanitizer | Pure Go, IDLE support |
| AI | Gemini API (REST) | Free tier, 4 keys available |
| Edge | Caddy | Auto TLS, tiny footprint |
| Deploy | systemd units (no Docker on 1 GB box), binary via `scp`, symlinked releases | Saves ~150 MB RAM vs Docker |
| Dev | docker compose (Postgres + app) locally | Parity without prod overhead |
| IaC | Phoenix tenancy was hand-built by the capacity hunt, so its pieces are scripted (`scripts/oci-phoenix-setup.sh`) until a Phoenix stack exists in `infra` | One state per provider |

### Memory budget (1 GB box)

| Process | Target RSS |
|---|---|
| PostgreSQL (`shared_buffers=128MB`, `max_connections=20`) | ~180 MB |
| workdesk Go binary (`GOMEMLIMIT=200MiB`) | ~80–200 MB |
| Caddy | ~30 MB |
| OS + sshd | ~250 MB |
| **Swap file** | 2 GB (absorbs bursts) |

Frontend is built on the laptop; the VM never runs `npm`. If the Phoenix Ampere hunt
lands a box, migrate by restoring the latest backup there.

## 4. Modules

### 4.1 Core (shared kernel)
- **Auth & team** (`internal/core/auth`): Argon2id passwords, mandatory TOTP 2FA, recovery codes, session cookies (HttpOnly, SameSite=Strict), login rate limit and lockout, optional IP allowlist. Abuse limits on everything reachable without signing in (in-memory fixed windows, one server): sign-in, MFA, forgot/reset and invitation endpoints 10 a minute per address; public pages (`/help`, `/s/`, `/cal/`) 120 a minute per address with help-centre searches capped at 20; reset mail at most once every 2 minutes and 5 an hour per account (counted in `user_tokens`), with the same answer either way.
  - **Roles**: `owner` (exactly one), `admin`, `agent`, `viewer` (read-only). **Modules** per person: tickets, boards, kb, canvas, contacts, journal; owners and admins have all.
  - **One gate for every API route** (`auth.Gate`, innermost middleware): the first path segment maps to a module (`/api/tickets…` → tickets); a person without the module gets 403. Viewers cannot write; admin-only resources (mailboxes, settings, agents, roles, teams, data exports) refuse writes from non-admins; other settings need a permission (below); tags can be created by anyone. Ids written `+5` answer 404, so they cannot slip past the path checks. New endpoints are protected by their path.
  - **Custom roles** (`auth/roles.go`, migration 00056, table `custom_roles`, `users.role_id`): a name, a base (`agent` or `viewer`) and a list of permissions. `users.role` stays the base, so queries on it need no change. *Work* permissions (reply, merge, delete, export, reports, publish…) are on for a plain agent and a role can leave them out; *manage* permissions (rules, templates, clients, fields, SLA, tags, boards, purge…) are admin-only unless a role adds them. `neededPerm` maps method + path to a permission and the Gate asks `User.Allows`; a new endpoint that deletes, sends or configures needs a line there. Most manage permissions reach every client or board, so they are off for someone narrowed to some. People, roles, teams, mailboxes, workspace settings, audit and exports can never be granted. Shared scenarios are the one check in a handler (`managesScenarios`), as personal ones are open to all. Roles are read per request, so a change applies at once; a role in use cannot be deleted (foreign key). The browser gets the effective list as `user.permissions` (`useAccess().allows`); `web/src/lib/permissions.ts` holds the words and must list the same keys.
  - **Item scopes** (`internal/core/access`, table `user_access`, `users.scoped`): inside Tickets, Boards and Knowledge a person can be limited to some ticket projects (clients), boards or spaces. A module not narrowed means everything, including items created later. The gate resolves every by-id path (`/api/tickets/{id}…`, messages, attachments, issues, columns, sprints, checklist, comments, `issues/by-key`, KB spaces, pages, shares, assets) to its project/board/space and answers 404 when it is outside the scope. The scope rides in the request context (`access.From(ctx)`); list queries apply it in SQL: ticket list/counts/saved-view counts, project and group lists, mailboxes, bulk, compose, ticket moves, board and issue lists, due dates, KB spaces/search/by-title/backlinks, page creation and moves, search, activity and links. The journal space follows the Journal module, not the KB scope.
  - **Personal data**: saved views (`saved_views.user_id`) belong to their maker (others see them only when shared). Pages with an `owner_id` are private to that person, admins included: every page created in or moved into the journal space gets the writer as owner (moved out, it becomes shared again), and the daily log is one page per person per day (`pages_daily_key` on owner + date). The gate, tree, search, by-title, backlinks, children, wiki-link resolution, activity and links all hide other people's private pages.
  - **Assignment and notifications**: `tickets.assignee_id` and `issues.assignee_id`. `auth.Assignee` decides who can be given work: active, not a viewer, has the module and (when narrowed) the ticket's project or the board. Changes are in the activity log; the new assignee gets a row in `notifications` (`internal/core/notify`, never for your own action). Views `mine` (needs the caller, built in `filterSQL`) and `unassigned`; `?assignee=me,none,<id>` on tickets, issues and the board.
  - **Availability**: `users.away`, `away_until`, `away_note`; `auth.AwaySQL` is the one test (away and not yet past `away_until`). Set by the person (`PUT /api/auth/availability`) or an admin (`PUT /api/agents/{id}/availability`). Round-robin and team alerts skip away people.
  - **Uploads** (`helpdesk/uploads.go`, migration 00060): a file uploaded for a reply, note, new ticket or logged call is a row in `uploads` with `uploaded_by`; `loadUploads` only accepts the caller's own (ids are sequential), and unused rows go after a day.
  - **Audit of contacts and companies** (`crm/contacts.go` `recordSave`): create, update (which fields were sent) and delete of both are written to `activity` in the same transaction.
  - **API tokens** (`auth/tokens.go`, migration 00059, `api_tokens`): `wd_` + 32 random bytes, only the sha256 kept with the first 10 characters for display. The auth middleware takes `Authorization: Bearer` before any cookie: unknown, expired, revoked or deactivated owner is `401 invalid_token` (never a fallback to the cookie), then a per-token limiter (300/min) and a session built from the owner with `Session.Token` set (`userCols`/`userDest`/`fillUser` are shared with cookie sessions). `RequireJSON` skips the X-Workdesk check for bearer requests, since a cross-site page cannot send that header. The Gate refuses `/api/auth/*` except `me` (`not_with_token`) and every write from a read-only token (`read_only_token`), and puts `access.WithVia` in the context, which `activity.Record` writes as `data.via`. `last_used_at/ip` is updated at most once a minute. IP restrictions run before all of this.
  - **IP restrictions** (`auth/ipaccess.go`, migration 00058, `ip_networks`, `app_settings.ip_access_on`): while on, the auth middleware answers `403 ip_blocked` to every `/api/` request from an address outside the list, before the session is looked up; only `/api/auth/me` (says `ip_blocked` and the address), logout and branding answer. `/help`, `/s` and `/cal` are not under `/api/` and stay open. Fails closed on a database error. Sessions are kept and work again from an allowed network. Every change runs in one transaction that is refused (`locks_you_out`) if the caller's own address would fall outside. Break-glass: `sudo workdesk-admin ip-access off`. `WORKDESK_ALLOWED_IPS` is separate and closes the whole server.
  - **Notification preferences**: `users.notify_prefs` (event → in-app/email), events listed in `notify.Events` (assigned, customer reply, new ticket for my team, mentioned, SLA). `notify_rules` (migration 00057, Settings → Team notifications, `notify/workspace.go`) holds the workspace default per event and channel and an optional lock. Order: locked answer, own choice, workspace default, built-in default. `notify_prefs` stores only what differs from the default (`MergePrefs`), so a new default reaches everyone who did not choose otherwise; a choice under a lock is kept and returns when the lock goes. `notify.Send` applies all this in one INSERT…SELECT: `notifications.in_app=false` hides a row from the inbox, `email_state='skipped'` keeps it out of the mail queue; the master `notify_email` switch still wins, also over a locked email.
  - **Invitations and password resets** are one-time links (`user_tokens`, SHA-256 of the token stored; invite 7 days, reset 1 hour). The token travels in the link's `#fragment` and the request body — never a URL path — so it never lands in access logs. Forgot-password answers the same way for unknown addresses. Reset signs the person out everywhere; 2FA stays on.
  - **Workspace mail** (`helpdesk.SendSystem`) goes from the primary mailbox chosen in Settings → Organisation (default: first connected), and is not stored as a ticket.
  - Guards: nobody changes their own role/access or the owner; only the owner creates or changes admins; deactivation deletes sessions at once. Every change is in the activity log; non-admins never see others' sign-in or settings events.
- **Links**: generic `links(src_type, src_id, dst_type, dst_id, kind)` table → any entity can link to any entity (ticket↔issue↔page↔board↔contact).
- **Tags**: global tags, colour, usable on every entity.
- **Activity / audit log**: append-only event stream per entity; powers timelines and the weekly review.
- **Search** (`internal/core/search`): Postgres FTS (`tsvector` per entity, prefix match on every word) + optional semantic search (pgvector, Gemini embeddings). Each module registers a `Searcher`; `GET /api/search?q=` asks each for 8 results (module access checked), `&type=ticket|issue|page|drawing|contact|company` asks only the one producing that type for 50. A result carries `ref` (#12, WD-3), `meta` (requester, board, space, company · title), `status`/`status_name`/`done` and `at`; snippets are plain text around the first search word (`Snippet` strips Markdown, task boxes and tables; ticket snippets come from the best matching message with quoted history dropped by `Quoteless`). `/search` is a page (no palette): the top bar stays without its box, type tabs and the query live in the URL, arrow keys move between box and results, `Ctrl+K` there refocuses the box.
- **Reminders & follow-ups**: `remind_at` on any entity; "follow up if no reply in N days" watches a mail thread.
- **Automation rules**: trigger (new email, ticket updated, scheduled) → conditions → actions; scenarios are saved action lists run by hand. Details in §4.2.
- **Files**: attachments on local disk under `/var/lib/workdesk/files`, content-addressed (SHA-256), included in backups.
- **Notifications**: in-app inbox + browser Web Push (PWA) + optional daily digest email to self.
- **Templates**: email reply templates (with `{{contact.first_name}}`-style variables) and KB page templates.
- **Time tracking**: timer/manual entries on tickets and issues.
- **Export**: whole-account export to Markdown + JSON + attachments (zip).
- **Webhooks** (`internal/core/webhooks`, migration 00061): `webhooks` (url, events `text[]`, signing secret and extra headers sealed with the master key, `failing_since`, `disabled_at`) and `webhook_deliveries` (an outbox: payload, status `pending|ok|failed`, attempts, `next_at`, answer code and first 1 KB, plain-words error). `activity.OnRecord` is the only hook: every `activity.Record` in the app calls `Queue` on the same transaction, which maps `(entity_type, action)` to an event (`ticket.created` ← created/composed/logged, `ticket.updated`, `ticket.customer_replied` ← message_received, `ticket.agent_replied`, `ticket.note_added`, `ticket.merged`, `ticket.trashed`, `ticket.restored`, `ticket.deleted`, `contact.*`, `company.*`) and, if an active webhook wants it, writes one delivery per webhook with the object read in that transaction through a `Describer` (`helpdesk.WebhookTicket`, `crm.WebhookContact`, `crm.WebhookCompany`, the same JSON the REST API returns), the actor, `changes` (the activity data) and `via`. A rolled-back change therefore sends nothing; a new event or module needs only a line in `eventFor` and a describer. `Run` polls every 3 s (and is woken by `Queue`), claims up to 20 due rows with `FOR UPDATE SKIP LOCKED` and a 2-minute lease, sends each webhook's batch in order in its own goroutine, and records the result: 2xx is delivered; otherwise retried after 1 m, 5 m, 30 m, 2 h, 8 h, then `failed`. The first give-up sets `failing_since`; a give-up 3 days later turns the webhook off (`disabled_at`, audited) and a success clears it. Requests: POST JSON with `delivery_id` added, `X-Workdesk-Event`, `-Delivery`, `-Timestamp`, `-Signature: sha256=HMAC(secret, "<ts>.<body>")`, the extra headers; 10 s timeout, no proxy, no redirects, and a dialer `Control` that refuses link-local (cloud metadata), unspecified and multicast addresses always, and loopback, RFC 1918, ULA and CGNAT unless `WORKDESK_WEBHOOKS_PRIVATE` (on in dev), checked after DNS. Plain http is allowed only with that setting. Deliveries older than 30 days are deleted hourly. Admin-only routes under `/api/webhooks` (see docs/API.md); max 20 webhooks.

### 4.2 Helpdesk (Freshdesk-like)
- 4 mailboxes, each = one Gmail account (IMAP `imap.gmail.com:993`, SMTP `smtp.gmail.com:587`, app password).
- A mailbox signs in with an app password or, with OAuth (`internal/helpdesk/oauth.go`), its Google or Microsoft account: XOAUTH2 over the same IMAP/SMTP. Each workspace registers its own OAuth app (Settings → Mailboxes → Sign-in apps; client secret sealed in `oauth_apps`). The refresh token sits sealed in `mailboxes.password_enc`; access tokens are cached in memory and renewed ~2 min before expiry; Microsoft's rotated refresh tokens are saved. The provider redirects to the page `/settings/mailboxes/oauth/callback`, which finishes the sign-in with a same-site POST because the session cookie is SameSite=Strict. Sign-ins in progress live in `oauth_states` (single use, PKCE, 15 min).
- **Ingest**: poll every 60 s, IMAP IDLE later; dedupe on `X-GM-MSGID`, thread on `X-GM-THRID` + `Message-ID`/`In-Reply-To`/`References`.
- **Ticket** = one conversation thread. Fields: mailbox, requester (→ contact), subject, status (new/open/pending/snoozed/resolved/closed), priority, tags, SLA due, linked items.
- **Reply** from the app goes out through the same mailbox with correct threading headers; Gmail files it in Sent automatically. Internal notes never leave the app.
- Safety: sanitize HTML, render in sandboxed iframe, **remote images blocked by default** (tracking pixels), detect auto-replies/bounces (`Auto-Submitted`, `Precedence`) to avoid loops, outbound rate limit well under Gmail's daily cap.
- Views: unified inbox, per mailbox, "waiting on them", "snoozed", saved filters, keyboard-driven triage (j/k, e, r, s).

- **Ticket fields** (`internal/helpdesk/fields.go`): `ticket_fields` (built-in Type has `system_key='type'`) and values in `tickets.fields` (JSON by field id; dropdown values are choice ids, so renames never touch tickets). Validation per kind and per project; required-when-resolving checked in `UpdateTicket` for people (rules and auto-resolve are not held back); filters `?f<id>=` resolved to SQL by kind; rule action `set_field`.

- **SLA** (`internal/helpdesk/sla_*.go`, `bizhours.go`): `business_calendars` (24×7, or weekly hours in a time zone minus holidays; `Calendar.Add/Between` are DST-safe) and `sla_policies` (first active match on projects/groups/type, else the default; per-priority first/next/resolution minutes in business or clock time; pause while waiting; reminder; escalation levels). Tickets keep facts — `resp_started_at`, `res_started_at`, paused working minutes, `sla_paused_at` — and `recomputeSLA` derives `sla_due_at` (current response) and `resolution_due` from them on every event (mail in/out, status, priority/project/group/type, rules, background jobs, policy/calendar edits). `SLAAlerts` in the runner sends reminders and escalations once per due time and sets breach flags.
- **Customer notifications** (`notices.go`): `notification_templates` (ack/resolved/closed; master switch, default subject/body with `{{…}}` placeholders) and `mailbox_notifications` (per mailbox: default/custom/off). Ingest and `UpdateTicket` call `queueNotice` inside their transaction (one row in `customer_notices`); `SendNotices` in the runner sends from the ticket's mailbox, threaded under the last message, records it as `messages.kind='notice'`, and never calls `slaOutbound`. Skips: spam, automated, bounced, own mailbox, mail older than 48 h, reopened before sending.
- **Teams** (`teams.go`, migration 00025): `teams` (lead, colour, `rr_last`) with `team_members`, `team_projects`, `team_groups`. A team covers a ticket when the ticket's project or group is picked (`covers()` SQL). Inbound mail calls `notifyInbound`: a new unassigned ticket alerts covering members (`ticket_new`), a customer reply alerts the assignee or else the team (`ticket_reply`); members away or without access are skipped. Rule action `assign_team` round-robins over available members; `teams.auto_assign` (migration 00039, “Share new tickets in turn”) does the same for every new live ticket the team covers, before the team alert (`teamAutoAssign`, first such team by name). `?team=<id>,mine` filters tickets.
- **Automation** (`automation.go`, `rule_ticket.go`, migration 00026): `automation_rules.trigger` is `email`, `update` or `time`. *Email* rules run in the ingest transaction on email conditions (as before). *Update* rules: `withEvents(ctx, tx, id, performer, extra, fn)` wraps `UpdateTicket`, `SetTag`, `AddNote`, `Reply` and inbound customer replies; it snapshots the ticket before and after `fn`, diffs the snapshots into events (status, priority, project, group, assignee, tag_added) plus extras (note_added, agent_replied, customer_replied), and runs matching rules in the same transaction. The performer is agent when a user is in ctx, customer for inbound mail, else system. Changes made by rules raise no new events, so rules cannot loop. *Time* rules: `RunTimeRules` in the runner every 5 minutes checks open tickets against hour conditions (created, `tickets.status_changed_at` kept by a trigger, last customer/agent reply, response/resolution overdue, resolution due). `automation_runs(rule_id, ticket_id)` makes a rule act once per ticket; the row is deleted when the ticket stops matching, so it re-arms. Actions shared by all triggers include `notify` (assignee/team/ids, kind `automation`), `add_note` (signed `Automation · <rule>`, no author), `email_requester` (queued in `customer_notices` with `event='rule'`, subject/body/rule_id, `{{ticket.*}}`/`{{requester.*}}`/`{{mailbox.*}}`/`{{org.name}}` placeholders and every notice safety skip), `remove_tag`, `unassign`.
- **Scenarios** (`scenarios.go`): `scenarios` (shared when `owner_id` is NULL and admin-only to change, else personal), a list of rule actions (one per property; `assign` may be `me`). `POST /api/tickets/{id}/scenarios/{sid}` runs as the caller in one transaction: fields, then the ticket patch via `updateTicketTx` (so required fields, SLA, notices and update rules apply), then tags/team/note/notify, then `uses`++ and activity `scenario_applied`. `POST /api/tickets/bulk-scenario` runs each ticket in its own transaction and reports tickets that need required fields.
- **Reports** (`reports.go`, `reports_http.go`, migration 00027): `GET /api/reports/{overview|volume|times|sla|agents|backlog}?from=&to=&tz=` plus the ticket list's filter keys (`filterSQL` is reused, so scope and filters match the list exactly and drill-downs agree). Each period query is one `WITH` of shared CTEs: `base` (filtered tickets, spam out, automated out unless `automated=1`), `created` (with first response from `messages`: customer's first message → first `out` with `kind=''`), `resolutions` (last move into resolved/closed in the period), `reopens`, `sent`, `buckets` (day/week/month in the zone). `ticket_status_log` is written by an `AFTER INSERT OR UPDATE OF status` trigger on `tickets` (backfilled from the activity log), which also gives backlog-over-time by interval overlap. The zone is passed to Postgres by a name it knows (old names mapped, else a fixed POSIX offset). Durations are clock minutes. The first-response SLA counts customer-started tickets only. `GET /api/tickets/export` streams the list's filters as CSV (≤50,000 rows, formula cells prefixed with `'`, `tickets_exported` in the activity log). The list also takes `?auto=hide|only` and `?tz=` for created-date days.
- **Merge** (`merge.go`, migration 00029): `POST /api/tickets/{id}/merge {ids, add_cc}` (the path id is the primary, ≤20 others). One transaction locks all rows in id order, checks scope (out of scope = not found) and that none is merged, then moves `messages` (setting `merged_from_id`), ticket `time_entries`, `entity_tags` and `links` (skipping duplicates and links among the merged tickets), recomputes the primary's counters, and closes the others with direct SQL (`merged_into_id`, `merged_at`; SLA, snooze and follow-up cleared; pending `customer_notices` skipped), so no rules, notices or SLA events fire. `tickets.cc_emails` (≤20, `PUT /api/tickets/{id}/cc`) is copied on replies by the composer; merge can add the other requesters. A merged ticket refuses reply, note, Cc and property changes with 409 `merged` (`ErrMerged`); read/unread still works and bulk skips it. Reports filter `merged_into_id IS NULL`. Later mail threads by Message-ID, which moved with the messages, so replies to old emails land in the primary.
- **Routing** (`routing.go`, migration 00055): `mailboxes.routing` and `mailbox_aliases.routing` (JSON: `group_id`, `priority`, `assign` = `u<id>`/`t<id>`/`none`, `tag_ids`) say where new tickets of an address go besides its client. `routeFor` merges an alias over its mailbox: empty means the mailbox's, tags add up, and the mailbox's group is not used when the alias has another client. Ingest calls `place` (group, priority, tags; activity `routed`) before `applyRules` and `assign` after it, only when no rule assigned the ticket, so rules have the last word. Newsletters get neither priority nor an agent; imported mail older than 48 h gets no agent; someone away or without access is passed over and the team is told as usual. Values are checked when saved and again when used, so a deleted group or tag is skipped. Changing a mailbox's client drops its group. New and logged tickets use the address's group unless the agent chose a place.
- **Unified inbox** (`unified.go`, migration 00054): the list mixes all mailboxes. `GET /api/tickets/mailbox-counts` takes the list's own filters and splits the matches by mailbox (total, unread; the `mailbox` filter itself is ignored); `GET /api/tickets/counts?mailbox=` narrows the view counts. An email sent to two mailboxes opens a ticket in each, on purpose: they may belong to different clients. `copiesOf` finds the others by Message-ID **and** sender, inside the person's clients, for list rows and `TicketDetail.copies`. After a merge `foldCopies` shows such an email once with `also_in`, counters count it once, `checkSeen` does not call the hidden copy unseen, and ingest threads mail of either mailbox onto the ticket and drops the second copy of a new one.
- **Watchers** (`watchers.go`, migration 00030): `ticket_watchers(ticket_id, user_id, added_by)`, ≤50 per ticket, each checked with `auth.CanSee` (viewers allowed). `PUT|DELETE /api/tickets/{id}/watch` is the caller (the gate lets viewers through for this path only); `PUT|DELETE /api/tickets/{id}/watchers/{uid}` is anyone else (adding tells them). `notifyWatchers` runs at the end of `withEvents` (after update rules, from the net before→after state plus extra events) and after a customer reply in ingest; it builds one `ticket_watch` notification per watcher per action from reply/note/status/assignee events, skipping the actor, the owner for customer replies, people mentioned in the note and the new owner, and anyone who lost access. The `watching` view (`filterSQL`) adds an EXISTS on `ticket_watchers` that survives explicit status filters; `counts.watching` is the unresolved ones. Merge moves watchers to the primary.
- **Forward and Bcc** (`forward.go`, `send.go`, migration 00031): `outgoing.bcc` joins the SMTP envelope only (`buildMIME` never writes it) and is stored in `messages.bcc_addrs`. `POST /api/tickets/{id}/forward {message_id, to, cc, bcc, subject, body, include_attachments, attachment_ids}` quotes the chosen email under the agent's words, re-sends its non-inline files from the file store (`outgoing.files`, ≤20 MB with uploads), stores the message with `kind='forward'` and only bumps `message_count`/`last_message_at` (no status, SLA, follow-up, `last_outbound_at`). Reply threading and customer notices skip `forward`/`forward_reply` messages. In ingest, an inbound mail whose thread parent is a forward (or its answer) and whose sender is not the requester is stored as `kind='forward_reply'`: unread, owner/team and watchers told, nothing else (like bounces).
- **Shared views** (`views.go`, migration 00032): `saved_views.visibility` is `me`, `teams` (rows in `saved_view_teams`) or `everyone`. `visibleTo` lists a person's own views plus views shared with everyone or with a team they belong to; counts and lists run the view's filters as the viewer, so scope and `me` are theirs. `GET /api/saved-views/{id}` feeds the edit page. Only the owner changes or deletes a view, and an admin a shared one (403 `not_yours`); `everyone` is admin-only (403 `admin_only`) and non-admins share only with their own teams. Position is per owner. Shared, unshared and deleted views are logged (entity `saved_view`).
- **Collision detection** (`presence.go`): an open ticket page sends `PUT /api/tickets/{id}/presence {state}` (viewing, replying, noting, forwarding) every 15 s while visible and at once on a state change; `DELETE` on leaving (React cleanup, `pagehide` with `keepalive`). The gate lets viewers through for this path; the server stores them as viewing. Presence lives in memory on `Service.presence` (ticket → user → state, since, last seen; dropped 40 s after the last beat), which fits the single-process server; a restart loses it for one beat. The reply carries the others (writers first) plus `last_message_id` and the ticket's `updated_at`, and the page reloads the ticket when either moves. `ListTickets` fills `present` on each row. Replies send `seen_message_id`; `checkSeen` refuses with 409 `ticket_changed` when a newer message (not a bounce or notice) was written by someone other than the sender. The composer keeps `seen` in its draft and turns Send into “Send anyway”, which sends with the newest id.
- **Date format** (`app_settings` key `locale`, one of `settings.Locales`; "" follows each browser): the web app's `lib/format.ts` formats every date, time and number with it; the Shell applies it from `/api/settings` (cached in localStorage `wd.locale` for the first paint) and re-keys the page when it changes. Date fields use `components/DateInput.tsx` (local `YYYY-MM-DD` values, like `<input type=date>`); there are no native date/time inputs.
- **Time zone** (`timezone`, an IANA name; "" = UTC on the server, each browser's zone in the app): `settings.Store.Location` decides the day for time entries (`timetrack.Service.Loc`), dates in invitations and shared-article pages, and KB template `{{date}}`. The app sends it as `tz` for reports, created-date filters and the audit log (`dayZone()` in `lib/format.ts`, cached as `wd.zone`; the page re-keys when it changes) and uses it for new business hours. Times themselves show in each person's zone. The binary embeds `time/tzdata`.
- **Sender name** (`system_from_name`): the From name on invitations, password resets and notification mail (`helpdesk.SendSystem`); "" uses the company name, then the mailbox's own name. Quotes, angle brackets and line breaks are refused. Customer replies keep each mailbox's name.
- **Logo** (`logo` = file sha256, set only by `PUT/DELETE /api/settings/logo`, admin-only by the Gate's `settings` segment): PNG, JPEG or WebP up to 512 KB (sniffed, never SVG). `GET /api/branding` (name + logo id) and `GET /api/branding/logo` are public for the sign-in page; the image is served with nosniff and a sandbox CSP, immutable when asked with `?v=<id>`.
- **Audit log** (`internal/core/activity/audit.go`, migration 00033): `GET /api/audit?actor=<id>|system&area=<types>&action=&from=&to=&tz=&q=&before=&limit=`, `GET /api/audit/facets` (people and type/action counts) and `GET /api/audit/export` (CSV, ≤50,000 rows, logged as `audit_exported`), all admin-only (403 `admin_only`). Each row names its item with one `CASE` over the entity tables, falling back to the `name`/`title`/`label`/`email` the event kept, so deleted items keep their name; `q` matches action, item, details, person and IP. Other people's journal pages are left out, as everywhere. Admin changes are recorded for rules (`automation_rule`), scenarios, reply templates, ticket projects and groups (`ticket_project`, `ticket_group`), tags, mailboxes, fields, SLA policies, business hours, teams, people, settings, boards and spaces; ticket, task and page work is recorded as before.
- **Custom statuses** (`statuses.go`, migration 00034): `ticket_statuses(name, base open|pending, color, sla base|pause|run, position)`, ≤30, names unique case-blind and never a built-in name; `tickets.status_id` (ON DELETE SET NULL) sits beside `tickets.status`, which always holds the base. The trigger `tickets_a_status_pair` (named to fire before `tickets_status_changed`) keeps the pair in step: setting `status_id` sets `status` to its base, and any write of a different `status` (customer reply, resolve, a rule) clears `status_id`. APIs and rules speak keys: a built-in name or `s<id>`; `resolveStatus` turns a key into (base, id). List filters treat a built-in status as `status = ANY AND status_id IS NULL` and `s<id>` as `status_id = ANY`. Rule facts use `coalesce('s' || status_id, status)`. SLA: `pausedFor(status, sla, policy)` replaces the old status-only check, and `slaTransition` re-times even when the base does not change. Changing a status's base or SLA, or deleting it, moves and re-times its tickets in one transaction. `GET|POST /api/ticket-statuses`, `GET|PATCH|DELETE /api/ticket-statuses/{id}`, `POST /api/ticket-statuses/{id}/move` (admins; entity `ticket_status` in the log).
- **Data export** (`internal/core/export`, migration 00035): `data_exports` rows (one `running` at a time via a partial unique index). `Start` checks free disk (`Statfs` on `DataDir/exports`: database size + files + 20% + 256 MB) and runs the job in a goroutine inside one `REPEATABLE READ READ ONLY` transaction, streaming a zip to `export-<id>-<random>.zip.part` and renaming it when done. Tables come from `pg_tables` (so new ones are included) minus `sessions`, `user_tokens`, `recovery_codes`, `goose_db_version`, `data_exports`, `webhook_deliveries`; columns minus `*_enc`, `*_hash`, `tsvector` and a few lockout fields; rows via `row_to_json`. `rowFilters` keep other people's journal pages (`pages.owner_id`) and what hangs off them out. Files are those `fileRefs` names (`FileColumns`; a test fails if a new `*sha256` column appears), stored uncompressed under `files/<2>/<sha256>`. Progress (`stage`, `step/steps`, rows, files) is written as it goes and polled by the page. `Run` marks jobs a restart cut short as failed, removes `.part` files, and hourly expires zips after 7 days (and deletes zips nobody knows). Routes: `GET|POST /api/data-exports`, `GET|DELETE /api/data-exports/{id}`, `GET /api/data-exports/{id}/download` (`ServeContent`, ranges, no write deadline); admins may list, only the owner starts, downloads or deletes. The backup job tars only `files/`, so exports are not backed up.
- **Mentions** (`internal/core/mention`): stored in the text as `[[user:ID|Name]]`. `AddNote` and task comments notify each mentioned person who `auth.CanSee` the ticket's project or the board. The UI decodes tokens to "@Name" while typing and shows chips; replies to customers send plain names.
- **Bounces** (`parse.go` `detectBounce`, `bounces.go`): delivery reports (DSN parts, `X-Failed-Recipients`, mailer-daemon notices) become `Parsed.Bounce`; ingest threads them by the original Message-ID as `kind='bounce'` (with the report as JSON) without reopening or SLA; hard bounces upsert `bounced_addresses`. `Reply`/`Compose` return 409 `bounced_recipient` unless `send_to_bounced` is set; `DELETE /api/bounces/{email}` marks an address fixed.

### 4.3 Boards (Jira/Trello-like)
- Projects → issues (type, status, priority, assignee, reporter, story points, labels, due date, estimate, subtasks, checklists, attachments).
- Views: Kanban (drag-drop, WIP limits, points per column), list, Epics, calendar; simple sprints/milestones.
- "Convert ticket to issue" keeps the link and the thread.
- **Task page** (`/tasks/KEY`, `TaskPage.tsx`; migration 00028): each task has its own page (the old `/boards/{id}?issue={id}` drawer links redirect). Markdown description with preview, task checkboxes and @mentions (newly mentioned people are notified, as in comments); comments in Markdown that their author can edit (delete: author or admin; the copy on linked tickets keeps the original); a History tab built from the activity log. `UpdateIssue` snapshots the readable fields before and after and records `updated` with `{changes: {field: [from, to]}}` (description only as "edited"); moves record from/to column; checklist, tags, files, subtasks and comment edits have their own actions. `activity.actor_id` is filled from the signed-in person on every new row (NULL for jobs and older rows). New tasks get their own page too (`/boards/{id}/new`, fed by `GET /api/projects/{id}/meta`); the board keeps quick add.
- **Attachments** (`attachments.go`): `issue_attachments` rows over the shared content-addressed file store; `POST /api/issues/{id}/attachments` (multipart, ≤20 MB, ≤100 per task) is let through the JSON-only middleware by `boards.IsRawUpload`. Inline-safe types (images, PDF, plain text) are kept only when the bytes match, so an HTML file can't pass as an image; everything else downloads. Served from `/api/issue-attachments/{id}` with a sandbox CSP and `nosniff`, scoped by the gate like other by-id paths. Pasting or dropping a file into a description or comment attaches it and links it.
- **Epics**: issues of type `epic` hold issues through `issues.epic_id` (separate from `parent_id`); a subtask follows its parent's epic (`epicOf` in SQL). Rules: the epic is in the same project and of type epic; epics are not subtasks, not in an epic and have no subtasks; an epic holding issues can't change type; becoming a subtask or an epic leaves the epic. Epic progress (issues and points done) comes with every issue row. The board leaves epics out of the columns and filters by `?epic=<id>|none`; existing subtasks of epics became issues in them in the migration.
- **Story points**: `issues.story_points` numeric(5,1), 0–999, one decimal; shown on cards, summed per column, in the list, and as epic progress.

### 4.4 Knowledge base
- **Help-centre shape** (migration 00040): `spaces` of kind `normal` are the knowledge base's *categories* (name, colour, `description` ≤300); their pages are *articles*. `pages.published_at` is null for a draft: new articles start as drafts (`published: true` on create or `PATCH {published}` publishes; activity `published`/`unpublished`), only published articles reach `GET /api/kb/articles` (the reply editor's Insert menu), and moving an article out to the journal or clips unpublishes it and the articles under it. Journal and clipped pages are never published. Existing shared pages were published by the migration, and the default "Notes" category was renamed "General". `GET /api/kb/overview` feeds the front page: categories with published/draft counts and their first five published articles in tree order, up to 20 drafts and 8 recently updated articles, all within the person's knowledge scope. `/kb` (front page with search), `/kb/c/:id` (category), `/kb/new`, `/kb/:id/history`, `/kb/:id/share` and `/kb/:id/move` are pages; there are no popups.
- Page tree (categories → articles), CodeMirror Markdown editor with preview and autosave, optimistic concurrency (stale tabs get a conflict, never overwrite), `[[wiki-links]]` + backlinks, version history with restore.
- Embeds: canvas boards, Mermaid blocks (rendered; one-click "open as canvas"), ticket/issue cards.
- Templates (`group`): for customers' questions How-to, Troubleshooting (key `article`), FAQ; for the team Runbook, Postmortem, ADR, Meeting notes (Interview notes removed 2026-12-14).
- **Daily log / journal**: one page per day, quick capture.
- **Web clipper**: bookmarklet saves URL + readable text into an "Inbox" space.
- **Public articles** (`kb/public.go`, migration 00053): `public_articles` holds a published article's public *copy* (title, body, source version, views), because the editor autosaves; `PUT /api/kb/pages/{id}/public` `{version}` creates or updates it, `DELETE` withdraws it, and `Detail.public.stale` says the article changed since. A trigger deletes the copy when the page is unpublished or becomes private, so moving a parent out of the knowledge base withdraws its children too. `/help`, `/help/c/{id-slug}`, `/help/a/{id-slug}` (the id finds it; an old title redirects), `/help/i/{asset}` (only images the public copy shows) and `/help/sitemap.xml` are server-rendered, script-free and indexable, and 404 without naming the company unless the admin setting `help_centre_enabled` is on. `[[links]]` to public articles become links, others plain text. Signed-in visits are not counted. `WORKDESK_ALLOWED_IPS`, when set, also covers `/help`. `GET /api/kb/articles` gives public ones a `url`, which the reply box's Insert menu offers as **Link**.
- **Read-only share links**: random token (only its hash stored), 1–90 day expiry, revocable, view count; rendered server-side (goldmark + bluemonday) under a strict CSP; links to private pages become plain text.

### 4.5 Canvas — see §6.

### Outgoing mail formatting
- **New ticket** (`Compose`, `POST /api/tickets`): takes `priority`, `project_id`/`group_id`, `assignee_id` and `tag_ids` with the email. `checkProperties` refuses bad or out-of-scope values before SMTP; after the ticket is recorded `applyProperties` sets them in one transaction through `withEvents` (history, update rules, assignee notification). If that fails after the send, the answer is still 201 with `properties_saved: false`, so nobody sends the email twice. The page keeps a per-user draft in localStorage (`wd.draft.new-ticket.<user>`).
- What agents write in replies, forwards and new tickets is Markdown entered through `MailEditor` (toolbar, Ctrl+B/I/K, list continuation, paste images as attachments). `helpdesk/markdown.go` `mailParts` builds both parts: `markdownHTML` (goldmark with hard wraps, strikethrough, linkify; `<` always escaped so nothing typed is dropped as raw HTML; bluemonday allow-list; inline styles for mail clients) and `markdownText` (same words, links as "text (url)"). Text the agent did not write (the forwarded email, the signature, customer notices, rule emails) is verbatim, so a customer cannot plant formatting or links in our mail. `POST /api/tickets/mail-preview` returns the HTML with the mailbox signature for the editor's Preview. The stored `html_body` is what was sent.
- The editor's Insert menu lists reply templates (filled for the ticket) and knowledge articles from `GET /api/kb/articles` (published articles in shared categories only, never drafts or the journal; `suggest=1` ORs the words of the ticket subject minus stop words).

### 4.6 CRM — Contacts & Companies
- Contacts, companies, interactions timeline (emails auto-attached by address, notes, calls, meetings).
- **Pages, not drawers** (`web/src/pages/crm/Detail.tsx`): `/contacts/people/:id`, `/contacts/companies/:id` and `/contacts/people/new` (`?company_name=` prefills), `/contacts/companies/new` (`?name=` prefills; the list's search offers it). The lists link to them; the old `?contact=` / `?company=` drawer links redirect, and search results and cross-links (entity resolvers in `crm/extras.go`) point at the page paths. Board settings are likewise a page (`/boards/:id/settings`).
- **Recruiting pipeline** (applications, interview rounds, résumé upload, question bank, offers): removed 2026-12-14 (product is a helpdesk). The tables (`applications`, `interview_rounds`, `questions`, `offers`) stay with their data and are still in data exports; nothing in the app reads them, except that a company still holding old applications cannot be deleted (they would cascade).
- **Company knowledge pages**: `POST /api/kb/pages` takes `company_id`; `kb.linkCompany` checks Contacts access and the company, then adds a `links` row (company → page) and a `linked` activity in the same transaction. `/kb/new?company=ID` picks the `company` template and the company's name. The company page lists them with its other links.
- **Company domains** (`crm/domains.go`, migration 00036): `company_domains(domain PK, company_id)`; `companies.domain` is a readable list kept by the `company_domains_sync` trigger (search and cards use it). `cleanDomains` normalises and refuses bad and free-mail domains (≤20 per company); `setDomains` replaces the set, refuses one another company owns (409) and links contacts with no company whose address is in a new domain. SQL `company_for_email(addr)` gives the saved contact's company, else the longest matching domain (subdomains included); `ticketSelect` joins `companies` on it (ticket `company_id`, `company_name`) and the list filter `company=<id>|none` uses it. The companies list (`companySelect`) adds `tickets`, `open_tickets` (new/open/pending, spam never counted) and `last_activity` from one grouped pass over tickets (by sender, then `company_for_email`) plus the company's and its contacts' interactions; `/api/contacts?company=<id>` lists one company's people.
- **Customer notes** (migration 00052): `contacts`/`companies` carry `notes_updated_at`/`notes_updated_by`, moved by `noteStamp` only when an update really changes the notes (caller from `auth.FromContext`); `NoteMeta` returns the stamp with the author's name. `interactions.created_by` and `updated_at` give logged entries an author (`by` in history) and an edited mark; `PATCH /api/interactions/{id}` (`EditInteraction`) changes type or text. The ticket sidebar's "Customer notes" section (`TicketContext.tsx`, shared `crm/NoteBox.tsx`) edits the requester's and company's notes in place; a first note on a requester who is not a contact saves them as one (`POST /api/tickets/{id}/contact`, then PATCH).
- **Requesters become contacts**: `helpdesk.Service.OnNewTicket` runs after a new live customer ticket is saved (not automated, spam or backfilled mail); `main.go` points it at `crm.FromTicket`. `ContactsFromTickets` (`POST /api/contacts/from-tickets`, count via GET) files earlier requesters in bulk, skipping our own mailboxes. The contact list adds ticket count and last mail (lateral join on `tickets.requester_email`).
- **Calendar feed**: task due dates as a private ICS feed (secret URL) for Google Calendar, in Settings. The in-app calendar lives on each board.

### 4.7 Growth
- **Goals / skills tracker**: goal → milestones → linked KB pages/issues, progress.
- **Weekly review**: auto-generated from the activity log (tickets closed, issues done, pages written, time logged) + AI narrative.

## 5. AI (Gemini)

| Feature | Where |
|---|---|
| Ticket summary + suggested category/priority/tags | Helpdesk |
| Draft reply (uses templates + KB context) | Helpdesk |
| Ticket → KB article draft | Helpdesk → KB |
| Semantic search & "related items" (embeddings in pgvector) | Core |
| Weekly review narrative | Growth |
| Text → diagram (prompt → Mermaid → canvas) | Canvas |

Design:
- One `ai` service in core; all calls go through a **queue with per-key rate limits**, retries with backoff, and a daily request cap; results cached by content hash.
- **Key mapping**: each mailbox's AI work uses the key of the same Google account; non-mail features use a configured default key. No round-robin pooling to dodge quotas.
- Model names are config, not code (Gemini model lineup changes often).
- AI is always **suggest-only**: nothing is sent or changed without a click.
- Per-feature on/off switch and a "never send this mailbox to AI" flag.

## 6. Canvas: Excalidraw base + draw.io features

Single engine = Excalidraw scene (JSON elements). draw.io capabilities are added on top,
not run side-by-side.

| draw.io capability | Implementation |
|---|---|
| Clean (non-sketch) diagrams | Excalidraw `roughness: 0`, sharp edges, normal font; one "Sketch ↔ Clean" toggle per board |
| Shape libraries (AWS, Azure, GCP, K8s, network, UML, flowchart, BPMN) | Excalidraw libraries (`.excalidrawlib`) + SVG icon packs as image elements; searchable shape sidebar |
| Smart connectors with waypoints | Native elbow arrows + bindings; extend with connection points per shape |
| Containers / swimlanes / groups | Frames + custom container element via `customData` |
| Layers | `customData.layer` + layer panel (show/hide/lock) |
| Multiple pages per diagram | Board = N scenes; page tabs |
| Auto-layout (tree, layered, force) | `elkjs` on selected nodes + arrows |
| Align / distribute / grid / snap | Mostly native; extend where missing |
| Properties panel (exact x/y/w/h, styles) | Custom side panel writing element props |
| `.drawio` import/export | Parse mxGraph XML (incl. deflate-compressed diagrams) → elements; reverse for export |
| Diagram-as-code | Mermaid → canvas (`mermaid-to-excalidraw`), AI text → diagram |
| Export | PNG, SVG, PDF, `.excalidraw`, `.drawio` |

Implementation (no fork needed): the npm package and its public API (`initialData`,
`excalidrawAPI`, `onChange`, `convertToExcalidrawElements`, `exportToBlob/Svg`). Scenes autosave
(debounced, version-checked) as JSONB with coalesced history; UI state is stripped server-side.
Images go to the Files service keyed by Excalidraw file id and are served inert (attachment,
nosniff, sandbox CSP). Fonts are copied to `/fonts` at build and `window.FontFace` is wrapped to
drop Excalidraw's hard-coded esm.sh fallback, so no request leaves the origin. Infra icons are
our own SVGs (vendor icon packs are not bundled for licensing reasons).

Thumbnails (`pages/canvas/thumb.ts`): the first page as a PNG (≤800 px), stored with the page
id and version it shows (`drawings.thumb_page_id`, `thumb_version`, migration 00041). The API
gives `thumb_stale` (first page has shapes and the picture is missing, from another page or an
older version) and `empty` (from the generated `drawing_pages.element_count`, so the list never
reads scenes). The editor uploads one after saves (throttled, the last change always drawn) and
on open if stale; the canvas list redraws stale ones itself, one at a time, from the saved scene
(restored like the editor loads it), so imports, API saves and short visits still get a correct
picture. Excalidraw's export loads the fonts the text uses before drawing.

## 7. Data model (key tables)

```
users, sessions, totp_secrets, recovery_codes
mailboxes(id, email, imap/smtp cfg, enc_app_password, gemini_key_ref, last_uid, ai_enabled)
mail_messages(id, mailbox_id, gm_msgid, gm_thrid, message_id, in_reply_to, from, to, cc,
              subject, text, html_sanitized, sent_at, direction)
tickets(id, mailbox_id, thread_key, requester_contact_id, subject, status, priority,
        sla_due_at, snoozed_until)
ticket_events(ticket_id, kind, payload, at)          -- replies, notes, status changes
projects, issues(+reporter_id, epic_id, story_points), issue_checklists, issue_attachments, sprints
spaces, pages, page_versions
boards, board_pages(board_id, idx, scene jsonb), board_versions
contacts, companies, interactions
applications, interview_rounds, questions, offers   -- recruiting, removed from the app 2026-12-14; data kept
tickets(+merged_into_id, merged_at, cc_emails, status_id), ticket_statuses, data_exports, company_domains, messages(+merged_from_id, bcc_addrs), ticket_watchers, saved_views(+visibility), saved_view_teams
tags, entity_tags, links, activity(+actor_id), reminders, automation_rules, automation_runs, scenarios, ticket_status_log
files, time_entries, templates, goals, milestones
embeddings(entity_type, entity_id, chunk, vector)
ai_jobs, ai_cache
```

## 8. Security

- Gmail app passwords, OAuth refresh tokens and client secrets, and Gemini keys encrypted at rest (AES-256-GCM); master key only in `/etc/workdesk/env` (mode 600), sourced from `~/shivam/creds/.env`. Never in git.
- TLS via Caddy; HSTS, CSP (strict, nonce-based), `X-Frame-Options`, `Referrer-Policy`.
- 2FA mandatory for every agent; session revoke-all; login attempt lockout; deactivated or invited accounts cannot sign in and get the same error as a wrong password.
- Role and module checks are enforced server-side in one place (`auth.Gate`); the UI only hides what the API would refuse.
- SSH key-only; OCI security list allows 22 (your IP if feasible), 80, 443 only; Ubuntu iptables rules opened to match (OCI images drop by default).
- Outbound email HTML built server-side from Markdown; inbound HTML sanitized and sandboxed.
- Note: on the Gemini **free tier Google may use prompts to improve its products** — email content sent to AI is covered by that. Per-mailbox AI toggle exists for this reason.

## 9. Operations

- **Deploy**: `make release` (build SPA → embed → cross-compile `linux/amd64`) → `make deploy` (scp binary into `/opt/workdesk/releases/<version>`, flip the `current` symlink, restart; migrations run at start; `/healthz` must report the new version or the symlink rolls back). Migrations stay backward compatible (expand → contract).
- **One-time setup**: `scripts/oci-phoenix-setup.sh` (NSG for 80/443, bucket, PAR) and `make bootstrap` (swap, Postgres 17 + pgvector, Caddy, systemd units, iptables). Admin CLI on the VM: `sudo workdesk-admin …`.
- **Backups**: nightly `pg_dump` + files tarball → OCI Object Storage bucket `workdesk-backups` (Phoenix) through a **write-only PAR** (no OCI CLI or credentials on the VM; the VM cannot read or list old backups). 30-day lifecycle, 3 local copies, and a backup before every deploy.
- **Observability**: `/healthz`, `/metrics` (Prometheus format), structured JSON logs to journald, mail-sync lag + AI quota gauges on an admin page.
- **Test data cleanup**: `workdesk cleanup-test-data` lists what automated tests left (`internal/core/testdata`): names with the suites' `E2E ` prefix, people and contacts at `@example.invalid`, companies with `e2e-*.example` domains, plus fixed patterns of older one-off scripts (`Job hunt NNNN` boards, `Acme xxxx` companies, `Prod architecture xxxx` and `hang test` drawings). Tickets match by address only (or an `E2E ` subject the workspace wrote to itself), because subjects and contact names come from outside. `-apply` deletes everything listed in one transaction; a removed ticket's Message-IDs go to `forgotten_messages` (migration 00042), which sync treats as already seen, so a full resync cannot bring them back. Companies still holding old recruiting applications are kept and reported. Run the dry run first and back up before `-apply`.
- **Domain**: `desk.dev2ops.in` (A record at Hostinger → Phoenix VM IP).
- **Tests**: Go unit + integration (testcontainers Postgres, GreenMail/fake IMAP), Playwright e2e for critical flows; run locally (`make test`) since CI is unavailable.

## 10. Repository layout

```
workdesk/
├── cmd/workdesk/            main: serve | migrate | worker | backup | admin
├── internal/
│   ├── core/              auth, links, tags, activity, search, reminders, automation, files, ai
│   ├── helpdesk/          mailbox sync, threading, tickets, sender
│   ├── boards/
│   ├── kb/
│   ├── canvas/
│   ├── crm/
│   └── platform/          db, config, http, logging, metrics
├── migrations/
├── web/                   React SPA (Vite)
├── deploy/                systemd units, Caddyfile, postgres.conf, scripts
├── docs/                  ROADMAP.md, decisions/
├── Makefile
└── docker-compose.yml     local dev only
```
