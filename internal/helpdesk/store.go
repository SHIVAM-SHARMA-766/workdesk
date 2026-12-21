// Package helpdesk turns mailboxes into tickets: IMAP ingest, threading,
// replies over SMTP, notes, statuses and snoozing.
package helpdesk

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/activity"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/files"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/settings"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/secret"
)

type Service struct {
	DB    *pgxpool.Pool
	Box   *secret.Box
	Files *files.Store
	Now   func() time.Time
	// ProxyKey signs image-proxy URLs (derived from the master key).
	ProxyKey []byte
	// Settings is optional; nil means defaults (images load through the proxy).
	Settings *settings.Store
	// Dialers are swappable for tests (in-memory IMAP, fake SMTP).
	IMAP IMAPDialer
	SMTP SMTPSender
	// Categories reads Gmail tabs during sync; nil picks the real one for Gmail.
	Categories CategoryFunc
	// OnNewTicket runs after a new customer ticket is saved (not automated
	// mail, spam or a backfill); the server uses it to file the requester
	// as a contact.
	OnNewTicket func(ctx context.Context, ticketID int64)
	// PublicURL is the server's address; OAuth sign-ins come back to it.
	PublicURL string
	// OAuthHTTP talks to Google and Microsoft (swappable for tests).
	OAuthHTTP *http.Client
	// presence: who is on which ticket right now (collision detection).
	presence presenceHub
	// tokens: OAuth access tokens by mailbox.
	tokens tokenCache
}

func (s *Service) now() time.Time {
	if s.Now != nil {
		return s.Now()
	}
	return time.Now()
}

type Mailbox struct {
	ID          int64  `json:"id"`
	Email       string `json:"email"`
	DisplayName string `json:"display_name"`
	Color       string `json:"color"`
	IMAPHost    string `json:"imap_host"`
	IMAPPort    int    `json:"imap_port"`
	SMTPHost    string `json:"smtp_host"`
	SMTPPort    int    `json:"smtp_port"`
	Username    string `json:"username"`
	Signature   string `json:"signature"`
	// AgentSignatures adds the sender's own signature to replies.
	AgentSignatures bool   `json:"agent_signatures"`
	Enabled         bool   `json:"enabled"`
	AIEnabled       bool   `json:"ai_enabled"`
	ImportDays      int    `json:"import_days"`
	UIDValidity     int64  `json:"-"`
	LastUID         int64  `json:"-"`
	SentFolder      string `json:"sent_folder"`
	ProjectID       *int64 `json:"project_id"`
	// AuthMethod: how it signs in: "password" (an app password), or
	// "google" / "microsoft" (OAuth; see oauth.go).
	AuthMethod string `json:"auth_method"`

	SentUIDValidity int64      `json:"-"`
	SentLastUID     int64      `json:"-"`
	LastSyncAt      *time.Time `json:"last_sync_at"`
	LastError       string     `json:"last_error"`
	CreatedAt       time.Time  `json:"created_at"`
	// Aliases: other addresses that deliver here (see aliases.go).
	Aliases []Alias `json:"aliases"`
	// Routing: group, priority, agent and tags of its new tickets.
	Routing Routing `json:"routing"`

	passwordEnc []byte
}

const mailboxCols = `id, email, display_name, color, imap_host, imap_port, smtp_host, smtp_port, username, signature,
	enabled, ai_enabled, import_days, uidvalidity, last_uid, last_sync_at, last_error, created_at, password_enc,
	sent_folder, sent_uidvalidity, sent_last_uid, project_id, agent_signatures, auth_method, routing`

func scanMailbox(row pgx.Row) (*Mailbox, error) {
	var m Mailbox
	err := row.Scan(&m.ID, &m.Email, &m.DisplayName, &m.Color, &m.IMAPHost, &m.IMAPPort, &m.SMTPHost, &m.SMTPPort,
		&m.Username, &m.Signature, &m.Enabled, &m.AIEnabled, &m.ImportDays, &m.UIDValidity, &m.LastUID,
		&m.LastSyncAt, &m.LastError, &m.CreatedAt, &m.passwordEnc, &m.SentFolder, &m.SentUIDValidity, &m.SentLastUID, &m.ProjectID, &m.AgentSignatures, &m.AuthMethod, &m.Routing)
	m.Routing.TagIDs = append([]int64{}, m.Routing.TagIDs...)
	return &m, err
}

