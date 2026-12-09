package helpdesk

import (
	"bufio"
	"context"
	"crypto/rand"
	"net"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/files"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/secret"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/testdb"
)

// A scripted Gmail-ish server: answers LOGIN/EXAMINE and X-GM-RAW searches.
func TestGmailCategorySearch(t *testing.T) {
	client, server := net.Pipe()
	defer client.Close()
	var searches []string
	go func() {
		defer server.Close()
		r := bufio.NewReader(server)
		_, _ = server.Write([]byte("* OK Gimap ready\r\n"))
		for {
			line, err := r.ReadString('\n')
			if err != nil {
				return
			}
			f := strings.Fields(line)
			tag, verb := f[0], strings.ToUpper(f[1])
			switch {
			case verb == "LOGIN":
				if !strings.Contains(line, `"pw \"x"`) {
					_, _ = server.Write([]byte(tag + " NO bad creds\r\n"))
					continue
				}
			case verb == "UID":
				searches = append(searches, line)
				switch {
				case strings.Contains(line, "category:promotions"):
					_, _ = server.Write([]byte("* SEARCH 4 7 2\r\n")) // 2 is below fromUID: ignored
				case strings.Contains(line, "category:updates"):
					_, _ = server.Write([]byte("* SEARCH 9\r\n"))
				default:
					_, _ = server.Write([]byte("* SEARCH\r\n"))
				}
			case verb == "LOGOUT":
				_, _ = server.Write([]byte("* BYE\r\n" + tag + " OK\r\n"))
				return
			}
			_, _ = server.Write([]byte(tag + " OK done\r\n"))
		}
	}()
	got, err := gmailCategorySearch(client, "me@gmail.com", `pw "x`, 3, 14)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 3 || got[4] != "promotions" || got[7] != "promotions" || got[9] != "updates" {
		t.Fatalf("categories: %v", got)
	}
	if len(searches) != 4 || !strings.Contains(searches[0], `UID SEARCH UID 3:* X-GM-RAW "category:promotions newer_than:14d"`) {
		t.Fatalf("searches: %q", searches)
	}
}

func TestParseUnsubscribe(t *testing.T) {
	u := parseUnsubscribe(`<mailto:unsub@list.example?subject=stop>, <https://list.example/u/123>`, true)
	if u.https != "https://list.example/u/123" || u.mailto != "mailto:unsub@list.example?subject=stop" || !u.oneClk {
		t.Fatalf("%+v", u)
	}
	if u := parseUnsubscribe(`<http://insecure.example/u>`, true); u.https != "" || u.oneClk {
		t.Fatalf("plain http must not be used: %+v", u)
	}
	if u := parseUnsubscribe(`<https://a.example/u>`, false); u.oneClk || u.https == "" {
		t.Fatalf("no post header means link only: %+v", u)
	}
}

