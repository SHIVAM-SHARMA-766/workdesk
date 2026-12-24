# Feature status against a Freshdesk-style checklist

Updated 2026-12-21. **Done** = shipped and tested. **Partial** = works but short of the item. **Next** = planned soon. **Later** = deliberately dropped for now (not needed for one company on one server, or needs customer-facing pages / paid services).

## Summary

**337 items: 241 done (72%), 2 partial, 0 next, 94 later.**

| Area | Items | Done | Partial | Next | Later |
|---|---|---|---|---|---|
| 1. Ticket management | 26 | 23 | 0 | 0 | 3 |
| 2. Conversation and communication | 18 | 18 | 0 | 0 | 0 |
| 3. Email integration | 18 | 17 | 0 | 0 | 1 |
| 4. Assignment and agents | 16 | 10 | 0 | 0 | 6 |
| 5. SLA | 15 | 15 | 0 | 0 | 0 |
| 6. Automation | 20 | 20 | 0 | 0 | 0 |
| 7. Views, search, filtering | 22 | 22 | 0 | 0 | 0 |
| 8. Customers and contacts | 15 | 10 | 0 | 0 | 5 |
| 9. Knowledge base and portal | 20 | 11 | 0 | 0 | 9 |
| 10. Notifications | 17 | 15 | 0 | 0 | 2 |
| 11. Reports and analytics | 22 | 18 | 0 | 0 | 4 |
| 12. CSAT | 9 | 0 | 0 | 0 | 9 |
| 13. Agent productivity | 15 | 13 | 0 | 0 | 2 |
| 14. Channels | 12 | 3 | 0 | 0 | 9 |
| 15. Administration, roles, permissions | 26 | 20 | 0 | 0 | 6 |
| 16. API and integrations | 15 | 10 | 1 | 0 | 4 |
| 17. AI | 15 | 0 | 0 | 0 | 15 |
| 18. Security and compliance | 20 | 15 | 1 | 0 | 4 |
| 19. Advanced / ITSM | 15 | 0 | 0 | 0 | 15 |
| **Total** | **336** | **240** | **2** | **0** | **94** |

## Suggested order for “Next”

1. **Ticket fields and type** (TM-08, TM-13, AD-09) — Settings → Ticket fields; shows in fields and filters.
2. **SLA policies, business hours, holidays** (SLA-01…14, AD-12/13) — resolution and next-response targets, warnings, escalation.
3. **Customer email**: auto-acknowledgement and templates (EM-16/17), bounce handling (EM-13).
4. ~~**Teams and availability** (AS-13, AS-08), new-ticket and customer-reply notifications (NT-01/04), mentions (TC-14, NT-05).~~ Done (WD-4).
5. ~~**Automation on update and on time** (AU-02/03/09/10), scenarios (AU-20).~~ Done (WD-5).
6. ~~**Reports**: overview, response/resolution times, SLA, agent workload, backlog, CSV export (RP-*, VW-22).~~ Done (WD-6).
7. **Smaller gaps**: ~~merge (TM-15), watchers (TM-21), forward and BCC (TC-13/09), shared views (VW-09), collision (AS-14), audit page (AD-20), custom statuses (AD-10), full data export (SC-12)~~ done (WD-8).

## Dropped for now (and why)

Agreed with the owner on 2026-12-09: these stay out until the core is complete.

- **Customer portal, CSAT, community, portal KB features** — need public, customer-facing accounts; revisit after the agent side is complete.
- **Chat, WhatsApp, social, phone, public API and webhooks** — email is the channel; each needs an outside service or a public endpoint.
- **AI** — planned on Gemini once the core is done; free-tier data rules need care.
- **SSO, tenant isolation, field permissions, custom roles, shifts** — one company per server with a small team does not need them yet.
- **ITSM (approvals, change/problem/incident, service catalog)** — a different product area.
- **Load/skill-based assignment, max tickets, out of office, delivery tracking, split/clone/parent-child** — useful at larger scale.


## 1. Ticket management

