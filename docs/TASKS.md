# Work queue

One feature at a time, production grade: no gaps in features, no shortcuts
in UI/UX, tests (Go + browser) before it ships. Mirrored on the “Workdesk
development” board (key WD) once Claude's agent account exists.
Status: todo · doing · done.

## WD-1 Ticket fields and Type (FEATURES: TM-08, TM-13, AD-09) — doing

Freshdesk-style “Ticket fields” in Settings, used everywhere a ticket is.

- [ ] WD-1.1 Data: `ticket_fields` (label, kind, choices with stable ids, help text, required when resolving, show in filters, projects it applies to, position, archived) and `tickets.fields` (JSON by field id). “Type” is a built-in dropdown (Question, Incident, Problem, Request, Feature request) whose choices are editable.
- [ ] WD-1.2 Kinds: single-line text, paragraph, number, date, checkbox, dropdown, multi-select dropdown.
- [ ] WD-1.3 API: list / create / update / reorder / archive / delete fields; ticket PATCH takes `fields`; validation per kind; required fields enforced when a ticket is resolved or closed (also by bulk and rules); every change in the ticket history by label.
- [ ] WD-1.4 Settings → Ticket fields: list page (system fields shown read-only, custom fields in order, move up/down), a page of its own to create / edit a field (choices editor: add, rename, reorder, remove), two-step archive and delete. No popups.
- [ ] WD-1.5 Ticket page: Type and custom fields in the fields panel (only those for the ticket's project), staged with Update, required-on-resolve marked and explained.
- [ ] WD-1.6 Filters and views: Type and dropdown / checkbox fields in the filters panel (when “show in filters” is on), active chips, saved views keep them.
- [ ] WD-1.7 List and bulk: Type on ticket cards; bulk “Set type”.
- [ ] WD-1.8 Rules: condition on Type is not possible at creation (no value yet); new action “Set field” (Type and custom fields).
- [ ] WD-1.9 Tests: Go (API, validation, required-on-resolve, filters, rules, scopes) and browser (settings pages, ticket page, filters, bulk).

## Next (from docs/FEATURES.md, in order)

- WD-2 SLA policies, business hours and holidays (resolution and next-response targets, warnings, escalation)
- WD-3 Customer email: auto-acknowledgement, event templates, bounce handling
- WD-4 Teams (agent groups) and availability; new-ticket and customer-reply notifications; @mentions
- WD-5 Automation on ticket update and on time; scenarios (one-click macros)
- WD-6 Reports: overview, response / resolution times, SLA, workload, backlog, CSV export
- WD-7 Task page of its own (history, markdown, attachments, reporter); epics that hold issues; story points
- WD-8 Smaller gaps: merge, watchers, forward and BCC, shared views, collision detection, audit page, custom statuses, full export
