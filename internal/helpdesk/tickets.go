package helpdesk

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/access"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/activity"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/httpx"
)

type TagRef struct {
	ID    int64  `json:"id"`
	Name  string `json:"name"`
	Color string `json:"color"`
}

type Ticket struct {
	ID             int64      `json:"id"`
	MailboxID      int64      `json:"mailbox_id"`
	MailboxEmail   string     `json:"mailbox_email"`
	MailboxColor   string     `json:"mailbox_color"`
	Subject        string     `json:"subject"`
	RequesterEmail string     `json:"requester_email"`
	RequesterName  string     `json:"requester_name"`
	Status         string     `json:"status"`
	Priority       string     `json:"priority"`
	SnoozedUntil   *time.Time `json:"snoozed_until"`
	FollowUpAt     *time.Time `json:"follow_up_at"`
	SLADueAt       *time.Time `json:"sla_due_at"`
	Unread         bool       `json:"unread"`
	Automated      bool       `json:"automated"`
	MessageCount   int        `json:"message_count"`
	LastMessageAt  time.Time  `json:"last_message_at"`
	CreatedAt      time.Time  `json:"created_at"`
	Snippet        string     `json:"snippet"`
	Tags           []TagRef   `json:"tags"`
	ProjectID      *int64     `json:"project_id"`
	ProjectKey     string     `json:"project_key"`
	ProjectName    string     `json:"project_name"`
	ProjectColor   string     `json:"project_color"`
	GroupID        *int64     `json:"group_id"`
	GroupName      string     `json:"group_name"`
	GroupColor     string     `json:"group_color"`
	Category       string     `json:"category"` // Gmail tab; "" = Primary
	AssigneeID     *int64     `json:"assignee_id"`
	AssigneeName   string     `json:"assignee_name"`
	// Fields: values of ticket fields (Type and custom), by field id.
	Fields map[string]any `json:"fields"`
	// SLA: SLADueAt is the current response due time (first or next);
	// FirstResponse says which. Paused: the clocks are stopped.
	ResolutionDue      *time.Time `json:"resolution_due"`
	SLAPolicyID        *int64     `json:"sla_policy_id"`
	SLAPolicyName      string     `json:"sla_policy_name"`
	FirstResponse      bool       `json:"first_response"`
	FirstRespondedAt   *time.Time `json:"first_responded_at"`
	SLAPaused          bool       `json:"sla_paused"`
	ResponseBreached   bool       `json:"response_breached"`
	ResolutionBreached bool       `json:"resolution_breached"`
	// Merge: a merged ticket is closed and points at the one it went into.
	MergedIntoID *int64     `json:"merged_into_id"`
	MergedAt     *time.Time `json:"merged_at"`
	CcEmails     []string   `json:"cc_emails"` // copied on every reply
	// A custom status (it behaves like Status, open or pending).
	StatusID    *int64 `json:"status_id"`
	StatusName  string `json:"status_name"`
	StatusColor string `json:"status_color"`
	// The requester's company: their saved contact's, else the company that
	// owns their email domain.
	CompanyID   *int64 `json:"company_id"`
	CompanyName string `json:"company_name"`
	// DeletedAt: the ticket is in Trash since then (by DeletedBy); it goes for
	// good at PurgeAt unless restored first.
	DeletedAt *time.Time `json:"deleted_at"`
	// DueAt: the date someone set for it to be done by (not an SLA target).
	DueAt     *time.Time `json:"due_at"`
	DeletedBy string     `json:"deleted_by"`
	// ArchivedAt: put away in the Archive since then, by ArchivedBy ("" when
	// archived automatically). Read only until unarchived.
	ArchivedAt *time.Time `json:"archived_at"`
	ArchivedBy string     `json:"archived_by"`
	// Source: how it reached us (email, outbound, phone, chat, in_person, other).
	Source string `json:"source"`
	// ReplyFrom: the mailbox alias its mail goes out from; "" = the mailbox.
	ReplyFrom string     `json:"reply_from"`
	PurgeAt   *time.Time `json:"purge_at"`
	// Present: teammates on this ticket right now (list rows only).
	Present []Present `json:"present,omitempty"`
	// Copies: tickets the same email opened in other mailboxes (list rows).
	Copies []TicketCopy `json:"copies,omitempty"`
}

type Attachment struct {
	ID          int64  `json:"id"`
	Filename    string `json:"filename"`
	ContentType string `json:"content_type"`
	ContentID   string `json:"content_id"`
	Inline      bool   `json:"inline"`
	Size        int64  `json:"size"`
}

type Message struct {
	ID              int64     `json:"id"`
	TicketID        int64     `json:"ticket_id"`
	Direction       string    `json:"direction"`
	FromEmail       string    `json:"from_email"`
	FromName        string    `json:"from_name"`
	To              []Address `json:"to"`
	Cc              []Address `json:"cc"`
	Bcc             []Address `json:"bcc"` // sent from workdesk only; never in the headers
	Subject         string    `json:"subject"`
	Text            string    `json:"text"`
	HTML            string    `json:"html"`
	HasRemoteImages bool      `json:"has_remote_images"`
	ImagesLoaded    bool      `json:"images_loaded"` // remote images already routed through the proxy
	AutoSubmitted   bool      `json:"auto_submitted"`
	SentAt          time.Time `json:"sent_at"`
	// Kind: "" for mail and notes, "notice" for an automatic customer email,
	// "bounce" for a delivery failure (details in Bounce).
	Kind   string  `json:"kind"`
	Bounce *Bounce `json:"bounce,omitempty"`
	// AuthorName: the teammate who wrote a note or sent a reply.
	AuthorName string `json:"author_name"`
	AuthorID   *int64 `json:"author_id"`
	// FromIssueID/FromIssueKey: the task a note was copied from.
	FromIssueID  *int64 `json:"from_issue_id"`
	FromIssueKey string `json:"from_issue_key"`
	FromIssueURL string `json:"from_issue_url"`
	// MergedFromID: the ticket this message was in before a merge.
	MergedFromID *int64       `json:"merged_from_id"`
	Attachments  []Attachment `json:"attachments"`
	// AlsoIn: other mailboxes of ours the same email reached (see foldCopies).
	AlsoIn    []string `json:"also_in,omitempty"`
	messageID string
	mailbox   string
}

