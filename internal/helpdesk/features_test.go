package helpdesk

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/access"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/files"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/settings"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/secret"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/testdb"
)

func TestRulesSLAAttachmentsProxy(t *testing.T) {
	ctx := context.Background()
	pool := testdb.New(t, "helpdesk_features")
	key := make([]byte, 32)
	rand.Read(key)
	box, _ := secret.New(key)
	imapUser, dial := fakeIMAP(t, "me@gmail.com", "pw")
	var outbox [][]byte
	svc := &Service{DB: pool, Box: box, Files: &files.Store{Dir: t.TempDir()}, IMAP: dial, ProxyKey: key,
		SMTP: func(_ context.Context, _ *Mailbox, _, _ string, _ []string, raw []byte) error {
			outbox = append(outbox, raw)
			return nil
		}}
	h := &Handler{Svc: svc}
	pw := "pw"
	mb, err := svc.CreateMailbox(ctx, MailboxInput{Email: "me@gmail.com", Password: &pw})
	if err != nil {
		t.Fatal(err)
	}
	// Connected three days ago, so the mail below is live work (not backlog).
	if _, err := pool.Exec(ctx, `UPDATE mailboxes SET created_at = now() - interval '3 days' WHERE id=$1`, mb.ID); err != nil {
		t.Fatal(err)
	}
	mb, _ = svc.Mailbox(ctx, mb.ID)

	var tagID int64
	if err := pool.QueryRow(ctx, `INSERT INTO tags (name) VALUES ('jobs') RETURNING id`).Scan(&tagID); err != nil {
		t.Fatal(err)
	}
	saveRule := func(r Rule) *httptest.ResponseRecorder {
		b, _ := json.Marshal(r)
		rec := httptest.NewRecorder()
		h.saveRule(rec, httptest.NewRequest("POST", "/api/automation-rules", bytes.NewReader(b)))
		return rec
	}
	if rec := saveRule(Rule{Name: "bad", Enabled: true, Conditions: []Condition{{Field: "from", Op: "regex", Value: "x"}},
		Actions: []Action{{Type: "mark_read"}}}); rec.Code != 400 {
		t.Fatalf("invalid rule accepted: %d %s", rec.Code, rec.Body)
	}
	if rec := saveRule(Rule{Name: "LinkedIn → jobs", Enabled: true,
		Conditions: []Condition{{Field: "from", Op: "ends_with", Value: "@linkedin.com"}},
		Actions:    []Action{{Type: "add_tag", Value: itoa(tagID)}, {Type: "set_priority", Value: "high"}}}); rec.Code != 201 {
		t.Fatalf("rule: %d %s", rec.Code, rec.Body)
	}
	if rec := saveRule(Rule{Name: "Crypto spam", Enabled: true, Stop: true,
		Conditions: []Condition{{Field: "subject", Op: "contains", Value: "bitcoin"}},
		Actions:    []Action{{Type: "set_status", Value: "spam"}}}); rec.Code != 201 {
		t.Fatalf("rule: %d %s", rec.Code, rec.Body)
	}

	now := time.Now().UTC().Truncate(time.Second)
	old := now.Add(-48 * time.Hour)
	appendMsg(t, imapUser, `From: Recruiter <jobs-noreply@linkedin.com>
To: me@gmail.com
Subject: Interview invite
Message-ID: <li1@linkedin.com>
Content-Type: text/html; charset=utf-8
Date: `+now.Format(time.RFC1123Z)+`

<p>Hi</p><img src="https://media.licdn.com/x.png">`, now)
	appendMsg(t, imapUser, `From: Ravi <ravi@example.com>
To: me@gmail.com
Subject: Old question
Message-ID: <r1@example.com>
Date: `+old.Format(time.RFC1123Z)+`

Still waiting?`, now)
	appendMsg(t, imapUser, `From: x@scam.example
To: me@gmail.com
Subject: Free BITCOIN now
Message-ID: <s1@scam.example>
Date: `+now.Format(time.RFC1123Z)+`

...`, now)
	if n, err := svc.SyncMailbox(ctx, mb); err != nil || n != 3 {
		t.Fatalf("sync %d %v", n, err)
	}

	byReq := map[string]Ticket{}
	all, _ := svc.ListTickets(ctx, ListFilter{View: "all"})
	spam, _ := svc.ListTickets(ctx, ListFilter{View: "spam"})
	for _, tk := range append(all.Items, spam.Items...) {
		byReq[tk.RequesterEmail] = tk
	}
	li := byReq["jobs-noreply@linkedin.com"]
	if li.Priority != "high" || len(li.Tags) != 1 || li.Tags[0].Name != "jobs" {
		t.Fatalf("linkedin rule not applied: %+v", li)
	}
	if byReq["x@scam.example"].Status != "spam" || byReq["x@scam.example"].SLADueAt != nil {
		t.Fatalf("spam rule: %+v", byReq["x@scam.example"])
	}
	// noreply@ sender is "automated", so no SLA; Ravi's mail is 48h old: 24h SLA already blown.
	ravi := byReq["ravi@example.com"]
	if ravi.SLADueAt == nil || !ravi.SLADueAt.Equal(old.Add(24*time.Hour)) {
		t.Fatalf("normal SLA: %+v", ravi.SLADueAt)
	}
	if od, _ := svc.ListTickets(ctx, ListFilter{View: "overdue"}); len(od.Items) != 1 || od.Items[0].ID != ravi.ID {
		t.Fatalf("overdue view: %+v", od.Items)
	}
	var hits int64
	pool.QueryRow(ctx, `SELECT hits FROM automation_rules WHERE name='LinkedIn → jobs'`).Scan(&hits)
	if hits != 1 {
		t.Fatalf("rule hits %d", hits)
	}

	// Raising priority recalculates from the last inbound message.
	urgent := "urgent"
	tk, err := svc.UpdateTicket(ctx, ravi.ID, TicketPatch{Priority: &urgent})
	if err != nil || tk.SLADueAt == nil || !tk.SLADueAt.Equal(old.Add(time.Hour)) {
		t.Fatalf("priority recalculation: %+v %v", tk.SLADueAt, err)
	}

	// Upload through the real handler, then reply with it attached.
	var body bytes.Buffer
	mw := multipart.NewWriter(&body)
	fw, _ := mw.CreateFormFile("file", `C:\Users\me\resume.pdf`)
	fw.Write([]byte("%PDF-1.7 resume"))
	mw.Close()
	req := httptest.NewRequest("POST", "/api/uploads", &body)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	rec := httptest.NewRecorder()
	h.upload(rec, req)
	var up Upload
	json.Unmarshal(rec.Body.Bytes(), &up)
	if rec.Code != 201 || up.Filename != "resume.pdf" || up.Size != 15 {
		t.Fatalf("upload: %d %s", rec.Code, rec.Body)
	}
	if _, err := svc.Reply(ctx, ravi.ID, ReplyInput{Body: "Sorry for the delay, CV attached.", AttachmentIDs: []int64{up.ID}}); err != nil {
		t.Fatal(err)
	}
	sent, err := Parse(outbox[len(outbox)-1])
	if err != nil || len(sent.Attachments) != 1 || sent.Attachments[0].Filename != "resume.pdf" || string(sent.Attachments[0].Data) != "%PDF-1.7 resume" {
		t.Fatalf("attachment not in sent mail: %+v %v", sent.Attachments, err)
	}
	d, _ := svc.GetTicket(ctx, ravi.ID, false)
	last := d.Messages[len(d.Messages)-1]
	if len(last.Attachments) != 1 || d.Ticket.SLADueAt != nil {
		t.Fatalf("after reply: atts=%+v sla=%v", last.Attachments, d.Ticket.SLADueAt)
	}
	if _, err := svc.Reply(ctx, ravi.ID, ReplyInput{Body: "again", AttachmentIDs: []int64{up.ID}}); err == nil {
		t.Fatal("upload must be single-use")
	}

	// Image proxy: HTML rewrite, signature check, SSRF guard.
	liDetail, _ := svc.GetTicket(ctx, li.ID, false)
	html, err := svc.MessageHTMLWithImages(ctx, liDetail.Messages[0].ID)
	if err != nil || !strings.Contains(html, `src="/api/image-proxy?u=https%3A%2F%2Fmedia.licdn.com%2Fx.png&amp;s=`) {
		t.Fatalf("proxy rewrite: %s %v", html, err)
	}
	internal := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "image/png")
		w.Write([]byte("secret"))
	}))
	defer internal.Close()
	get := func(u, sig string) *httptest.ResponseRecorder {
		rec := httptest.NewRecorder()
		h.imageProxy(rec, httptest.NewRequest("GET", "/api/image-proxy?u="+url.QueryEscape(u)+"&s="+sig, nil))
		return rec
	}
	if rec := get(internal.URL, "forged"); rec.Code != 403 {
		t.Fatalf("forged signature: %d", rec.Code)
	}
	if rec := get(internal.URL, svc.signURL(internal.URL)); rec.Code != 502 || strings.Contains(rec.Body.String(), "secret") {
		t.Fatalf("SSRF to loopback not blocked: %d %s", rec.Code, rec.Body)
	}
	for addr, want := range map[string]bool{
		"8.8.8.8": true, "2606:4700::1111": true, "127.0.0.1": false, "10.0.1.20": false, "169.254.169.254": false,
		"100.64.1.1": false, "::1": false, "fd00::1": false, "::ffff:192.168.1.1": false, "0.0.0.0": false,
	} {
		if publicAddr(netip.MustParseAddr(addr)) != want {
			t.Errorf("publicAddr(%s) != %v", addr, want)
		}
	}

	// Emails are always shown in full: remote images load through the proxy,
	// even if an old "block images" preference is still stored.
	svc.Settings = &settings.Store{DB: pool}
	if _, err := pool.Exec(ctx, `INSERT INTO app_settings (key, value) VALUES ('load_remote_images', 'false')`); err != nil {
		t.Fatal(err)
	}
	if d, _ := svc.GetTicket(ctx, li.ID, false); !d.Messages[0].ImagesLoaded || !strings.Contains(d.Messages[0].HTML, "/api/image-proxy?u=") ||
		strings.Contains(d.Messages[0].HTML, "media.licdn.com/x.png\"") {
		t.Fatalf("images should always load through the proxy: %+v", d.Messages[0])
	}

	// Compose a new email: validation, delivery, ticket, and the answer threads back.
	if _, err := svc.Compose(ctx, ComposeInput{MailboxID: mb.ID, To: []string{"not-an-address"}, Subject: "x", Body: "y"}); !errors.Is(err, ErrInvalidPatch) {
		t.Fatalf("bad address accepted: %v", err)
	}
	if _, err := svc.Compose(ctx, ComposeInput{MailboxID: mb.ID, To: []string{"a@b.com"}, Body: "y"}); !errors.Is(err, ErrInvalidPatch) {
		t.Fatalf("missing subject accepted: %v", err)
	}
	newID, err := svc.Compose(ctx, ComposeInput{MailboxID: mb.ID, To: []string{"Priya Nair <Priya@Acme.io>", "hr@acme.io"},
		Cc: []string{"me2@example.com"}, Subject: "Application: DevOps Engineer", Body: "Hi Priya,\n\nPlease find my CV.", FollowUpDays: 3})
	if err != nil {
		t.Fatal(err)
	}
	out, _ := Parse(outbox[len(outbox)-1])
	if out.Subject != "Application: DevOps Engineer" || len(out.To) != 2 || out.To[0].Email != "priya@acme.io" || len(out.Cc) != 1 || out.InReplyTo != "" {
		t.Fatalf("composed mail: %+v", out)
	}
	nd, _ := svc.GetTicket(ctx, newID, false)
	if nd.Ticket.Status != "pending" || nd.Ticket.RequesterEmail != "priya@acme.io" || nd.Ticket.RequesterName != "Priya Nair" ||
		nd.Ticket.FollowUpAt == nil || len(nd.Messages) != 1 || nd.Messages[0].Direction != "out" {
		t.Fatalf("composed ticket: %+v", nd.Ticket)
	}
	appendMsg(t, imapUser, `From: Priya Nair <priya@acme.io>
To: me@gmail.com
Subject: Re: Application: DevOps Engineer
Message-ID: <p1@acme.io>
In-Reply-To: <`+out.MessageID+`>
Date: `+time.Now().UTC().Format(time.RFC1123Z)+`

Thanks, shortlisted!`, time.Now())
	mb, _ = svc.Mailbox(ctx, mb.ID)
	if _, err := svc.SyncMailbox(ctx, mb); err != nil {
		t.Fatal(err)
	}
	if nd, _ := svc.GetTicket(ctx, newID, false); nd.Ticket.Status != "open" || nd.Ticket.MessageCount != 2 || nd.Ticket.FollowUpAt != nil {
		t.Fatalf("answer to composed mail did not thread: %+v", nd.Ticket)
	}

	// Saved views: unknown params are dropped.
	var uid int64
	pool.QueryRow(ctx, `INSERT INTO users (email, password_hash) VALUES ('views@example.com', 'x') RETURNING id`).Scan(&uid)
	rec = httptest.NewRecorder()
	req = httptest.NewRequest("POST", "/api/saved-views",
		strings.NewReader(`{"name":"Jobs","params":{"view":"all","tag":"`+itoa(tagID)+`","evil":"x"}}`))
	h.createView(rec, req.WithContext(access.WithUser(req.Context(), uid)))
	if rec.Code != 201 || strings.Contains(rec.Body.String(), "evil") {
		t.Fatalf("saved view: %d %s", rec.Code, rec.Body)
	}
}

func itoa(n int64) string { b, _ := json.Marshal(n); return string(b) }
