# Boards: feature status against a Jira-style checklist

Updated 2026-12-10. This checklist was written from common Jira features (the user's own Jira list had not arrived yet); replace or extend it when that list comes. Status words as in [FEATURES.md](FEATURES.md).

## Summary

**100 items: 44 done (44%), 10 partial, 26 next, 20 later.**

| Area | Items | Done | Partial | Next | Later |
|---|---|---|---|---|---|
| 1. Projects and boards | 12 | 8 | 2 | 1 | 1 |
| 2. Issues (tasks) | 23 | 15 | 1 | 4 | 3 |
| 3. Epics and hierarchy | 5 | 3 | 0 | 0 | 2 |
| 4. Sprints (Scrum) | 8 | 3 | 1 | 4 | 0 |
| 5. Workflow | 5 | 2 | 0 | 0 | 3 |
| 6. Collaboration | 8 | 5 | 1 | 1 | 1 |
| 7. Search, filters, bulk | 12 | 4 | 2 | 4 | 2 |
| 8. Time tracking | 3 | 1 | 1 | 1 | 0 |
| 9. Notifications | 5 | 1 | 0 | 4 | 0 |
| 10. Reports and dashboards | 6 | 1 | 0 | 3 | 2 |
| 11. Automation | 5 | 0 | 0 | 4 | 1 |
| 12. Admin, integrations, AI | 8 | 1 | 2 | 0 | 5 |
| **Total** | **100** | **44** | **10** | **26** | **20** |

## Suggested order for “Next”

1. ~~**Issue page of its own** (JR-35) with history (JR-57), markdown description (JR-16), attachments (JR-26), reporter (JR-19).~~ Done (WD-7).
2. ~~**Epics that hold issues** (JR-37/38) and **story points** (JR-23).~~ Done (WD-7).
3. **Backlog planning and sprint reports**: drag into sprints, burndown, velocity (JR-45…48).
4. **Collaboration**: watchers, link types with a picker (JR-56/58), and their notifications (JR-78…81).
5. **Filters and bulk**: type/priority/due filters, saved filters, bulk edit, CSV export (JR-67/69/71/72).
6. **Board automation**: rules on issue events, auto-assign, parent done when subtasks done (JR-88/90/91).
7. **Roadmap timeline** (JR-09) and board dashboards (JR-83/86/87).

## Dropped for now (and why)

Agreed with the owner on 2026-12-09: these stay out until the core is complete.

- **Git/CI integrations, API/webhooks, Slack/Teams, AI** — need outside services or public endpoints.
- **Transition rules, custom workflows per type, components, versions, JQL** — heavy configuration a small team does not need yet.
- **Board templates, initiatives, multi-level hierarchy, cumulative flow, control charts, CSV import** — useful at larger scale.


## 1. Projects and boards

| ID | Feature | Status | Notes |
|---|---|---|---|
| JR-01 | Projects with a key (OPS-12) | Done | Permanent keys, renumbering-safe |
| JR-02 | Create / edit / archive project | Done | Admin work |
| JR-03 | Board columns (workflow states) | Done | Custom columns per board, each in todo / doing / done |
| JR-04 | WIP limits | Done | Soft limits with a warning |
| JR-05 | Kanban board with drag & drop | Done | Phones: a strip of columns with counts; move a task with Status in its panel. Card titles stop at three lines (one once done); the full title is in the tooltip |
| JR-06 | List view | Done | Titles stop at two lines (full title on hover); phones get stacked rows (title, key, status, priority, due) instead of a sideways-scrolling table |
| JR-07 | Calendar view | Done | By due date; drag to another day to reschedule, add a task on a day, filter by epic, person or words; a day list on phones |
| JR-08 | Backlog view | Partial | Sprint filter ‘Backlog’; no dedicated backlog planning screen |
| JR-09 | Roadmap / timeline (Gantt) | Next |  |
| JR-10 | Board templates (Scrum, Kanban, bug tracking) | Later |  |
| JR-11 | Project permissions | Done | Per-agent board scopes |
| JR-12 | Project settings page | Partial | Columns and sprints in a panel; no full settings page |

## 2. Issues (tasks)

| ID | Feature | Status | Notes |
|---|---|---|---|
| JR-13 | Create issue (quick add + form) | Done | Quick add on the board; full form on its own page, with files and “create and add another” |
| JR-14 | Issue types | Done | Task, Bug, Story, Epic, Chore |
| JR-15 | Summary and description | Done |  |
| JR-16 | Markdown / rich description | Done | Write / Preview, toolbar, task checkboxes tick from the page, @mentions, pasted images |
| JR-17 | Priority | Done |  |
| JR-18 | Assignee | Done | With notification |
| JR-19 | Reporter | Done | The creator by default; can be changed |
| JR-20 | Labels | Done | Shared tags |
| JR-21 | Due date | Done |  |
| JR-22 | Original estimate | Done | Hours |
| JR-23 | Story points | Done | On cards, per column, in the list and epic progress |
| JR-24 | Subtasks | Partial | One level |
| JR-25 | Checklists | Done |  |
| JR-26 | Attachments on issues | Done | Up to 20 MB each; images previewed; paste or drop into description and comments |
| JR-27 | Custom fields | Next | With ticket fields |
| JR-28 | Components | Later |  |
| JR-29 | Fix versions / releases | Later |  |
| JR-30 | Resolution (Done, Won’t do, Duplicate) | Next |  |
| JR-31 | Clone issue | Next |  |
| JR-32 | Move issue to another board | Next |  |
| JR-33 | Delete issue | Done |  |
| JR-34 | Issue templates | Later |  |
| JR-35 | Issue page of its own | Done | /tasks/KEY; from a board or a ticket the task opens beside it in two panels, Details and Activity (`?task=KEY`) |

## 3. Epics and hierarchy

| ID | Feature | Status | Notes |
|---|---|---|---|
| JR-36 | Epic issue type | Done |  |
| JR-37 | Issues inside an epic | Done | Epic picker, epic filter and Epics view; subtasks follow their parent |
| JR-38 | Epic progress bar | Done | Issues and points done |
| JR-39 | Initiatives above epics | Later |  |
| JR-40 | Multi-level hierarchy | Later |  |

## 4. Sprints (Scrum)

| ID | Feature | Status | Notes |
|---|---|---|---|
| JR-41 | Create sprint | Done |  |
| JR-42 | Start / complete sprint | Done | One active per board |
| JR-43 | Carry unfinished work over | Done | To backlog or next sprint |
| JR-44 | Sprint goal | Partial | Name only |
| JR-45 | Sprint planning from backlog (drag into sprint) | Next |  |
| JR-46 | Sprint report | Next |  |
| JR-47 | Burndown chart | Next |  |
| JR-48 | Velocity chart | Next | Needs story points |

## 5. Workflow

| ID | Feature | Status | Notes |
|---|---|---|---|
| JR-49 | Statuses via columns | Done |  |
| JR-50 | Transition rules (who can move where) | Later |  |
| JR-51 | Required fields on transition | Later |  |
| JR-52 | Auto-complete on done column | Done | Completed time set |
| JR-53 | Custom workflows per issue type | Later |  |

## 6. Collaboration

| ID | Feature | Status | Notes |
|---|---|---|---|
| JR-54 | Comments | Done | With author |
| JR-55 | @mentions | Done | In comments and the description, with a notification |
| JR-56 | Watchers | Next |  |
| JR-57 | Activity / history on the issue | Done | History tab: who changed what, from what to what |
| JR-58 | Issue links (blocks, relates, duplicates) | Partial | Generic links; no link types or picker |
| JR-59 | Links to tickets | Done | Ticket → task; comments sync as notes; ticket thread on the task, with the ticket’s status, group, priority, people and SLA clocks |
| JR-60 | Links to Knowledge pages | Done | [[issue:KEY-N]] mentions |
| JR-61 | Share an issue with outsiders | Later |  |

## 7. Search, filters, bulk

| ID | Feature | Status | Notes |
|---|---|---|---|
| JR-62 | Search on a board | Done | Text and key |
| JR-63 | Global search | Done |  |
| JR-64 | Filter by assignee | Done | Everyone / My tasks / Unassigned / person |
| JR-65 | Filter by sprint | Done |  |
| JR-66 | Filter by label | Partial | API only |
| JR-67 | Filter by type / priority / due | Next |  |
| JR-68 | Advanced query (JQL-like) | Later |  |
| JR-69 | Saved filters | Next |  |
| JR-70 | Cross-board ‘My work’ list | Partial | My Day shows open tasks |
| JR-71 | Bulk edit issues | Next |  |
| JR-72 | Export CSV | Next |  |
| JR-73 | Import CSV | Later |  |

## 8. Time tracking

| ID | Feature | Status | Notes |
|---|---|---|---|
| JR-74 | Log work | Done | Timer + manual |
| JR-75 | Time spent vs estimate | Partial | Totals; no remaining estimate |
| JR-76 | Timesheet report | Next |  |

## 9. Notifications

| ID | Feature | Status | Notes |
|---|---|---|---|
| JR-77 | Assigned to you | Done | In-app + email |
| JR-78 | Comment on your issue | Next |  |
| JR-79 | Mentioned | Next |  |
| JR-80 | Status change on watched issue | Next |  |
| JR-81 | Due soon / overdue reminder | Next |  |

## 10. Reports and dashboards

| ID | Feature | Status | Notes |
|---|---|---|---|
| JR-82 | Personal dashboard | Done | My Day |
| JR-83 | Board dashboard (counts by column / assignee) | Next |  |
| JR-84 | Cumulative flow | Later |  |
| JR-85 | Control / cycle time chart | Later |  |
| JR-86 | Created vs resolved | Next |  |
| JR-87 | Workload by assignee | Next |  |

## 11. Automation

| ID | Feature | Status | Notes |
|---|---|---|---|
| JR-88 | Rules on issue events (created, moved, assigned) | Next |  |
| JR-89 | Scheduled rules | Later |  |
| JR-90 | Auto-assign | Next | Round-robin like tickets |
| JR-91 | Move parent when all subtasks done | Next |  |
| JR-92 | Create task from ticket by rule | Next |  |

## 12. Admin, integrations, AI

| ID | Feature | Status | Notes |
|---|---|---|---|
| JR-93 | Per-board access for agents | Done |  |
| JR-94 | Board roles (admin / member / viewer) | Partial | Global roles; viewer is read-only |
| JR-95 | Git integration (commits, PRs on issues) | Later |  |
| JR-96 | CI / deploy status | Later |  |
| JR-97 | REST API and webhooks | Later |  |
| JR-98 | Slack / Teams | Later |  |
| JR-99 | AI summaries and breakdown | Later |  |
| JR-100 | Audit of changes | Partial | Activity log |