// Views map sidebar folders to status filters. Automated mail (newsletters,
// bounces) lives in "updates" so it does not bury real conversations.
var views = map[string]string{
	// Automated mail stays in Updates unless a rule raised it to high/urgent.
	"inbox":   `t.status IN ('new','open') AND (NOT t.automated OR t.priority IN ('high','urgent'))`,
	"pending": `t.status = 'pending'`,
	// Past an SLA target, or past the due date someone set (see dueLateSQL).
	"overdue":  `((t.sla_due_at < now() OR t.resolution_due < now()) AND t.status IN ('new','open')) OR ` + dueLateSQL,
	"snoozed":  `t.status = 'snoozed'`,
	"resolved": `t.status IN ('resolved','closed')`,
	"updates":  `t.status IN ('new','open') AND t.automated AND t.priority NOT IN ('high','urgent')`,
	"spam":     `t.status = 'spam'`,
	"all":      `t.status <> 'spam'`,
	// Project and group queues: everything still in play, automated mail included.
	"active": `t.status IN ('new','open','pending')`,
	// Work nobody has picked up yet; automated mail (Updates) is not work
	// unless a rule raised it. ("mine" needs the person: see filterSQL.)
	"unassigned": `t.status IN ('new','open','pending') AND t.assignee_id IS NULL AND (NOT t.automated OR t.priority IN ('high','urgent'))`,
	// Deleted tickets, whatever their status; every other view leaves them out (see liveSQL).
	"trash": `true`,
	// Archived tickets (not deleted); every other view leaves them out too.
	"archive": `true`,
}

// dueLateSQL: past the ticket's own due date while still being worked on
// (waiting on the customer included: the date is a promise, not an SLA).
const dueLateSQL = `(t.due_at < now() AND t.status IN ('new','open','pending'))`

// resolvedAtSQL: when the ticket last moved into resolved/closed (as in
// Reports), falling back to its last status change.
const resolvedAtSQL = `coalesce((SELECT max(l.at) FROM ticket_status_log l WHERE l.ticket_id = t.id AND l.to_status IN ('resolved','closed')
		AND (l.from_status IS NULL OR l.from_status NOT IN ('resolved','closed'))), t.status_changed_at)`

// liveSQL is the condition every view but Trash and Archive adds: deleted
// and archived tickets are out of lists and counts until brought back.
const liveSQL = `t.deleted_at IS NULL AND t.archived_at IS NULL`

// shelfSQL is where a view looks: Trash, the Archive, or the live tickets.
func shelfSQL(v string) string {
	switch v {
	case "trash":
		return `t.deleted_at IS NOT NULL`
	case "archive":
		return `t.archived_at IS NOT NULL AND t.deleted_at IS NULL`
	}
	return liveSQL
}

// viewSQL is a view's whole condition, Trash and Archive rules included.
func viewSQL(v string) string {
	return `(` + views[v] + `) AND ` + shelfSQL(v)
}

type ListFilter struct {
	View       string
	MailboxID  int64
	ProjectID  int64
	GroupID    int64 // -1 = ungrouped
	ProjectIDs []int64
	GroupIDs   []int64  // 0 inside the list = ungrouped
	Categories []string // primary | promotions | social | updates | forums
	Due        string   // overdue | today | none
	Statuses   []string
	Priorities []string
	Sources    []string
	Companies  []int64 // the requester's company is one of these
	CreatedGTE *time.Time
	CreatedLT  *time.Time
	// Other date ranges, each [GTE, LT): last activity (last message),
	// resolution (last move into resolved/closed, still there) and the
	// manual due date.
	ActiveGTE, ActiveLT     *time.Time
	ResolvedGTE, ResolvedLT *time.Time
	DueGTE, DueLT           *time.Time
	Unread                  bool
	Auto                    string // hide | only: automated mail (newsletters, alerts)
	// Match "any": a ticket matching one of the chosen filters is enough
	// (OR); otherwise it must match them all (AND). The view's own rule,
	// the search text and Automated mail always apply.
	Match      string
	Sort       string // activity (default) | created | due | priority
	Query      string
	TagID      int64
	MailboxIDs []int64 // any of these mailboxes
	// Assignees: any of these people; 0 = unassigned, -1 = the caller ("me").
	Assignees []int64
	// Me is the caller (set from the request context by ListTickets and
	// CountTickets) for the "mine" view and the "me" assignee.
	Me int64
	// Fields filters ticket fields: ?f<id>=choice,choice (dropdowns,
	// multi-selects, "none") or yes/no (checkboxes). fieldKinds is filled in
	// by ListTickets and CountTickets.
	Fields     map[int64][]string
	fieldKinds map[int64]string
	// Scope limits the list to the person's ticket projects (set from the
	// request context by ListTickets and CountTickets).
	Scope  []int64
	Scoped bool
	TagIDs []int64 // carries any of these tags
	// Teams: tickets any of these teams covers; -1 = the caller's teams.
	Teams  []int64
	Cursor string
	// Offset jumps straight to a page (any sort); it wins over Cursor.
	Offset int
	Limit  int
}

type ListResult struct {
	Items      []Ticket `json:"items"`
	NextCursor string   `json:"next_cursor,omitempty"`
	Total      int      `json:"total"` // first page only; 0 on later pages
}

func encodeCursor(t time.Time, id int64) string {
	return base64.RawURLEncoding.EncodeToString([]byte(fmt.Sprintf("%d:%d", t.UnixMicro(), id)))
}

func decodeCursor(c string) (time.Time, int64, bool) {
	b, err := base64.RawURLEncoding.DecodeString(c)
	if err != nil {
		return time.Time{}, 0, false
	}
	parts := strings.SplitN(string(b), ":", 2)
	if len(parts) != 2 {
		return time.Time{}, 0, false
	}
	us, err1 := strconv.ParseInt(parts[0], 10, 64)
	id, err2 := strconv.ParseInt(parts[1], 10, 64)
	if err1 != nil || err2 != nil {
		return time.Time{}, 0, false
	}
	return time.UnixMicro(us), id, true
}