| ID | Feature | Status | Notes |
|---|---|---|---|
| TM-01 | Create ticket | Done | New ticket page sends an email and opens the ticket with its client/group, agent, tags and priority; Cc/Bcc on demand; draft kept in the browser; bounced addresses ask first |
| TM-02 | Automatic ticket creation | Done | Every mail to a connected mailbox becomes a ticket |
| TM-03 | Unique ticket ID | Done | #123 |
| TM-04 | Subject | Done |  |
| TM-05 | Description | Done | First message, rendered in full with images |
| TM-06 | Status | Done | New, Open, Waiting on them, Snoozed, Resolved, Closed, Spam |
| TM-07 | Priority | Done | Low, Normal (=Medium), High, Urgent |
| TM-08 | Ticket type | Done | Built-in Type field with editable choices |
| TM-09 | Assign to agent | Done | Agent field, list row, bulk |
| TM-10 | Group assignment | Done | Project (client) → group |
| TM-11 | Reassignment | Done | Agent / project / group changes, in history |
| TM-12 | Tags | Done | Created inline on the ticket |
| TM-13 | Custom fields | Done | Seven kinds, per-project, required when resolving, in filters and rules |
| TM-14 | Due date | Done | SLA targets plus a manual "Due by" date per ticket: quick picks, Overdue view/filter, sort, alert to the owner once |
| TM-15 | Merge | Done | Own page (ticket menu or 2+ selected): pick the primary, search to add; conversation, time, links, tags move; others close pointing at it; requesters as Cc on replies |
| TM-16 | Split | Later |  |
| TM-17 | Clone | Later |  |
| TM-18 | Delete | Done | Delete (ticket menu or bulk, with Undo) moves to Trash: out of every view, count, report, search and job, read only; admins delete for good (one, several, Empty trash), and Trash empties itself after 30 days. Deleting for good removes the conversation, attachments no one else uses, tags, time, links, history and notifications, keeps one audit line, and a mailbox resync does not bring the mail back |
| TM-19 | Archive | Done | Archive resolved/closed tickets from the ticket menu or in bulk (others left out, with Undo); Settings → Archive puts them away on their own 30 days to a year after closing, with a preview of how many go. Archived tickets leave lists, counts and views but Archive, stay in reports, search and contact history, are read only until unarchived (banner, bulk), and a new email brings one back |
| TM-20 | Restore | Done | Restore from Trash (banner, bulk, or Undo) brings the ticket back as it was; reopen from Resolved/Spam |
| TM-21 | Watchers | Done | Watch button (w) or add teammates (viewers too) in properties; told of replies, notes, status and owner changes; Watching view; own notification setting |
| TM-22 | History | Done | Activity lines between messages |
| TM-23 | Source | Done | Every ticket has a source: Email, Outbound email (an agent wrote first), Phone, Chat, In person or Other. New ticket → Log a call or visit finds the caller by name, email or phone number and logs what they asked (no email sent; optional straight to resolved; draft kept). Source is editable in properties (in history), shown on the row and ticket, filterable, in saved views and the CSV |
| TM-24 | Related tickets | Done | Related tickets in the ticket fields: Link ticket searches by #number, subject or email (the requester’s other tickets suggested), shows status and agent, on both tickets and in their history; unlink from either; tickets in Trash, merged ones and other clients’ (for scoped agents) stay out |
| TM-25 | Parent-child tickets | Later |  |
| TM-26 | List density and pages | Done | Comfortable cards (subjects wrap to two lines, avatar, details line, properties beside) or a compact table: sticky column head (select all, Subject, Status, Priority, Agent, Client, Due, Updated; columns drop as the pane narrows), sort by clicking Priority, Due or Updated, unread rows white and bold. Remembered per browser; properties edited in place, chevrons on hover; high/urgent marked with a side stripe; phones always get cards. Numbered pages under the list (25, 50 or 100 a page, remembered; the page is in the URL). The bulk bar is two lines with rarer actions under More; on phones the dropdowns become one sideways-scrolling row, so it stays two lines there too. With the filter panel open the toolbar stays one line (the mailbox switcher keeps only its icon, “Sort by” drops its label) |
| TM-27 | Ticket page layout | Done | One Reply in the toolbar (primary); notes and forwarding in the editor’s tabs, the reply box under the conversation and More. The status shows once, as the first property; Status, Priority, Agent, Type, Client, Group and Team first, then tags, source, due date and custom fields. One time per message (“3 h ago” within a day, else the date). Changes between messages hidden until Activities is turned on (remembered). The list pane gives way below 1400px so the conversation keeps its room. Client chips name the client. The requester (name, and email on wider screens) shows under the title. In More, “Create board task in” and “Draft knowledge article in” get a search box and a short scrolling list past five choices. Help for a field sits behind a “?” by its label instead of under it. Board tasks are one list with a done count and progress bar. The right rail has labelled icons, the customer's initials, and counts for history and links |

## 2. Conversation and communication

