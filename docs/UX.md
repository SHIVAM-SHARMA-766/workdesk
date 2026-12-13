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
- [ ] P11 Organisation basics: logo, timezone, date format, system mail From
- [ ] P12 Settings regrouped: Channels, Ticket workflow, Team, Workspace; personal settings to the avatar menu
- [ ] P13 Insert KB article from the composer; related articles on the ticket
- [ ] P14 Contacts made from requesters automatically (freemail excluded)
- [ ] P15 New-install defaults: acknowledgement email on; round-robin offered per group

Later (the owner's call; outside this pass): Google/Microsoft OAuth and forwarding-address mailboxes; AI on a no-training endpoint (the free-tier Gemini note on mailboxes); CSAT, public help centre, webhooks and API; a seeded demo workspace.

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

## Batch 3: consistency

- [ ] Settings pages change width (max-w-6xl vs 4xl) and lay out lists/actions differently
- [ ] Settings explanations repeated 2–3 times (Teams, customer notifications, calendar feed, tags, templates); two "New team" buttons
- [ ] Empty states uneven (plain grey text vs the Teams/Scenarios pattern)
- [ ] "Project" means board and ticket project; tasks called issues/cards/tasks
- [ ] Settings nav: "Shortcuts" group holds Scenarios; "Board settings ↗" leaves Settings; breadcrumb names the group, not the page
- [x] Desktop vs phone labels (My Day/Today, Knowledge/Notes, Contacts/People); phone header says "workdesk", desktop the org
- [ ] Page headers follow different patterns (new ticket, merge, reports, home)
- [ ] Notifications toggle uses black; "your profile" not a link; no active nav item
- [ ] Modal overlays left: board settings, KB share/move/new dialogs, Contacts "New application" (move to pages or inline)
- [ ] Search page drops the top bar; results thin (no #id, status, date, highlights; markdown in snippets)

## Batch 4: pages

- [x] Home: recent activity is a raw log (login ok, entity · action, full timestamps); "Upcoming interviews" card on a helpdesk; due tasks show keys only
- [ ] Reports: thin chart bars, noisy "no earlier data" footers, phone tabs clipped, one KPI per row on phone
- [ ] New ticket: Cc/Bcc always open, missing agent/tags, keyboard hint on phone
- [x] Mailbox rows on phone: tiny checkboxes, trash beside AI, " · project" wraps
- [ ] Rules list on phone: tabs wrap, five icon buttons squeeze the title
- [ ] Projects & groups: faint tiny icons, crowded project header
- [ ] Board: phone shows no tasks on the first screen; desktop hides columns without a hint; WIP "1 / 3" unexplained
- [ ] Contacts calendar: unbounded day cells, "Due:" prefix repeats, no Today, US dates
- [x] Contacts on phone: tabs overflow, "— ·" when no domain, "1 contacts"
- [ ] Security: promises a device list it does not show; recovery-code button enabled while empty; solid red button
- [ ] Data export: Start export below the explainer
- [ ] Audit log filters fill the phone screen; area badge moves with the IP
- [ ] SLA list says "Calendar" where the editor says "Business" (24×7)
- [ ] Task forms: Type icon outside the box, reporter email cut, phone puts details before description
- [ ] Sign-in: "Sign in" title vs "Continue" button, no show-password
- [ ] Low: KB has no page search and an empty landing pane; canvas toolbar cryptic; clipper looks like a button; ticket fields lists built-in Type under "Your fields"; statuses filler rows; tag colour picker squashed on phone; shortcuts show Ctrl on Mac; profile chips small; business hours subtitle repeats