const ticketSelect = `SELECT t.id, t.mailbox_id, mb.email, mb.color, t.subject, t.requester_email, t.requester_name, t.status,
	t.priority, t.snoozed_until, t.follow_up_at, t.sla_due_at, t.unread, t.automated, t.message_count, t.last_message_at, t.created_at,
	coalesce((SELECT left(regexp_replace(m.text_body, '\s+', ' ', 'g'), 180) FROM messages m
	          WHERE m.ticket_id = t.id AND m.direction <> 'note' ORDER BY m.sent_at DESC, m.id DESC LIMIT 1), ''),
	coalesce((SELECT json_agg(json_build_object('id', tg.id, 'name', tg.name, 'color', tg.color) ORDER BY lower(tg.name))
	          FROM entity_tags et JOIN tags tg ON tg.id = et.tag_id
	          WHERE et.entity_type = 'ticket' AND et.entity_id = t.id), '[]'),
	t.project_id, coalesce(pr.key, ''), coalesce(pr.name, ''), coalesce(pr.color, ''), t.group_id, coalesce(g.name, ''), coalesce(g.color, ''), t.category,
	t.assignee_id, coalesce(nullif(au.name, ''), au.email, ''), t.fields,
	t.resolution_due, t.sla_policy_id, coalesce((SELECT sp.name FROM sla_policies sp WHERE sp.id = t.sla_policy_id), ''),
	t.first_responded_at IS NULL, t.first_responded_at, t.sla_paused_at IS NOT NULL, t.response_breached, t.resolution_breached,
	t.merged_into_id, t.merged_at, t.cc_emails, t.status_id, coalesce(cs.name, ''), coalesce(cs.color, ''), co.id, coalesce(co.name, ''),
	t.deleted_at, coalesce((SELECT coalesce(nullif(du.name, ''), du.email) FROM users du WHERE du.id = t.deleted_by), ''),
	t.deleted_at + make_interval(days => ` + trashDaysSQL + `), t.due_at, t.source,
	t.archived_at, t.reply_from, coalesce((SELECT coalesce(nullif(xu.name, ''), xu.email) FROM users xu WHERE xu.id = t.archived_by), '')
	FROM tickets t JOIN mailboxes mb ON mb.id = t.mailbox_id LEFT JOIN ticket_statuses cs ON cs.id = t.status_id
	LEFT JOIN companies co ON co.id = company_for_email(t.requester_email)
	LEFT JOIN ticket_projects pr ON pr.id = t.project_id LEFT JOIN ticket_groups g ON g.id = t.group_id
	LEFT JOIN users au ON au.id = t.assignee_id`

func scanTicket(row pgx.Row) (Ticket, error) {
	var t Ticket
	var tags []byte
	err := row.Scan(&t.ID, &t.MailboxID, &t.MailboxEmail, &t.MailboxColor, &t.Subject, &t.RequesterEmail, &t.RequesterName,
		&t.Status, &t.Priority, &t.SnoozedUntil, &t.FollowUpAt, &t.SLADueAt, &t.Unread, &t.Automated, &t.MessageCount, &t.LastMessageAt, &t.CreatedAt,
		&t.Snippet, &tags, &t.ProjectID, &t.ProjectKey, &t.ProjectName, &t.ProjectColor, &t.GroupID, &t.GroupName, &t.GroupColor, &t.Category,
		&t.AssigneeID, &t.AssigneeName, &t.Fields,
		&t.ResolutionDue, &t.SLAPolicyID, &t.SLAPolicyName, &t.FirstResponse, &t.FirstRespondedAt, &t.SLAPaused, &t.ResponseBreached, &t.ResolutionBreached,
		&t.MergedIntoID, &t.MergedAt, &t.CcEmails, &t.StatusID, &t.StatusName, &t.StatusColor, &t.CompanyID, &t.CompanyName,
		&t.DeletedAt, &t.DeletedBy, &t.PurgeAt, &t.DueAt, &t.Source, &t.ArchivedAt, &t.ReplyFrom, &t.ArchivedBy)
	if err == nil {
		err = json.Unmarshal(tags, &t.Tags)
	}
	return t, err
}