| ID | Feature | Status | Notes |
|---|---|---|---|
| TC-01 | Public reply | Done |  |
| TC-02 | Private notes | Done | With author |
| TC-03 | Email threading | Done | Message-ID / In-Reply-To |
| TC-04 | Reply history | Done |  |
| TC-05 | Rich-text editor | Done | Toolbar and keys (bold, italic, links, lists, quotes, code), pasted images attach, preview as sent with signature; HTML + plain-text email |
| TC-06 | Attachments | Done |  |
| TC-07 | Inline images | Done | Shown in received mail; not insertable in replies |
| TC-08 | CC | Done |  |
| TC-09 | BCC | Done | On replies, forwards and new emails; envelope only, kept on the message for the team |
| TC-10 | Reply templates | Done | With variables; own editor page, starter templates; searchable Insert menu in the reply box |
| TC-11 | Canned responses | Done | Reply templates in folders: grouped and searchable in Settings, rename/merge/remove a folder in place, browse folders in the Insert menu |
| TC-12 | Signature | Done | Personal signature per agent (Profile, live preview) above the mailbox one; {{agent.name}}/{{agent.signature}} placeholders; per-mailbox switch |
| TC-13 | Forward | Done | Any email of the ticket (card button, toolbar or f), with its attachments; not a reply (status/SLA untouched); the answer threads back as “Forward answer” |
| TC-14 | @mention agents | Done | Type @ in a note or task comment; picker of teammates; shown as a chip; the person is notified if they can see the ticket or board |
| TC-15 | Timeline | Done |  |
| TC-16 | Email notifications | Done | Customers: acknowledgement, resolved, closed and rule emails per mailbox (Settings → Customer notifications); a call or visit logged by hand emails a confirmation only when the agent ticks it (the acknowledgement, or “Ticket resolved” when logged as resolved; never both). Agents: assignment, replies, mentions, SLA, watchers (in-app and email, per person) |
| TC-17 | Reopen on customer reply | Done |  |
| TC-18 | Draft replies | Done | Saved per ticket in the browser |

## 3. Email integration

| ID | Feature | Status | Notes |
|---|---|---|---|
| EM-01 | Connect mailboxes | Done | IMAP/SMTP (Gmail app passwords) |
| EM-02 | Email-to-ticket | Done |  |
| EM-03 | Threading | Done |  |
| EM-04 | Multiple addresses | Done | No limit |
| EM-05 | Per-department addresses | Done | Each mailbox feeds a project |
| EM-06 | Email → group | Done | Default project + rules |
| EM-07 | Email → agent | Done | Rule action ‘Assign to’ / round-robin |
| EM-08 | Reply from the right address | Done | Same mailbox it came in on |
| EM-09 | Client alias replies | Done | A mailbox's aliases (Settings → Mailboxes), each with a From name and a client: mail to an alias (To, Cc, or Bcc via the delivery headers) becomes a ticket for that client, and its replies, forwards and automatic emails go out from the alias. “Reply from” on the ticket changes it; a new email can be sent from an alias. Gmail needs each alias under “Send mail as” |
| EM-10 | OAuth / secure auth | Done | A mailbox signs in with an app password, or with its Google or Microsoft 365 account (OAuth 2.0 + PKCE, XOAUTH2 over IMAP/SMTP) through the workspace's own app (Settings → Mailboxes → Sign-in apps, with setup steps and the redirect URI). Tokens renew on their own; an expired or revoked sign-in shows on the mailbox with “Sign in again”; switch either way any time |
| EM-11 | Sync | Done | Inbox and Sent |
| EM-12 | Delivery tracking | Later |  |
| EM-13 | Bounce handling | Done | DSN/Exim/Postfix reports threaded onto the ticket; hard bounces flag the address (ticket, contact, reply warning, server-side confirm); mark as fixed |
| EM-14 | Parsing | Done |  |
| EM-15 | Duplicate detection | Done | By Message-ID |
| EM-16 | Auto-acknowledgement | Done | On for new workspaces; per mailbox: default, its own or off; skips automated, spam, bounced, backfilled and pre-connection mail; not an SLA response |
| EM-17 | Email templates per event | Done | Acknowledgement, resolved, closed; placeholders, live preview |
| EM-18 | Mailbox health | Done | Last error, test button, sync status |

## 4. Assignment and agents

| ID | Feature | Status | Notes |
|---|---|---|---|
| AS-01 | Manual assignment | Done |  |
| AS-02 | Automatic assignment | Done | Rules |
| AS-03 | Round-robin | Done | Per team (“Share new tickets in turn”) or as a rule action |
| AS-04 | Load-based | Later |  |
| AS-05 | Skill-based | Later |  |
| AS-06 | Group routing | Done | Rules |
| AS-07 | Business-hours routing | Later |  |
| AS-08 | Availability | Done | Away for a time or until switched back, with a note; set from the sidebar, the profile, or by an admin; skipped by round-robin and team alerts; shown in pickers |
| AS-09 | Max tickets per agent | Later |  |
| AS-10 | Unassigned queue | Done | View with count |
| AS-11 | Workload dashboard | Done | Reports → Agents & groups: workload now per agent (RP-16, WD-6) |
| AS-12 | Transfer | Done |  |
| AS-13 | Agent groups (teams) | Done | Settings → Teams: members, lead, colour; covers ticket projects or groups; team filter, team chips on tickets, rule action “Share among a team” |
| AS-14 | Collision detection | Done | ‘Asha is viewing / replying’ on the ticket and the list; a reply that missed a newer message needs “Send anyway” |
| AS-15 | Out of office | Later |  |
| AS-16 | External collaborators | Later | Viewer role covers read-only |