func TestCategoriesPoliciesSharedGroups(t *testing.T) {
	ctx := context.Background()
	pool := testdb.New(t, "helpdesk_policies")
	key := make([]byte, 32)
	rand.Read(key)
	box, _ := secret.New(key)
	imapUser, dial := fakeIMAP(t, "me@gmail.com", "pw")
	now := time.Now().UTC().Truncate(time.Second)
	clock := now
	svc := &Service{DB: pool, Box: box, Files: &files.Store{Dir: t.TempDir()}, IMAP: dial, ProxyKey: key, Now: func() time.Time { return clock }}
	// Fake Gmail tabs: UID 2 is Promotions, UID 3 is Updates.
	svc.Categories = func(_ context.Context, _ *Mailbox, _ string, from int64, _ int) (map[int64]string, error) {
		out := map[int64]string{}
		for uid, c := range map[int64]string{2: "promotions", 3: "updates"} {
			if uid >= from {
				out[uid] = c
			}
		}
		return out, nil
	}
	pw := "pw"
	mb, _ := svc.CreateMailbox(ctx, MailboxInput{Email: "me@gmail.com", Password: &pw})
	other, _ := svc.CreateProject(ctx, ProjectInput{Name: sptr("Other")})
	project := *mb.ProjectID
	sec, _ := svc.CreateGroup(ctx, GroupInput{ProjectID: project, Name: sptr("Security")})
	_, _ = svc.CreateGroup(ctx, GroupInput{ProjectID: other, Name: sptr("Security")})
	promos, _ := svc.CreateGroup(ctx, GroupInput{ProjectID: project, Name: sptr("Promotions")})

	// Security answers within 2h (an SLA policy for the group); Promotions auto-resolves after 3 quiet days.
	three := 3
	two := Target{First: 120, Next: 120, Resolve: 0, Business: true}
	if _, err := svc.CreatePolicy(ctx, PolicyInput{Name: sptr("Security 2h"), GroupIDs: &[]int64{sec.ID},
		Targets: &map[string]Target{"urgent": two, "high": two, "normal": two, "low": two}}); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.UpdateGroup(ctx, promos.ID, GroupInput{AutoResolve: &three}); err != nil {
		t.Fatal(err)
	}

	for _, r := range []Rule{
		{Name: "shared security", Enabled: true, Stop: true, Conditions: []Condition{{Field: "subject", Op: "contains", Value: "security alert"}},
			Actions: []Action{{Type: "set_group_by_name", Value: "security"}}},
		{Name: "promos tab", Enabled: true, Conditions: []Condition{{Field: "category", Op: "equals", Value: "promotions"}},
			Actions: []Action{{Type: "set_group", Value: itoa(promos.ID)}}},
		{Name: "ci failures surface", Enabled: true, Conditions: []Condition{{Field: "subject", Op: "contains", Value: "run failed"}},
			Actions: []Action{{Type: "set_priority", Value: "high"}}},
	} {
		if err := r.validate(); err != nil {
			t.Fatal(err)
		}
		if rr := saveRuleHTTP(t, &Handler{Svc: svc}, r); rr.Code != 201 {
			t.Fatalf("rule %s: %d %s", r.Name, rr.Code, rr.Body)
		}
	}

	at := func(d time.Duration) string { return now.Add(d).Format(time.RFC1123Z) }
	appendMsg(t, imapUser, "From: Bank <alerts@bank.example>\nTo: me@gmail.com\nSubject: Security alert: new sign-in\nMessage-ID: <s1@x>\nDate: "+at(-time.Hour)+"\n\nhi", now.Add(-time.Hour))
	appendMsg(t, imapUser, "From: Shop <deals@shop.example>\nTo: me@gmail.com\nSubject: 50% off\nMessage-ID: <p1@x>\nList-Unsubscribe: <https://shop.example/u/1>, <mailto:u@shop.example>\nList-Unsubscribe-Post: List-Unsubscribe=One-Click\nDate: "+at(-time.Hour)+"\n\ndeal", now.Add(-time.Hour))
	appendMsg(t, imapUser, "From: GitHub <notifications@github.com>\nTo: me@gmail.com\nSubject: Run failed: deploy\nMessage-ID: <g1@x>\nDate: "+at(-time.Hour)+"\n\nci", now.Add(-time.Hour))
	cur, _ := svc.Mailbox(ctx, mb.ID)
	if n, err := svc.SyncMailbox(ctx, cur); err != nil || n != 3 {
		t.Fatalf("sync: %d %v", n, err)
	}
	all, _ := svc.ListTickets(ctx, ListFilter{View: "all"})
	by := map[string]Ticket{}
	for _, tk := range all.Items {
		by[tk.Subject] = tk
	}
	secT, promoT, ciT := by["Security alert: new sign-in"], by["50% off"], by["Run failed: deploy"]

	// Shared group by name lands in the ticket's own project; group SLA (2h) overrides normal (24h).
	if secT.GroupID == nil || *secT.GroupID != sec.ID || secT.SLADueAt == nil || !secT.SLADueAt.Equal(now.Add(-time.Hour).Add(2*time.Hour)) {
		t.Fatalf("shared group / group SLA: %+v", secT)
	}
	// Gmail tab routes and marks automated; unsubscribe info is kept.
	if promoT.Category != "promotions" || !promoT.Automated || promoT.GroupID == nil || *promoT.GroupID != promos.ID {
		t.Fatalf("category routing: %+v", promoT)
	}
	if d, _ := svc.GetTicket(ctx, promoT.ID, false); d.Unsubscribe != "one-click" {
		t.Fatalf("unsubscribe info: %q", d.Unsubscribe)
	}
	if d, _ := svc.GetTicket(ctx, secT.ID, false); d.Unsubscribe != "" {
		t.Fatalf("no unsubscribe expected: %q", d.Unsubscribe)
	}
	// Category filter.
	if res, _ := svc.ListTickets(ctx, ListFilter{View: "all", Categories: []string{"promotions"}}); len(res.Items) != 1 || res.Items[0].ID != promoT.ID {
		t.Fatalf("category filter: %+v", res.Items)
	}
	if res, _ := svc.ListTickets(ctx, ListFilter{View: "all", Categories: []string{"primary"}}); len(res.Items) != 1 || res.Items[0].ID != secT.ID {
		t.Fatalf("primary filter: %+v", res.Items)
	}
	// Automated (Updates tab) CI failure raised to high shows in Open, not Updates.
	if ciT.Category != "updates" || ciT.Priority != "high" {
		t.Fatalf("ci ticket: %+v", ciT)
	}
	inOpen := func(view string, id int64) bool {
		res, _ := svc.ListTickets(ctx, ListFilter{View: view})
		for _, tk := range res.Items {
			if tk.ID == id {
				return true
			}
		}
		return false
	}
	if !inOpen("inbox", ciT.ID) || inOpen("updates", ciT.ID) || inOpen("inbox", promoT.ID) || !inOpen("updates", promoT.ID) {
		t.Fatal("open/updates split wrong for raised automated mail")
	}
	// Multi-group filter including ungrouped.
	if res, _ := svc.ListTickets(ctx, ListFilter{View: "all", GroupIDs: []int64{sec.ID, 0}}); len(res.Items) != 2 {
		t.Fatalf("groups+ungrouped filter: %d", len(res.Items))
	}
	if res, _ := svc.ListTickets(ctx, ListFilter{View: "all", Due: "none"}); len(res.Items) != 2 {
		t.Fatalf("due=none filter: %d", len(res.Items))
	}

	// Auto-resolve: nothing yet; four days later the Promotions ticket closes itself.
	if n, _ := svc.AutoResolve(ctx); n != 0 {
		t.Fatalf("auto-resolved too early: %d", n)
	}
	clock = now.Add(4 * 24 * time.Hour)
	if n, err := svc.AutoResolve(ctx); err != nil || n != 1 {
		t.Fatalf("auto-resolve: %d %v", n, err)
	}
	if d, _ := svc.GetTicket(ctx, promoT.ID, false); d.Ticket.Status != "resolved" {
		t.Fatalf("not resolved: %s", d.Ticket.Status)
	}
	// Clearing a policy with a negative value.
	minus := -1
	if g, err := svc.UpdateGroup(ctx, promos.ID, GroupInput{AutoResolve: &minus}); err != nil || g.AutoResolve != nil {
		t.Fatalf("clear policy: %+v %v", g, err)
	}

	// Tags: adding or removing one is noted in the ticket's activity, once.
	var tagID int64
	if err := pool.QueryRow(ctx, `INSERT INTO tags (name) VALUES ('Billing') RETURNING id`).Scan(&tagID); err != nil {
		t.Fatal(err)
	}
	for _, on := range []bool{true, true, false, false} {
		if err := svc.SetTag(ctx, secT.ID, tagID, on); err != nil {
			t.Fatal(err)
		}
	}
	var added, removed int
	_ = pool.QueryRow(ctx, `SELECT count(*) FILTER (WHERE action='tag_added' AND data->>'tag'='Billing'),
		count(*) FILTER (WHERE action='tag_removed') FROM activity WHERE entity_type='ticket' AND entity_id=$1`, secT.ID).Scan(&added, &removed)
	if added != 1 || removed != 1 {
		t.Fatalf("tag activity: added %d removed %d, want 1 and 1", added, removed)
	}
	if err := svc.SetTag(ctx, secT.ID+999999, tagID, true); err != nil {
		t.Fatalf("tag on a missing ticket should be a quiet no-op: %v", err)
	}

	// Multi-value tag and mailbox filters match any of the listed ids.
	var tag2 int64
	_ = pool.QueryRow(ctx, `INSERT INTO tags (name) VALUES ('Ops') RETURNING id`).Scan(&tag2)
	_ = svc.SetTag(ctx, secT.ID, tagID, true)
	_ = svc.SetTag(ctx, ciT.ID, tag2, true)
	countOf := func(q string) int {
		v, _ := url.ParseQuery(q)
		n, err := svc.CountTickets(ctx, filterFromValues(v))
		if err != nil {
			t.Fatal(err)
		}
		return n
	}
	if n := countOf("view=all&tag=" + itoa(tagID) + "," + itoa(tag2)); n != 2 {
		t.Fatalf("tag any-of filter: %d, want 2", n)
	}
	if n := countOf("view=all&tag=" + itoa(tag2)); n != 1 {
		t.Fatalf("single tag filter: %d, want 1", n)
	}
	if n := countOf("view=all&mailbox=" + itoa(mb.ID) + ",999999"); n != 3 {
		t.Fatalf("mailbox any-of filter: %d, want 3", n)
	}
	if n := countOf("view=all&mailbox=999999"); n != 0 {
		t.Fatalf("unknown mailbox filter: %d, want 0", n)
	}
	_ = svc.SetTag(ctx, secT.ID, tagID, false)
	_ = svc.SetTag(ctx, ciT.ID, tag2, false)

	// Saved views: counts use the same filter as the list; PATCH renames,
	// replaces filters and moves; the first list page carries a total.
	h := &Handler{Svc: svc}
	var alice, bob int64
	pool.QueryRow(ctx, `INSERT INTO users (email, password_hash) VALUES ('alice@example.com', 'x') RETURNING id`).Scan(&alice)
	pool.QueryRow(ctx, `INSERT INTO users (email, password_hash) VALUES ('bob@example.com', 'x') RETURNING id`).Scan(&bob)
	viewUser = alice
	var created SavedView
	if code := callView(t, h, "POST", "/api/saved-views", 0, map[string]any{"name": " Promos ", "params": map[string]string{"view": "all", "category": "promotions", "bogus": "x"}}, &created); code != 201 {
		t.Fatalf("create view: %d", code)
	}
	var listed struct{ Items []SavedView }
	callView(t, h, "GET", "/api/saved-views", 0, nil, &listed)
	if len(listed.Items) != 1 || listed.Items[0].Count != 1 || listed.Items[0].Params["bogus"] != "" || listed.Items[0].Name != "Promos" {
		t.Fatalf("listed views: %+v", listed.Items)
	}
	var upd SavedView
	if code := callView(t, h, "PATCH", "/api/saved-views/x", created.ID, map[string]any{"name": "Everything", "params": map[string]string{"view": "all"}}, &upd); code != 200 || upd.Name != "Everything" || upd.Count != 3 {
		t.Fatalf("update view: %d %+v", code, upd)
	}
	if code := callView(t, h, "PATCH", "/api/saved-views/x", created.ID, map[string]any{"position": 5}, &upd); code != 200 || upd.Name != "Everything" || upd.Position != 5 || upd.Params["view"] != "all" {
		t.Fatalf("move view: %d %+v", code, upd)
	}
	if code := callView(t, h, "PATCH", "/api/saved-views/x", created.ID, map[string]any{"name": "  "}, nil); code != 400 {
		t.Fatalf("blank name accepted: %d", code)
	}
	if code := callView(t, h, "PATCH", "/api/saved-views/x", created.ID+999, map[string]any{"position": 1}, nil); code != 404 {
		t.Fatalf("missing view: %d", code)
	}
	// Views are personal: Bob neither sees nor changes nor deletes Alice's.
	viewUser = bob
	var bobs struct{ Items []SavedView }
	callView(t, h, "GET", "/api/saved-views", 0, nil, &bobs)
	if len(bobs.Items) != 0 {
		t.Fatalf("bob sees alice's views: %+v", bobs.Items)
	}
	if code := callView(t, h, "PATCH", "/api/saved-views/x", created.ID, map[string]any{"name": "Mine now"}, nil); code != 404 {
		t.Fatalf("bob renamed alice's view: %d", code)
	}
	if code := callView(t, h, "DELETE", "/api/saved-views/x", created.ID, nil, nil); code != 404 {
		t.Fatalf("bob deleted alice's view: %d", code)
	}
	var bobView SavedView
	if code := callView(t, h, "POST", "/api/saved-views", 0, map[string]any{"name": "Bob's", "params": map[string]string{"view": "all"}}, &bobView); code != 201 || bobView.Position != 0 {
		t.Fatalf("bob's own view: %d %+v", code, bobView)
	}
	viewUser = alice
	var alices struct{ Items []SavedView }
	callView(t, h, "GET", "/api/saved-views", 0, nil, &alices)
	if len(alices.Items) != 1 || alices.Items[0].Name != "Everything" {
		t.Fatalf("alice's views after bob's: %+v", alices.Items)
	}
	if res, _ := svc.ListTickets(ctx, ListFilter{View: "all", Limit: 2}); res.Total != 3 || res.NextCursor == "" {
		t.Fatalf("total on first page: %d", res.Total)
	} else if res2, _ := svc.ListTickets(ctx, ListFilter{View: "all", Limit: 2, Cursor: res.NextCursor}); res2.Total != 0 || len(res2.Items) != 1 {
		t.Fatalf("second page: total %d items %d", res2.Total, len(res2.Items))
	}
	if c, _ := svc.Counts(ctx); c["all"] != 3 {
		t.Fatalf("counts all: %v", c)
	}
}