// filterSQL turns a filter into WHERE conditions and their arguments; the
// list, its total and saved-view counts all use it, so they always agree.
func filterSQL(f ListFilter, arg func(any) string) []string {
	where, ok := views[f.View]
	if f.View == "mine" {
		where, ok = `t.status IN ('new','open','pending') AND t.assignee_id = `+arg(f.Me), true
	}
	if f.View == "watching" {
		where, ok = `t.status NOT IN ('resolved','closed','spam')`, true
	}
	if !ok {
		where = views["inbox"]
	}
	// Explicit statuses replace the view's status rule (Freshdesk-style filters).
	if len(f.Statuses) > 0 {
		where = "true"
	}
	conds := []string{where}
	conds = append(conds, shelfSQL(f.View))
	if f.View == "watching" { // who watches is not a status rule: it stays
		conds = append(conds, "EXISTS (SELECT 1 FROM ticket_watchers w WHERE w.ticket_id = t.id AND w.user_id = "+arg(f.Me)+")")
	}
	if f.Scoped {
		conds = append(conds, "t.project_id = ANY("+arg(f.Scope)+")")
	}
	switch f.Auto {
	case "hide":
		conds = append(conds, "NOT t.automated")
	case "only":
		conds = append(conds, "t.automated")
	}
	// From here on each condition is one chosen filter, joined by Match.
	base := conds
	conds = fieldFilterSQL(f.Fields, f.fieldKinds, arg)
	if len(f.Assignees) > 0 {
		ids, none := []int64{}, false
		for _, a := range f.Assignees {
			switch {
			case a == 0:
				none = true
			case a == -1:
				ids = append(ids, f.Me)
			default:
				ids = append(ids, a)
			}
		}
		c := "t.assignee_id = ANY(" + arg(ids) + ")"
		if none {
			c = "(" + c + " OR t.assignee_id IS NULL)"
		}
		conds = append(conds, c)
	}
	if f.MailboxID != 0 {
		conds = append(conds, "t.mailbox_id = "+arg(f.MailboxID))
	}
	if len(f.MailboxIDs) > 0 {
		conds = append(conds, "t.mailbox_id = ANY("+arg(f.MailboxIDs)+")")
	}
	if f.ProjectID != 0 {
		conds = append(conds, "t.project_id = "+arg(f.ProjectID))
	}
	switch {
	case f.GroupID == -1:
		conds = append(conds, "t.group_id IS NULL")
	case f.GroupID > 0:
		conds = append(conds, "t.group_id = "+arg(f.GroupID))
	}
	if len(f.ProjectIDs) > 0 {
		conds = append(conds, "t.project_id = ANY("+arg(f.ProjectIDs)+")")
	}
	if len(f.GroupIDs) > 0 {
		ids, none := []int64{}, false
		for _, g := range f.GroupIDs {
			if g == 0 {
				none = true
			} else {
				ids = append(ids, g)
			}
		}
		c := "t.group_id = ANY(" + arg(ids) + ")"
		if none {
			c = "(" + c + " OR t.group_id IS NULL)"
		}
		conds = append(conds, c)
	}
	if len(f.Categories) > 0 {
		cats := []string{}
		for _, c := range f.Categories {
			switch c {
			case "primary":
				cats = append(cats, "")
			case "promotions", "social", "updates", "forums":
				cats = append(cats, c)
			}
		}
		conds = append(conds, "t.category = ANY("+arg(cats)+")")
	}
	switch f.Due {
	case "overdue":
		conds = append(conds, "("+views["overdue"]+")")
	case "date_overdue":
		conds = append(conds, dueLateSQL)
	case "response_overdue":
		conds = append(conds, "(t.sla_due_at < now() AND t.status IN ('new','open'))")
	case "resolution_overdue":
		conds = append(conds, "(t.resolution_due < now() AND t.status IN ('new','open'))")
	case "today":
		conds = append(conds, "((least(t.sla_due_at, t.resolution_due) >= now() AND least(t.sla_due_at, t.resolution_due) < date_trunc('day', now()) + interval '1 day' AND t.status IN ('new','open'))"+
			" OR (t.due_at >= now() AND t.due_at < date_trunc('day', now()) + interval '1 day' AND t.status IN ('new','open','pending')))")
	case "breached":
		conds = append(conds, "(t.response_breached OR t.resolution_breached)")
	case "none":
		conds = append(conds, "(t.sla_due_at IS NULL AND t.resolution_due IS NULL AND t.due_at IS NULL)")
	}
	// A built-in status means the tickets in it without a custom status;
	if len(f.Companies) > 0 {
		conds = append(conds, "coalesce(company_for_email(t.requester_email), 0) = ANY("+arg(f.Companies)+")") // 0 = no company
	}
	// "s<id>" is a custom one.
	if len(f.Statuses) > 0 {
		var base []string
		var custom []int64
		for _, k := range f.Statuses {
			if validStatus[k] {
				base = append(base, k)
			} else if id, ok := customStatusID(k); ok {
				custom = append(custom, id)
			}
		}
		var or []string
		if len(base) > 0 {
			or = append(or, "(t.status = ANY("+arg(base)+") AND t.status_id IS NULL)")
		}
		if len(custom) > 0 {
			or = append(or, "t.status_id = ANY("+arg(custom)+")")
		}
		if len(or) == 0 {
			or = []string{"false"}
		}
		conds = append(conds, "("+strings.Join(or, " OR ")+")")
	}
	if pr := keep(f.Priorities, validPriority); len(pr) > 0 {
		conds = append(conds, "t.priority = ANY("+arg(pr)+")")
	}
	if src := keep(f.Sources, ValidSource); len(src) > 0 {
		conds = append(conds, "t.source = ANY("+arg(src)+")")
	}
	// A date range is one filter: its two ends stay together.
	rangeSQL := func(col string, gte, lt *time.Time) []string {
		var r []string
		if gte != nil {
			r = append(r, col+" >= "+arg(*gte))
		}
		if lt != nil {
			r = append(r, col+" < "+arg(*lt))
		}
		return r
	}
	between := func(col string, gte, lt *time.Time) {
		if r := rangeSQL(col, gte, lt); len(r) > 0 {
			conds = append(conds, "("+strings.Join(r, " AND ")+")")
		}
	}
	between("t.created_at", f.CreatedGTE, f.CreatedLT)
	between("t.last_message_at", f.ActiveGTE, f.ActiveLT)
	between("t.due_at", f.DueGTE, f.DueLT)
	if f.ResolvedGTE != nil || f.ResolvedLT != nil {
		conds = append(conds, "(t.status IN ('resolved','closed') AND "+strings.Join(rangeSQL(resolvedAtSQL, f.ResolvedGTE, f.ResolvedLT), " AND ")+")")
	}
	if f.Unread {
		conds = append(conds, "t.unread")
	}
	if len(f.Teams) > 0 {
		ids, mine := []int64{}, false
		for _, v := range f.Teams {
			if v == -1 {
				mine = true
			} else {
				ids = append(ids, v)
			}
		}
		pick := "tm.id = ANY(" + arg(ids) + ")"
		if mine {
			pick = "(" + pick + " OR tm.id IN (SELECT team_id FROM team_members WHERE user_id = " + arg(f.Me) + "))"
		}
		conds = append(conds, "EXISTS (SELECT 1 FROM teams tm WHERE "+pick+" AND "+covers("tm.id")+")")
	}
	if len(f.TagIDs) > 0 {
		conds = append(conds, "EXISTS (SELECT 1 FROM entity_tags et WHERE et.entity_type='ticket' AND et.entity_id=t.id AND et.tag_id = ANY("+arg(f.TagIDs)+"))")
	}
	if f.TagID != 0 {
		conds = append(conds, "EXISTS (SELECT 1 FROM entity_tags et WHERE et.entity_type='ticket' AND et.entity_id=t.id AND et.tag_id="+arg(f.TagID)+")")
	}
	if f.Match == "any" && len(conds) > 1 {
		conds = []string{"(" + strings.Join(conds, " OR ") + ")"}
	}
	conds = append(base, conds...)
	if q := strings.TrimSpace(f.Query); q != "" {
		p := arg(q)
		byID := ""
		// "#123" or "123" also finds that ticket by number.
		if n, err := strconv.ParseInt(strings.TrimPrefix(q, "#"), 10, 64); err == nil && n > 0 {
			byID = " OR t.id = " + arg(n)
		}
		conds = append(conds, "(t.search @@ websearch_to_tsquery('simple', "+p+") OR EXISTS (SELECT 1 FROM messages m WHERE m.ticket_id = t.id AND m.search @@ websearch_to_tsquery('simple', "+p+")) OR t.requester_email ILIKE '%' || "+p+" || '%'"+byID+")")
	}
	return conds
}

// argList collects query arguments and hands out their $n placeholders.
func argList() (*[]any, func(any) string) {
	args := &[]any{}
	return args, func(v any) string {
		*args = append(*args, v)
		return "$" + strconv.Itoa(len(*args))
	}
}

// CountTickets counts the tickets a filter matches (cursor and sort ignored).
func (s *Service) CountTickets(ctx context.Context, f ListFilter) (int, error) {
	f.Scope, f.Scoped = access.LimitFor(ctx, access.Tickets)
	f.Me = access.User(ctx)
	if err := s.resolveFieldFilters(ctx, &f); err != nil {
		return 0, err
	}
	args, arg := argList()
	conds := filterSQL(f, arg)
	var n int
	err := s.DB.QueryRow(ctx, `SELECT count(*) FROM tickets t WHERE `+strings.Join(conds, " AND "), *args...).Scan(&n)
	return n, err
}