## 5. SLA

| ID | Feature | Status | Notes |
|---|---|---|---|
| SLA-01 | SLA policies | Done | Settings → SLA policies, ordered, first match wins, default catches the rest |
| SLA-02 | First response | Done | Per priority |
| SLA-03 | Resolution time | Done | Per priority |
| SLA-04 | Next response | Done | After each customer reply |
| SLA-05 | Per priority | Done | Fixed values today |
| SLA-06 | Per customer | Done | Per project (client), group or type |
| SLA-07 | Business hours | Done | Business-hours calendars with time zones |
| SLA-08 | Holidays | Done | Holidays per calendar |
| SLA-09 | Countdown | Done | Live countdowns on ticket, cards and list pane |
| SLA-10 | Breach detection | Done | Overdue view, filters, breach flags |
| SLA-11 | Warning | Done | Reminder before due to the assignee |
| SLA-12 | Escalation | Done | Up to four escalation levels, response and resolution |
| SLA-13 | Pause | Done | Pause while waiting; paused working time added back |
| SLA-14 | Multiple policies | Done |  |
| SLA-15 | SLA reports | Done | Reports → SLA (RP-06/07, WD-6) |

## 6. Automation

| ID | Feature | Status | Notes |
|---|---|---|---|
| AU-01 | On ticket creation | Done | Rules with conditions, order, preview, run on existing |
| AU-02 | On ticket update | Done | Rules on events (status, priority, assignee, group, project, tag, note, replies) by agent / customer / system; cannot loop |
| AU-03 | Time-based | Done | Scheduled rules every 5 minutes on hours since created / status change / replies / overdue; act once per ticket, re-arm |
| AU-04 | Auto-assign | Done |  |
| AU-05 | Auto-priority | Done |  |
| AU-06 | Auto-categorise | Done | Gmail tab + rule action “Set field” (Type) |
| AU-07 | Auto-tag | Done |  |
| AU-08 | Auto-ack | Done | Customer notification template “New ticket” (WD-3) |
| AU-09 | Auto-escalation | Done | SLA escalation |
| AU-10 | Reminders | Done | Scheduled rule action “Notify people” (assignee, team, named agents) with a message |
| AU-11 | Auto-reopen | Done |  |
| AU-12 | Auto-close | Done | Per group, after N quiet days |
| AU-13 | Auto follow-up email | Done | Rule action “Email the customer” with placeholders; same safety skips as notifications |
| AU-14 | Spam | Done | Gmail's filter first; then mark as spam (ticket, list, rules), blocked senders by address or domain (from a spam ticket's banner or Settings → Spam; shared services and your own domains refused) whose new mail arrives already spam with no rules, SLA, notifications or acknowledgement; Not spam on the ticket and in bulk; old spam moves to Trash after a chosen delay |
| AU-15 | Webhooks | Done | Settings → Webhooks: a signed JSON POST on ticket, contact and company events (see API-05) |
| AU-16 | Conditional workflows | Done | All / any conditions |
| AU-17 | Execution history | Done | Hits, last hit, ‘rule applied’ in ticket history |
| AU-18 | Order | Done |  |
| AU-19 | Enable/disable | Done |  |
| AU-20 | Scenario (one-click macros) | Done | Shared or personal; run from a ticket or on selected tickets |

## 7. Views, search, filtering

