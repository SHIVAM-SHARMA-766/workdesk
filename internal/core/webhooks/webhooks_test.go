package webhooks

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/activity"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/secret"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/testdb"
)

type received struct {
	header http.Header
	body   []byte
}

func TestWebhooks(t *testing.T) {
	ctx := context.Background()
	pool := testdb.New(t, "webhooks")
	key := make([]byte, 32)
	rand.Read(key)
	box, _ := secret.New(key)

	var mu sync.Mutex
	var got []received
	status := http.StatusOK
	recv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		mu.Lock()
		got = append(got, received{r.Header.Clone(), b})
		code := status
		mu.Unlock()
		w.WriteHeader(code)
		_, _ = w.Write([]byte("thanks"))
	}))
	defer recv.Close()
	setStatus := func(c int) { mu.Lock(); status = c; mu.Unlock() }
	last := func() received {
		mu.Lock()
		defer mu.Unlock()
		if len(got) == 0 {
			t.Fatal("nothing received")
		}
		return got[len(got)-1]
	}
	count := func() int { mu.Lock(); defer mu.Unlock(); return len(got) }

	s := &Service{DB: pool, Box: box, PublicURL: "https://desk.example", AllowPrivate: true,
		Describe: map[string]Describer{"ticket": func(ctx context.Context, q activity.DBTX, id int64) (any, error) {
			return map[string]any{"id": id, "subject": "Printer on fire"}, nil
		}}}
	activity.OnRecord(s.Queue)
	defer activity.OnRecord(nil)

	// Validation.
	strict := &Service{DB: pool, Box: box}
	name, events := "Sync", []string{"ticket.updated"}
	for _, c := range []struct {
		svc  *Service
		in   Input
		want string
	}{
		{strict, Input{Name: &name, URL: ptr("http://hooks.example/x"), Events: &events}, "https://"},
		{strict, Input{Name: &name, URL: ptr("https://10.0.0.5/x"), Events: &events}, "private"},
		{s, Input{Name: &name, URL: ptr("https://169.254.169.254/latest"), Events: &events}, "private"},
		{s, Input{Name: &name, URL: ptr("https://user:pw@hooks.example/x"), Events: &events}, "user name"},
		{s, Input{Name: &name, URL: ptr("ftp://hooks.example"), Events: &events}, "https://"},
		{s, Input{Name: &name, URL: ptr("https://hooks.example"), Events: &[]string{"ticket.exploded"}}, "Unknown event"},
		{s, Input{Name: &name, URL: ptr("https://hooks.example"), Events: &[]string{}}, "at least one"},
		{s, Input{Name: ptr(" "), URL: ptr("https://hooks.example"), Events: &events}, "name"},
		{s, Input{Name: &name, URL: ptr("https://hooks.example"), Events: &events, Headers: &[]Header{{Name: "Content-Type", Value: "x"}}}, "sets the"},
		{s, Input{Name: &name, URL: ptr("https://hooks.example"), Events: &events, Headers: &[]Header{{Name: "X-Workdesk-Event", Value: "x"}}}, "sets the"},
		{s, Input{Name: &name, URL: ptr("https://hooks.example"), Events: &events, Headers: &[]Header{{Name: "Bad Name", Value: "x"}}}, "Header names"},
		{s, Input{Name: &name, URL: ptr("https://hooks.example"), Events: &events, Headers: &[]Header{{Name: "X-Key"}}}, "Enter a value"},
		{s, Input{Name: &name, URL: ptr("https://hooks.example"), Events: &events, Headers: &[]Header{{Name: "X-Key", Value: "a\nb"}}}, "one line"},
	} {
		if _, _, err := c.svc.Create(ctx, c.in); err == nil || !strings.Contains(err.Error(), c.want) {
			t.Fatalf("%+v: want %q, got %v", c.in, c.want, err)
		}
	}

	hook, sec, err := s.Create(ctx, Input{Name: &name, URL: ptr(recv.URL + "/in"), Events: &[]string{"ticket.updated", "ticket.created"},
		Headers: &[]Header{{Name: "X-Api-Key", Value: "k-123"}}})
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(sec, "whsec_") || len(hook.Headers) != 1 || hook.Headers[0].Value != "" || !hook.Headers[0].Set {
		t.Fatalf("created: %q %+v", sec, hook.Headers)
	}
	if got, _ := s.Secret(ctx, hook.ID); got != sec {
		t.Fatal("secret round trip")
	}

	record := func(action string, data map[string]any, commit bool) {
		t.Helper()
		tx, err := pool.Begin(ctx)
		if err != nil {
			t.Fatal(err)
		}
		if err := activity.Record(ctx, tx, "ticket", 7, action, data); err != nil {
			t.Fatal(err)
		}
		if commit {
			err = tx.Commit(ctx)
		} else {
			err = tx.Rollback(ctx)
		}
		if err != nil {
			t.Fatal(err)
		}
	}
	pending := func() (n int) {
		pool.QueryRow(ctx, `SELECT count(*) FROM webhook_deliveries WHERE status='pending'`).Scan(&n)
		return n
	}

	// A change that rolls back sends nothing; an event nobody wants neither.
	record("updated", map[string]any{"status": "resolved"}, false)
	record("note_added", nil, true)
	if pending() != 0 {
		t.Fatal("rolled-back or unsubscribed events queued")
	}
	record("updated", map[string]any{"status": "resolved", "via": "API token “ci”"}, true)
	if pending() != 1 {
		t.Fatalf("pending %d", pending())
	}
	if err := s.DeliverDue(ctx); err != nil {
		t.Fatal(err)
	}
	r := last()
	ts, _ := strconv.ParseInt(r.header.Get("X-Workdesk-Timestamp"), 10, 64)
	if r.header.Get("X-Workdesk-Signature") != Sign(sec, ts, r.body) || r.header.Get("X-Workdesk-Event") != "ticket.updated" ||
		r.header.Get("X-Api-Key") != "k-123" || r.header.Get("Content-Type") != "application/json" {
		t.Fatalf("headers: %v", r.header)
	}
	var body struct {
		DeliveryID int64          `json:"delivery_id"`
		Event      string         `json:"event"`
		TicketID   int64          `json:"ticket_id"`
		Ticket     map[string]any `json:"ticket"`
		Changes    map[string]any `json:"changes"`
		Via        string         `json:"via"`
		URL        string         `json:"url"`
		Actor      any            `json:"actor"`
	}
	if err := json.Unmarshal(r.body, &body); err != nil {
		t.Fatal(err)
	}
	if body.Event != "ticket.updated" || body.TicketID != 7 || body.Ticket["subject"] != "Printer on fire" || body.Changes["status"] != "resolved" ||
		body.Changes["via"] != nil || body.Via != "API token “ci”" || body.URL != "https://desk.example/tickets/7" || body.Actor != nil ||
		strconv.FormatInt(body.DeliveryID, 10) != r.header.Get("X-Workdesk-Delivery") {
		t.Fatalf("body: %s", r.body)
	}
	ok, _ := s.Deliveries(ctx, hook.ID, "ok", 0, 0)
	if len(ok) != 1 || ok[0].Attempts != 1 || ok[0].ResponseCode == nil || *ok[0].ResponseCode != 200 || ok[0].ResponseBody != "thanks" {
		t.Fatalf("log: %+v", ok)
	}

	// Failures retry with backoff, then give up and mark the webhook failing.
	setStatus(http.StatusInternalServerError)
	record("created", nil, true)
	due := func() {
		t.Helper()
		if _, err := pool.Exec(ctx, `UPDATE webhook_deliveries SET next_at=now() WHERE status='pending'`); err != nil {
			t.Fatal(err)
		}
		if err := s.DeliverDue(ctx); err != nil {
			t.Fatal(err)
		}
	}
	due()
	var d Delivery
	list, _ := s.Deliveries(ctx, hook.ID, "pending", 0, 0)
	if len(list) != 1 || list[0].Attempts != 1 || list[0].NextAt == nil || time.Until(*list[0].NextAt) < 50*time.Second ||
		!strings.Contains(list[0].Error, "500") {
		t.Fatalf("after one failure: %+v", list)
	}
	d = list[0]
	for i := 0; i < maxAttempts-1; i++ {
		due()
	}
	if d, _ = s.Delivery(ctx, hook.ID, d.ID); d.Status != "failed" || d.Attempts != maxAttempts {
		t.Fatalf("gave up: %+v", d)
	}
	if hook, _ = s.Get(ctx, hook.ID); hook.FailingSince == nil || hook.Failed != 1 || !hook.Active {
		t.Fatalf("failing: %+v", hook)
	}

	// Resend starts over; a success clears the failing mark.
	setStatus(http.StatusNoContent)
	if d, err = s.Resend(ctx, hook.ID, d.ID); err != nil || d.Status != "pending" || d.Attempts != 0 {
		t.Fatalf("resend: %+v %v", d, err)
	}
	due()
	if d, _ = s.Delivery(ctx, hook.ID, d.ID); d.Status != "ok" {
		t.Fatalf("resent: %+v", d)
	}
	if hook, _ = s.Get(ctx, hook.ID); hook.FailingSince != nil {
		t.Fatal("failing mark kept after a success")
	}
	if _, err := s.Resend(ctx, hook.ID+1000, d.ID); err == nil {
		t.Fatal("resend through another webhook")
	}

	// Failing for days turns it off; turning it on again clears that.
	setStatus(http.StatusBadGateway)
	record("updated", nil, true)
	pool.Exec(ctx, `UPDATE webhooks SET failing_since=now() - interval '4 days' WHERE id=$1`, hook.ID)
	pool.Exec(ctx, `UPDATE webhook_deliveries SET attempts=$1 WHERE status='pending'`, maxAttempts-1)
	due()
	if hook, _ = s.Get(ctx, hook.ID); hook.Active || hook.DisabledAt == nil {
		t.Fatalf("not turned off: %+v", hook)
	}
	n := count()
	record("updated", nil, true)
	if pending() != 0 {
		t.Fatal("an inactive webhook queued a delivery")
	}
	// Test sends even while off.
	setStatus(http.StatusOK)
	ping, err := s.Test(ctx, hook.ID)
	if err != nil {
		t.Fatal(err)
	}
	due()
	if count() != n+1 || last().header.Get("X-Workdesk-Event") != "ping" {
		t.Fatal("ping not sent")
	}
	if ping, _ = s.Delivery(ctx, hook.ID, ping.ID); ping.Status != "ok" {
		t.Fatalf("ping: %+v", ping)
	}
	if hook, err = s.Update(ctx, hook.ID, Input{Active: ptr(true)}); err != nil || !hook.Active || hook.DisabledAt != nil || hook.FailingSince != nil {
		t.Fatalf("on again: %+v %v", hook, err)
	}

	// Editing keeps a header whose value is not sent again; rotating changes the signature.
	if hook, err = s.Update(ctx, hook.ID, Input{Headers: &[]Header{{Name: "X-Api-Key"}, {Name: "X-Team", Value: "ops"}}}); err != nil || len(hook.Headers) != 2 {
		t.Fatalf("headers: %+v %v", hook, err)
	}
	sec2, err := s.RotateSecret(ctx, hook.ID)
	if err != nil || sec2 == sec {
		t.Fatal("rotate")
	}
	record("updated", nil, true)
	due()
	r = last()
	ts, _ = strconv.ParseInt(r.header.Get("X-Workdesk-Timestamp"), 10, 64)
	if r.header.Get("X-Workdesk-Signature") != Sign(sec2, ts, r.body) || r.header.Get("X-Api-Key") != "k-123" || r.header.Get("X-Team") != "ops" {
		t.Fatalf("after rotate: %v", r.header)
	}
	var audit int
	pool.QueryRow(ctx, `SELECT count(*) FROM activity WHERE entity_type='webhook' AND action IN ('created','updated','secret_rotated','disabled_automatically')`).Scan(&audit)
	if audit < 5 {
		t.Fatalf("audit %d", audit)
	}

	// Deleting removes its log.
	if err := s.Delete(ctx, hook.ID); err != nil {
		t.Fatal(err)
	}
	var left int
	pool.QueryRow(ctx, `SELECT count(*) FROM webhook_deliveries`).Scan(&left)
	if left != 0 {
		t.Fatalf("deliveries left %d", left)
	}
	if _, err := s.Get(ctx, hook.ID); !errors.Is(err, ErrNotFound) {
		t.Fatal(err)
	}
}

