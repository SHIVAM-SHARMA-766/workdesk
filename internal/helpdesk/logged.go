package helpdesk

import (
	"context"
	"fmt"
	"slices"
	"strings"

	"github.com/jackc/pgx/v5"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/access"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/activity"
)

// maxLoggedBody bounds what an agent types about a call or visit.
const maxLoggedBody = 50000

// LogInput opens a ticket for a customer who got in touch some other way
// than email (a phone call, a chat, a visit). Nothing is sent: the agent
// writes down what the customer asked, and replies by email go out later as
// on any ticket.
type LogInput struct {
	MailboxID      int64   `json:"mailbox_id"`
	RequesterEmail string  `json:"requester_email"`
	RequesterName  string  `json:"requester_name"`
	Source         string  `json:"source"`
	Subject        string  `json:"subject"`
	Body           string  `json:"body"`
	AttachmentIDs  []int64 `json:"attachment_ids"`
	// Resolved: the agent sorted it out during the call.
	Resolved bool `json:"resolved"`
	// Notify emails the customer the mailbox's acknowledgement (or, when
	// logged as resolved, its "Ticket resolved" email) if it sends one.
	// Without it nothing is emailed.
	Notify bool `json:"notify"`

	Priority   string  `json:"priority"`
	ProjectID  *int64  `json:"project_id"`
	GroupID    *int64  `json:"group_id"`
	AssigneeID int64   `json:"assignee_id"`
	TagIDs     []int64 `json:"tag_ids"`
}

func (in LogInput) props() ComposeInput {
	return ComposeInput{Priority: in.Priority, ProjectID: in.ProjectID, GroupID: in.GroupID, AssigneeID: in.AssigneeID, TagIDs: in.TagIDs}
}

// LoggedSources are the ways an agent can log a ticket by hand.
var LoggedSources = map[string]bool{"phone": true, "chat": true, "in_person": true, "other": true}

// LogTicket stores the ticket, its first message (the customer's request,
// written by the agent) and its properties in one go: if anything is
// refused, nothing is kept.
func (s *Service) LogTicket(ctx context.Context, in LogInput) (int64, error) {
	subject := strings.TrimSpace(in.Subject)
	if subject == "" {
		return 0, fmt.Errorf("%w: subject is required", ErrInvalidPatch)
	}
	if len(subject) > 500 {
		return 0, fmt.Errorf("%w: the subject is too long", ErrInvalidPatch)
	}
	if !LoggedSources[in.Source] {
		return 0, fmt.Errorf("%w: choose how they got in touch (phone, chat, in person or other)", ErrInvalidPatch)
	}
	body := strings.TrimSpace(in.Body)
	if len(body) > maxLoggedBody {
		return 0, fmt.Errorf("%w: the description is too long", ErrInvalidPatch)
	}
	req, err := parseAddrs([]string{in.RequesterEmail})
	if err != nil || len(req) != 1 {
		return 0, fmt.Errorf("%w: enter the customer's email address", ErrInvalidPatch)
	}
	name := strings.TrimSpace(in.RequesterName)
	if name == "" {
		name = req[0].Name
	}
	if len(name) > 200 {
		return 0, fmt.Errorf("%w: the name is too long", ErrInvalidPatch)
	}
	mb, err := s.Mailbox(ctx, in.MailboxID)
	if err != nil {
		return 0, err
	}
	if ids, limited := access.LimitFor(ctx, access.Tickets); limited && (mb.ProjectID == nil || !slices.Contains(ids, *mb.ProjectID)) {
		return 0, fmt.Errorf("%w: this mailbox's tickets belong to a client you do not have", ErrInvalidPatch)
	}
	if in.ProjectID == nil && in.GroupID == nil { // the mailbox's own group, as for its mail
		if in.GroupID, err = mb.Routing.group(ctx, s.DB, mb.ProjectID); err != nil {
			return 0, err
		}
	}
	props := in.props()
	if err := props.checkProperties(ctx, s, mb); err != nil {
		return 0, err
	}
	uploads, err := s.loadUploads(ctx, in.AttachmentIDs)
	if err != nil {
		return 0, fmt.Errorf("%w: %v", ErrInvalidPatch, err)
	}
	if body == "" && len(uploads) == 0 {
		return 0, fmt.Errorf("%w: write down what they asked for", ErrInvalidPatch)
	}
	at := s.now()
	var id int64
	err = pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		if err := tx.QueryRow(ctx, `INSERT INTO tickets (mailbox_id, subject, requester_email, requester_name, status, unread,
			message_count, last_message_at, last_inbound_at, created_at, project_id, source)
			VALUES ($1,$2,$3,$4,'open',false,1,$5,$5,$5,$6,$7) RETURNING id`,
			mb.ID, subject, req[0].Email, name, at, mb.ProjectID, in.Source).Scan(&id); err != nil {
			return err
		}
		var msg int64
		if err := tx.QueryRow(ctx, `INSERT INTO messages (ticket_id, mailbox_id, direction, from_email, from_name, subject, text_body,
			sent_at, author_id, kind) VALUES ($1,$2,'in',$3,$4,$5,$6,$7, nullif($8::bigint, 0), 'logged') RETURNING id`,
			id, mb.ID, req[0].Email, name, subject, body, at, access.User(ctx)).Scan(&msg); err != nil {
			return err
		}
		for _, u := range uploads {
			if _, err := tx.Exec(ctx, `INSERT INTO attachments (message_id, file_sha256, filename, content_type, size)
				VALUES ($1,$2,$3,$4,$5)`, msg, u.sha, u.Filename, u.ContentType, u.Size); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, `DELETE FROM uploads WHERE id=$1`, u.ID); err != nil {
				return err
			}
		}
		// The agent is talking to them already: no first-response target,
		// the resolution clock runs from now.
		if _, err := tx.Exec(ctx, `UPDATE tickets SET res_started_at=$2, first_responded_at=$2 WHERE id=$1`, id, at); err != nil {
			return err
		}
		if err := recomputeSLA(ctx, tx, id); err != nil {
			return err
		}
		if err := activity.Record(ctx, tx, "ticket", id, "logged", map[string]any{"source": in.Source, "from": req[0].Email}); err != nil {
			return err
		}
		p := TicketPatch{ProjectID: in.ProjectID, GroupID: in.GroupID}
		if in.Priority != "" && in.Priority != "normal" {
			p.Priority = &in.Priority
		}
		if in.AssigneeID > 0 {
			p.AssigneeID = &in.AssigneeID
		}
		if in.Resolved {
			st := "resolved"
			p.Status = &st
		}
		err := withEvents(ctx, tx, id, performerOf(ctx), nil, func() error {
			if err := s.updateTicketTx(ctx, tx, id, p); err != nil {
				return err
			}
			for _, tag := range in.TagIDs {
				if err := setTagTx(ctx, tx, id, tag, true); err != nil {
					return err
				}
			}
			return nil
		})
		if err != nil {
			return err
		}
		// One email at most, and only when asked: resolving queued its own.
		if !in.Notify {
			_, err = tx.Exec(ctx, `DELETE FROM customer_notices WHERE ticket_id=$1 AND state='pending'`, id)
			return err
		}
		if !in.Resolved {
			return queueNotice(ctx, tx, id, "ack")
		}
		return nil
	})
	if err != nil {
		return 0, err
	}
	return id, nil
}
