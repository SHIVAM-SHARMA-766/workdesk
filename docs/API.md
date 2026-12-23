# workdesk REST API

This is the reference for the workdesk REST API. Use it to write scripts and
integrations against your own workdesk server: create and update tickets,
look up contacts, read notifications, and manage agents.

The browser app uses the same API. Everything below was checked against the
server code.

## Contents

- [Overview](#overview)
- [Authentication](#authentication)
- [Errors](#errors)
- [Limits](#limits)
- [Permissions](#permissions)
- [Tickets](#tickets)
- [Ticket lookup lists](#ticket-lookup-lists)
- [Contacts and companies](#contacts-and-companies)
- [Agents](#agents)
- [Notifications](#notifications)
- [Webhooks](#webhooks)

---

## Overview

| Item | Value |
|---|---|
| Base URL | `https://desk.example.com/api` (your server's address plus `/api`) |
| Format | JSON in, JSON out (except file downloads and the CSV export) |
| Auth | `Authorization: Bearer wd_…` (a personal API token) |
| IDs | Positive integers |
| Times | RFC 3339 strings with a zone offset, for example `2026-12-23T09:30:00Z` |

### Your first request

Ask the server who the token belongs to:

```sh
curl https://desk.example.com/api/auth/me \
  -H "Authorization: Bearer wd_your_token_here"
```

```json
{
  "state": "ok",
  "user": {
    "id": 7,
    "email": "asha@example.com",
    "name": "Asha Rao",
    "role": "agent",
    "role_id": null,
    "role_name": "",
    "permissions": ["reply", "merge", "export", "reports", "delete_tickets", "delete_contacts"],
    "modules": ["tickets", "contacts"],
    "scopes": {},
    "away": false
  },
  "recovery_codes_remaining": 10
}
```

(Some user fields are left out above.) `modules` is what the person can open.
`permissions` is what they can do. `scopes` lists the clients (ticket
projects), boards or spaces they are limited to; a module missing from
`scopes` is not limited.

### Conventions

- **Request bodies** are JSON objects. Send `Content-Type: application/json`.
  Unknown fields are refused with `400 bad_request`, so send only the fields
  listed here.
- **Partial updates.** Most `PATCH` endpoints change only the fields you send.
  The exception is `PATCH /api/agents/{id}`, which replaces the whole record
  (see [Agents](#agents)).
- **Lists** come back as `{"items": [...]}`.
- **Responses may gain fields.** We only make additive changes. Ignore fields
  you do not know.
- **Times you send** must be RFC 3339 (`2026-12-31T17:00:00+05:30` or
  `2026-12-31T11:30:00Z`). Date-only values (date fields, list filters) use
  `YYYY-MM-DD`.
- **Request IDs.** Every response has an `X-Request-Id` header. You can send
  your own `X-Request-Id` (up to 64 characters) to trace a call in the server
  logs.
- **Paging.** The ticket list and contact history use an opaque cursor: pass
  the `next_cursor` (or `next`) value back unchanged to get the next page.
  Notifications page by id (`before`). Other lists return everything, up to a
  fixed cap noted on each endpoint.

---

## Authentication

### API tokens

Make a token in the app under **Settings → API tokens**.

- Pick **read only** or **read and write**. A viewer can only make read-only
  tokens.
- Pick when it expires: 7, 30, 90 or 365 days, or never.
- The token (`wd_…`) is shown **once**. Store it in a secret store.
- Each person can have up to 20 tokens.

Send it on every request:

```
Authorization: Bearer wd_…
```

A token acts as the person who made it. Their role, modules, client limits,
custom-role permissions and the workspace's IP restrictions all apply. If an
admin changes the person's access, the token changes with it on the next
request.

What a token cannot do:

| Situation | Result |
|---|---|
| Read-only token sends anything other than `GET` or `HEAD` | `403 read_only_token` |
| Any `/api/auth/...` endpoint except `GET /api/auth/me` (sign-in, sessions, tokens, profile, own availability) | `403 not_with_token` |
| Workspace exports (`/api/data-exports`) | `403 not_with_token`: they are made and downloaded in the browser |
| Token is unknown, expired or revoked, or its owner was deactivated | `401 invalid_token`, with `WWW-Authenticate: Bearer realm="workdesk"` |
| More than 300 requests in a minute with one token | `429 rate_limited`, with `Retry-After: 60` |
| Request comes from an address outside the workspace's IP restrictions | `403 ip_blocked` (`GET /api/auth/me` instead answers `200` with `"state": "ip_blocked"`) |

The browser app also sends an `X-Workdesk: 1` header. You do not need it when
you use a token.

### Audit trail

Changes made with a token are recorded in the audit log as the token's owner,
with `via: API token “<token name>”`. Give each token a name that says what
uses it.

---

## Errors

Errors are JSON:

```json
{
  "error": {
    "code": "not_found",
    "message": "Not found."
  }
}
```

`code` is stable; match on it. `message` is for people and may change.

Common codes:

| Status | Code | Meaning |
|---|---|---|
| 400 | `bad_request` | The body is not valid JSON, has unknown fields, holds more than one object, or is too large |
| 400 | `invalid` | A value was refused; `message` says which |
| 400 | `invalid_*` | A specific value was refused (for example `invalid_assignee`, `invalid_name`, `invalid_role`) |
| 401 | `unauthorized` | No credentials were sent |
| 401 | `invalid_token` | See [API tokens](#api-tokens) |
| 403 | `forbidden` | The person does not have the module (for example Tickets or Contacts) |
| 403 | `read_only` | The person is a viewer |
| 403 | `admin_only` | Only admins can do this |
| 403 | `not_allowed` | The person's custom role does not allow this |
| 403 | `read_only_token` | The token is read only |
| 403 | `not_with_token` | This endpoint is not available with a token |
| 403 | `ip_blocked` | The caller's address is not allowed |
| 404 | `not_found` | No such item, or it is outside the person's client limits |
| 409 | `conflict`, `duplicate` | Clashes with existing data (for example, an email already belongs to another contact) |
| 409 | `trashed` | The ticket is in Trash; restore it first |
| 409 | `archived` | The ticket is archived; unarchive it first |
| 409 | `merged` | The ticket was merged into another; work on that one |
| 415 | `unsupported_media_type` | A body was sent without `Content-Type: application/json` |
| 422 | `required_fields` | Required ticket fields are empty, so the ticket cannot be resolved or closed |
| 429 | `rate_limited` | Too many requests; wait and retry |
| 500 | `internal` | Server error; the details are in the server log under the request ID |
| 502 | `send_failed` | The mail server did not accept the email; nothing was saved |

An unknown path under `/api/` returns `404 not_found`.

If the server operator set a server-wide address allowlist, requests from
other addresses get a plain-text `403 forbidden` before any of the above.

---

## Limits

| Limit | Value |
|---|---|
| Requests per token | 300 per minute (fixed one-minute window) |
| JSON request body | 1 MiB |
| File upload | 20 MB per file |
| Attachments on one email | 20 MB in total |
| Recipients on one email (to + cc + bcc) | 50 |
| Tickets per list page | 1–100 (default 50) |
| Tickets per bulk, trash or archive call | 1–500 |
| Tickets per CSV export | 50,000 |
| Watchers per ticket | 50 |
| Mentions per note | 50 |

---

## Permissions

Every request is checked against the token owner's access.

**Roles.** Owner and admin can do everything. An agent works in the modules
they were given. A **viewer is read-only**: every write returns
`403 read_only`, except following a ticket themselves
(`PUT`/`DELETE /api/tickets/{id}/watch`) and marking their own notifications
read.

**Modules.** Ticket endpoints need the Tickets module. Contact and company
endpoints need the Contacts module. Without it you get `403 forbidden`.

**Client limits.** A person limited to some clients sees only those clients'
tickets. Other tickets answer `404 not_found`, as if they did not exist, and
lists leave them out.

**Admin-only writes.** Whatever the role says, only admins can change:
mailboxes, settings, agents, roles, teams and data exports
(`403 admin_only`).

**Action permissions.** Some actions need a permission. Agents without a
custom role have all the "work" permissions and none of the "manage" ones.
Viewers have only `export` and `reports`. A custom role can take work
permissions away or add manage ones.

| Permission | Kind | Needed for |
|---|---|---|
| `reply` | work | `POST /api/tickets` (new email), `POST /api/tickets/{id}/reply`, `POST /api/tickets/{id}/forward` |
| `merge` | work | `POST /api/tickets/{id}/merge` |
| `export` | work | `GET /api/tickets/export` |
| `reports` | work | `GET /api/reports/...` |
| `delete_tickets` | work | `POST /api/tickets/trash` |
| `delete_contacts` | work | `DELETE /api/contacts/{id}`, `DELETE /api/companies/{id}` |
| `manage_tags` | manage | `PATCH` and `DELETE /api/tags/{id}` (anyone who can write may create a tag) |
| `manage_clients` | manage | Changing `/api/ticket-projects` and `/api/ticket-groups` |
| `manage_fields` | manage | Changing `/api/ticket-fields` and `/api/ticket-statuses` |
| `purge_tickets` | manage | `POST /api/tickets/purge`, `POST /api/tickets/empty-trash` |

A missing manage permission returns `403 admin_only` for people without a
custom role, and `403 not_allowed` otherwise. Manage permissions that act on a
whole module are not available to people limited to some clients.

---

## Tickets

### The ticket object

List rows, `PATCH` results and the `ticket` part of the detail all use this
shape. Main fields:

| Field | Type | Notes |
|---|---|---|
| `id` | integer | Ticket number |
| `subject` | string | |
| `requester_email`, `requester_name` | string | The customer |
| `status` | string | `new`, `open`, `pending`, `snoozed`, `resolved`, `closed` or `spam` |
| `status_id`, `status_name`, `status_color` | | Set when the ticket has a custom status; `status` is then its base (`open` or `pending`) |
| `priority` | string | `low`, `normal`, `high` or `urgent` |
| `source` | string | `email`, `outbound`, `phone`, `chat`, `in_person` or `other` |
| `mailbox_id`, `mailbox_email` | | The mailbox it belongs to |
| `reply_from` | string | The mailbox alias replies go out from; `""` means the mailbox's own address |
| `project_id`, `project_key`, `project_name` | | The client (ticket project) |
| `group_id`, `group_name` | | The group inside the client, or `null` |
| `assignee_id`, `assignee_name` | | The agent who owns it, or `null` |
| `company_id`, `company_name` | | The requester's company, from their contact or email domain |
| `tags` | array | `{id, name, color}` |
| `fields` | object | Ticket field values by field id (see [Ticket field values](#ticket-field-values)) |
| `cc_emails` | array of strings | Copied on every reply |
| `unread` | boolean | |
| `automated` | boolean | Newsletters, alerts and other automatic mail |
| `message_count` | integer | |
| `snippet` | string | Start of the latest email (not notes) |
| `created_at`, `last_message_at` | time | |
| `snoozed_until` | time or null | |
| `follow_up_at` | time or null | When the ticket reopens if the customer has not replied |
| `due_at` | time or null | A due date someone set (not an SLA target) |
| `sla_due_at` | time or null | Current response target (first or next response) |
| `resolution_due` | time or null | Resolution target |
| `sla_policy_id`, `sla_policy_name` | | |
| `first_response` | boolean | `true` while the first response is still due |
| `first_responded_at` | time or null | |
| `sla_paused`, `response_breached`, `resolution_breached` | boolean | |
| `merged_into_id`, `merged_at` | | Set when merged into another ticket |
| `deleted_at`, `deleted_by`, `purge_at` | | Set while in Trash; it is deleted for good at `purge_at` (30 days) |
| `archived_at`, `archived_by` | | Set while archived; `archived_by` is `""` when archived automatically |
| `present` | array | List rows only: teammates on the ticket right now |
| `copies` | array | List rows only: tickets the same email opened in other mailboxes |

### Ticket field values

`fields` maps a field id (as a string) to its value. The value depends on the
field's kind (see `GET /api/ticket-fields`):

| Kind | Value |
|---|---|
| `text` | string, up to 255 characters |
| `paragraph` | string, up to 10,000 characters |
| `number` | number (a numeric string is also accepted when setting) |
| `date` | `"YYYY-MM-DD"` |
| `checkbox` | `true` (unticked fields have no value) |
| `dropdown` | the choice **id** (not its label) |
| `multi` | array of choice ids |

To clear a value, send `null`, `""` or `[]`.

### List tickets

`GET /api/tickets`

Returns `{"items": [ticket...], "next_cursor": "...", "total": 312}`.
`next_cursor` is left out on the last page. `total` is set on the first page
and on any page asked for by `offset` (it is `0` on pages reached by `cursor`).

**View and paging**

| Param | Values | Default |
|---|---|---|
| `view` | `inbox`, `pending`, `snoozed`, `resolved`, `overdue`, `updates`, `unassigned`, `mine`, `watching`, `active`, `all`, `spam`, `trash`, `archive` | `inbox` (also used for unknown values) |
| `sort` | `activity` (latest message first), `created` (newest first), `due` (soonest target first), `priority` (urgent first) | `activity` |
| `limit` | 1–100 | 50 |
| `cursor` | `next_cursor` from the previous page | |
| `offset` | Rows to skip, 0–99,999: jumps straight to a numbered page in any sort (the app's pages use it); wins over `cursor` | |
| `q` | Search text (see below) | |

What the views hold:

| View | Tickets |
|---|---|
| `inbox` | New and open; automated mail only if raised to high or urgent |
| `updates` | New and open automated mail (normal or low priority) |
| `pending` | Waiting on the customer |
| `snoozed` | Snoozed |
| `resolved` | Resolved and closed |
| `overdue` | New or open past an SLA target, or new/open/pending past their due date |
| `unassigned` | New, open or pending with no owner (automated mail only if raised) |
| `mine` | New, open or pending and assigned to you |
| `watching` | Tickets you watch that are not resolved, closed or spam |
| `active` | New, open and pending |
| `all` | Everything but spam |
| `spam` | Spam |
| `trash` | Tickets in Trash |
| `archive` | Archived tickets |

Every view except `trash` and `archive` leaves out deleted and archived
tickets.

**Filters.** Lists are comma-separated. Within one filter, any value matches.

| Param | Values |
|---|---|
| `status` | Statuses, and custom statuses as `s<id>` (for example `open,s4`). Replaces the view's own status rule. A built-in status matches only tickets without a custom status |
| `priority` | `low`, `normal`, `high`, `urgent` |
| `source` | `email`, `outbound`, `phone`, `chat`, `in_person`, `other` |
| `assignee` | Agent ids, `me`, `none` (unassigned) |
| `team` | Team ids, `mine` (your teams). Matches tickets whose client or group the team covers |
| `project` | One client id |
| `projects` | Client ids |
| `group` | One group id, or `none` (no group) |
| `groups` | Group ids, `none` (no group) |
| `mailbox` | Mailbox ids |
| `tag` | Tag ids (ticket has any of them) |
| `company` | Company ids, `none` (no company) |
| `category` | Gmail tabs: `primary`, `promotions`, `social`, `updates`, `forums` |
| `due` | `overdue`, `date_overdue` (past its due date), `response_overdue`, `resolution_overdue`, `today` (a target or due date later today), `breached` (an SLA target was missed), `none` (no target or due date) |
| `unread` | `1` for unread only |
| `auto` | `hide` (no automated mail) or `only` |
| `f<field id>` | A ticket field: choice ids and `none` for dropdowns and multi-selects; `yes` or `no` for checkboxes. Example: `f12=c9a1b2c3d4,none` |

**Date ranges.** Each pair is one filter. The `to` day is included.

| Params | Date it filters on |
|---|---|
| `from`, `to` | Created |
| `active_from`, `active_to` | Last message |
| `resolved_from`, `resolved_to` | When it was resolved (resolved and closed tickets only) |
| `due_from`, `due_to` | Due date |

A day is `YYYY-MM-DD`, `today`, or days from today such as `-7d` or `+1d`
(write `+` as `%2B` in a URL). Days are counted in the zone given by `tz` (an
IANA name such as `Asia/Kolkata`), else the server's zone.

**Combining.** By default a ticket must match every filter. With
`match=any`, matching one of them is enough. The view, `auto` and `q` always
apply.

**Search (`q`).** Matches words in the ticket and its messages (web-search
syntax: `"exact phrase"`, `-word`, `or`), part of the requester's email
address, and a ticket number (`123` or `#123`).

```sh
curl -G https://desk.example.com/api/tickets \
  -H "Authorization: Bearer $WORKDESK_TOKEN" \
  --data-urlencode "view=all" \
  --data-urlencode "status=open,pending" \
  --data-urlencode "priority=urgent,high" \
  --data-urlencode "from=-7d" \
  --data-urlencode "limit=100"
```

### Count tickets per view

`GET /api/tickets/counts`

Returns an object of counts: `inbox`, `pending`, `snoozed`, `updates`,
`overdue`, `active`, `resolved`, `all`, `spam`, `unassigned`, `trash`,
`archive`, `mine`, `watching`, `attention` (inbox tickets that are yours or
unowned) and `attention_overdue`.

| Param | Values |
|---|---|
| `mailbox` | Mailbox ids, to count only those mailboxes |

```sh
curl https://desk.example.com/api/tickets/counts \
  -H "Authorization: Bearer $WORKDESK_TOKEN"
```

### Get a ticket

`GET /api/tickets/{id}`

Returns the ticket with its conversation:

| Field | Notes |
|---|---|
| `ticket` | The ticket object |
| `messages` | Oldest first. Each has `id`, `direction` (`in`, `out` or `note`), `from_email`, `from_name`, `to`, `cc`, `bcc` (arrays of `{name, email}`), `subject`, `text`, `html`, `sent_at`, `author_id`, `author_name` (the agent who wrote a reply or note), `kind` (`""` for normal mail and notes; other values mark automatic notices, bounces and logged requests) and `attachments` (`{id, filename, content_type, size, inline}`) |
| `watchers` | `{id, name, email, added_by, created_at}` |
| `teams` | Teams covering the ticket: `{id, name, color}` |
| `bounced` | Addresses on the conversation that bounced before |
| `copies` | Tickets the same email opened in other mailboxes |
| `unsubscribe` | What unsubscribing can do: `one-click`, `email`, `link` or `""` |

**Reading a ticket in the browser marks it read.** With an API token it
never does, as if `?peek=1` were sent.

| Status | When |
|---|---|
| 200 | Found |
| 404 | No such ticket, or outside your client limits |

```sh
curl "https://desk.example.com/api/tickets/1042?peek=1" \
  -H "Authorization: Bearer $WORKDESK_TOKEN"
```

To download an attachment: `GET /api/attachments/{id}`. Add `?download=1`
to always get it as a download.

### Send a new email (outgoing ticket)

`POST /api/tickets` — needs `reply`.

Sends a new email from one of your mailboxes and opens a ticket for it. The
ticket starts as `pending` (waiting on them) with source `outbound`. The
customer's reply threads back into it.

| Field | Type | Required | Notes |
|---|---|---|---|
| `mailbox_id` | integer | yes | See `GET /api/mailboxes` |
| `to` | array of strings | yes | At least one address. `"Name <a@example.com>"` or `"a@example.com"`. The first one becomes the requester |
| `subject` | string | yes | |
| `body` | string | yes | Markdown. Your signature and the mailbox signature are added |
| `cc`, `bcc` | array of strings | no | To + cc + bcc: 50 addresses at most |
| `from` | string | no | One of the mailbox's alias addresses; default is the mailbox's own |
| `attachment_ids` | array of integers | no | From `POST /api/uploads` |
| `follow_up_days` | integer | no | 0–90. Reopen the ticket after that many days without a reply |
| `send_to_bounced` | boolean | no | Send even if an address bounced before |
| `priority` | string | no | Default `normal` |
| `project_id` | integer | no | Client. Default: the alias's or mailbox's client |
| `group_id` | integer | no | Group; sets its client too |
| `assignee_id` | integer | no | Agent to own the ticket |
| `tag_ids` | array of integers | no | Tags to add |

The properties are checked before the email is sent.

Returns `201`:

```json
{ "ticket_id": 1043, "properties_saved": true }
```

`properties_saved: false` means the email went out and the ticket exists, but
its properties could not be applied. Do **not** send again; fix the ticket
with `PATCH`.

| Status | Code | When |
|---|---|---|
| 201 | | Sent |
| 400 | `invalid` | Missing subject or body, bad address, unknown client, group or tag, and so on |
| 400 | `invalid_assignee` | The agent cannot take tickets for this client |
| 409 | `bounced_recipient` | An address bounced before; resend with `send_to_bounced: true` if you are sure |
| 502 | `send_failed` | The mail server refused the email; nothing was saved |

```sh
curl https://desk.example.com/api/tickets \
  -H "Authorization: Bearer $WORKDESK_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "mailbox_id": 1,
    "to": ["Sam Lee <sam@example.com>"],
    "subject": "Your renewal",
    "body": "Hi Sam,\n\nYour plan renews on **1 January**.",
    "follow_up_days": 3,
    "priority": "high"
  }'
```

### Log a call, chat or visit

`POST /api/tickets/log`

Opens a ticket for a request that did not come by email. Nothing is emailed
unless you ask. Everything is saved together, or nothing is.

| Field | Type | Required | Notes |
|---|---|---|---|
| `mailbox_id` | integer | yes | The ticket belongs to this mailbox (replies go out from it) |
| `requester_email` | string | yes | The customer |
| `requester_name` | string | no | Up to 200 characters |
| `source` | string | yes | `phone`, `chat`, `in_person` or `other` |
| `subject` | string | yes | Up to 500 characters |
| `body` | string | yes* | What they asked for, up to 50,000 characters. *Optional if you attach files |
| `attachment_ids` | array of integers | no | From `POST /api/uploads` |
| `resolved` | boolean | no | You solved it during the call: the ticket is created resolved |
| `notify` | boolean | no | Email the customer the mailbox's acknowledgement (or its "resolved" email when `resolved` is true), if the mailbox sends one |
| `priority`, `project_id`, `group_id`, `assignee_id`, `tag_ids` | | no | As for a new email |

Returns `201 {"ticket_id": 1044}`. The ticket starts `open` with no
first-response target.

```sh
curl https://desk.example.com/api/tickets/log \
  -H "Authorization: Bearer $WORKDESK_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "mailbox_id": 1,
    "requester_email": "sam@example.com",
    "requester_name": "Sam Lee",
    "source": "phone",
    "subject": "Cannot sign in",
    "body": "Sam called: password reset email never arrived."
  }'
```

### Update a ticket

`PATCH /api/tickets/{id}`

Send only the fields to change. Returns `200` with the updated ticket.

| Field | Type | Notes |
|---|---|---|
| `status` | string | A status, or a custom one as `s<id>`. `snoozed` needs `snoozed_until` |
| `snoozed_until` | time | Must be in the future |
| `priority` | string | `low`, `normal`, `high`, `urgent` |
| `assignee_id` | integer | Agent id; `0` unassigns. The agent must be active, not a viewer, and allowed this client |
| `project_id` | integer | Move to another client. A group from the old client is dropped |
| `group_id` | integer | Move to a group (and its client); `0` removes the group |
| `fields` | object | Field id → value; see [Ticket field values](#ticket-field-values) |
| `due_at` | time or `null` | Due date (kept to the minute; years 2000–2100). `null` clears it |
| `source` | string | Correct how it reached you |
| `reply_from` | string | One of the mailbox's alias addresses, or `""` for the mailbox's own |
| `unread` | boolean | |

Notes:

- Resolving or closing needs every required ticket field filled in, or you
  get `422 required_fields`.
- When a person resolves or closes a ticket, the customer gets the mailbox's
  "resolved" or "closed" email if it sends one.
- Assigning a ticket notifies the new owner.
- A ticket in Trash, in the Archive or merged into another only accepts
  `unread` (the others return `409 trashed`, `409 archived` or `409 merged`).

| Status | Code | When |
|---|---|---|
| 200 | | Updated |
| 400 | `invalid`, `invalid_assignee` | A value was refused |
| 404 | `not_found` | No such ticket |
| 409 | `trashed`, `archived`, `merged` | See above |
| 422 | `required_fields` | Fill in the named fields first |

```sh
curl -X PATCH https://desk.example.com/api/tickets/1042 \
  -H "Authorization: Bearer $WORKDESK_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"status": "resolved", "assignee_id": 7, "fields": {"12": "c9a1b2c3d4"}}'
```

### Reply to the customer

`POST /api/tickets/{id}/reply` — needs `reply`.

Emails the requester, threaded onto the conversation. A `new` or `open`
ticket moves to `pending`.

| Field | Type | Required | Notes |
|---|---|---|---|
| `body` | string | yes | Markdown. Signatures are added |
| `cc`, `bcc` | array of strings | no | |
| `attachment_ids` | array of integers | no | From `POST /api/uploads` |
| `follow_up_days` | integer | no | 0–90 |
| `send_to_bounced` | boolean | no | |
| `seen_message_id` | integer | no | The newest message id you have seen. If someone else wrote since, you get `409 ticket_changed` and nothing is sent. `0` or absent skips the check |

Returns `201` with the new message.

| Status | Code | When |
|---|---|---|
| 201 | | Sent |
| 400 | `invalid` | Empty body, bad address, bad attachment |
| 409 | `bounced_recipient`, `ticket_changed`, `merged`, `trashed`, `archived` | |
| 502 | `send_failed` | The mail server refused it; nothing was saved |

```sh
curl https://desk.example.com/api/tickets/1042/reply \
  -H "Authorization: Bearer $WORKDESK_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"body": "Thanks Sam, this is fixed now.", "follow_up_days": 2}'
```

### Add an internal note

`POST /api/tickets/{id}/notes`

Notes never leave workdesk.

| Field | Type | Required |
|---|---|---|
| `body` | string | yes |

**Mentions.** To notify a teammate, put a mention token in the body:

```
[[user:7|Asha Rao]]
```

The number is the agent id (from `GET /api/agents`). The name after `|` is
optional and only for display (up to 120 characters). People who cannot see
the ticket are not notified.

Returns `201` with the new message (`direction: "note"`). Errors: `400
invalid` (empty body), `409 merged`, `409 trashed`, `409 archived`.

```sh
curl https://desk.example.com/api/tickets/1042/notes \
  -H "Authorization: Bearer $WORKDESK_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"body": "[[user:7|Asha Rao]] can you check the invoice?"}'
```

### Upload a file

`POST /api/uploads`

Send `multipart/form-data` with the file in a field named `file` (20 MB at
most). Returns `201 {"id", "filename", "content_type", "size"}`. Use the `id`
in `attachment_ids` within a day; unused uploads older than a day are
removed. Only the person (or token owner) who uploaded a file can attach it;
anyone else gets `400`.

```sh
curl https://desk.example.com/api/uploads \
  -H "Authorization: Bearer $WORKDESK_TOKEN" \
  -F "file=@invoice.pdf"
```

### Tags on a ticket

| Method | Path | Effect |
|---|---|---|
| `PUT` | `/api/tickets/{id}/tags/{tag_id}` | Add the tag |
| `DELETE` | `/api/tickets/{id}/tags/{tag_id}` | Remove the tag |

Both return `204`, also when nothing changed; an unknown tag id is `404`. Tags are referred to by id; see
[`GET /api/tags`](#tags).

```sh
curl -X PUT https://desk.example.com/api/tickets/1042/tags/5 \
  -H "Authorization: Bearer $WORKDESK_TOKEN"
```

### Watchers

Watchers are told about replies, notes and changes on a ticket.

| Method | Path | Effect |
|---|---|---|
| `PUT` | `/api/tickets/{id}/watch` | Watch it yourself (viewers too) |
| `DELETE` | `/api/tickets/{id}/watch` | Stop watching |
| `PUT` | `/api/tickets/{id}/watchers/{user_id}` | Add a teammate |
| `DELETE` | `/api/tickets/{id}/watchers/{user_id}` | Remove a teammate |

All return `200 {"items": [watcher...]}` with the current watchers. A ticket
has at most 50. The person must be active and able to see the ticket, or you
get `400 invalid_assignee`. A merged ticket returns `409 merged`.

```sh
curl -X PUT https://desk.example.com/api/tickets/1042/watchers/7 \
  -H "Authorization: Bearer $WORKDESK_TOKEN"
```

### Bulk update

`POST /api/tickets/bulk`

Applies one change to many tickets.

| Field | Type | Required | Notes |
|---|---|---|---|
| `ids` | array of integers | yes | 1–500 tickets |
| `patch` | object | no | Same fields as `PATCH /api/tickets/{id}` |
| `add_tag` | integer | no | Tag id to add |
| `remove_tag` | integer | no | Tag id to remove |

Returns `200 {"updated": 12, "needs_fields": [1050]}`. `needs_fields` lists
tickets left alone because required fields are empty.

Tickets outside your client limits, merged, in Trash, archived or deleted
meanwhile are skipped without an error. Tickets are changed one by one: if
one fails for another reason, the call stops with an error and the tickets
before it stay changed.

```sh
curl https://desk.example.com/api/tickets/bulk \
  -H "Authorization: Bearer $WORKDESK_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"ids": [1040, 1041, 1042], "patch": {"priority": "low"}, "add_tag": 5}'
```

### Trash, restore and archive

All take `{"ids": [...]}` (1–500 tickets). Tickets outside your client limits
are ignored.

| Method and path | Effect | Needs | Returns |
|---|---|---|---|
| `POST /api/tickets/trash` | Move to Trash. They are deleted for good after 30 days | `delete_tickets` | `{"changed": n}` |
| `POST /api/tickets/restore` | Bring back from Trash | | `{"changed": n}` |
| `POST /api/tickets/purge` | Delete for good (only tickets already in Trash) | `purge_tickets` | `{"changed": n}` |
| `POST /api/tickets/empty-trash` | Delete everything in Trash you can see, for good (no body) | `purge_tickets` | `{"changed": n}` |
| `POST /api/tickets/archive` | Archive (only resolved and closed tickets) | | `{"changed": n, "skipped": n}` |
| `POST /api/tickets/unarchive` | Bring back from the Archive | | `{"changed": n, "skipped": n}` |

Purging cannot be undone.

```sh
curl https://desk.example.com/api/tickets/archive \
  -H "Authorization: Bearer $WORKDESK_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"ids": [1040, 1041]}'
```

### Export tickets as CSV

`GET /api/tickets/export` — needs `export`.

Takes the same filters as [List tickets](#list-tickets) (`cursor`, `limit`
and `sort` do not apply). Returns `text/csv`, newest first, up to 50,000
rows.

Columns: ID, Subject, Requester, Requester email, Status, Priority, Source,
Mailbox, Client, Group, Agent, Tags, one column per ticket field, Created,
Last activity, First reply, Resolved, Response due, Resolution due, Due by,
Response target missed, Resolution target missed, Messages.

Times are written as `YYYY-MM-DD HH:MM` in the `tz` zone (else the server's
zone). Cells that a spreadsheet would run as a formula start with an
apostrophe. Each export is recorded in the audit log.

```sh
curl -G https://desk.example.com/api/tickets/export \
  -H "Authorization: Bearer $WORKDESK_TOKEN" \
  --data-urlencode "view=resolved" \
  --data-urlencode "resolved_from=2026-12-01" \
  --data-urlencode "resolved_to=2026-12-31" \
  --data-urlencode "tz=Asia/Kolkata" \
  -o tickets.csv
```

---

## Ticket lookup lists

Scripts need these ids to set statuses, clients, groups, fields and tags.
Reading is open to anyone with the Tickets module (tags and teams: anyone).

| Endpoint | Params | Each item |
|---|---|---|
| `GET /api/ticket-statuses` | | Custom statuses: `id`, `name`, `base` (`open` or `pending`), `color`, `sla`, `position`, `tickets`. Use them as `s<id>` |
| `GET /api/ticket-projects` | `archived=1` for archived clients | Clients you can see: `project_id`, `key`, `name`, `color`, `open`, `ungrouped`, `mailboxes` |
| `GET /api/ticket-groups` | `project=<id>` | `id`, `project_id`, `name`, `color`, `description`, `position`, `auto_resolve_days`, `open`, `total` |
| `GET /api/ticket-fields` | `archived=1` to include archived fields | `id`, `system_key` (`"type"` for the built-in Type field), `label`, `kind`, `choices` (`{id, label}`), `help`, `required_on_resolve`, `in_filters`, `project_ids` (`null` = every client), `position`, `archived`, `used`. The response also has `kinds` |
| `GET /api/tags` | | `id`, `name`, `color`, `created_at` |
| `GET /api/teams` | | `id`, `name`, `description`, `color`, `lead_id`, `members` (agent ids), `project_ids`, `group_ids`, `auto_assign`, `available`, `open_tickets`, `unassigned` |
| `GET /api/mailboxes` | | `id`, `email`, `display_name`, `project_id`, `enabled`, and more |

The built-in statuses (`new`, `open`, `pending`, `snoozed`, `resolved`,
`closed`, `spam`) are not in `/api/ticket-statuses`.

```sh
curl https://desk.example.com/api/ticket-fields \
  -H "Authorization: Bearer $WORKDESK_TOKEN"
```

### Tags

Create a tag with `POST /api/tags`:

| Field | Type | Required | Notes |
|---|---|---|---|
| `name` | string | yes | 1–64 characters, unique |
| `color` | string | no | `#rrggbb`; default `#64748b` |

Returns `201` with the tag, or `409 duplicate` if the name exists.
`PATCH /api/tags/{id}` (same fields) and `DELETE /api/tags/{id}` need
`manage_tags`.

```sh
curl https://desk.example.com/api/tags \
  -H "Authorization: Bearer $WORKDESK_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"name": "billing", "color": "#0ea5e9"}'
```

---

## Contacts and companies

These need the Contacts module. Contacts and companies are shared across the
workspace; client limits do not narrow them. Email history inside them only
shows tickets you can see.

### The contact object

| Field | Type | Notes |
|---|---|---|
| `id` | integer | |
| `name` | string | |
| `emails` | array of strings | Lower case |
| `company_id`, `company_name` | | |
| `title`, `phone`, `linkedin`, `source`, `notes` | string | |
| `notes_updated_at`, `notes_updated_by` | | Who last changed the notes |
| `created_at`, `updated_at` | time | |
| `last_contact` | time or null | Latest email or logged interaction |
| `tickets` | integer | Tickets they raised (not spam, not in Trash) |

### The company object

| Field | Type | Notes |
|---|---|---|
| `id` | integer | |
| `name` | string | Unique |
| `domains` | array of strings | Email domains whose people belong to this company |
| `domain` | string | The same domains, comma-separated |
| `website`, `location`, `notes` | string | |
| `notes_updated_at`, `notes_updated_by` | | |
| `created_at`, `updated_at` | time | |
| `contacts` | integer | |
| `tickets`, `open_tickets` | integer | Tickets from its people (by contact email or domain) |
| `last_activity` | time or null | |
| `linked` | integer | Only after a save: contacts attached through a new domain |

### Contacts

| Method and path | What it does | Returns |
|---|---|---|
| `GET /api/contacts` | List and search | `{"items": [contact...]}`, sorted by name, at most 1,000 |
| `GET /api/contacts/by-email?email=` | Find the contact with this email | `{"contact": contact}` or `{"contact": null}` |
| `GET /api/contacts/{id}` | One contact | `{"contact": contact}` |
| `GET /api/contacts/{id}/history` | Emails and logged entries | See [History](#history) |
| `POST /api/contacts` | Create | `201` contact |
| `PATCH /api/contacts/{id}` | Change | `200` contact |
| `DELETE /api/contacts/{id}` | Delete (needs `delete_contacts`) | `204` |

`GET /api/contacts` params:

| Param | Notes |
|---|---|
| `q` | Matches part of the name, title, company name or an email; with 3 or more digits, also the phone number however it was written |
| `company` | Company id |

Body for create and update (all optional on update; fields you leave out stay
as they are):

| Field | Type | Notes |
|---|---|---|
| `name` | string | Required on create; up to 120 characters |
| `emails` | array of strings | Up to 10. On update this **replaces** the list. An email another contact has returns `409 conflict` |
| `company_id` | integer | `0` removes the company |
| `company_name` | string | Uses the company with this name, or creates it |
| `title` | string | Up to 120 |
| `phone` | string | Up to 40 |
| `linkedin` | string | Up to 300 |
| `source` | string | Up to 120 |
| `notes` | string | Up to 20,000 |

A new contact with no company joins the company that owns their email
domain, if there is one.

```sh
curl https://desk.example.com/api/contacts \
  -H "Authorization: Bearer $WORKDESK_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"name": "Sam Lee", "emails": ["sam@example.com"], "title": "IT manager", "phone": "+1 555 0100"}'
```

```sh
curl -G https://desk.example.com/api/contacts/by-email \
  -H "Authorization: Bearer $WORKDESK_TOKEN" \
  --data-urlencode "email=sam@example.com"
```

### Companies

| Method and path | What it does | Returns |
|---|---|---|
| `GET /api/companies` | List and search | `{"items": [company...]}`, sorted by name, at most 500 |
| `GET /api/companies/{id}` | One company and its people | `{"company": company, "contacts": [contact...]}` |
| `GET /api/companies/{id}/history` | Emails with its people, and logged entries | See [History](#history) |
| `POST /api/companies` | Create | `201` company |
| `PATCH /api/companies/{id}` | Change | `200` company |
| `DELETE /api/companies/{id}` | Delete (needs `delete_contacts`) | `204` |

`GET /api/companies` takes `q`, which matches part of the name or a domain.

Body for create and update (all optional on update):

| Field | Type | Notes |
|---|---|---|
| `name` | string | Required on create; up to 120 characters; unique (`409 conflict`) |
| `domains` | array of strings | Up to 20. Replaces the list. `https://www.example.com/x`, `@example.com` and `sam@example.com` all mean `example.com`. Free email providers (such as gmail.com) are refused. A domain another company owns returns `409 conflict`. Contacts without a company whose email is in a new domain are attached to this company |
| `domain` | string | Older form: comma-separated domains. Ignored when `domains` is sent |
| `website` | string | Up to 300 |
| `location` | string | Up to 120 |
| `notes` | string | Up to 20,000 |

```sh
curl https://desk.example.com/api/companies \
  -H "Authorization: Bearer $WORKDESK_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"name": "Example Corp", "domains": ["example.com"], "website": "https://example.com"}'
```

### History

`GET /api/contacts/{id}/history` and `GET /api/companies/{id}/history`

Newest first.

| Param | Values |
|---|---|
| `type` | `email` (all email), `in` (received), `out` (sent), `log` (notes, calls, meetings, messages); empty for everything |
| `q` | Search text, up to 200 characters |
| `limit` | 1–100, default 30 |
| `before` | The `next` value from the previous page |

Returns:

| Field | Notes |
|---|---|
| `items` | Each has `kind` (`email_in`, `email_out`, `note`, `call`, `meeting`, `message`), `at`, `id`. Emails have `mail` (`ticket_id`, `ticket_subject`, `ticket_status`, `subject`, `snippet`, `from_name`, `from_email`, `to`, `mailbox`, `sent_at`). Logged entries have `body`, `by` and `edited` |
| `next` | Cursor for older entries; left out on the last page |
| `mail` | Totals: `received`, `sent`, `tickets`, `first`, `last` |
| `logged` | Number of logged entries |
| `emails` | Addresses the emails were matched on |

```sh
curl "https://desk.example.com/api/contacts/31/history?type=email&limit=50" \
  -H "Authorization: Bearer $WORKDESK_TOKEN"
```

---

## Agents

### List agents

`GET /api/agents` — anyone.

- **Non-admins** get the active people only: `{id, name, email, role}`.
- **Admins** get everyone, invited and deactivated included, with full
  details (see below).

Use the ids for `assignee_id`, watchers and mentions.

```sh
curl https://desk.example.com/api/agents \
  -H "Authorization: Bearer $WORKDESK_TOKEN"
```

### Admin-only endpoints

Everything below needs an **admin** (owner or admin). Others get
`403 admin_only`.

| Method and path | What it does | Returns |
|---|---|---|
| `GET /api/agents/{id}` | One person, full details | `200` agent |
| `POST /api/agents` | Invite someone | `201` invite result |
| `PATCH /api/agents/{id}` | Change name, role, modules, client limits | `200` agent |
| `POST /api/agents/{id}/resend-invite` | New invitation link (the old one stops working) | `200` invite result |
| `DELETE /api/agents/{id}` | Cancel an invitation that was not accepted | `204` |
| `POST /api/agents/{id}/deactivate` | Deactivate: signs them out everywhere; their API tokens stop working | `200` agent |
| `POST /api/agents/{id}/reactivate` | Reactivate | `200` agent |
| `PUT /api/agents/{id}/availability` | Mark away or available | `204` |

The full agent object: `id`, `email`, `name`, `role` (`owner`, `admin`,
`agent`, `viewer`), `role_id` and `role_name` (custom role), `modules`,
`status` (`invited`, `active`, `deactivated`), `totp_enabled`,
`last_login_at`, `invited_by`, `invite_sent_at`, `invite_expires_at`,
`created_at`, `scopes`, `notify_email`, `away`, `away_until`, `away_note`.

Rules for changing other people:

- You cannot change yourself (`409 self`).
- Nobody else can change the owner (`403 owner`).
- Only the owner can invite, make or change admins (`403 admin_peer`).
- Deactivating someone still invited returns `409 invited`; cancel the
  invitation instead. Cancelling for someone who joined returns
  `409 joined`.

#### Invite and update body

`PATCH` **replaces** these values: send `name`, `role` and `modules` each
time. Leave `scopes` out to keep the person's current limits; send `{}` to
give them every item of their modules.

| Field | Type | Notes |
|---|---|---|
| `email` | string | Invite only (cannot be changed later). `409 email_taken` if someone has it |
| `name` | string | Required; 1–80 characters |
| `role` | string | Required: `admin`, `agent` or `viewer` |
| `role_id` | integer | A custom role instead; `role` is then taken from it |
| `modules` | array of strings | `tickets`, `boards`, `kb`, `canvas`, `contacts`, `journal`. At least one unless admin |
| `scopes` | object | Limit modules to some items: `{"tickets": [client ids], "boards": [board ids], "kb": [space ids]}`. Leave a module out to give all of it |
| `notify_email` | boolean | Email copies of notifications. Left out: unchanged (on invite: on) |

The invite result:

```json
{
  "agent": { "id": 12, "email": "new.agent@example.com", "status": "invited" },
  "invite_url": "https://desk.example.com/invite#…",
  "mail_sent": true
}
```

`invite_url` lets anyone who has it join as this person. With an API token
it is always `""`: the invitation goes by email only, so a token can never
hand out a way in that outlives it. `mail_error` explains why the email was not sent, when
`mail_sent` is false. The link works once and expires after 7 days.

```sh
curl https://desk.example.com/api/agents \
  -H "Authorization: Bearer $WORKDESK_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "email": "new.agent@example.com",
    "name": "Riya Shah",
    "role": "agent",
    "modules": ["tickets", "contacts"],
    "scopes": {"tickets": [3]}
  }'
```

```sh
curl -X POST https://desk.example.com/api/agents/12/deactivate \
  -H "Authorization: Bearer $WORKDESK_TOKEN"
```

#### Availability body

| Field | Type | Notes |
|---|---|---|
| `away` | boolean | `true` = away (automatic assignment skips them) |
| `until` | time | Optional; within the next three months. Without it they stay away until switched back |
| `note` | string | Up to 120 characters |

Only active people can be marked away (`404` otherwise).

```sh
curl -X PUT https://desk.example.com/api/agents/7/availability \
  -H "Authorization: Bearer $WORKDESK_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"away": true, "until": "2027-01-05T09:00:00+05:30", "note": "On leave"}'
```

---

## Notifications

The token owner's own in-app notifications.

| Method and path | What it does | Returns |
|---|---|---|
| `GET /api/notifications` | Newest first, 50 at a time | `{"items": [notification...]}` |
| `GET /api/notifications/unread` | Unread count | `{"count": 3}` |
| `POST /api/notifications/{id}/read` | Mark one read | `204`, or `404` if it is not yours |
| `POST /api/notifications/read-all` | Mark all read | `204` |

`GET /api/notifications` params:

| Param | Notes |
|---|---|
| `unread` | `1` for unread only |
| `before` | A notification id: return older ones (for paging) |

Each notification: `id`, `kind` (for example `ticket_assigned`,
`ticket_reply`, `ticket_new`, `ticket_watch`, `mention`, `automation`,
`ticket_due`, `sla_reminder`, `sla_breach`), `title`, `body`, `href` (a path
in the app, such as `/tickets/1042`), `actor` (who caused it), `read_at`,
`created_at`.

Marking read is a write: it needs a read-and-write token.

```sh
curl "https://desk.example.com/api/notifications?unread=1" \
  -H "Authorization: Bearer $WORKDESK_TOKEN"
```

```sh
curl -X POST https://desk.example.com/api/notifications/read-all \
  -H "Authorization: Bearer $WORKDESK_TOKEN"
```

---

## Webhooks

Instead of asking the API over and over, let workdesk tell you: a webhook is
a `POST` with a JSON body to your address each time a chosen event happens.
Admins set them up in **Settings → Webhooks**, or with the endpoints at the
end of this section (an admin's read-and-write token).

### Events

| Event | When | Object in the body |
|---|---|---|
| `ticket.created` | New email from a customer, an email sent from workdesk, or a logged call, chat or visit | `ticket` |
| `ticket.updated` | Status, priority, assignee, group, client, tags, fields or due date changed, by a person or a rule | `ticket` |
| `ticket.customer_replied` | An email arrived on an existing ticket | `ticket` |
| `ticket.agent_replied` | A reply was sent to the customer | `ticket` |
| `ticket.note_added` | An internal note was added | `ticket` |
| `ticket.merged` | The ticket was merged into another | `ticket` (the merged one; `merged_into_id` says where) |
| `ticket.trashed` | Moved to Trash | `ticket` |
| `ticket.restored` | Brought back from Trash | `ticket` |
| `ticket.deleted` | Deleted for good | none: only `ticket_id` |
| `contact.created`, `contact.updated` | | `contact` |
| `contact.deleted` | | none: only `contact_id` |
| `company.created`, `company.updated` | | `company` |
| `company.deleted` | | none: only `company_id` |
| `ping` | **Send test** on the webhook's page | `webhook` (`id`, `name`) |

`GET /api/webhooks/events` lists them with a label and a description.

### The request

```http
POST /your/path HTTP/1.1
Content-Type: application/json
User-Agent: workdesk-webhooks/1
X-Workdesk-Event: ticket.updated
X-Workdesk-Delivery: 8812
X-Workdesk-Timestamp: 1766487600
X-Workdesk-Signature: sha256=5f0c…
```

```json
{
  "delivery_id": 8812,
  "event": "ticket.updated",
  "occurred_at": "2026-12-23T11:40:00Z",
  "actor": {"id": 4, "name": "Asha Rao", "email": "asha@example.com"},
  "via": "API token “Nightly sync”",
  "changes": {"status": "resolved"},
  "ticket_id": 1042,
  "ticket": {"id": 1042, "subject": "Printer on fire", "status": "resolved", "...": "..."},
  "url": "https://desk.example.com/tickets/1042"
}
```

| Field | Notes |
|---|---|
| `delivery_id` | Same as `X-Workdesk-Delivery`. A retry keeps it: use it to ignore repeats |
| `event` | Same as `X-Workdesk-Event` |
| `occurred_at` | When the change happened (UTC) |
| `actor` | The person who made the change, or `null` for rules, incoming mail and other automatic work |
| `via` | Present when the change came through an API token |
| `changes` | What changed, as the audit log records it (field names vary by event) |
| `<type>_id` | `ticket_id`, `contact_id` or `company_id` |
| `<type>` | The object as it was right after the change, the same shape as [the ticket object](#the-ticket-object), [the contact object](#the-contact-object) and [the company object](#the-company-object); `null` once deleted |
| `url` | Tickets only: the ticket in the app |

Any extra headers set on the webhook (up to five, such as `Authorization`)
are sent too.

### Checking the signature

`X-Workdesk-Signature` is `sha256=` and the hex HMAC-SHA256 of
`<X-Workdesk-Timestamp>.<raw body>`, keyed with the webhook's signing secret
(`whsec_…`, shown on its page). Compare in constant time, against the raw
bytes you received (not re-encoded JSON), and refuse a timestamp more than
five minutes old.

```js
// Node.js (Express with express.raw({ type: 'application/json' }))
const crypto = require('crypto')
function verify(req, secret) {
  const ts = req.get('X-Workdesk-Timestamp')
  const want = 'sha256=' + crypto.createHmac('sha256', secret).update(`${ts}.`).update(req.body).digest('hex')
  const got = req.get('X-Workdesk-Signature') || ''
  return Math.abs(Date.now() / 1000 - Number(ts)) < 300 &&
    got.length === want.length && crypto.timingSafeEqual(Buffer.from(got), Buffer.from(want))
}
```

```python
# Python (Flask)
import hashlib, hmac, time
def verify(request, secret):
    ts = request.headers["X-Workdesk-Timestamp"]
    want = "sha256=" + hmac.new(secret.encode(), f"{ts}.".encode() + request.get_data(), hashlib.sha256).hexdigest()
    return abs(time.time() - int(ts)) < 300 and hmac.compare_digest(want, request.headers.get("X-Workdesk-Signature", ""))
```

### Answering, retries and order

- Answer with any `2xx` within 10 seconds. Do slow work after answering.
- Anything else (another code, a timeout, no connection) is tried again
  after 1 minute, 5 minutes, 30 minutes, 2 hours and 8 hours: 6 tries in all.
  Redirects are not followed.
- A webhook whose deliveries all fail for 3 days is turned off; it says so on
  its page. Turn it on again from **Edit** once the receiver works.
- Deliveries are queued as part of the change itself, so a change that fails
  sends nothing. They usually arrive within seconds, in order for one
  webhook, but a retry can land after a later event: order by `occurred_at`.
- The address must be `https://` on the public internet. Private, loopback
  and link-local addresses are refused, after DNS, unless the server sets
  `WORKDESK_WEBHOOKS_PRIVATE=true` (then plain `http://` and internal
  addresses work; link-local, including cloud metadata, never does).
- The log on each webhook's page keeps 30 days: what was sent, the answer
  code and its first 1 KB, and why a try failed.

### Managing webhooks

Admins only (`403 admin_only` for others, reading included).

| Method and path | What it does | Returns |
|---|---|---|
| `GET /api/webhooks` | All webhooks | `[webhook...]` |
| `POST /api/webhooks` | Make one (`name`, `url`, `events`, optional `active`, `headers`) | `201 {"webhook": …, "secret": "whsec_…"}` |
| `GET /api/webhooks/{id}` | One | webhook |
| `PATCH /api/webhooks/{id}` | Change any of `name`, `url`, `events`, `active`, `headers` | webhook |
| `DELETE /api/webhooks/{id}` | Delete it and its log | `204` |
| `GET /api/webhooks/{id}/secret` | The signing secret | `{"secret": "whsec_…"}` |
| `POST /api/webhooks/{id}/secret` | Replace the secret; the old one stops at once | `{"secret": "whsec_…"}` |
| `POST /api/webhooks/{id}/test` | Queue a `ping`, even while the webhook is off | `202` delivery |
| `GET /api/webhooks/{id}/deliveries` | The log, newest first; `status` (`pending`, `ok`, `failed`), `before` (a delivery id), `limit` (1–100, default 50) | `[delivery...]` |
| `GET /api/webhooks/{id}/deliveries/{did}` | One delivery | delivery |
| `POST /api/webhooks/{id}/deliveries/{did}/resend` | Send a finished delivery again, with 6 new tries | delivery |

A webhook: `id`, `name`, `url`, `events`, `active`, `headers`
(`{name, set}`; values are never returned), `failing_since`, `disabled_at`,
`created_by`, `created_at`, `updated_at`, `last_delivery`, `pending`,
`failed_7d`.

A delivery: `id`, `webhook_id`, `event`, `status`, `attempts`, `next_at`
(while pending), `response_code`, `response_body`, `error`, `duration_ms`,
`created_at`, `finished_at`, `payload`.

`headers` on `PATCH` replaces the list. Send a header with an empty `value`
to keep the value already stored under that name.

```sh
curl -X POST https://desk.example.com/api/webhooks \
  -H "Authorization: Bearer $WORKDESK_TOKEN" -H "Content-Type: application/json" \
  -d '{"name": "n8n", "url": "https://n8n.example.com/webhook/workdesk",
       "events": ["ticket.created", "ticket.customer_replied"]}'
```