func TestBlockedAddresses(t *testing.T) {
	for _, c := range []struct {
		ip           string
		allowPrivate bool
		want         bool
	}{
		{"169.254.169.254", true, true},
		{"0.0.0.0", true, true},
		{"fe80::1", true, true},
		{"::ffff:169.254.169.254", true, true},
		{"127.0.0.1", false, true},
		{"10.1.2.3", false, true},
		{"192.168.1.1", false, true},
		{"100.64.0.1", false, true},
		{"fd00::1", false, true},
		{"::ffff:10.0.0.1", false, true},
		{"127.0.0.1", true, false},
		{"10.1.2.3", true, false},
		{"93.184.216.34", false, false},
		{"2606:4700::1111", false, false},
	} {
		if got := blocked(netip.MustParseAddr(c.ip), c.allowPrivate); got != c.want {
			t.Errorf("%s private=%v: %v", c.ip, c.allowPrivate, got)
		}
	}

	// The real client refuses a loopback receiver unless private is allowed.
	recv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {}))
	defer recv.Close()
	s := &Service{}
	_, _, _, err := s.send(context.Background(), recv.URL, "x", nil, claimed{id: 1, event: "ping", payload: []byte(`{}`)})
	if err == nil || !strings.Contains(plainError(err), "Refused") {
		t.Fatalf("loopback reached: %v", err)
	}
	s.AllowPrivate = true
	if code, _, _, err := s.send(context.Background(), recv.URL, "x", nil, claimed{id: 1, event: "ping", payload: []byte(`{}`)}); err != nil || code != 200 {
		t.Fatalf("allowed: %d %v", code, err)
	}
}

func ptr[T any](v T) *T { return &v }
