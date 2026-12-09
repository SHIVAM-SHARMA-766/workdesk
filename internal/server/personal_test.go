package server

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"net/netip"
	"strings"
	"testing"
	"time"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/boards"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/auth"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/entity"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/files"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/links"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/search"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/helpdesk"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/kb"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/config"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/secret"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/testdb"
)

// Saved views and journal pages belong to one person: nobody else, the
// owner and admins included, sees or changes them.
func TestPersonalViewsAndJournal(t *testing.T) {
	ctx := context.Background()
	pool := testdb.New(t, "server_personal")
	key := make([]byte, 32)
	rand.Read(key)
	box, _ := secret.New(key)
	clock := time.Date(2026, 12, 9, 12, 0, 0, 0, time.UTC)
	svc := &auth.Service{DB: pool, Box: box, SessionTTL: 30 * 24 * time.Hour, IdleTTL: 7 * 24 * time.Hour, Now: func() time.Time { return clock }}
	hd := &helpdesk.Service{DB: pool, Box: box, Files: &files.Store{Dir: t.TempDir()}}
	bd := &boards.Service{DB: pool, Tickets: hd}
	kbs := &kb.Service{DB: pool, Tickets: hd, IssueIDByKey: bd.IssueIDByKey, Files: hd.Files}
	ents := entity.Registry{"page": kbs.ResolvePage}
	cfg := &config.Config{Env: "dev", PublicURL: "https://desk.example", TrustedProxies: []netip.Prefix{netip.MustParsePrefix("127.0.0.1/32")}}
	mailer := &fakeMailer{}
	ts := httptest.NewServer(New(Deps{Cfg: cfg, DB: pool, Auth: svc, Helpdesk: hd, Boards: bd, KB: kbs, Mailer: mailer,
		Links: &links.Service{DB: pool, Entities: ents}, Search: map[string]search.Searcher{"page": kbs.Search}}))
	defer ts.Close()
	newClient := func(ip string) *client {
		jar, _ := cookiejar.New(nil)
		return &client{t: t, base: ts.URL, http: &http.Client{Jar: jar}, ip: ip}
	}

	const ownerEmail, pw = "owner@example.com", "a-long-test-password"
	svc.CreateOwner(ctx, ownerEmail, pw)
	owner := newClient("203.0.113.40")
	var ownerSeed []byte
	signIn(t, owner, ownerEmail, pw, &clock, &ownerSeed)
	st, body := owner.do("POST", "/api/agents", map[string]any{"email": "j@example.com", "name": "J", "role": "agent", "modules": []string{"tickets", "kb", "journal"}})
	expect(t, st, 201, body, "invited")
	tok := token(t, mailer.last(t, "j@example.com").body)
	agent := newClient("203.0.113.41")
	agent.do("POST", "/api/auth/invite/accept", map[string]string{"token": tok, "name": "J", "password": pw})
	clock = clock.Add(30 * time.Second)
	_, body = agent.do("POST", "/api/auth/totp/setup", nil)
	var setup struct{ Secret string }
	json.Unmarshal(body, &setup)
	agent.do("POST", "/api/auth/totp/confirm", map[string]string{"code": code(decodeB32(t, setup.Secret), clock)})

	// Journal: same day, two different pages.
	var mine, theirs struct {
		ID      int64
		SpaceID int64 `json:"space_id"`
	}
	st, body = owner.do("GET", "/api/kb/daily?date=2026-12-09", nil)
	expect(t, st, 200, body, "2026-12-09")
	json.Unmarshal(body, &mine)
	st, body = agent.do("GET", "/api/kb/daily?date=2026-12-09", nil)
	expect(t, st, 200, body, "2026-12-09")
	json.Unmarshal(body, &theirs)
	if mine.ID == theirs.ID || mine.ID == 0 {
		t.Fatalf("journal pages shared: owner %d agent %d", mine.ID, theirs.ID)
	}
	st, body = owner.do("GET", "/api/kb/daily?date=2026-12-09", nil)
	if !strings.Contains(string(body), `"id":`+itoa(mine.ID)+`,`) {
		t.Fatalf("daily not stable for the owner: %s", body)
	}
	agent.do("PATCH", "/api/kb/pages/"+itoa(theirs.ID), map[string]any{"body": "secret kiwi plans"})
	// Neither can open, list, search or link to the other's page.
	for _, c := range []struct {
		who  *client
		page int64
	}{{owner, theirs.ID}, {agent, mine.ID}} {
		if st, _ := c.who.do("GET", "/api/kb/pages/"+itoa(c.page), nil); st != 404 {
			t.Fatalf("opened someone else's journal page: %d", st)
		}
		if st, _ := c.who.do("PATCH", "/api/kb/pages/"+itoa(c.page), map[string]any{"body": "x"}); st != 404 {
			t.Fatalf("edited someone else's journal page: %d", st)
		}
	}
	_, body = owner.do("GET", "/api/kb/spaces/"+itoa(mine.SpaceID)+"/tree", nil)
	if strings.Contains(string(body), `"id":`+itoa(theirs.ID)+`,`) || !strings.Contains(string(body), `"id":`+itoa(mine.ID)+`,`) {
		t.Fatalf("owner's journal tree: %s", body)
	}
	_, body = owner.do("GET", "/api/search?q=kiwi", nil)
	if strings.Contains(string(body), "2026-12-09") {
		t.Fatalf("search leaks the agent's journal: %s", body)
	}
	_, body = agent.do("GET", "/api/search?q=kiwi", nil)
	if !strings.Contains(string(body), "2026-12-09") {
		t.Fatalf("agent cannot find their own journal: %s", body)
	}
	_, body = owner.do("GET", "/api/activity?entity_type=page&limit=200", nil)
	if strings.Contains(string(body), `"entity_id":`+itoa(theirs.ID)+`,`) {
		t.Fatalf("activity leaks the agent's journal: %s", body)
	}

	// Saved views.
	st, body = agent.do("POST", "/api/saved-views", map[string]any{"name": "My urgent", "params": map[string]string{"priority": "urgent"}})
	expect(t, st, 201, body, "My urgent")
	var v struct{ ID int64 }
	json.Unmarshal(body, &v)
	st, body = owner.do("GET", "/api/saved-views", nil)
	if strings.Contains(string(body), "My urgent") {
		t.Fatalf("owner sees the agent's view: %s", body)
	}
	if st, _ := owner.do("PATCH", "/api/saved-views/"+itoa(v.ID), map[string]any{"name": "Taken"}); st != 404 {
		t.Fatalf("owner renamed the agent's view: %d", st)
	}
	if st, _ := owner.do("DELETE", "/api/saved-views/"+itoa(v.ID), nil); st != 404 {
		t.Fatalf("owner deleted the agent's view: %d", st)
	}
	_, body = agent.do("GET", "/api/saved-views", nil)
	if !strings.Contains(string(body), "My urgent") {
		t.Fatalf("agent lost their view: %s", body)
	}
}
