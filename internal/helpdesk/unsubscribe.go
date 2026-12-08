package helpdesk

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/mail"
	"net/url"
	"regexp"
	"strings"

	"github.com/jackc/pgx/v5"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/activity"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/httpx"
)

// Unsubscribe options come from the List-Unsubscribe header of the latest
// inbound message: one-click HTTPS (RFC 8058) is done by the server; mailto
// is sent from the mailbox; a plain link is handed back to open in a tab.

var luRe = regexp.MustCompile(`<([^<>]+)>`)

type unsubTargets struct {
	https  string // https URL
	mailto string // mailto: URL
	oneClk bool   // List-Unsubscribe-Post: List-Unsubscribe=One-Click
}

func parseUnsubscribe(header string, post bool) unsubTargets {
	var t unsubTargets
	for _, m := range luRe.FindAllStringSubmatch(header, -1) {
		u := strings.TrimSpace(m[1])
		switch {
		case strings.HasPrefix(strings.ToLower(u), "https://") && t.https == "":
			t.https = u
		case strings.HasPrefix(strings.ToLower(u), "mailto:") && t.mailto == "":
			t.mailto = u
		}
	}
	t.oneClk = post && t.https != ""
	return t
}

// UnsubscribeInfo says what the button can do for a ticket ("" = nothing).
func (s *Service) UnsubscribeInfo(ctx context.Context, ticketID int64) (string, error) {
	var h string
	var post bool
	err := s.DB.QueryRow(ctx, `SELECT list_unsubscribe, list_unsubscribe_post FROM messages
		WHERE ticket_id=$1 AND direction='in' AND list_unsubscribe <> '' ORDER BY sent_at DESC, id DESC LIMIT 1`, ticketID).Scan(&h, &post)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", nil
	}
	if err != nil {
		return "", err
	}
	t := parseUnsubscribe(h, post)
	switch {
	case t.oneClk:
		return "one-click", nil
	case t.mailto != "":
		return "email", nil
	case t.https != "":
		return "link", nil
	}
	return "", nil
}

type UnsubscribeResult struct {
	Method string `json:"method"`        // one-click | email | link
	URL    string `json:"url,omitempty"` // for "link": open it in a tab
}

func (s *Service) Unsubscribe(ctx context.Context, ticketID int64) (*UnsubscribeResult, error) {
	var h string
	var post bool
	var mbID int64
	err := s.DB.QueryRow(ctx, `SELECT list_unsubscribe, list_unsubscribe_post, mailbox_id FROM messages
		WHERE ticket_id=$1 AND direction='in' AND list_unsubscribe <> '' ORDER BY sent_at DESC, id DESC LIMIT 1`, ticketID).Scan(&h, &post, &mbID)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, badRequest("This sender did not include an unsubscribe option.")
	}
	if err != nil {
		return nil, err
	}
	t := parseUnsubscribe(h, post)
	res := &UnsubscribeResult{}
	switch {
	case t.oneClk:
		req, err := http.NewRequestWithContext(ctx, http.MethodPost, t.https, strings.NewReader("List-Unsubscribe=One-Click"))
		if err != nil {
			return nil, badRequest("The unsubscribe address is not valid.")
		}
		req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		resp, err := proxyClient.Do(req)
		if err != nil {
			return nil, httpx.NewError(http.StatusBadGateway, "unsubscribe_failed", "The sender's unsubscribe service did not answer.")
		}
		resp.Body.Close()
		if resp.StatusCode >= 400 {
			return nil, httpx.NewError(http.StatusBadGateway, "unsubscribe_failed", fmt.Sprintf("The sender's unsubscribe service answered %d.", resp.StatusCode))
		}
		res.Method = "one-click"
	case t.mailto != "":
		u, err := url.Parse(t.mailto)
		if err != nil {
			return nil, badRequest("The unsubscribe address is not valid.")
		}
		addr, err := mail.ParseAddress(u.Opaque)
		if err != nil {
			return nil, badRequest("The unsubscribe address is not valid.")
		}
		subject := u.Query().Get("subject")
		if subject == "" {
			subject = "unsubscribe"
		}
		body := u.Query().Get("body")
		if body == "" {
			body = "unsubscribe"
		}
		mb, err := s.Mailbox(ctx, mbID)
		if err != nil {
			return nil, err
		}
		if _, err := s.send(ctx, outgoing{mb: mb, to: []Address{{Email: addr.Address}}, subject: subject, body: body}); err != nil {
			return nil, err
		}
		res.Method = "email"
	case t.https != "":
		res.Method, res.URL = "link", t.https
	default:
		return nil, badRequest("This sender did not include a usable unsubscribe option.")
	}
	_ = activity.Record(ctx, s.DB, "ticket", ticketID, "unsubscribed", map[string]any{"method": res.Method})
	return res, nil
}

func (h *Handler) unsubscribe(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r, "id")
	if err != nil {
		fail(w, r, err)
		return
	}
	res, err := h.Svc.Unsubscribe(r.Context(), id)
	if err != nil {
		fail(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, res)
}