func passwordAAD(email string) []byte { return []byte("mailbox-password:" + strings.ToLower(email)) }

// password is what the mailbox signs in to IMAP and SMTP with: its app
// password, or for an OAuth mailbox a current access token.
func (s *Service) password(ctx context.Context, m *Mailbox) (string, error) {
	pt, err := s.Box.Open(m.passwordEnc, passwordAAD(m.Email))
	if err != nil {
		return "", fmt.Errorf("decrypt mailbox password: %w", err)
	}
	if m.oauth() {
		return s.accessToken(ctx, m, string(pt))
	}
	return string(pt), nil
}

func (s *Service) Mailboxes(ctx context.Context) ([]*Mailbox, error) {
	// People limited to some projects see only the mailboxes feeding them.
	rows, err := s.DB.Query(ctx, `SELECT `+mailboxCols+` FROM mailboxes WHERE ($1::bigint[] IS NULL OR project_id = ANY($1)) ORDER BY id`, scopeArg(ctx))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []*Mailbox
	for rows.Next() {
		m, err := scanMailbox(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, m)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	rows.Close()
	if err := withAliases(ctx, s.DB, out...); err != nil {
		return nil, err
	}
	return out, nil
}

func (s *Service) Mailbox(ctx context.Context, id int64) (*Mailbox, error) {
	m, err := scanMailbox(s.DB.QueryRow(ctx, `SELECT `+mailboxCols+` FROM mailboxes WHERE id=$1`, id))
	if err != nil {
		return nil, err
	}
	if err := withAliases(ctx, s.DB, m); err != nil {
		return nil, err
	}
	return m, nil
}

type MailboxInput struct {
	Email       string  `json:"email"`
	DisplayName string  `json:"display_name"`
	Color       string  `json:"color"`
	Password    *string `json:"password"` // app password; nil on update = keep
	IMAPHost    string  `json:"imap_host"`
	IMAPPort    int     `json:"imap_port"`
	SMTPHost    string  `json:"smtp_host"`
	SMTPPort    int     `json:"smtp_port"`
	Username    string  `json:"username"`
	Signature   string  `json:"signature"`
	// AgentSignatures: nil keeps it (on by default for a new mailbox).
	AgentSignatures *bool `json:"agent_signatures"`
	Enabled         *bool `json:"enabled"`
	AIEnabled       *bool `json:"ai_enabled"`
	ImportDays      int   `json:"import_days"`
	// ProjectID: on create, nil/0 makes a new project named after the mailbox;
	// on update, nil keeps it and a new id moves the mailbox's tickets along.
	ProjectID *int64 `json:"project_id"`
	// Aliases replaces the mailbox's aliases; nil keeps them.
	Aliases *[]Alias `json:"aliases"`
	// Routing: nil keeps it (its group is dropped when the client changes).
	Routing *Routing `json:"routing"`
	// AuthMethod "password" with a Password switches an OAuth mailbox back
	// to an app password (OAuth itself is set by signing in, see oauth.go).
	AuthMethod string `json:"auth_method"`
}

func (in *MailboxInput) normalise() error {
	in.Email = strings.ToLower(strings.TrimSpace(in.Email))
	if !strings.Contains(in.Email, "@") {
		return errors.New("a valid email is required")
	}
	if len([]rune(in.Signature)) > maxSignature {
		return errors.New("the signature is too long (2,000 characters at most)")
	}
	if in.Username == "" {
		in.Username = in.Email
	}
	if in.IMAPHost == "" {
		in.IMAPHost = "imap.gmail.com"
	}
	if in.IMAPPort == 0 {
		in.IMAPPort = 993
	}
	if in.SMTPHost == "" {
		in.SMTPHost = "smtp.gmail.com"
	}
	if in.SMTPPort == 0 {
		in.SMTPPort = 587
	}
	if in.Color == "" {
		in.Color = "#6366f1"
	}
	if in.ImportDays <= 0 || in.ImportDays > 365 {
		in.ImportDays = 14
	}
	if in.Aliases != nil {
		list, err := normaliseAliases(in.Email, *in.Aliases)
		if err != nil {
			return err
		}
		in.Aliases = &list
	}
	if in.Password != nil {
		// Google shows app passwords as "abcd efgh ijkl mnop".
		p := strings.ReplaceAll(strings.TrimSpace(*in.Password), " ", "")
		in.Password = &p
	}
	return nil
}

func (s *Service) CreateMailbox(ctx context.Context, in MailboxInput) (*Mailbox, error) {
	if err := in.normalise(); err != nil {
		return nil, err
	}
	if in.Password == nil || *in.Password == "" {
		return nil, errors.New("app password is required")
	}
	enc, err := s.Box.Seal([]byte(*in.Password), passwordAAD(in.Email))
	if err != nil {
		return nil, err
	}
	return s.insertMailbox(ctx, in, enc, "password")
}

// insertMailbox stores a new mailbox whose secret (app password or refresh
// token, already sealed) signs in the given way.
func (s *Service) insertMailbox(ctx context.Context, in MailboxInput, enc []byte, method string) (*Mailbox, error) {
	enabled, ai := true, false
	if in.Enabled != nil {
		enabled = *in.Enabled
	}
	if in.AIEnabled != nil {
		ai = *in.AIEnabled
	}
	var m *Mailbox
	err := pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		var pid int64
		if in.ProjectID != nil && *in.ProjectID > 0 {
			pid = *in.ProjectID
			if err := tx.QueryRow(ctx, `SELECT id FROM ticket_projects WHERE id=$1`, pid).Scan(&pid); err != nil {
				return badRequest("That client does not exist.")
			}
		} else {
			name := in.DisplayName
			if name == "" {
				name = strings.SplitN(in.Email, "@", 2)[0]
			}
			var err error
			if pid, err = createProject(ctx, tx, name, "", in.Color); err != nil {
				return err
			}
		}
		var err error
		route := Routing{}
		if in.Routing != nil {
			route = *in.Routing
		}
		if err := route.check(ctx, tx, in.Email, &pid); err != nil {
			return err
		}
		m, err = scanMailbox(tx.QueryRow(ctx, `INSERT INTO mailboxes
			(email, display_name, color, imap_host, imap_port, smtp_host, smtp_port, username, password_enc, signature, enabled, ai_enabled, import_days, project_id, agent_signatures, auth_method, routing)
			VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) RETURNING `+mailboxCols,
			in.Email, in.DisplayName, in.Color, in.IMAPHost, in.IMAPPort, in.SMTPHost, in.SMTPPort, in.Username, enc,
			in.Signature, enabled, ai, in.ImportDays, pid, in.AgentSignatures == nil || *in.AgentSignatures, method, route))
		if err != nil || in.Aliases == nil {
			return err
		}
		return saveAliases(ctx, tx, m.ID, &pid, *in.Aliases)
	})
	if err != nil {
		return nil, err
	}
	if err := withAliases(ctx, s.DB, m); err != nil {
		return nil, err
	}
	_ = activity.Record(ctx, s.DB, "mailbox", m.ID, "created", map[string]any{"email": m.Email})
	return m, nil
}