| ID | Feature | Status | Notes |
|---|---|---|---|
| VW-01 | All tickets | Done |  |
| VW-02 | My tickets | Done | New, open and waiting tickets you own |
| VW-03 | Unassigned | Done | “Unassigned tickets” |
| VW-04 | Open | Done | “New and open”: from people, automated mail apart in “Automated tickets”; “All unresolved” has both. Default views are named as tickets (Tickets I follow, Snoozed, Resolved, Archived, Deleted tickets), not mail folders |
| VW-05 | Pending | Done | Waiting on them |
| VW-06 | Resolved | Done |  |
| VW-07 | Overdue | Done |  |
| VW-08 | Custom views | Done | Personal ‘My views’ |
| VW-09 | Shared views | Done | Views shared with your teams or (admins) everyone; own page to edit and share. A deleted or unknown view says “No such view” instead of loading for ever |
| VW-10 | Advanced search | Done | Filters panel |
| VW-11 | Global search | Done | Own page with the top bar kept: tickets (matched mail as the snippet), board tasks (key, column), pages (space), drawings, contacts, companies, settings; each with its date and status; type tabs in the URL; arrow keys through results |
| VW-12 | By ticket ID | Done |  |
| VW-13 | By email | Done |  |
| VW-14 | By subject | Done |  |
| VW-15 | By tags | Done |  |
| VW-16 | Date filters | Done | Created, last activity, resolved and due date; presets (rolling in saved views) or a custom range |
| VW-17 | AND/OR conditions | Done | Filters panel switches between "All filters" and "Any filter" (OR between fields; values within a field are always OR). Keywords and the view always narrow the list. Kept in the URL and saved views; an "Any of" chip switches back |
| VW-18 | Sorting | Done |  |
| VW-19 | Bulk select | Done |  |
| VW-20 | Bulk actions | Done | Status, priority, agent, group, tag, read |
| VW-21 | Saved filters | Done | = My views |
| VW-22 | Export CSV | Done | Ticket list downloads every ticket its filters match |

## 8. Customers and contacts

Every customer who writes in is filed as a contact (with a company for business domains). Recruiting pipeline (applications, interviews, question bank, offers): removed 2026-12-14 (product is a helpdesk).

| ID | Feature | Status | Notes |
|---|---|---|---|
| CM-01 | Customer profiles | Done | Made from requesters automatically; earlier requesters added in one click |
| CM-02 | Contact info | Done |  |
| CM-03 | Customer ticket history | Done | Recent timeline on the ticket |
| CM-04 | Company profiles | Done | Companies table: domains, people, open and all tickets, last activity; sortable; a page per company with fields, domains, people, timeline and linked knowledge pages; New company has its own page (name, domains, website, location; a name in use is pointed out); a knowledge page started from the company starts from the Company profile template and is linked to it |
| CM-05 | Company association | Done | By saved contact or email domain (subdomains too) |
| CM-06 | Many contacts per company | Done | People count opens People filtered to the company |
| CM-07 | Custom fields | Later |  |
| CM-08 | Segmentation | Later |  |
| CM-09 | Customer notes | Done | Contact and company notes on every ticket's sidebar ("Customer notes", a dot on the rail when there are any), edited in place with who changed them last; a first note saves the requester as a contact. Logged calls, meetings and notes show who logged them and edit in place |
| CM-10 | Merge | Later |  |
| CM-11 | Search | Done |  |
| CM-12 | Communication history | Done | Every email with a contact or company across tickets plus logged calls and notes; summary, tabs, search, read in place, paged; follows ticket access |
| CM-13 | Portal access | Later |  |
| CM-14 | Domain → company | Done | Several domains per company (subdomains match, free mail refused, one owner each); company on the ticket and list rows, Company filter, new and existing contacts join by domain |
| CM-15 | VIP customers | Later |  |

## 9. Knowledge base and portal

| ID | Feature | Status | Notes |
|---|---|---|---|
| KB-01 | Knowledge base | Done | Front page with search, categories, drafts and recent articles; page tree |
| KB-02 | Articles | Done | Markdown editor, help-centre templates (How-to, Troubleshooting, FAQ), team templates (Runbook, Postmortem, ADR, Company profile, Meeting notes), ticket → article |
| KB-03 | Categories | Done | Name, description and colour, edited inline; a page per category |
| KB-04 | Folders | Done | Nested pages |
| KB-05 | Search | Done | Agents |
| KB-06 | Public articles | Done | Public help centre at `/help` (off until an admin turns it on): categories, search, permanent readable links, sitemap. Each article is made public by hand; edits stay inside until its public page is updated. Replies can insert the link; expiring share links remain for one-off sharing |
| KB-07 | Private articles | Done | Space scopes per agent |
| KB-08 | Attachments | Done | Images |
| KB-09 | Feedback | Later |  |
| KB-10 | Versioning | Done | History + restore |
| KB-11 | Approval | Later |  |
| KB-12 | Publish/unpublish | Done | Articles start as drafts; only published ones are offered in replies |
| KB-13 | Multilingual | Later |  |
| KB-14 | Suggested articles | Done | Reply box suggests articles matching the ticket subject; insert in one click |
| KB-15 | Customer portal | Later |  |
| KB-16 | Portal branding | Later |  |
| KB-17 | Portal registration | Later |  |
| KB-18 | Ticket tracking (portal) | Later |  |
| KB-19 | Portal replies | Later |  |
| KB-20 | Community forum | Later |  |

