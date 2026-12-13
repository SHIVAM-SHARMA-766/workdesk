# UI/UX pass (2026-12-14)

Every page was screenshotted at 1440×900 and 390×844 and reviewed. Fixed items are ticked with the commit.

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

- [ ] List column squeezed (nav + views + filter panel open by default); rows ~112 px, 6 per screen
- [ ] Row properties are invisible selects until hover; status is plain text while others have dots
- [ ] Meta separators "·" start wrapped lines (list rows, merge, message header)
- [ ] Filter panel footer: "Filters applied" next to a disabled Apply
- [ ] Ticket page: conversation gets ~510 px; contact panel mostly empty beside properties
- [ ] Badge row under the title mixes four chip styles; project key badge ~8 px
- [ ] Native selects in properties and new ticket do not match the custom selects
- [ ] Message header busy (relative + full date in italics); right icon rail unlabeled
- [ ] Phone: row checkbox and chip × too small; view switcher is a bare chevron
- [ ] "Select all" checkbox in front of the title; pager without prev/next

## Batch 3: consistency

- [ ] Settings pages change width (max-w-6xl vs 4xl) and lay out lists/actions differently
- [ ] Settings explanations repeated 2–3 times (Teams, customer notifications, calendar feed, tags, templates); two "New team" buttons
- [ ] Empty states uneven (plain grey text vs the Teams/Scenarios pattern)
- [ ] "Project" means board and ticket project; tasks called issues/cards/tasks
- [ ] Settings nav: "Shortcuts" group holds Scenarios; "Board settings ↗" leaves Settings; breadcrumb names the group, not the page
- [ ] Desktop vs phone labels (My Day/Today, Knowledge/Notes, Contacts/People); phone header says "workdesk", desktop the org
- [ ] Page headers follow different patterns (new ticket, merge, reports, home)
- [ ] Notifications toggle uses black; "your profile" not a link; no active nav item
- [ ] Modal overlays left: board settings, KB share/move/new dialogs, Contacts "New application" (move to pages or inline)
- [ ] Search page drops the top bar; results thin (no #id, status, date, highlights; markdown in snippets)

## Batch 4: pages

- [ ] Home: recent activity is a raw log (login ok, entity · action, full timestamps); "Upcoming interviews" card on a helpdesk; due tasks show keys only
- [ ] Reports: thin chart bars, noisy "no earlier data" footers, phone tabs clipped, one KPI per row on phone
- [ ] New ticket: Cc/Bcc always open, missing agent/tags, keyboard hint on phone
- [x] Mailbox rows on phone: tiny checkboxes, trash beside AI, " · project" wraps
- [ ] Rules list on phone: tabs wrap, five icon buttons squeeze the title
- [ ] Projects & groups: faint tiny icons, crowded project header
- [ ] Board: phone shows no tasks on the first screen; desktop hides columns without a hint; WIP "1 / 3" unexplained
- [ ] Contacts calendar: unbounded day cells, "Due:" prefix repeats, no Today, US dates
- [ ] Contacts on phone: tabs overflow, "— ·" when no domain, "1 contacts"
- [ ] Security: promises a device list it does not show; recovery-code button enabled while empty; solid red button
- [ ] Data export: Start export below the explainer
- [ ] Audit log filters fill the phone screen; area badge moves with the IP
- [ ] SLA list says "Calendar" where the editor says "Business" (24×7)
- [ ] Task forms: Type icon outside the box, reporter email cut, phone puts details before description
- [ ] Sign-in: "Sign in" title vs "Continue" button, no show-password
- [ ] Low: KB has no page search and an empty landing pane; canvas toolbar cryptic; clipper looks like a button; ticket fields lists built-in Type under "Your fields"; statuses filler rows; tag colour picker squashed on phone; shortcuts show Ctrl on Mac; profile chips small; business hours subtitle repeats