func (s *Service) ListTickets(ctx context.Context, f ListFilter) (*ListResult, error) {
	f.Scope, f.Scoped = access.LimitFor(ctx, access.Tickets)
	f.Me = access.User(ctx)
	if err := s.resolveFieldFilters(ctx, &f); err != nil {
		return nil, err
	}
	if f.Limit <= 0 || f.Limit > 100 {
		f.Limit = 50
	}
	args, arg := argList()
	conds := filterSQL(f, arg)
	order, offset := "t.last_message_at DESC, t.id DESC", 0
	switch f.Sort {
	case "created":
		order = "t.created_at DESC, t.id DESC"
	case "due":
		order = "least(t.sla_due_at, t.resolution_due, t.due_at) ASC NULLS LAST, t.last_message_at DESC, t.id DESC"
	case "priority":
		order = "CASE t.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END, t.last_message_at DESC, t.id DESC"
	}
	keyset := (f.Sort == "" || f.Sort == "activity") && f.Offset == 0
	if f.Offset > 0 && f.Offset < 100000 {
		offset = f.Offset
		f.Cursor = ""
	} else if f.Cursor != "" {
		if keyset {
			if ts, id, ok := decodeCursor(f.Cursor); ok {
				conds = append(conds, "(t.last_message_at, t.id) < ("+arg(ts)+", "+arg(id)+")")
			}
		} else if n, err := strconv.Atoi(strings.TrimPrefix(f.Cursor, "o")); err == nil && n > 0 && n < 100000 {
			offset = n
		}
	}
	sql := ticketSelect + " WHERE " + strings.Join(conds, " AND ") +
		" ORDER BY " + order + " LIMIT " + arg(f.Limit+1) + " OFFSET " + arg(offset)
	rows, err := s.DB.Query(ctx, sql, *args...)
	if err != nil {
		return nil, err
	}
	items, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (Ticket, error) { return scanTicket(r) })
	if err != nil {
		return nil, err
	}
	res := &ListResult{Items: items}
	if len(items) > f.Limit {
		res.Items = items[:f.Limit]
		last := res.Items[f.Limit-1]
		if keyset {
			res.NextCursor = encodeCursor(last.LastMessageAt, last.ID)
		} else {
			res.NextCursor = "o" + strconv.Itoa(offset+f.Limit)
		}
	}
	s.PresentOn(ctx, res.Items)
	ids := make([]int64, len(res.Items))
	for i := range res.Items {
		ids[i] = res.Items[i].ID
	}
	copies, err := s.copiesOf(ctx, ids)
	if err != nil {
		return nil, err
	}
	for i := range res.Items {
		res.Items[i].Copies = copies[res.Items[i].ID]
	}
	if res.Items == nil {
		res.Items = []Ticket{}
	}
	// The first page also says how many there are in all ("1–50 of 312").
	// A numbered page (offset) needs it too, for the page links.
	if f.Cursor == "" {
		if res.NextCursor == "" && (offset == 0 || len(res.Items) > 0) {
			res.Total = offset + len(res.Items)
		} else if res.Total, err = s.CountTickets(ctx, f); err != nil {
			return nil, err
		}
	}
	return res, nil
}

// Counts returns unread-ish counters for the sidebar, of all mailboxes or
// only the given ones.
func (s *Service) Counts(ctx context.Context, mailboxes ...int64) (map[string]int, error) {
	out := map[string]int{}
	scope := scopeArg(ctx)
	in := "" // ids, so safe to write into the SQL
	if len(mailboxes) > 0 {
		ids := make([]string, len(mailboxes))
		for i, id := range mailboxes {
			ids[i] = strconv.FormatInt(id, 10)
		}
		in = " AND t.mailbox_id IN (" + strings.Join(ids, ",") + ")"
	}
	for _, v := range []string{"inbox", "pending", "snoozed", "updates", "overdue", "active", "resolved", "all", "spam", "unassigned", "trash", "archive"} {
		var n int
		if err := s.DB.QueryRow(ctx, `SELECT count(*) FROM tickets t WHERE `+viewSQL(v)+` AND ($1::bigint[] IS NULL OR t.project_id = ANY($1))`+in, scope).Scan(&n); err != nil {
			return nil, err
		}
		out[v] = n
	}
	var mine int
	if err := s.DB.QueryRow(ctx, `SELECT count(*) FROM tickets t WHERE t.status IN ('new','open','pending') AND t.assignee_id = $2
		AND `+liveSQL+` AND ($1::bigint[] IS NULL OR t.project_id = ANY($1))`+in, scope, access.User(ctx)).Scan(&mine); err != nil {
		return nil, err
	}
	out["mine"] = mine
	var watching int
	if err := s.DB.QueryRow(ctx, `SELECT count(*) FROM tickets t JOIN ticket_watchers w ON w.ticket_id = t.id AND w.user_id = $2
		WHERE t.status NOT IN ('resolved','closed','spam') AND `+liveSQL+` AND ($1::bigint[] IS NULL OR t.project_id = ANY($1))`+in, scope, access.User(ctx)).Scan(&watching); err != nil {
		return nil, err
	}
	out["watching"] = watching
	// "attention" drives the nav badge: people's tickets that need a reply
	// from me or from anyone (mine or unowned); attention_overdue turns it red.
	var att, attLate int
	if err := s.DB.QueryRow(ctx, `SELECT count(*), count(*) FILTER (WHERE `+views["overdue"]+`) FROM tickets t
		WHERE `+viewSQL("inbox")+` AND (t.assignee_id = $2 OR t.assignee_id IS NULL)
		AND ($1::bigint[] IS NULL OR t.project_id = ANY($1))`+in, scope, access.User(ctx)).Scan(&att, &attLate); err != nil {
		return nil, err
	}
	out["attention"], out["attention_overdue"] = att, attLate
	return out, nil
}

var cidRe = regexp.MustCompile(`src="cid:([^"]+)"`)

type TicketDetail struct {
	Ticket   Ticket    `json:"ticket"`
	Messages []Message `json:"messages"`
	// Unsubscribe: what the button can do ("one-click", "email", "link" or "").
	Unsubscribe string `json:"unsubscribe"`
	// Bounced: addresses on this conversation mail could not be delivered to.
	Bounced []BouncedAddress `json:"bounced"`
	// Teams covering the ticket (by its project and group).
	Teams []TeamRef `json:"teams"`
	// Watchers: people told about this ticket's activity.
	Watchers []Watcher `json:"watchers"`
	// Copies: tickets the same email opened in other mailboxes.
	Copies []TicketCopy `json:"copies"`
}