func (s *Service) UpdateMailbox(ctx context.Context, id int64, in MailboxInput) (*Mailbox, error) {
	cur, err := s.Mailbox(ctx, id)
	if err != nil {
		return nil, err
	}
	if in.Email == "" {
		in.Email = cur.Email
	}
	if err := in.normalise(); err != nil {
		return nil, err
	}
	enc, method := cur.passwordEnc, cur.AuthMethod
	switch {
	case in.Password != nil && *in.Password != "" && cur.oauth() && in.AuthMethod != "password":
		return nil, errors.New("this mailbox signs in with its " + oauthLabel[cur.AuthMethod] + " account; sign in again instead of entering a password")
	case in.Password != nil && *in.Password != "":
		method = "password"
		if enc, err = s.Box.Seal([]byte(*in.Password), passwordAAD(in.Email)); err != nil {
			return nil, err
		}
	case !strings.EqualFold(in.Email, cur.Email):
		return nil, errors.New("changing the email needs the app password again")
	}
	enabled, ai, agentSig := cur.Enabled, cur.AIEnabled, cur.AgentSignatures
	if in.AgentSignatures != nil {
		agentSig = *in.AgentSignatures
	}
	if in.Enabled != nil {
		enabled = *in.Enabled
	}
	if in.AIEnabled != nil {
		ai = *in.AIEnabled
	}
	pid := cur.ProjectID
	if in.ProjectID != nil {
		pid = in.ProjectID
		if *pid <= 0 {
			pid = nil
		}
	}
	var m *Mailbox
	err = pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		if pid != nil {
			if err := tx.QueryRow(ctx, `SELECT id FROM ticket_projects WHERE id=$1`, *pid).Scan(new(int64)); err != nil {
				return badRequest("That client does not exist.")
			}
		}
		route := cur.Routing
		if in.Routing != nil {
			route = *in.Routing
			if err := route.check(ctx, tx, in.Email, pid); err != nil {
				return err
			}
		} else if changedID(cur.ProjectID, pid) {
			route.GroupID = nil
		}
		var err error
		m, err = scanMailbox(tx.QueryRow(ctx, `UPDATE mailboxes SET email=$2, display_name=$3, color=$4, imap_host=$5, imap_port=$6,
			smtp_host=$7, smtp_port=$8, username=$9, password_enc=$10, signature=$11, enabled=$12, ai_enabled=$13, import_days=$14,
			project_id=$15, agent_signatures=$16, auth_method=$17, routing=$18, last_error = CASE WHEN $10 <> password_enc THEN '' ELSE last_error END
			WHERE id=$1 RETURNING `+mailboxCols,
			id, in.Email, in.DisplayName, in.Color, in.IMAPHost, in.IMAPPort, in.SMTPHost, in.SMTPPort, in.Username, enc,
			in.Signature, enabled, ai, in.ImportDays, pid, agentSig, method, route))
		if err != nil {
			return err
		}
		if in.Aliases != nil {
			if err := saveAliases(ctx, tx, id, pid, *in.Aliases); err != nil {
				return err
			}
		}
		if !changedID(cur.ProjectID, pid) {
			return nil
		}
		// Tickets that still sit in the old project (never transferred) follow the mailbox.
		_, err = tx.Exec(ctx, `UPDATE tickets SET project_id=$2, group_id=NULL, updated_at=now()
			WHERE mailbox_id=$1 AND (project_id IS NULL OR project_id IS NOT DISTINCT FROM $3)`, id, pid, cur.ProjectID)
		return err
	})
	if err != nil {
		return nil, err
	}
	if err := withAliases(ctx, s.DB, m); err != nil {
		return nil, err
	}
	s.tokens.drop(id)
	_ = activity.Record(ctx, s.DB, "mailbox", id, "updated", nil)
	return m, nil
}

