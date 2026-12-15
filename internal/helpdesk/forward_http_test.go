package helpdesk

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/files"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/secret"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/testdb"
)

// A forward the mail server refuses says so and saves nothing; one whose tab
// closes while it is being sent is still recorded on the ticket. Neither has
// words above the quoted email: they are optional.
func TestForwardSendFailureAndClosedTab(t *testing.T) {
	ctx := context.Background()
	pool := testdb.New(t, "helpdesk_forward_http")
	key := make([]byte, 32)
	rand.Read(key)
	box, _ := secret.New(key)
	var during func() error
	svc := &Service{DB: pool, Box: box, Files: &files.Store{Dir: t.TempDir()},
		SMTP: func(ctx context.Context, _ *Mailbox, _, _ string, _ []string, _ []byte) error {
			if err := during(); err != nil {
				return err
			}
			return ctx.Err()
		}}
	pw := "pw"
	mb, err := svc.CreateMailbox(ctx, MailboxInput{Email: "support@acme.io", DisplayName: "Acme Support", Password: &pw})
	if err != nil {
		t.Fatal(err)
	}
	res, err := svc.Ingest(ctx, mb, 1, crlf(fmt.Sprintf("From: ravi@customer.io\nTo: support@acme.io\nSubject: Jam\nMessage-ID: <fh1@customer.io>\nDate: %s\n\nJams.\n", time.Now().Format(time.RFC1123Z))), IngestOptions{})
	if err != nil {
		t.Fatal(err)
	}
	h := &Handler{Svc: svc}
	forward := func(ctx context.Context) *httptest.ResponseRecorder {
		r := httptest.NewRequest("POST", "/", strings.NewReader(`{"to":["vendor@printco.io"]}`)).WithContext(ctx)
		r.SetPathValue("id", fmt.Sprint(res.TicketID))
		w := httptest.NewRecorder()
		h.forward(w, r)
		return w
	}
	saved := func() (n int) {
		if err := pool.QueryRow(ctx, `SELECT count(*) FROM messages WHERE ticket_id=$1 AND direction='out'`, res.TicketID).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}

	during = func() error { return errors.New("connect smtp.gmail.com:587: no route") }
	if w := forward(ctx); w.Code != 502 || !strings.Contains(w.Body.String(), "send failed: connect smtp") || saved() != 0 {
		t.Fatalf("refused send: %d %s, %d saved", w.Code, w.Body, saved())
	}

	tab, closeTab := context.WithCancel(ctx)
	defer closeTab()
	during = func() error { closeTab(); return nil }
	if w := forward(tab); w.Code != 201 || saved() != 1 {
		t.Fatalf("closed tab: %d %s, %d saved", w.Code, w.Body, saved())
	}
}
