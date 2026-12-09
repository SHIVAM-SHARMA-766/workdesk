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

## Next (from docs/FEATURES.md, in order)

Next up: WD-3.

- WD-3 Customer email: auto-acknowledgement, event templates, bounce handling
- WD-4 Teams (agent groups) and availability; new-ticket and customer-reply notifications; @mentions
- WD-5 Automation on ticket update and on time; scenarios (one-click macros)
- WD-6 Reports: overview, response / resolution times, SLA, workload, backlog, CSV export
- WD-7 Task page of its own (history, markdown, attachments, reporter); epics that hold issues; story points
- WD-8 Smaller gaps: merge, watchers, forward and BCC, shared views, collision detection, audit page, custom statuses, full export