## 10. Notifications

| ID | Feature | Status | Notes |
|---|---|---|---|
| NT-01 | New ticket | Done | To members of the covering teams when no rule assigned it |
| NT-02 | Assignment | Done | In-app + email |
| NT-03 | Reassignment | Done |  |
| NT-04 | Customer reply | Done | To the assignee, or the team when unassigned |
| NT-05 | Mentions | Done | In-app and email |
| NT-06 | SLA warning | Done | In-app + email |
| NT-07 | SLA breach | Done | Escalation on breach |
| NT-08 | Escalation | Done |  |
| NT-09 | Resolution (to customer) | Done | When a person resolves; skipped if reopened first |
| NT-10 | Closure (to customer) | Done | Not after a resolved email |
| NT-11 | Email | Done |  |
| NT-12 | In-app | Done | Bell + page |
| NT-13 | Browser push | Later |  |
| NT-14 | Preferences | Done | Per event, in-app and email, under a master email switch; starts from the workspace defaults (AD-17) |
| NT-15 | Templates | Later |  |
| NT-16 | History | Done |  |
| NT-17 | Read status | Done |  |

## 11. Reports and analytics

Reports page (WD-6): six tabs over a date range with the ticket list’s filters; every number opens the matching tickets.

| ID | Feature | Status | Notes |
|---|---|---|---|
| RP-01 | Overview dashboard | Done | Headline numbers vs the previous period, created/resolved chart, queue right now |
| RP-02 | Volume | Done | Per day/week/month, weekday × hour heatmap, breakdowns |
| RP-03 | Resolution | Done | Resolved in period, resolved on first reply, replies per ticket |
| RP-04 | First response time | Done | Median / average / 90th percentile, spread, trend (clock time) |
| RP-05 | Resolution time | Done | Median / average / 90th percentile, spread, trend |
| RP-06 | SLA compliance | Done | Response and resolution met %, by policy and priority, trend |
| RP-07 | SLA breaches | Done | Missed counts, links to the tickets, overdue now |
| RP-08 | Agent performance | Done | Resolved, resolution time, in-SLA %, replies, first response, notes |
| RP-09 | Group performance | Done | Groups and teams tables |
| RP-10 | Top customers | Done | Top 10 requesters in the period |
| RP-11 | By priority | Done |  |
| RP-12 | By category | Done | Type and every dropdown field |
| RP-13 | By source | Done | By mailbox |
| RP-14 | Backlog ageing | Done | Age × priority, unresolved over time, oldest tickets |
| RP-15 | Reopened | Done | Count, rate, most reopened tickets |
| RP-16 | Agent workload | Done | Open / waiting / snoozed, overdue, urgent per agent |
| RP-17 | CSAT | Later |  |
| RP-18 | Custom reports | Later |  |
| RP-19 | Dashboard widgets | Later |  |
| RP-20 | Scheduled reports | Later |  |
| RP-21 | Export | Done | CSV per chart/table, and every ticket of the period |
| RP-22 | Period comparison | Done | Every headline against the previous period of the same length |

## 12. CSAT

Later: needs customer-facing pages.

| ID | Feature | Status | Notes |
|---|---|---|---|
| CS-01 | CSAT survey | Later |  |
| CS-02 | Rating | Later |  |
| CS-03 | Comments | Later |  |
| CS-04 | Automatic survey | Later |  |
| CS-05 | Templates | Later |  |
| CS-06 | Analytics | Later |  |
| CS-07 | Negative alerts | Later |  |
| CS-08 | Agent CSAT | Later |  |
| CS-09 | Exclusions | Later |  |

## 13. Agent productivity

| ID | Feature | Status | Notes |
|---|---|---|---|
| PT-01 | Canned responses | Done | Templates |
| PT-02 | Response templates | Done |  |
| PT-03 | Scenario automation | Done | Scenarios (WD-5) |
| PT-04 | Ticket tasks | Done | Board tasks from a ticket, listed on it with status, priority, due date and assignee; a task opens beside the conversation or as a full page |
| PT-05 | Task assignment | Done |  |
| PT-06 | Task deadlines | Done |  |
| PT-07 | Time tracking | Done | Timer + manual entries |
| PT-08 | Work logs | Done |  |
| PT-09 | Print | Later |  |
| PT-10 | Quick navigation | Done | Split view, j/k, prev/next |
| PT-11 | Keyboard shortcuts | Done |  |
| PT-12 | Personal dashboard | Done | My Day |
| PT-13 | Ticket summary | Later | With AI |
| PT-14 | Internal discussion | Done | Private notes, task comments |
| PT-15 | Ticket ↔ task linking | Done | Comments sync as notes; ticket thread on the task |