func (s *Service) GetTicket(ctx context.Context, id int64, markRead bool) (*TicketDetail, error) {
	t, err := scanTicket(s.DB.QueryRow(ctx, ticketSelect+` WHERE t.id=$1`, id))
	if err != nil {
		return nil, err
	}
	msgs, err := s.messages(ctx, `WHERE m.ticket_id=$1 ORDER BY m.sent_at, m.id`, id)
	if err != nil {
		return nil, err
	}
	msgs = foldCopies(msgs)
	unsub, err := s.UnsubscribeInfo(ctx, id)
	if err != nil {
		return nil, err
	}
	emails := []string{t.RequesterEmail}
	for _, m := range msgs {
		for _, a := range append(append([]Address{}, m.To...), m.Cc...) {
			emails = append(emails, a.Email)
		}
		if m.Bounce != nil {
			emails = append(emails, m.Bounce.Recipients...)
		}
	}
	bounced, err := s.Bounced(ctx, emails)
	if err != nil {
		return nil, err
	}
	teams, err := ticketTeams(ctx, s.DB, id)
	if err != nil {
		return nil, err
	}
	copies, err := s.copiesOf(ctx, []int64{id})
	if err != nil {
		return nil, err
	}
	ws, err := watchers(ctx, s.DB, id)
	if err != nil {
		return nil, err
	}
	if s.loadImages(ctx) {
		for i := range msgs {
			if msgs[i].HasRemoteImages && msgs[i].HTML != "" {
				msgs[i].HTML = s.proxyImages(msgs[i].HTML)
				msgs[i].ImagesLoaded = true
			}
		}
	}
	if markRead && t.Unread {
		if _, err := s.DB.Exec(ctx, `UPDATE tickets SET unread=false WHERE id=$1`, id); err != nil {
			return nil, err
		}
		t.Unread = false
	}
	return &TicketDetail{Ticket: t, Messages: msgs, Unsubscribe: unsub, Bounced: bounced, Teams: teams, Watchers: ws, Copies: append([]TicketCopy{}, copies[id]...)}, nil
}

func (s *Service) message(ctx context.Context, id int64) (*Message, error) {
	ms, err := s.messages(ctx, `WHERE m.id=$1`, id)
	if err != nil {
		return nil, err
	}
	if len(ms) == 0 {
		return nil, pgx.ErrNoRows
	}
	return &ms[0], nil
}

func (s *Service) messages(ctx context.Context, where string, args ...any) ([]Message, error) {
	rows, err := s.DB.Query(ctx, `SELECT m.id, m.ticket_id, m.direction, m.from_email, m.from_name, m.to_addrs, m.cc_addrs, m.bcc_addrs,
		m.subject, m.text_body, m.html_body, m.has_remote_images, m.auto_submitted, m.sent_at,
		coalesce((SELECT json_agg(json_build_object('id', a.id, 'filename', a.filename, 'content_type', a.content_type,
		  'content_id', a.content_id, 'inline', a.inline, 'size', a.size) ORDER BY a.id) FROM attachments a WHERE a.message_id = m.id), '[]'),
		coalesce((SELECT coalesce(nullif(u.name, ''), u.email) FROM users u WHERE u.id = m.author_id), ''),
		m.from_issue_id, coalesce((SELECT p.key || '-' || i.number || '|/tasks/' || p.key || '-' || i.number
		  FROM issues i JOIN projects p ON p.id = i.project_id WHERE i.id = m.from_issue_id), ''),
		m.kind, m.bounce, m.merged_from_id, m.author_id, coalesce(m.message_id, ''), (SELECT mb.email FROM mailboxes mb WHERE mb.id = m.mailbox_id)
		FROM messages m `+where, args...)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(r pgx.CollectableRow) (Message, error) {
		var m Message
		var to, cc, bcc, atts []byte
		var issueRef string
		var bounce []byte
		if err := r.Scan(&m.ID, &m.TicketID, &m.Direction, &m.FromEmail, &m.FromName, &to, &cc, &bcc, &m.Subject, &m.Text,
			&m.HTML, &m.HasRemoteImages, &m.AutoSubmitted, &m.SentAt, &atts, &m.AuthorName, &m.FromIssueID, &issueRef,
			&m.Kind, &bounce, &m.MergedFromID, &m.AuthorID, &m.messageID, &m.mailbox); err != nil {
			return m, err
		}
		if len(bounce) > 0 {
			m.Bounce = &Bounce{}
			_ = json.Unmarshal(bounce, m.Bounce)
		}
		m.FromIssueKey, m.FromIssueURL, _ = strings.Cut(issueRef, "|")
		_ = json.Unmarshal(to, &m.To)
		_ = json.Unmarshal(cc, &m.Cc)
		_ = json.Unmarshal(bcc, &m.Bcc)
		_ = json.Unmarshal(atts, &m.Attachments)
		// Point inline cid: images at our attachment endpoint.
		if m.HTML != "" && len(m.Attachments) > 0 {
			byCID := map[string]int64{}
			for _, a := range m.Attachments {
				if a.ContentID != "" {
					byCID[a.ContentID] = a.ID
				}
			}
			m.HTML = cidRe.ReplaceAllStringFunc(m.HTML, func(match string) string {
				cid := cidRe.FindStringSubmatch(match)[1]
				if id, ok := byCID[cid]; ok {
					return fmt.Sprintf(`src="/api/attachments/%d"`, id)
				}
				return `src=""`
			})
		}
		return m, nil
	})
}

type TicketPatch struct {
	Status       *string    `json:"status"`
	Priority     *string    `json:"priority"`
	SnoozedUntil *time.Time `json:"snoozed_until"`
	Unread       *bool      `json:"unread"`
	// Transfer: a group implies its project; a new project drops a group
	// that does not belong to it. GroupID 0 = ungrouped.
	ProjectID *int64 `json:"project_id"`
	GroupID   *int64 `json:"group_id"`
	// AssigneeID gives the ticket to a person; 0 unassigns.
	AssigneeID *int64 `json:"assignee_id"`
	// Fields sets ticket field values by field id; null or "" clears one.
	Fields map[string]json.RawMessage `json:"fields"`
	// DueAt sets the due date (an RFC 3339 time); null clears it.
	DueAt json.RawMessage `json:"due_at"`
	// Source corrects how the ticket reached us.
	Source *string `json:"source"`
	// ReplyFrom: one of the mailbox's aliases, or "" for the mailbox itself.
	ReplyFrom *string `json:"reply_from"`
}

