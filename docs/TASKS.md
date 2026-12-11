# Work queue

One feature at a time, production grade: no gaps in features, no shortcuts
in UI/UX, tests (Go + browser) before it ships. Mirrored on the “Workdesk
development” board (key WD, desk.dev2ops.in/boards/4), updated with `node scripts/board.cjs` as the Claude agent.
Status: todo · doing · done.

## WD-1 Ticket fields and Type (FEATURES: TM-08, TM-13, AD-09) — done 2026-12-09

Freshdesk-style “Ticket fields” in Settings, used everywhere a ticket is.

- [x] WD-1.1 Data: `ticket_fields` (label, kind, choices with stable ids, help text, required when resolving, show in filters, projects it applies to, position, archived) and `tickets.fields` (JSON by field id). “Type” is a built-in dropdown (Question, Incident, Problem, Request, Feature request) whose choices are editable.
- [x] WD-1.2 Kinds: single-line text, paragraph, number, date, checkbox, dropdown, multi-select dropdown.
- [x] WD-1.3 API: list / create / update / reorder / archive / delete fields; ticket PATCH takes `fields`; validation per kind; required fields enforced when a person resolves or closes a ticket (bulk reports the tickets it skipped; rules and auto-resolve are not held back); every change in the ticket history by label.
- [x] WD-1.4 Settings → Ticket fields: list page (system fields shown read-only, custom fields in order, move up/down), a page of its own to create / edit a field (choices editor: add, rename, reorder, remove), two-step archive and delete. No popups.
- [x] WD-1.5 Ticket page: Type and custom fields in the fields panel (only those for the ticket's project), staged with Update, required-on-resolve marked and explained.
- [x] WD-1.6 Filters and views: Type and dropdown / checkbox fields in the filters panel (when “show in filters” is on), active chips, saved views keep them.
- [x] WD-1.7 List and bulk: Type on ticket cards; bulk “Set type”.
- [x] WD-1.8 Rules: new action “Set field” (Type and custom fields). (A condition on Type is not offered: rules run when a ticket is created, before anyone sets it.)
- [x] WD-1.9 Tests: Go (API, validation, required-on-resolve, filters, rules, scopes) and browser (settings pages, ticket page, filters, bulk).

## WD-2 SLA policies, business hours and holidays (FEATURES: SLA-01…14, AD-12/13/19) — done 2026-12-09

- [x] Settings → SLA policies: list in matching order + a page per policy (conditions on projects, groups and type; per-priority first response, next response and resolution; business or calendar time)
- [x] Business hours: time zone, working days and hours, holidays (Settings → Business hours, a page per calendar)
- [x] Engine: due times from facts (clock starts + paused working minutes); pause while waiting/snoozed/resolved; next response after a customer reply; re-time on priority, project, group, type, rules, policy or calendar edits
- [x] Ticket page, cards and list pane: first/next response and resolution due with live countdowns, paused and missed-target states, policy name
- [x] Views and filters: Overdue covers resolution; due filters for response / resolution overdue and missed targets; sort by nearest due
- [x] Reminder before due to the assignee; up to four escalation levels for responses and resolutions (in-app + email); breach flags for reports
- [x] Migration: group response targets became policies; default policy keeps the old targets; running response clocks kept
- [x] Tests: business-hours maths (weekends, holidays, midnight shifts, DST), a full lifecycle test, browser test e2e/sla.cjs

## WD-3 Customer email: acknowledgement, event templates, bounces (FEATURES: EM-13/16/17, NT-09/10) — done 2026-12-09

- [x] Events: new-ticket acknowledgement, resolved, closed. Each has a default email and a master switch; all start off
- [x] Per mailbox: the default, its own wording, or off (Settings → Customer notifications, a page per event: placeholder chips, live preview per mailbox, validation of placeholders)
- [x] Delivery: queued in the ticket's transaction, sent by the runner from the ticket's mailbox in the same thread, stored on the ticket as an automatic email; retried up to 5 times; never counts as an SLA response
- [x] Never sent for spam, automated mail, bounced addresses, our own mailboxes, mail older than 48 h (mailbox backfill), or a ticket reopened before sending; resolved/closed only when a person changes the status
- [x] Bounces: delivery reports (multipart/report DSN, X-Failed-Recipients, mailer-daemon notices) parsed for recipient, status and reason; threaded onto the ticket they answer without reopening it or touching SLA; unplaced ones open an automated ticket
- [x] Hard bounces flag the address: red card in the conversation, flag in contact info, warning in the reply box with a two-step Send anyway, server refuses unconfirmed mail (reply and new email); Mark as fixed; a new bounce flags it again
- [x] Tests: Go (report parsing for Gmail/Exim/delay/false positive, queue and send, mailbox modes, master switch, skip rules, bounce threading and flags, confirm, clear) and browser (e2e/notices.cjs)
- [x] Fixed on the way: new sessions took last_seen from the database clock (idle-expiry test failed once the date moved on)

## WD-4 Teams, availability, notifications, @mentions (FEATURES: AS-08/13, NT-01/04/05/14, TC-14) — done 2026-12-09

- [x] Teams: Settings → Teams, a page per team (name, description, colour, members with a lead, ticket projects and groups it covers); delete disables rules that share among it
- [x] Tickets: team chips in properties, covering-team members first in the agent picker, team filter (a team or "My teams") kept in saved views; rule action "Share among a team" (round-robin over available members)
- [x] Availability: away for 1 hour / until 6 PM / tomorrow / Monday / a set time / until switched back, with a note; sidebar status dot and quick chooser, profile card, admin control on the agent page; elapsed away clears itself; away people are skipped by round-robin and team alerts and marked in every picker
- [x] Notifications: new ticket for my team (when no rule assigned it), customer reply (assignee, else the team); skipped for spam, automated and backfilled mail
- [x] @mentions in ticket notes and task comments: @ picker, stored as tokens, shown as chips (also in markdown); notifies people who can see the ticket or board; replies to customers carry plain names
- [x] Preferences: per event, in-app and email, under the master email switch; notifications page shows the new kinds
- [x] Tests: Go (teams, coverage, team round-robin, away rules, inbound alerts, mentions, preferences) and browser (e2e/teams.cjs)

## WD-5 Automation on update and on time; scenarios (FEATURES: AU-02/03/08/10/13/20) — done 2026-12-09

- [x] Rules have a trigger: new email (as before), ticket updated, or scheduled; Settings → Rules has a tab per trigger with its own templates
- [x] Ticket updated: when status / priority / project / group / assignee changes, a tag is added, a note is added, an agent replies or the customer replies, done by anyone / an agent / the customer / the system, and the ticket matches conditions; runs inside the change, and changes made by rules raise no new events (no loops)
- [x] Scheduled: every 5 minutes on open tickets, conditions on hours since created / in this status / since the customer or an agent last replied / overdue for response or resolution / until resolution is due; acts once per ticket and again only after the ticket stops matching
- [x] New actions: notify people (assignee, team, named agents, with a message), add a private note signed by the rule, email the customer (subject and body with placeholders, same safety skips as notifications), remove a tag, unassign
- [x] Editor preview counts matching tickets, warns when the rule emails customers, and says how many were already handled
- [x] Scenarios: shared (admins) or personal, own create / edit page under Settings → Scenarios; run from the ticket toolbar or on selected tickets in the list (two-step confirm); fields first, one transaction per ticket, required fields reported; "scenario applied" in history
- [x] Tests: Go (validation, conditions, update rules, no loop, performer, time rules fire / once / re-arm / email, scenario permissions and bulk) and browser (e2e/automation.cjs)

## WD-6 Reports (FEATURES: RP-01…16, RP-21/22, VW-22) — done 2026-12-09

- [x] Reports page in the sidebar (anyone with Tickets; scoped to the projects they can see): Overview, Volume, Response & resolution, SLA, Agents & groups, Backlog
- [x] Period presets or custom dates in the browser's time zone, compared with the previous period of the same length; the ticket list's filters (agent, team, project, group, priority, mailbox, tags, dropdown fields); automated mail left out unless asked; spam never counted
- [x] Every number that maps to tickets opens the ticket list with the same filters (the list gained an "Automated mail" filter so counts match)
- [x] Charts drawn in SVG (no library): bars, stacked bars, lines, weekday × hour heatmap; hover and arrow keys read values; each chart can show as a table and download as CSV
- [x] Agents: workload now, resolved, resolution time, in-SLA %, replies, first response, notes; teams and groups tables; sortable columns
- [x] Backlog: unresolved over time, age × priority, oldest tickets, most reopened; status log kept by a database trigger (migration 00027) so every status change counts
- [x] CSV: tickets of a period from Reports, and the ticket list downloads every ticket its filters match (formulas defused, audit-logged)
- [x] Tests: Go (definitions, previous period, scope, automated mail, zones, SLA counting, backlog over time, CSV) and browser (e2e/reports.cjs)

## WD-7 Task page, epics, story points (FEATURES-BOARDS: JR-16/19/23/26/35/37/38/55/57) — done 2026-12-10

- [x] Every task has its own page at /tasks/KEY (old drawer links and [[issue:KEY]] links land there); the drawer is gone. Breadcrumb board → epic → parent; copy link; two-step delete
- [x] Details beside the work on a wide screen and right under the title on a phone: status, assignee (assign to me), reporter, priority, type, story points, estimate, due, sprint, epic, tags; each saves in place
- [x] Markdown description: Write / Preview, toolbar (Ctrl+B / Ctrl+I), @mentions (newly mentioned people are told), checkboxes tick from the page, pasted or dropped files attach and link
- [x] Attachments: up to 20 MB each, 100 per task; images previewed; types that could run in the browser always download; add, download, remove (two-step)
- [x] Comments in Markdown; the author edits (marked “edited”), the author or an admin deletes; edits don’t change the copy on linked tickets
- [x] History tab: who changed what from what to what (fields, moves, checklist, tags, files, subtasks, comments); every activity row now records who did it (migration 00028)
- [x] Reporter: the creator by default, can be changed or cleared
- [x] Epics hold issues: epic picker on tasks, issues list with progress on the epic's page (new inline or add existing; take out), Epics view per board with progress and “show on board”, epic filter on board and list, epic shown on cards; subtasks follow their parent's epic; earlier subtasks of epics became issues in them
- [x] Story points (0–999, half points): on cards, summed per column, list column and total, epic progress by points
- [x] New task page of its own (board “New task”, “New epic”), starting in the sprint and epic being viewed; files; “create and add another”; quick add stays on the board
- [x] Tests: Go (reporter, points, history with actor, no-op, moves, epic rules and progress, board epic filter, comment edit/delete rights, description mentions, attachment typing, scope for attachments and comments) and browser (e2e/tasks.cjs)

## WD-8 Smaller gaps (FEATURES: TM-15/21, TC-09/13, VW-09, AS-14, AD-10/20, SC-12) — done 2026-12-11

- [x] Merge (TM-15), 2026-12-10: merge page of its own (ticket "More" menu, or 2+ selected in the list): pick the primary (oldest by default), search by #number/words/email with the requester's other tickets suggested, summary, two-step confirm. Messages (marked "from #N"), time, links and tags move; the primary's counters and unread follow; the others close quietly (no rules, notices or SLA; pending notices skipped) and show "Merged into #X" with replies, notes and edits refused (bulk skips them). Optional: the other requesters become the ticket's Cc on replies, a list kept on the ticket ("Cc on replies" in properties, prefilled in the composer). Reports count a merged conversation once. Ticket search matches #number. Migration 00029. Tests: Go (TestMerge) and browser (e2e/merge.cjs)
- [x] Watchers (TM-21), 2026-12-11: Watch / Watching button on the ticket toolbar (key w, count of watchers); Watchers in properties to add a teammate (viewers included; they are told) or take one off; viewers may watch themselves and nothing more. Watchers hear replies (customer and agent), notes, status and owner changes, rules' changes included, in one notification per action, without repeats of what they hear otherwise (owner of a customer reply, mentioned in the note, new owner) and never of their own actions, and only while they can see the ticket's project. “Tickets I watch” in notification settings (app and email). Watching view with count (status filters keep the watcher rule). Merge carries watchers over. Migration 00030. Also fixed the CRM test that failed after 2026-12-10 (round time from real time). Tests: Go (TestWatchers, scope) and browser (e2e/watchers.cjs)
- [x] Forward and BCC (TC-13/09), 2026-12-11: Bcc on replies, forwards and new emails (envelope only, never in headers; kept on the message as a Bcc line for the team; bounce check covers it). Forward: a third tab in the editor (toolbar, f, or the arrow on any email card) with To, Cc, Bcc, subject (Fwd: …), an optional message above, the quoted email (pick which), its attachments on or off; sent as kind `forward`, shown as a Forward card; status, SLA, follow-up and last-replied untouched; replies never thread onto it. An answer from someone other than the requester threads back as a “Forward answer”: unread, owner (or team) and watchers told, no reopen, rules, SLA or acknowledgement. Migration 00031. Tests: Go (TestForwardAndBcc) and browser (e2e/forward.cjs, mail only to the support mailbox itself). Also fixed a race in e2e/sla.cjs
- [x] Shared views (VW-09), 2026-12-11: each saved view is Only me, Teams (ones you are in; admins any) or Everyone (admins only), set on the view's own page (“Edit and share…” in its menu, or “Share it with my team next” when saving). Others find it under “Shared views” with their own count (scope and “me” are theirs), open it, and cannot change or delete it; the owner, and an admin for shared views, can. Sharing, unsharing and deleting go to the activity log. Migration 00032. Tests: Go (TestSharedViews) and browser (e2e/views.cjs)
- [x] Collision detection (AS-14), 2026-12-11: everyone on a ticket sees who else is there in a strip under the toolbar (“Asha is replying · Ben is viewing”, amber while someone writes); list rows and the side list show small faces with a pen or eye. The reply editor says when a teammate is writing too, and when a message from someone else (customer mail, a teammate’s reply or note) lands after the reply was started it shows it in red and Send becomes “Send anyway”; the server refuses a reply that missed such a message (409 `ticket_changed`), so an old tab cannot slip one through. The page reloads itself when the ticket moves on. Viewers show as viewing. Tests: Go (TestPresenceHub, TestPresenceAndSeen) and browser (e2e/collision.cjs, its one reply mailed to the support mailbox itself)
- [x] Audit page (AD-20), 2026-12-11: Settings → Team → Audit log (admins only): every recorded event, newest first, by day, as a sentence (“Asha deleted rule Urgent to L2”) with the area and IP; filter by person (or workdesk itself), area, action, dates, and text that also matches item names, details and IP addresses; filters live in the URL; a row opens in place with every detail, a link to the item and “show only their events”; Export CSV (≤50,000 rows, formulas defused) is itself logged. Items keep the name they had when deleted. Gaps closed: automation rules, scenarios, reply templates, ticket projects and groups, tag renames, board updates and knowledge spaces are now recorded. Migration 00033 (index by person). Tests: Go (TestAudit) and browser (e2e/audit.cjs)
- [x] Custom statuses (AD-10), 2026-12-11: Settings → Tickets → Statuses (admins): the workflow with the built-in statuses fixed and up to 30 of your own nested under Open or Waiting on them, moved up and down; each has its own page (name, colour, “Behaves like”, SLA timer like its base, paused or keeps running, a preview) and a two-step delete. A ticket in one counts as its base for views, reports and customer emails; it shows its name and colour on the ticket, list rows, bulk set, filters ("Name (Base)"), chips, merge and context; rules test and set it, and the log names it. A customer reply or any move to a built-in status leaves it; changing its base or SLA moves and re-times its tickets, deleting it puts them on the base. Migration 00034 (ticket_statuses, tickets.status_id, a trigger keeping the pair in step). Tests: Go (TestCustomStatuses) and browser (e2e/statuses.cjs)
- [x] Full data export (SC-12), 2026-12-11: Settings → Team → Data export. The owner starts an export (files on or off, with their count and size; refused with a clear message when the disk is short); it is made in the background from one consistent snapshot, one at a time, with live progress, and survives leaving the page. The zip holds README.txt, manifest.json (version, who, when, rows per table), tickets.csv, every table as data/<table>.jsonl, knowledge pages as Markdown in their tree, and files/ by content hash. Never included: password hashes, 2FA secrets and recovery codes, mailbox passwords and API keys, sessions and invitation/reset/share/calendar tokens, and other people's private journal pages. Kept 7 days, then removed; only the owner downloads (resumable) or deletes; admins see the list. Started, downloaded, failed, expired and deleted are in the audit log. Migration 00035. Tests: Go (TestDataExport, which also fails if a new file column is not exported) and browser (e2e/export.cjs)

## WD-10 Domain → company (FEATURES: CM-14) — done 2026-12-11

- [x] Companies have email domains (Contacts → Companies → a company → Email domains): add several (a pasted URL, @acme.com or sam@acme.com all mean acme.com), remove one with its ×; subdomains match (acme.com covers eu.acme.com, the longest wins); free-mail providers are refused; each domain belongs to one company (409 names the owner). Adding a domain links contacts that had no company; new contacts join by domain unless a company is named; “Save as contact” from a ticket uses it too
- [x] Every ticket shows the requester's company (their saved contact's, else the domain's) in the contact panel, with “All their tickets”, and on list rows; the ticket list has a Company filter (and “No company”); removing a domain unlinks tickets but leaves contacts where they are
- [x] Migration 00036: `company_domains`, the old single domain moved over, `companies.domain` kept as the readable list by a trigger, `company_for_email()` in SQL. Tests: Go (TestCompanyDomains) and browser (e2e/companies.cjs)