## 14. Channels

Email is the product; other channels later.

| ID | Feature | Status | Notes |
|---|---|---|---|
| MC-01 | Email | Done |  |
| MC-02 | Web portal | Later |  |
| MC-03 | Chat | Later |  |
| MC-04 | WhatsApp | Later |  |
| MC-05 | Facebook | Later |  |
| MC-06 | Instagram | Later |  |
| MC-07 | Phone | Later |  |
| MC-08 | API ticket creation | Later |  |
| MC-09 | Custom channels | Later |  |
| MC-10 | Unified inbox | Done | Every mailbox in one list, each row naming its own; a switcher with counts of the open list; one email that reached several mailboxes is marked, can be merged, and then shows once |
| MC-11 | Channel routing | Done | Per mailbox and per alias: client, group, priority, a person or a team in turn, tags; automation rules run after it |
| MC-12 | Channel reports | Later |  |

## 15. Administration, roles, permissions

| ID | Feature | Status | Notes |
|---|---|---|---|
| AD-01 | Admin console | Done | Settings hub in four areas (Channels, Ticket workflow, Team, Workspace); your own settings in the account menu |
| AD-02 | Agent management | Done | Invite, edit, deactivate, history |
| AD-03 | Roles | Done | Owner/Admin/Agent/Viewer, plus your own roles: take away reply, merge, delete, CSV, reports or outside sharing; add rules, templates, clients, fields, SLA, tags or boards |
| AD-04 | RBAC | Done | One server-side gate |
| AD-05 | Group management | Done | Settings → Clients & groups: a page per client and per group (description, colour, auto-resolve after N quiet days); archive and restore clients |
| AD-06 | Field permissions | Later |  |
| AD-07 | Ticket visibility | Done | Per-agent project scopes |
| AD-08 | Customer permissions | Later |  |
| AD-09 | Custom ticket fields | Done | Settings → Ticket fields |
| AD-10 | Custom statuses | Done | Up to 30, each behaving like Open or Waiting on them, SLA like its base, paused or running; list, filters, rules, scenarios |
| AD-11 | Custom forms | Later |  |
| AD-12 | Business hours | Done | Settings → Business hours |
| AD-13 | Holidays | Done |  |
| AD-14 | Shifts | Later |  |
| AD-15 | Email config | Done |  |
| AD-16 | Portal config | Later |  |
| AD-17 | Notification config | Done | Settings → Team notifications: per event, in-app and email on or off by default, or always on / always off for everyone; shows who chose differently and whose email is off altogether; Profile follows the defaults, marks what is fixed and can go back to them; changes are in the audit log. Customer emails have their own page |
| AD-18 | Automation config | Done |  |
| AD-19 | SLA config | Done |  |
| AD-20 | Audit log | Done | Settings → Audit log: filter by person, area, action, dates, text or IP; item links; CSV export |
| AD-21 | Organisation basics | Done | Company name, logo (sidebar, sign-in page), time zone for day counts, date format, sender name for workspace mail |
| AD-21 | Login history | Done | Per agent, with IP |
| AD-22 | Session management | Done | List of signed-in devices; sign out one, all others or everywhere; each is in the audit log |
| AD-23 | SSO | Later |  |
| AD-24 | MFA | Done | Mandatory TOTP + recovery codes |
| AD-25 | IP restrictions | Done | Settings → IP restrictions: allowed addresses and ranges with names, one switch; covers signing in and everyone already signed in; shows who works from outside the list; refuses a change that would lock you out; customer pages stay open; `sudo workdesk-admin ip-access off` on the server as a way back in |

## 16. API and integrations