var (
	validStatus   = map[string]bool{"new": true, "open": true, "pending": true, "snoozed": true, "resolved": true, "closed": true, "spam": true}
	validPriority = map[string]bool{"low": true, "normal": true, "high": true, "urgent": true}
	// ValidSource: email (the customer wrote in), outbound (an agent wrote
	// first) and the ways an agent logs a ticket by hand.
	ValidSource = map[string]bool{"email": true, "outbound": true, "phone": true, "chat": true, "in_person": true, "other": true}
	SourceLabel = map[string]string{"email": "Email", "outbound": "Outbound email", "phone": "Phone", "chat": "Chat", "in_person": "In person", "other": "Other"}
)

var ErrInvalidPatch = errors.New("invalid ticket update")

func (s *Service) UpdateTicket(ctx context.Context, id int64, p TicketPatch) (*Ticket, error) {
	err := pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		return withEvents(ctx, tx, id, performerOf(ctx), nil, func() error { return s.updateTicketTx(ctx, tx, id, p) })
	})
	if err != nil {
		return nil, err
	}
	t, err := scanTicket(s.DB.QueryRow(ctx, ticketSelect+` WHERE t.id=$1`, id))
	return &t, err
}

// updateTicketTx applies a patch inside the caller's transaction.
func (s *Service) updateTicketTx(ctx context.Context, tx pgx.Tx, id int64, p TicketPatch) error {
	changes := map[string]any{}
	{
		var status, priority string
		var mergedInto, statusID *int64
		var trashed, archived bool
		if err := tx.QueryRow(ctx, `SELECT status, priority, merged_into_id, status_id, deleted_at IS NOT NULL, archived_at IS NOT NULL FROM tickets WHERE id=$1 FOR UPDATE`, id).Scan(&status, &priority, &mergedInto, &statusID, &trashed, &archived); err != nil {
			return err
		}
		// An archived ticket only takes read/unread until it is unarchived.
		if archived && !trashed && (p.Status != nil || p.Priority != nil || p.ProjectID != nil || p.GroupID != nil || p.AssigneeID != nil || len(p.Fields) > 0 || p.SnoozedUntil != nil || len(p.DueAt) > 0 || p.Source != nil || p.ReplyFrom != nil) {
			return ErrArchived
		}
		// A deleted ticket only takes read/unread until it is restored.
		if trashed && (p.Status != nil || p.Priority != nil || p.ProjectID != nil || p.GroupID != nil || p.AssigneeID != nil || len(p.Fields) > 0 || p.SnoozedUntil != nil || len(p.DueAt) > 0 || p.Source != nil || p.ReplyFrom != nil) {
			return ErrTrashed
		}
		// A merged ticket only takes read/unread; the work lives in the other.
		if mergedInto != nil && (p.Status != nil || p.Priority != nil || p.ProjectID != nil || p.GroupID != nil || p.AssigneeID != nil || len(p.Fields) > 0) {
			return &ErrMerged{Into: *mergedInto}
		}
		before := status
		var snooze *time.Time
		if p.Status != nil {
			if !validStatusKey(*p.Status) {
				return fmt.Errorf("%w: unknown status %q", ErrInvalidPatch, *p.Status)
			}
			key := *p.Status
			base, newID, err := resolveStatus(ctx, tx, key)
			if err != nil {
				return err
			}
			if key != statusKey(status, statusID) {
				changes["status"] = statusWord(ctx, tx, key)
				if newID == nil {
					changes["status"] = base
				}
			}
			p.Status, statusID = &base, newID
			if *p.Status == "snoozed" {
				if p.SnoozedUntil == nil || !p.SnoozedUntil.After(s.now()) {
					return fmt.Errorf("%w: snoozing needs a future snoozed_until", ErrInvalidPatch)
				}
				snooze = p.SnoozedUntil
				changes["snoozed_until"] = snooze
			}
			status = *p.Status
		}
		if p.Priority != nil {
			if !validPriority[*p.Priority] {
				return fmt.Errorf("%w: unknown priority %q", ErrInvalidPatch, *p.Priority)
			}
			if *p.Priority != priority {
				changes["priority"] = *p.Priority
			}
			priority = *p.Priority
		}
		if p.ProjectID != nil || p.GroupID != nil {
			if err := transfer(ctx, tx, id, p.ProjectID, p.GroupID, changes); err != nil {
				return err
			}
		}
		if len(p.Fields) > 0 {
			if err := s.setFields(ctx, tx, id, p.Fields, changes); err != nil {
				return err
			}
		}
		// Required fields must be filled before a ticket is resolved or closed
		// (by a person: rules and auto-resolve do not go through here).
		if (status == "resolved" || status == "closed") && (changes["status"] != nil || changes["fields"] != nil) {
			missing, err := s.missingRequired(ctx, tx, id)
			if err != nil {
				return err
			}
			if len(missing) > 0 {
				return &ErrRequiredFields{Labels: missing}
			}
		}
		_, err := tx.Exec(ctx, `UPDATE tickets SET status=$2, priority=$3, status_id=$6,
			snoozed_until = CASE WHEN $2 = 'snoozed' THEN $4::timestamptz ELSE NULL END,
			unread = coalesce($5::boolean, unread), updated_at=now() WHERE id=$1`, id, status, priority, snooze, p.Unread, statusID)
		if err != nil {
			return err
		}
		// Pause/resume on a status change, and re-time for any other change
		// (priority, project, group, type all pick the policy and targets).
		if err := slaTransition(ctx, tx, id, before, status, s.now()); err != nil {
			return err
		}
		// Tell the customer when a person resolves or closes their ticket
		// (rules and group auto-resolve stay quiet).
		if changes["status"] == "resolved" || (changes["status"] == "closed" && before != "resolved") {
			if err := queueNotice(ctx, tx, id, status); err != nil {
				return err
			}
		}
		if p.AssigneeID != nil {
			if err := s.assign(ctx, tx, id, *p.AssigneeID, changes); err != nil {
				return err
			}
		}
		if len(p.DueAt) > 0 {
			if err := setDue(ctx, tx, id, p.DueAt, changes); err != nil {
				return err
			}
		}
		if p.Source != nil {
			if !ValidSource[*p.Source] {
				return fmt.Errorf("%w: unknown source %q", ErrInvalidPatch, *p.Source)
			}
			tag, err := tx.Exec(ctx, `UPDATE tickets SET source=$2, updated_at=now() WHERE id=$1 AND source <> $2`, id, *p.Source)
			if err != nil {
				return err
			}
			if tag.RowsAffected() > 0 {
				changes["source"] = *p.Source
			}
		}
		if p.ReplyFrom != nil {
			addr := strings.ToLower(strings.TrimSpace(*p.ReplyFrom))
			var mbEmail string
			if err := tx.QueryRow(ctx, `SELECT mb.email FROM tickets t JOIN mailboxes mb ON mb.id = t.mailbox_id WHERE t.id=$1`, id).Scan(&mbEmail); err != nil {
				return err
			}
			if strings.EqualFold(addr, mbEmail) {
				addr = ""
			}
			if addr != "" {
				if err := tx.QueryRow(ctx, `SELECT a.email FROM mailbox_aliases a JOIN tickets t ON t.mailbox_id = a.mailbox_id
					WHERE t.id=$1 AND lower(a.email)=$2`, id, addr).Scan(&addr); err != nil {
					if errors.Is(err, pgx.ErrNoRows) {
						return fmt.Errorf("%w: %s is not an address of this ticket's mailbox", ErrInvalidPatch, *p.ReplyFrom)
					}
					return err
				}
			}
			tag, err := tx.Exec(ctx, `UPDATE tickets SET reply_from=$2, updated_at=now() WHERE id=$1 AND reply_from <> $2`, id, addr)
			if err != nil {
				return err
			}
			if tag.RowsAffected() > 0 {
				shown := addr
				if shown == "" {
					shown = mbEmail
				}
				changes["reply_from"] = shown
			}
		}
		if len(changes) > 0 {
			return activity.Record(ctx, tx, "ticket", id, "updated", changes)
		}
		return nil
	}
}

