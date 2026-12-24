# UI/UX pass (2026-12-14)

Every page was screenshotted at 1440×900 and 390×844 and reviewed. Fixed items are ticked with the commit.

## Product (review 2026-12-14)

A product-level review: what makes workdesk look like a personal tool instead of a helpdesk a team buys.

Owner decisions:
- Recruiting is removed from the product: pipeline, question bank, offers, interview events and the Home card. Existing rows stay in the database until a separate cleanup.
- The nav is helpdesk-first: Home, Tickets, Contacts, Knowledge base, Reports, with Boards kept. Canvas, Journal and Clipper become modules, off on new workspaces. "My Day" becomes "Home". Phone tabs: Home, Tickets, Notifications, Contacts, More.
- Project stays, but is hidden when a workspace has only one, and shown as "Client" otherwise.
- Every ticket property saves instantly, with no Update button.

Work list:
- [x] P1 Remove recruiting (Contacts opens on People; Home without interviews)
- [x] P2 Helpdesk-first nav and modules (Canvas, Journal, Clipper off by default), My Day → Home, phone tabs
- [x] P3 Instant save on the ticket properties panel
- [x] P4 Hide Project when there is only one; "Client" wording
- [x] P5 First-run "Get set up" checklist (name, mailbox, test mail, invite agents, SLA and hours, acknowledgement email)
- [x] P6 SLA: rows and the ticket already show due times where a clock runs; "No SLA target running" now says why (automated mail, history from before the mailbox, no policy). Most local tickets are one of those, which is why the review saw no clocks
- [x] P7 Working views and counts: nav badge = mine needing a reply; counts on Mine and Overdue; Updates out of the defaults
- [x] P8 Home by role: agent (my queue, at risk, mentions, Next ticket) and lead (queue health, agent load, created vs resolved); activity log to Audit log
- [x] P9 Phone conversation shows messages only; system events collapsed
- [x] P10 Owner shown as its own role (Transfer ownership), not a greyed-out Agent
- [x] P11 Organisation basics: logo (saved on pick; sidebar, phone header, sign-in page), workspace time zone (report days, created-date filters, audit log, time entries, dates in workspace mail, new business hours), date format (R20), sender name for workspace mail with a live From preview
- [x] P12 Settings regrouped in setup order: Channels, Ticket workflow, Team, Workspace (agents see only Scenarios and About; empty areas hide). Your own profile, security, shortcuts, availability and sign out live in the account menu under your name; the collapsed rail opens that menu instead of signing out on one click
- [x] P13 Insert a knowledge article from the reply box (Insert menu), with articles matching the ticket subject suggested first
- [x] P14 Contacts made from requesters automatically: every new customer ticket files its requester (company only for business domains); People offers to add earlier requesters in one click; Tickets column and last touch from mail
- [x] P15 New-install defaults: acknowledgement email on for new workspaces (never for mail sent before the mailbox was connected); teams can “Share new tickets in turn”