func (s *Service) DeleteMailbox(ctx context.Context, id int64) error {
	tag, err := s.DB.Exec(ctx, `DELETE FROM mailboxes WHERE id=$1`, id)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return pgx.ErrNoRows
	}
	return activity.Record(ctx, s.DB, "mailbox", id, "deleted", nil)
}

// IngestResult describes what happened to one fetched message.
type IngestResult struct {
	TicketID  int64
	MessageID int64
	Created   bool // new ticket
	Duplicate bool
	Skipped   bool // OnlyExisting and no matching ticket
}

type IngestOptions struct {
	// OnlyExisting attaches the message only if it threads into a known ticket.
	OnlyExisting bool
	// Category is the Gmail tab of this message (empty = Primary or unknown).
	Category string
}

func threadCandidates(p *Parsed) []string {
	c := append([]string{}, p.Refs...)
	if p.InReplyTo != "" {
		c = append(c, p.InReplyTo)
	}
	return c
}

// Ingest stores one raw message into the right ticket (threading by
// In-Reply-To/References), creating or reopening tickets as needed.
func (s *Service) Ingest(ctx context.Context, mb *Mailbox, uid int64, raw []byte, opts IngestOptions) (*IngestResult, error) {
	p, err := Parse(raw)
	if err != nil {
		return nil, err
	}
	p.Category = opts.Category
	if opts.OnlyExisting {
		// Decide before storing attachments, so skipped mail leaves no files behind.
		var known bool
		if err := s.DB.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM messages WHERE mailbox_id=$1 AND message_id = ANY($2))`,
			mb.ID, append(threadCandidates(p), p.MessageID)).Scan(&known); err != nil {
			return nil, err
		}
		if !known {
			return &IngestResult{Skipped: true}, nil
		}
	}
	// Store attachment bytes first (idempotent, content-addressed) so the
	// transaction below stays short.
	type stored struct {
		Part
		sha  string
		size int64
	}
	var atts []stored
	for _, a := range p.Attachments {
		sha, n, err := s.Files.Put(ctx, s.DB, bytes.NewReader(a.Data), maxPartSize)
		if err != nil {
			return nil, fmt.Errorf("store attachment: %w", err)
		}
		atts = append(atts, stored{a, sha, n})
	}

	direction := "in"
	if mb.owns(p.From.Email) {
		direction = "out" // sent from Gmail directly (as the mailbox or an alias), or a copy of our own reply
	}
	res := &IngestResult{}
	err = pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		var exists bool
		// Mail of a ticket removed on purpose (forgotten_messages) counts as seen.
		if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM messages WHERE mailbox_id=$1 AND message_id=$2)
			OR EXISTS (SELECT 1 FROM forgotten_messages WHERE mailbox_id=$1 AND message_id=$2)`,
			mb.ID, p.MessageID).Scan(&exists); err != nil {
			return err
		}
		if exists {
			res.Duplicate = true
			return nil
		}

		candidates := threadCandidates(p)
		bounce := direction == "in" && p.Bounce != nil
		if bounce {
			// A bounce names the mail it failed to deliver; thread it there.
			candidates = append(candidates, p.Bounce.Original...)
		}
		var ticketID int64
		var parentKind string
		if len(candidates) > 0 {
			// A reply to a ticket in Trash starts a new ticket, as after it is deleted for good.
			// Mail of another mailbox only counts on a ticket this one has mail
			// on too: two merged into one.
			err := tx.QueryRow(ctx, `SELECT m.ticket_id, m.kind FROM messages m JOIN tickets t ON t.id = m.ticket_id
				WHERE m.message_id = ANY($2) AND t.deleted_at IS NULL
				  AND (m.mailbox_id=$1 OR EXISTS (SELECT 1 FROM messages x WHERE x.ticket_id = m.ticket_id AND x.mailbox_id=$1))
				ORDER BY m.mailbox_id=$1 DESC, m.sent_at DESC LIMIT 1`, mb.ID, candidates).Scan(&ticketID, &parentKind)
			if err != nil && !errors.Is(err, pgx.ErrNoRows) {
				return err
			}
		}
		if ticketID != 0 {
			// On a merged ticket, an email sent to both mailboxes is one email:
			// the copy that arrives second is dropped.
			if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM messages WHERE ticket_id=$1 AND message_id=$2 AND lower(from_email)=lower($3))`,
				ticketID, p.MessageID, p.From.Email).Scan(&exists); err != nil {
				return err
			}
			if exists {
				res.Duplicate = true
				return nil
			}
		}
		// An answer to something we forwarded (from someone other than the
		// requester) is news for the team, not a customer reply.
		fwdReply := false
		if ticketID != 0 && direction == "in" && !bounce && (parentKind == "forward" || parentKind == "forward_reply") {
			var req string
			if err := tx.QueryRow(ctx, `SELECT lower(requester_email) FROM tickets WHERE id=$1`, ticketID).Scan(&req); err != nil {
				return err
			}
			fwdReply = !strings.EqualFold(p.From.Email, req)
		}

		if ticketID == 0 && opts.OnlyExisting {
			res.Skipped = true
			return nil
		}
		// New mail from a blocked sender arrives already marked as spam:
		// read, with no rules, SLA clocks, notifications or acknowledgement.
		var blocked *BlockedSender
		if ticketID == 0 && direction == "in" && !bounce {
			var err error
			if blocked, err = blockFor(ctx, tx, p.From.Email); err != nil {
				return err
			}
		}
		oldStatus := "" // "" = the ticket is new
		if ticketID != 0 {
			if err := tx.QueryRow(ctx, `SELECT status FROM tickets WHERE id=$1`, ticketID).Scan(&oldStatus); err != nil {
				return err
			}
		}
		if ticketID == 0 {
			req := p.From
			if direction == "out" && len(p.To) > 0 {
				req = p.To[0]
			} else if len(p.ReplyTo) > 0 {
				req = Address{Name: p.From.Name, Email: p.ReplyTo[0].Email}
			}
			status := "new"
			if direction == "out" {
				status = "pending"
			}
			if blocked != nil {
				status = "spam"
			}
			// Gmail's Promotions/Social/Updates/Forums tabs count as automated mail.
			source := "email"
			if direction == "out" {
				source = "outbound"
			}
			// Mail to (or sent from) an alias belongs to the alias's client
			// and is answered from it.
			al := mb.aliasFor(p)
			if direction == "out" {
				al = mb.alias(p.From.Email)
			}
			project, replyFrom := mb.ProjectID, ""
			if al != nil {
				replyFrom = al.Email
				if al.ProjectID != nil {
					project = al.ProjectID
				}
			}
			if err := tx.QueryRow(ctx, `INSERT INTO tickets (mailbox_id, subject, requester_email, requester_name, status,
				automated, unread, last_message_at, created_at, project_id, category, source, reply_from) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$8,$9,$10,$11,$12) RETURNING id`,
				mb.ID, p.Subject, req.Email, req.Name, status, p.AutoSubmitted || p.Category != "" || bounce, direction == "in", p.Date, project, p.Category, source, replyFrom).Scan(&ticketID); err != nil {
				return err
			}
			res.Created = true
		}

		to, _ := json.Marshal(nonNil(p.To))
		cc, _ := json.Marshal(nonNil(p.Cc))
		kind := ""
		var bounceJ []byte
		if bounce {
			kind = "bounce"
			bounceJ, _ = json.Marshal(p.Bounce)
		}
		if fwdReply {
			kind = "forward_reply"
		}
		var msgID int64
		if err := tx.QueryRow(ctx, `INSERT INTO messages (ticket_id, mailbox_id, direction, message_id, in_reply_to, refs,
			from_email, from_name, to_addrs, cc_addrs, subject, text_body, html_body, has_remote_images, auto_submitted, imap_uid, sent_at,
			gmail_category, list_unsubscribe, list_unsubscribe_post, kind, bounce)
			VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22) RETURNING id`,
			ticketID, mb.ID, direction, p.MessageID, p.InReplyTo, nonNilS(p.Refs), p.From.Email, p.From.Name, to, cc,
			p.Subject, p.Text, p.HTML, p.RemoteImages, p.AutoSubmitted, nullUID(uid), p.Date,
			p.Category, p.ListUnsubscribe, p.ListUnsubscribePost, kind, bounceJ).Scan(&msgID); err != nil {
			return err
		}
		for _, a := range atts {
			if _, err := tx.Exec(ctx, `INSERT INTO attachments (message_id, file_sha256, filename, content_type, content_id, inline, size)
				VALUES ($1,$2,$3,$4,$5,$6,$7)`, msgID, a.sha, a.Filename, a.ContentType, a.ContentID, a.Inline, a.size); err != nil {
				return err
			}
		}

		if bounce && !res.Created {
			// A delivery failure is news for the agent, not a customer reply:
			// no reopen, no rules, no SLA change.
			if _, err := tx.Exec(ctx, `UPDATE tickets SET message_count = message_count + 1, unread = true,
				last_message_at = GREATEST(last_message_at, $2), updated_at = now() WHERE id=$1`, ticketID, p.Date); err != nil {
				return err
			}
			if err := recordBounce(ctx, tx, p.Bounce, ticketID, p.Date); err != nil {
				return err
			}
			res.TicketID, res.MessageID = ticketID, msgID
			return activity.Record(ctx, tx, "ticket", ticketID, "delivery_failed", map[string]any{
				"to": p.Bounce.Recipients, "reason": p.Bounce.Reason, "status": p.Bounce.Status, "permanent": p.Bounce.Permanent})
		}
		if bounce {
			if err := recordBounce(ctx, tx, p.Bounce, 0, p.Date); err != nil {
				return err
			}
		}
		if fwdReply {
			// Unread and in the conversation; status, SLA, rules and the
			// customer's acknowledgement are left alone.
			if _, err := tx.Exec(ctx, `UPDATE tickets SET message_count = message_count + 1, unread = true,
				last_message_at = GREATEST(last_message_at, $2), updated_at = now() WHERE id=$1`, ticketID, p.Date); err != nil {
				return err
			}
			who := p.From.Name
			if who == "" {
				who = p.From.Email
			}
			if s.now().Sub(p.Date) < ackMaxAge {
				if err := s.notifyForwardReply(ctx, tx, ticketID, who); err != nil {
					return err
				}
			}
			res.TicketID, res.MessageID = ticketID, msgID
			return activity.Record(ctx, tx, "ticket", ticketID, "forward_replied", map[string]any{"from": p.From.Email})
		}
		// New mail on an archived ticket brings it back to the live lists.
		if !res.Created {
			if err := unarchiveForMail(ctx, tx, ticketID); err != nil {
				return err
			}
		}
		// A customer reply on a live conversation raises update-rule events
		// (not mail brought in by a backfill).
		var before *ticketState
		if direction == "in" && !res.Created && s.now().Sub(p.Date) < ackMaxAge {
			st, err := snapshot(ctx, tx, ticketID)
			if err != nil {
				return err
			}
			before = &st
		}
		// Inbound mail reopens resolved/pending/snoozed tickets; outbound marks them pending.
		if direction == "in" {
			_, err = tx.Exec(ctx, `UPDATE tickets SET message_count = message_count + 1, unread = true,
				last_message_at = GREATEST(last_message_at, $2), last_inbound_at = GREATEST(coalesce(last_inbound_at, $2), $2),
				status = CASE WHEN status IN ('resolved','closed','pending','snoozed') THEN 'open' ELSE status END,
				snoozed_until = NULL, follow_up_at = NULL,
				updated_at = now() WHERE id=$1`, ticketID, p.Date)
		} else {
			_, err = tx.Exec(ctx, `UPDATE tickets SET message_count = message_count + 1,
				last_message_at = GREATEST(last_message_at, $2), last_outbound_at = GREATEST(coalesce(last_outbound_at, $2), $2),
				updated_at = now() WHERE id=$1`, ticketID, p.Date)
		}
		if err != nil {
			return err
		}
		// SLA: account for a reopen first, then rules (which may change status,
		// priority or group), then start or stop the clocks for this message.
		var cur string
		if err := tx.QueryRow(ctx, `SELECT status FROM tickets WHERE id=$1`, ticketID).Scan(&cur); err != nil {
			return err
		}
		if err := slaTransition(ctx, tx, ticketID, oldStatus, cur, s.now()); err != nil {
			return err
		}
		if blocked != nil {
			if _, err := tx.Exec(ctx, `UPDATE tickets SET unread = false WHERE id=$1`, ticketID); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, `UPDATE blocked_senders SET hits = hits + 1, last_hit_at = now() WHERE id=$1`, blocked.ID); err != nil {
				return err
			}
			res.TicketID, res.MessageID = ticketID, msgID
			return activity.Record(ctx, tx, "ticket", ticketID, "created", map[string]any{"from": p.From.Email, "direction": direction, "blocked": blocked.Pattern})
		}
		if direction == "in" {
			// The address's own routing first, so rules have the last word;
			// its agent only for new mail (not an import) no rule assigned.
			var route Routing
			address := mb.Email
			if res.Created && !bounce {
				al := mb.aliasFor(p)
				if al != nil {
					address = al.Email
				}
				route = mb.routeFor(al)
				if err := route.place(ctx, tx, ticketID, address); err != nil {
					return err
				}
			}
			if err := applyRules(ctx, tx, mb, ticketID, p, res.Created); err != nil {
				return err
			}
			if s.now().Sub(p.Date) < ackMaxAge {
				if err := route.assign(ctx, tx, ticketID, address); err != nil {
					return err
				}
			}
			if err := slaInbound(ctx, tx, ticketID, p.Date, res.Created); err != nil {
				return err
			}
		} else if res.Created {
			if err := slaNewOutboundTicket(ctx, tx, ticketID, p.Date); err != nil {
				return err
			}
		} else if err := slaOutbound(ctx, tx, ticketID, p.Date); err != nil {
			return err
		}
		if direction == "in" && !bounce {
			if err := s.notifyInbound(ctx, tx, ticketID, p, res.Created); err != nil {
				return err
			}
		}
		if before != nil {
			after, err := snapshot(ctx, tx, ticketID)
			if err != nil {
				return err
			}
			if err := runUpdateRules(ctx, tx, ticketID, "customer", append(before.events(after), Event{Type: "customer_replied"})); err != nil {
				return err
			}
			if !bounce {
				final, err := snapshot(ctx, tx, ticketID)
				if err != nil {
					return err
				}
				who := p.From.Name
				if who == "" {
					who = p.From.Email
				}
				if err := notifyWatchers(ctx, tx, ticketID, append(before.events(final), Event{Type: "customer_replied"}), who); err != nil {
					return err
				}
			}
		}
		// Acknowledge new customer mail; skip old mail brought in by a backfill
		// and anything sent before the mailbox was connected.
		if direction == "in" && res.Created && !bounce && s.now().Sub(p.Date) < ackMaxAge && p.Date.After(mb.CreatedAt.Add(-ackGrace)) {
			if err := queueNotice(ctx, tx, ticketID, "ack"); err != nil {
				return err
			}
		}
		res.TicketID, res.MessageID = ticketID, msgID
		action := "message_received"
		if res.Created {
			action = "created"
		}
		return activity.Record(ctx, tx, "ticket", ticketID, action, map[string]any{"from": p.From.Email, "direction": direction})
	})
	if err == nil && res.Created && direction == "in" && s.OnNewTicket != nil && s.now().Sub(p.Date) < ackMaxAge {
		var skip bool
		if qerr := s.DB.QueryRow(ctx, `SELECT automated OR status = 'spam' FROM tickets WHERE id=$1`, res.TicketID).Scan(&skip); qerr == nil && !skip {
			s.OnNewTicket(ctx, res.TicketID)
		}
	}
	return res, err
}

func nonNil(a []Address) []Address {
	if a == nil {
		return []Address{}
	}
	return a
}

func nonNilS(a []string) []string {
	if a == nil {
		return []string{}
	}
	return a
}

func nullUID(uid int64) *int64 {
	if uid <= 0 {
		return nil
	}
	return &uid
}

// WakeSnoozed reopens tickets whose snooze time has passed.
func (s *Service) WakeSnoozed(ctx context.Context) (int64, error) {
	rows, err := s.DB.Query(ctx, `UPDATE tickets SET status='open', unread=true, snoozed_until=NULL, updated_at=now()
		WHERE status='snoozed' AND snoozed_until <= $1 AND deleted_at IS NULL RETURNING id`, s.now())
	if err != nil {
		return 0, err
	}
	ids, err := pgx.CollectRows(rows, pgx.RowTo[int64])
	if err != nil {
		return 0, err
	}
	for _, id := range ids {
		_ = pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error { return slaTransition(ctx, tx, id, "snoozed", "open", s.now()) })
		_ = activity.Record(ctx, s.DB, "ticket", id, "snooze_ended", nil)
	}
	return int64(len(ids)), nil
}

// DueFollowUps reopens tickets where we asked to be reminded and the other
// side has not replied since. (An inbound reply clears follow_up_at.)
func (s *Service) DueFollowUps(ctx context.Context) (int64, error) {
	rows, err := s.DB.Query(ctx, `WITH due AS (SELECT id, status FROM tickets WHERE follow_up_at <= $1 AND deleted_at IS NULL FOR UPDATE)
		UPDATE tickets t SET status='open', unread=true, follow_up_at=NULL, snoozed_until=NULL, updated_at=now()
		FROM due WHERE t.id = due.id RETURNING t.id, due.status`, s.now())
	if err != nil {
		return 0, err
	}
	type was struct {
		id     int64
		status string
	}
	hits, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (was, error) { var w was; err := r.Scan(&w.id, &w.status); return w, err })
	if err != nil {
		return 0, err
	}
	ids := make([]int64, len(hits))
	for i, h := range hits {
		ids[i] = h.id
		_ = pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error { return slaTransition(ctx, tx, h.id, h.status, "open", s.now()) })
	}
	for _, id := range ids {
		_ = activity.Record(ctx, s.DB, "ticket", id, "follow_up_due", nil)
	}
	return int64(len(ids)), nil
}

func changedID(a, b *int64) bool {
	if a == nil || b == nil {
		return a != b
	}
	return *a != *b
}

var keyStrip = regexp.MustCompile(`[^A-Z0-9]`)

// createProject makes a ticket project (not a board project), picking a
// free key from the name ("dev2ops Support" -> DEV2OPS, then DEV2OPS2…).
func createProject(ctx context.Context, tx pgx.Tx, name, desc, color string) (int64, error) {
	name = strings.TrimSpace(name)
	if r := []rune(name); len(r) > 100 {
		name = string(r[:100])
	}
	if name == "" {
		name = "Inbox"
	}
	if color == "" || !regexp.MustCompile(`^#[0-9a-fA-F]{6}$`).MatchString(color) {
		color = "#6366f1"
	}
	base := keyStrip.ReplaceAllString(strings.ToUpper(strings.Fields(name + " X")[0]), "")
	if base == "" || base[0] < 'A' || base[0] > 'Z' {
		base = "P" + base
	}
	if len(base) > 8 {
		base = base[:8]
	}
	if len(base) < 2 {
		base += "X"
	}
	key := base
	for i := 2; ; i++ {
		var taken bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM ticket_projects WHERE key=$1)`, key).Scan(&taken); err != nil {
			return 0, err
		}
		if !taken {
			break
		}
		key = base + strconv.Itoa(i)
	}
	var id int64
	err := tx.QueryRow(ctx, `INSERT INTO ticket_projects (key, name, description, color) VALUES ($1,$2,$3,$4) RETURNING id`,
		key, name, desc, color).Scan(&id)
	return id, err
}