// SetTag adds or removes a tag and notes it in the ticket's activity (only
// when something actually changed, so repeated calls stay quiet).
func (s *Service) SetTag(ctx context.Context, ticketID, tagID int64, on bool) error {
	return pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		return withEvents(ctx, tx, ticketID, performerOf(ctx), nil, func() error { return setTagTx(ctx, tx, ticketID, tagID, on) })
	})
}

func setTagTx(ctx context.Context, tx pgx.Tx, ticketID, tagID int64, on bool) error {
	{
		q := `DELETE FROM entity_tags WHERE tag_id=$1 AND entity_type='ticket' AND entity_id=$2`
		action := "tag_removed"
		if on {
			q = `INSERT INTO entity_tags (tag_id, entity_type, entity_id)
				SELECT $1, 'ticket', $2 WHERE EXISTS (SELECT 1 FROM tickets WHERE id=$2) ON CONFLICT DO NOTHING`
			action = "tag_added"
		}
		// An unknown tag is the caller's mistake (a missing ticket stays a quiet no-op).
		var known bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM tags WHERE id=$1)`, tagID).Scan(&known); err != nil {
			return err
		}
		if !known {
			return httpx.ErrNotFound
		}
		ct, err := tx.Exec(ctx, q, tagID, ticketID)
		if err != nil || ct.RowsAffected() == 0 {
			return err
		}
		var name string
		if err := tx.QueryRow(ctx, `SELECT name FROM tags WHERE id=$1`, tagID).Scan(&name); err != nil {
			return err
		}
		return activity.Record(ctx, tx, "ticket", ticketID, action, map[string]any{"tag": name})
	}
}

// AttachmentFile resolves an attachment id to its stored blob.
func (s *Service) AttachmentFile(ctx context.Context, id int64) (sha, name, ctype string, err error) {
	err = s.DB.QueryRow(ctx, `SELECT file_sha256, filename, content_type FROM attachments WHERE id=$1`, id).Scan(&sha, &name, &ctype)
	return
}

// transfer moves a ticket between projects and groups inside UpdateTicket's
// transaction and notes what changed (by name) for the activity log.
func transfer(ctx context.Context, tx pgx.Tx, id int64, projectID, groupID *int64, changes map[string]any) error {
	var curProject, curGroup *int64
	if err := tx.QueryRow(ctx, `SELECT project_id, group_id FROM tickets WHERE id=$1`, id).Scan(&curProject, &curGroup); err != nil {
		return err
	}
	newProject, newGroup := curProject, curGroup
	if projectID != nil {
		if *projectID <= 0 {
			return fmt.Errorf("%w: a ticket always belongs to a client", ErrInvalidPatch)
		}
		var name string
		if err := tx.QueryRow(ctx, `SELECT name FROM ticket_projects WHERE id=$1`, *projectID).Scan(&name); err != nil || !access.AllowsIn(ctx, access.Tickets, *projectID) {
			return fmt.Errorf("%w: unknown client", ErrInvalidPatch)
		}
		newProject = projectID
		if changedID(curProject, newProject) {
			changes["project"] = name
		}
	}
	if groupID != nil {
		if *groupID == 0 {
			newGroup = nil
		} else {
			var gp int64
			var name string
			if err := tx.QueryRow(ctx, `SELECT project_id, name FROM ticket_groups WHERE id=$1`, *groupID).Scan(&gp, &name); err != nil || !access.AllowsIn(ctx, access.Tickets, gp) {
				return fmt.Errorf("%w: unknown group", ErrInvalidPatch)
			}
			if projectID != nil && gp != *projectID {
				return fmt.Errorf("%w: that group belongs to another client", ErrInvalidPatch)
			}
			if newProject == nil || *newProject != gp {
				newProject = &gp
				var pname string
				_ = tx.QueryRow(ctx, `SELECT name FROM ticket_projects WHERE id=$1`, gp).Scan(&pname)
				changes["project"] = pname
			}
			newGroup = groupID
			if changedID(curGroup, newGroup) {
				changes["group"] = name
			}
		}
	}
	// A group from the old project does not travel to the new one.
	if newGroup != nil && changedID(curProject, newProject) && (groupID == nil || *groupID == 0) {
		newGroup = nil
	}
	if changedID(curGroup, newGroup) && newGroup == nil {
		changes["group"] = nil
	}
	_, err := tx.Exec(ctx, `UPDATE tickets SET project_id=$2, group_id=$3 WHERE id=$1`, id, newProject, newGroup)
	return err
}

func keep(in []string, ok map[string]bool) []string {
	var out []string
	for _, v := range in {
		if v = strings.TrimSpace(v); ok[v] {
			out = append(out, v)
		}
	}
	return out
}
