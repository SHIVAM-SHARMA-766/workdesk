package helpdesk

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/activity"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/notify"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/httpx"
)

// ForwardInput sends one message of a ticket on to someone outside the
// conversation (a vendor, another team). It is not a reply: status, SLA
// and follow-up stay as they are. Their answer threads back into the ticket
// as a "forward_reply".
type ForwardInput struct {
	MessageID int64    `json:"message_id"` // 0 = the newest email on the ticket
	To        []string `json:"to"`
	Cc        []string `json:"cc"`
	Bcc       []string `json:"bcc"`
	Subject   string   `json:"subject"` // default "Fwd: <subject>"
	Body      string   `json:"body"`    // the agent's words above the forwarded message
	// IncludeAttachments sends the message's own files along.
	IncludeAttachments bool    `json:"include_attachments"`
	AttachmentIDs      []int64 `json:"attachment_ids"`
	SendToBounced      bool    `json:"send_to_bounced"`
}

func forwardSubject(s string) string {
	l := strings.ToLower(strings.TrimSpace(s))
	if strings.HasPrefix(l, "fwd:") || strings.HasPrefix(l, "fw:") {
		return s
	}
	if s == "" {
		return "Fwd: (no subject)"
	}
	return "Fwd: " + s
}

func addrLine(list []Address) string {
	parts := make([]string, 0, len(list))
	for _, a := range list {
		if a.Name != "" {
			parts = append(parts, fmt.Sprintf("%s <%s>", a.Name, a.Email))
		} else {
			parts = append(parts, a.Email)
		}
	}
	return strings.Join(parts, ", ")
}