Later (the owner's call; outside this pass): Google/Microsoft OAuth and forwarding-address mailboxes; AI on a no-training endpoint (the free-tier Gemini note on mailboxes); CSAT, public help centre, webhooks and API; a seeded demo workspace.

## Second review (after deploy, 2026-12-14)

A fresh reviewer went through every screenshot again. Fixed:
- [x] R1 Audit log said “workdesk signed in”: sign-in steps now name the person
- [x] R2 About page claimed nightly OCI backups on every install: removed
- [x] R3 Merge page showed every ticket as Ungrouped, and kept the oldest (possibly closed) ticket: shows groups, keeps the ticket you started from, warns when keeping a closed one
- [x] R4 Wording: Board › Task everywhere (no “issue”), Client › Group for tickets (fields, New ticket), settings group “Shortcuts” → “Scenarios”, Boards “New project” → “New board”
- [x] R5 Settings pages started at two different widths: one width for all
- [x] R6 Repeated intros on Teams, Calendar feed and Customer notifications; two “New team” buttons
- [x] R7 Home “Unassigned” counted newsletters: Unassigned leaves out automated mail, like Reports
- [x] R8 Spam was a bare red icon next to Watch: moved into More; Scenarios keeps its label at 1440
- [x] R9 Keyboard shortcuts page listed keys that do not exist and missed the ticket keys
- [x] R10 Search results: ticket number, status, time, highlighted words, plain-text snippets (no Markdown debris), “See all in Tickets”
- [x] R11 Contacts › Calendar only showed board due dates: removed (each board has a calendar; the feed is in Settings)
- [x] R12 SLA list said “Calendar” where the editor said “Business” (24×7 schedules)
- [x] R13 Ticket fields: built-in Type sat under “Your fields”; Project wording
- [x] R14 Reply templates: own editor page, variable buttons, starter templates when empty
- [x] R15 Phone: Reports tabs fade at the edge; SLA tables fit; long agent names truncate

Open (next passes, one at a time):
- [x] R16 Reply editor: toolbar and keys (bold, italic, link, lists, quote, code), lists continue on Enter, pasted images attach, Preview rendered by the server with the signature; one searchable Insert menu for templates and articles; same editor on New ticket
- [x] R17 Knowledge base as a help centre: front page (search, categories with descriptions, drafts, recent), category pages, Draft/Published (only published offered in replies), helpdesk templates; New article, History, Share link and Move are pages, not popups
- [x] R18 Ticket list density: Compact/Comfortable switch (remembered; 24 rows a screen instead of 10 at 1440 px), subjects wrap to two lines on cards, property chevrons and Normal priority only on hover
- [x] R19 One header and one save bar: `components/EditorPage.tsx` (`EditorHeader` breadcrumb + icon + title + help; `SaveBar` sticky at the bottom, state on the left — first problem, Unsaved changes, Saved — and Delete, Cancel (asks before discarding) and the primary action on the right) on all 15 create/edit pages: statuses, agents, teams, fields, reply templates, SLA policies, business hours, mailboxes, notices, scenarios, rules, saved views, new task, new article, move article. New ticket keeps its mail-composer bar (Send at the top)
- [x] R20 Dates: every date, time and number goes through `lib/format.ts` (`fmtDate`, `fmtTime`, `fmtDateTime`, `shortDate`, `fmtNum`) in the workspace's date format (Settings › Organisation; setting `locale`, "" = each browser); one date picker (`components/DateInput.tsx`: field + month calendar dropdown, arrow keys/PageUp/PageDown/Enter, min/max, Today, clear), `DateTimeInput` and a 15-minute `TimeSelect`, replacing all 17 native date/time inputs. Selects stay native (phones get the system picker, screen readers work) but all share one chevron (`.input` or `select-bare`)
- [x] R21 Companies as a table like People: company (+location), domains, people, open tickets, all tickets, last activity (newest ticket mail or logged interaction). Counts use the same `company_for_email` match as the ticket filter, grouped by sender first so it runs once per address. Columns sort both ways (numbers biggest first, kept in `wd.companies.sort`); phones get cards with a sort dropdown. Open count opens their active tickets, all tickets opens `view=all`, people opens People with `?company=` and a clearable chip
- [x] R22 Canvas thumbnails: the overlap was a stale picture (taken mid-build, the throttled last render lost when the tab closed) and imports never got one. Pictures now record the first-page version they show; the list redraws missing or stale ones itself (and stores them), the editor does on open; 800 px for sharp cards; empty drawings say "Empty drawing", a picture being drawn shows a placeholder
- [x] R23 Phone toolbars: the ticket toolbar is Back, Reply, Resolve, More (+ prev/next) with nothing cut off; Note, Snooze and Scenarios move into More below md, where Snooze and Scenarios open in place (`Stepped`). The board header is two rows at every width (title + Settings/New, then views + filters); phones fold the filters behind a Filters button that counts the ones on (237 → 91 px). `Popover` now keeps its panel on screen (slides left, never wider than the viewport)
- [x] R24 Test data cleanup: `workdesk cleanup-test-data` lists e2e and old one-off test leftovers (strict patterns; tickets and contacts by address only, since outsiders choose subjects and names) and `-apply` removes them in one transaction, remembering removed mail in `forgotten_messages` so a resync cannot bring it back. Forward and collision checks now delete their tickets that way instead of leaving them closed. Running it on the live workspace is the owner's call (dry run first)

## Batch 1: broken or blocking

- [x] SLA policy editor runs off the right edge on phone (grid without a mobile column template)
- [x] Ticket toolbar cut off at 1440 px ("Activiti…") and Resolve off-screen on phone
- [x] Long task titles clipped on phone, empty extra line on desktop (row count guessed from length)
- [x] Agents list: name clipped without an ellipsis, "(you)" and 2FA icon pushed out; email shown twice when no name
- [x] Native confirm()/prompt() popups in about 20 places (calendar, projects, mailboxes, templates, security, board settings, canvas, KB page, pipeline, people, questions)
- [x] "Company: Email" from email.openai.com: auto-made companies take the subdomain, not the organisation's domain
- [x] "Open tickets" view (new + open, 60) vs status filter "Open" (3): one word, two meanings
- [x] Mailboxes cannot be edited after they are added (name, signature, colour only on the add form)
- [x] Canvas list thumbnails: text drawn over text, drawings with content show an empty placeholder

## Batch 2: ticket list and ticket page

- [x] List column squeezed (nav + views + filter panel open by default); rows ~112 px, 6 per screen
- [x] Row properties are invisible selects until hover; status is plain text while others have dots
- [x] Meta separators "·" start wrapped lines (list rows, merge, message header)
- [x] Filter panel footer: "Filters applied" next to a disabled Apply
- [x] Ticket page: conversation gets ~510 px; contact panel mostly empty beside properties
- [x] Badge row under the title mixes four chip styles; project key badge ~8 px
- [x] Native selects in properties and new ticket do not match the custom selects
- [x] Message header busy (relative + full date in italics); right icon rail unlabeled
- [x] Phone: row checkbox and chip × too small; view switcher is a bare chevron
- [x] "Select all" checkbox in front of the title; pager without prev/next
- [x] Ticket fields crowded with help lines (type, team, due date, Cc, watchers, related tickets, custom field help). Each now sits behind a “?” by its label (`components/HelpTip.tsx`): hover or focus shows it, a tap pins it (links inside work), Esc closes it without leaving the ticket. Empty blocks say “None”. Board tasks are one compact list with a done count and progress bar; the right rail labels its icons, shows the customer's initials for Contact, counts history and links, dots notes and logged time, and the open section has an X to fold it

## Batch 3: consistency

- [x] Settings pages change width (max-w-6xl vs 4xl) and lay out lists/actions differently (one width on every settings page)
- [x] Settings explanations repeated 2–3 times (Teams, customer notifications, calendar feed, tags, templates); two "New team" buttons. Every settings page now says each thing once: the line under the title says what it is, the tips hold only what the page does not say, the status line stays on the hub cards (checked on all 22 pages by `e2e/settings.cjs`). Deleting a tag asks first
- [x] Empty states uneven (plain grey text vs the Teams/Scenarios pattern). One block for every empty list (`components/Empty.tsx`): icon, what is missing, a line of help, one thing to do. “Nothing yet” and “nothing matches” are told apart, and a search or filter without results can be cleared from there. Small blocks inside a form or panel keep a plain line
- [x] "Project" meant both a board and a ticket project; tasks were called issues/cards/tasks. Tickets now always belong to a client (reports, rules, SLA, saved views, CSV columns, errors), boards hold tasks, and `[[task:WD-3]]` links a task from an article (`[[issue:WD-3]]` still works). `e2e/wording.cjs` reads the source and fails when an old word comes back
- [x] Settings nav: "Shortcuts" group holds Scenarios; "Board settings ↗" leaves Settings; breadcrumb names the group, not the page (P12 areas; board settings are a page per board)
- [x] Desktop vs phone labels (My Day/Today, Knowledge/Notes, Contacts/People); phone header says "workdesk", desktop the org
- [x] Page headers follow different patterns (new ticket, merge, reports, home). Now two: a section's own page has one title row (`PageTitle`: title, a line of help, actions), and a page reached from inside a section has a breadcrumb, icon and title (`EditorHeader`), with its main button in the bar at the bottom. Covers New ticket, Merge, Reports, Search, Settings and the knowledge base
- [x] Notifications toggle uses black; "your profile" not a link; no active nav item (shared brand-coloured `Segmented` filter, also on Agents; filter in the URL; link lands on profile#notifications; bell marked current)
- [x] Modal overlays left: board settings (own page at /boards/:id/settings), KB share/move/new dialogs and Contacts "New application" (gone), contact and company details (pages at /contacts/people/:id and /contacts/companies/:id; new contact at /contacts/people/new)
- [x] Search page drops the top bar; results thin (no #id, status, date, highlights; markdown in snippets) (top bar kept; every result has its ref, context line, status and date; snippets plain text from the matching mail or body; type tabs; arrow keys)

## Batch 4: pages

- [x] Home: recent activity is a raw log (login ok, entity · action, full timestamps); "Upcoming interviews" card on a helpdesk; due tasks show keys only
- [x] Reports: thin chart bars, noisy "no earlier data" footers, phone tabs clipped, one KPI per row on phone (also: the arrival heatmap drew only every third hour; legend covered the tallest bars; first table column stays put when scrolling)
- [x] New ticket: Cc/Bcc always open, missing agent/tags, keyboard hint on phone (also: draft kept, plain Enter no longer sends, bounce warning with "Send anyway")
- [x] Mailbox rows on phone: tiny checkboxes, trash beside AI, " · project" wraps
- [x] Rules list on phone: tabs wrapped, five icon buttons squeezed the title. Now one trigger list, text at the card's full width, and a More button that opens labelled actions inside the card (by the card's width, so tablets too)
- [x] Clients & groups: faint tiny icons, crowded header. Now a plain list (key, name, open tickets, mailbox; a row per group) with a page each for a client and a group. Archived clients are listed and can be restored; a group's auto-resolve days can be set; “project” says “client” here, in teams, agents, reports and errors
- [x] Board: a card opened a whole new page. Now the task opens beside the board (`?task=WD-12`) in two panels, Details (title, the linked ticket with status, group and SLA, properties, description, subtasks, files) and Activity (comments, history, ticket emails). The board stays usable; next/previous, Esc and Back, Activity folds away, unfinished comments are kept. One panel with a switch when there is less room, over the board on phones. `/tasks/WD-12` stays as the full page
- [x] Ticket: a board task opened a whole new page. Now it opens in the same two panels beside the conversation (`/tickets/7?task=WD-12`), in the place of the ticket fields; "Full page" is in the panel header and on the corner of each task card. The cards show status, priority, due date and assignee
- [x] Colour: one scale for task status (grey and blue before work, indigo, violet and pink during, green done), priority (only high and urgent are tinted) and due date (red overdue, amber today, yellow within two days), the same on boards, lists, panels, tickets and Home. Every colour comes with its name
- [x] Board: phone showed no tasks on the first screen (now a strip of columns with counts, opening at the first with work); desktop hid columns without a hint (columns shrink so five fit at 1440 px, and a button names the ones still out of sight); WIP "1 / 3" unexplained (tooltip, and explained in board settings)
- [x] Calendar (the Contacts one is gone, R11; this is the one on each board): unbounded day cells, search box did nothing, sideways scrolling on a phone. Now a day shows three tasks and "+N more", in the status colours with overdue in red; drag a task to move its due date; + on a day starts a task due then; epic, assignee and search filter it; the month is in the address. Narrow spaces get dots and a list of the chosen day
- [x] Contacts on phone: tabs overflow, "— ·" when no domain, "1 contacts"
- [x] Security: promises a device list it does not show; recovery-code button enabled while empty; solid red button. Now lists every signed-in browser (this one first) with Sign out on each, "Sign out all others", and new recovery codes only once 6 digits are in
- [x] Data export: Start export below the explainer (starting one and the list come first, what it holds after; the intro is one line)
- [x] Audit log filters fill the phone screen; area badge moves with the IP (phones fold them behind one button with a count; area and IP keep their own columns)
- [x] SLA list says "Calendar" where the editor says "Business" (24×7) (R12)
- [x] Task forms: Type icon outside the box, reporter email cut, phone puts details before description. Now the icon is inside, someone without a name goes by the part of their email before the @ (full on hover), and a phone shows status and assignee, then the description, with "All details" folded; the new task form has the status and priority colours
- [x] Sign-in: "Sign in" title vs "Continue" button, no show-password. Both say "Sign in"; every password box (sign-in, invitation, reset, mailbox) shows what was typed on request and warns about Caps Lock; Tab goes from email to password; a wrong password or code is selected to retype; "Forgot password?" keeps the typed email
- [x] Low: KB has no page search and an empty landing pane; canvas toolbar cryptic; clipper looks like a button; ticket fields lists built-in Type under "Your fields"; statuses filler rows; tag colour picker squashed on phone; shortcuts show Ctrl on Mac; profile chips small; business hours subtitle repeats. All done: KB search and landing came with the knowledge base rework, ticket fields with R13; every canvas tool has a name, Layout and Export are menus; the clipper is a dashed drag handle that explains itself when clicked; built-in statuses stand without filler rows; tag colours are swatches; shortcuts follow the keyboard (`lib/keys.ts`: ⌘ on a Mac, none on touch screens); the profile lists what you can open with a line each (`e2e/polish.cjs`)