| ID | Feature | Status | Notes |
|---|---|---|---|
| API-01 | REST API | Done | The app's own JSON API, open to scripts with an API token; reference in docs/API.md |
| API-02 | Ticket API | Done | List with every filter, read, new email or logged call, change properties, reply, note, tags, watchers, bulk, trash, archive, CSV |
| API-03 | Contact API | Done | Contacts and companies: search, read, create, change, delete, history |
| API-04 | Agent API | Done | List; admins invite, change, deactivate and set availability |
| API-05 | Webhooks | Done | 15 events (ticket created, updated, replied either way, note, merged, trashed, restored, deleted; contact and company created, updated, deleted); payload carries the object as the API shows it, who did it and what changed; HMAC-SHA256 signature over timestamp and body; queued in the change's own transaction; per-webhook log with the request and answer, test send and resend; admins only |
| API-06 | API tokens | Done | Settings → API tokens: personal, read only or read and write, expiry, shown once, last use with IP; acts as its owner (role, clients, IP restrictions); cannot manage sign-in or tokens; admins see and revoke everyone's |
| API-07 | Rate limiting | Done | Sign-in per IP; 300 requests a minute per API token |
| API-08 | API logs | Done | Each token's last use and address; every change made with a token is in the audit log with the token's name; server request logs |
| API-09 | Integration management | Later |  |
| API-10 | Microsoft 365 | Later |  |
| API-11 | Google Workspace | Partial | Gmail over IMAP/SMTP |
| API-12 | Slack | Later |  |
| API-13 | Teams | Later |  |
| API-14 | Custom webhooks | Done | Any https address, the events you choose, up to 5 extra headers (stored encrypted, never shown again); private and link-local addresses refused unless the server allows a private network |
| API-15 | Integration retries | Done | 6 tries over about 10 hours (1 min, 5 min, 30 min, 2 h, 8 h); a webhook failing for 3 days turns itself off; log kept 30 days |

## 17. AI

Later; Gemini is the planned engine.

| ID | Feature | Status | Notes |
|---|---|---|---|
| AI-01 | Categorisation | Later |  |
| AI-02 | Priority | Later |  |
| AI-03 | Sentiment | Later |  |
| AI-04 | Summary | Later |  |
| AI-05 | Reply suggestions | Later |  |
| AI-06 | Grammar | Later |  |
| AI-07 | Translation | Later |  |
| AI-08 | KB suggestions | Later |  |
| AI-09 | Duplicate detection | Later |  |
| AI-10 | Chatbot | Later |  |
| AI-11 | Self-service | Later |  |
| AI-12 | Resolution suggestions | Later |  |
| AI-13 | Insights | Later |  |
| AI-14 | Copilot | Later |  |
| AI-15 | Quality analysis | Later |  |

## 18. Security and compliance

| ID | Feature | Status | Notes |
|---|---|---|---|
| SC-01 | TLS | Done | Caddy, HSTS |
| SC-02 | Encryption at rest | Partial | Mailbox passwords and 2FA secrets; disk not encrypted |
| SC-03 | Secure uploads | Done | Type checked against bytes |
| SC-04 | Access control | Done |  |
| SC-05 | Audit trail | Done | Activity log |
| SC-06 | Password policy | Done | 12+ characters, Argon2id |
| SC-07 | MFA | Done |  |
| SC-08 | SSO | Later |  |
| SC-09 | Session expiry | Done | Idle + absolute |
| SC-10 | IP allowlist | Done | In Settings (AD-25); `WORKDESK_ALLOWED_IPS` can also close the whole server, customer pages included |
| SC-11 | Retention | Later |  |
| SC-12 | Data export | Done | Owner-only zip: every table as JSON lines, tickets.csv, pages as Markdown, files optional; secrets and others' private pages left out; kept 7 days |
| SC-13 | Data deletion | Later |  |
| SC-14 | Attachment access control | Done | Through the gate |
| SC-15 | Login audit | Done |  |
| SC-16 | Security events | Done |  |
| SC-17 | Spam protection | Done | Public pages (help centre, shared pages, calendar feeds) limited to 120 a minute per address and 20 help-centre searches; sign-in, reset and invitations 10 a minute per address, accounts lock after repeated failures; one reset mail per address every 2 minutes and 5 an hour, from any number of addresses; incoming mail spam in AU-14 |
| SC-18 | Backup and recovery | Done | Daily backup + monthly restore drill |
| SC-19 | API security | Done | Session + CSRF header in the browser; hashed, expiring, revocable API tokens, read-only by default, rate limited |
| SC-20 | Tenant isolation | Later | One company per server |

## 19. Advanced / ITSM

Out of scope for now (ITSM, not core ticketing).

| ID | Feature | Status | Notes |
|---|---|---|---|
| EX-01 | Approval workflow | Later |  |
| EX-02 | Multi-level approval | Later |  |
| EX-03 | Approval notifications | Later |  |
| EX-04 | Approval history | Later |  |
| EX-05 | Ticket dependency | Later |  |
| EX-06 | Change management | Later |  |
| EX-07 | Problem management | Later |  |
| EX-08 | Incident management | Later |  |
| EX-09 | Major incidents | Later |  |
| EX-10 | Maintenance notices | Later |  |
| EX-11 | On-call | Later |  |
| EX-12 | Escalation matrix | Later |  |
| EX-13 | Root cause analysis | Later |  |
| EX-14 | Post-incident reports | Later |  |
| EX-15 | Service catalog | Later |  |