// Forward sends a message of the ticket on, quoted under the agent's words.
func (s *Service) Forward(ctx context.Context, ticketID int64, in ForwardInput) (*Message, error) {
	if err := notMerged(ctx, s.DB, ticketID); err != nil {
		return nil, err
	}
	var mailboxID int64
	var subject, replyFrom string
	if err := s.DB.QueryRow(ctx, `SELECT mailbox_id, subject, reply_from FROM tickets WHERE id=$1`, ticketID).Scan(&mailboxID, &subject, &replyFrom); err != nil {
		return nil, err
	}
	// The message to forward: a real email of this ticket (not a note or a
	// delivery report).
	var srcID int64
	err := s.DB.QueryRow(ctx, `SELECT id FROM messages WHERE ticket_id=$1 AND direction IN ('in','out') AND kind <> 'bounce'
		AND ($2::bigint = 0 OR id = $2) ORDER BY sent_at DESC, id DESC LIMIT 1`, ticketID, in.MessageID).Scan(&srcID)
	if errors.Is(err, pgx.ErrNoRows) {
		if in.MessageID != 0 {
			return nil, badRequest("That message is not an email on this ticket.")
		}
		return nil, badRequest("This ticket has no email to forward.")
	}
	if err != nil {
		return nil, err
	}
	src, err := s.message(ctx, srcID)
	if err != nil {
		return nil, err
	}
	to, err := parseAddrs(in.To)
	if err != nil {
		return nil, err
	}
	if len(to) == 0 {
		return nil, badRequest("Add at least one address to forward to.")
	}
	cc, err := parseAddrs(in.Cc)
	if err != nil {
		return nil, err
	}
	bcc, err := parseAddrs(in.Bcc)
	if err != nil {
		return nil, err
	}
	mb, err := s.Mailbox(ctx, mailboxID)
	if err != nil {
		return nil, err
	}
	flagged, err := s.checkBounced(ctx, in.SendToBounced, to, cc, bcc)
	if err != nil {
		return nil, err
	}
	var files []Upload
	if in.IncludeAttachments {
		rows, err := s.DB.Query(ctx, `SELECT filename, content_type, size, file_sha256 FROM attachments WHERE message_id=$1 AND NOT inline ORDER BY id`, srcID)
		if err != nil {
			return nil, err
		}
		files, err = pgx.CollectRows(rows, func(r pgx.CollectableRow) (Upload, error) {
			var u Upload
			err := r.Scan(&u.Filename, &u.ContentType, &u.Size, &u.sha)
			return u, err
		})
		if err != nil {
			return nil, err
		}
	}

	// The forwarded message, quoted the way mail clients do.
	from := src.FromEmail
	if src.FromName != "" {
		from = fmt.Sprintf("%s <%s>", src.FromName, src.FromEmail)
	}
	var b strings.Builder
	b.WriteString("---------- Forwarded message ---------\n")
	fmt.Fprintf(&b, "From: %s\nDate: %s\nSubject: %s\n", from, src.SentAt.UTC().Format("Mon, 2 Jan 2006 at 15:04 MST"), src.Subject)
	if len(src.To) > 0 {
		fmt.Fprintf(&b, "To: %s\n", addrLine(src.To))
	}
	if len(src.Cc) > 0 {
		fmt.Fprintf(&b, "Cc: %s\n", addrLine(src.Cc))
	}
	b.WriteString("\n" + strings.TrimSpace(src.Text))
	subj := strings.TrimSpace(in.Subject)
	if subj == "" {
		subj = forwardSubject(subject)
	}
	if len([]rune(subj)) > 300 {
		return nil, badRequest("The subject is too long.")
	}
	sm, err := s.send(ctx, outgoing{mb: mb, from: mb.fromAddress(replyFrom), to: to, cc: cc, bcc: bcc, subject: subj, body: in.Body, markdown: true, tail: b.String(),
		attachmentIDs: in.AttachmentIDs, files: files, byAgent: true})
	if err != nil {
		return nil, err
	}
	var id int64
	err = pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		var err error
		if id, err = recordOutbound(ctx, tx, ticketID, mb, sm); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE messages SET kind='forward' WHERE id=$1`, id); err != nil {
			return err
		}
		// Part of the conversation, but not an answer to the customer:
		// status, SLA, follow-up and "last replied" stay as they are.
		if _, err := tx.Exec(ctx, `UPDATE tickets SET message_count = message_count + 1, last_message_at = GREATEST(last_message_at, $2),
			updated_at = now() WHERE id=$1`, ticketID, sm.at); err != nil {
			return err
		}
		emails := []string{}
		for _, a := range to {
			emails = append(emails, a.Email)
		}
		act := map[string]any{"to": emails, "message_id": srcID}
		if len(flagged) > 0 {
			act["despite_bounce"] = flagged
		}
		if err := activity.Record(ctx, tx, "ticket", ticketID, "forwarded", act); err != nil {
			return err
		}
		return notifyWatchers(ctx, tx, ticketID, []Event{{Type: "forwarded"}}, strings.Join(emails, ", "))
	})
	if err != nil {
		return nil, fmt.Errorf("the forward was sent but could not be saved: %w", err)
	}
	return s.message(ctx, id)
}

// notifyForwardReply tells the owner (or, unowned, the team) and the
// watchers that someone answered a forward.
func (s *Service) notifyForwardReply(ctx context.Context, tx pgx.Tx, ticketID int64, who string) error {
	var assignee *int64
	var subject string
	if err := tx.QueryRow(ctx, `SELECT assignee_id, subject FROM tickets WHERE id=$1`, ticketID).Scan(&assignee, &subject); err != nil {
		return err
	}
	if subject == "" {
		subject = "(no subject)"
	}
	title := fmt.Sprintf("#%d %s", ticketID, subject)
	var err error
	if assignee != nil {
		err = notify.Send(ctx, tx, *assignee, 0, "ticket_reply", title, who+" answered the forward.", fmt.Sprintf("/tickets/%d", ticketID))
	} else {
		err = notifyTeam(ctx, tx, ticketID, "ticket_reply", title, who+" answered the forward (nobody owns this ticket yet).")
	}
	if err != nil {
		return err
	}
	return notifyWatchers(ctx, tx, ticketID, []Event{{Type: "forward_replied"}}, who)
}

// --- HTTP ---

func (h *Handler) forward(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r, "id")
	if err != nil {
		fail(w, r, err)
		return
	}
	var in ForwardInput
	if err := httpx.Decode(w, r, &in); err != nil {
		fail(w, r, err)
		return
	}
	// As for replies: a closed tab must not stop a sent mail being recorded.
	ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), 90*time.Second)
	defer cancel()
	m, err := h.Svc.Forward(ctx, id, in)
	if err != nil {
		fail(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusCreated, m)
}
