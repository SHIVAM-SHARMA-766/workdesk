package notify

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/testdb"
)

type choices = map[string]map[string]bool

// The workspace sets defaults and locks; people keep their own choices where
// it left them one.
func TestWorkspaceRules(t *testing.T) {
	ctx := context.Background()
	pool := testdb.New(t, "notify_rules")
	person := func(name, prefs string, emailOn bool) (n int64) {
		if err := pool.QueryRow(ctx, `INSERT INTO users (email, password_hash, name, status, notify_email, notify_prefs)
			VALUES ($1 || '@x.io','x',$1,'active',$2,$3::jsonb) RETURNING id`, name, emailOn, prefs).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}
	follows := person("asha", `{}`, true)
	chose := person("ravi", `{"mention":{"email":false},"ticket_new":{"email":true}}`, false)
	// got is what one mention leaves behind: "app", "email", "app+email" or "".
	got := func(u int64, kind string) string {
		t.Helper()
		pool.Exec(ctx, `DELETE FROM notifications`)
		if err := Send(ctx, pool, u, 0, kind, "t", "b", "/x"); err != nil {
			t.Fatal(err)
		}
		var app bool
		var st string
		if pool.QueryRow(ctx, `SELECT in_app, email_state FROM notifications WHERE user_id=$1`, u).Scan(&app, &st) != nil {
			return ""
		}
		var parts []string
		if app {
			parts = append(parts, "app")
		}
		if st == "" {
			parts = append(parts, "email")
		}
		return strings.Join(parts, "+")
	}
	want := func(when string, u int64, kind, w string) {
		t.Helper()
		if g := got(u, kind); g != w {
			t.Fatalf("%s: %s = %q, want %q", when, kind, g, w)
		}
	}

	admin := true
	mux := http.NewServeMux()
	(&Handler{DB: pool, IsAdmin: func(*http.Request) bool { return admin }}).Routes(mux, func(h http.HandlerFunc) http.HandlerFunc { return h })
	type answer struct {
		Items []struct {
			Key         string
			App, Email  bool
			AppLocked   bool `json:"app_locked"`
			EmailLocked bool `json:"email_locked"`
			Builtin     struct{ App, Email bool }
			Own         []string
		}
		EmailOff []string `json:"email_off"`
	}
	call := func(method, path, body string) (int, answer) {
		t.Helper()
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, httptest.NewRequest(method, "/api/settings/notifications"+path, strings.NewReader(body)))
		var a answer
		_ = json.Unmarshal(w.Body.Bytes(), &a)
		return w.Code, a
	}
	set := func(event, body string) answer {
		t.Helper()
		code, a := call("PATCH", "/"+event, body)
		if code != 200 {
			t.Fatalf("set %s %s: %d", event, body, code)
		}
		return a
	}
	own := func(a answer, key string) string {
		for _, i := range a.Items {
			if i.Key == key {
				return strings.Join(i.Own, ",")
			}
		}
		return "missing"
	}

	want("built in", follows, "mention", "app+email")
	want("built in", chose, "mention", "app")
	want("built in", follows, "ticket_new", "app")
	want("built in", chose, "ticket_new", "app+email")

	// A default reaches who did not choose; a choice stands.
	a := set("ticket_new", `{"app":false}`)
	want("default off", follows, "ticket_new", "")
	want("default off", chose, "ticket_new", "email")
	if own(a, "ticket_new") != "ravi" || own(a, "mention") != "ravi" || own(a, "sla") != "" || strings.Join(a.EmailOff, ",") != "ravi" {
		t.Fatalf("own choices: %+v", a)
	}
	a = set("ticket_new", `{"email":true}`)
	want("default email", follows, "ticket_new", "email")
	if own(a, "ticket_new") != "" {
		t.Fatal("a choice equal to the default still counts as own")
	}

	// A lock wins over choices, and gives them back when lifted.
	a = set("mention", `{"email":true,"email_locked":true}`)
	want("locked on", chose, "mention", "app+email")
	if own(a, "mention") != "" {
		t.Fatal("own choice shown under a lock")
	}
	set("mention", `{"email":false,"app":false,"app_locked":true}`)
	want("locked off", follows, "mention", "")
	want("locked off", chose, "mention", "")
	set("mention", `{"app":true,"email":true,"app_locked":false,"email_locked":false}`)
	want("unlocked", chose, "mention", "app")

	// Only changes are written down, in words.
	set("mention", `{"app":true}`)
	var n int
	var last string
	pool.QueryRow(ctx, `SELECT count(*) FROM activity WHERE entity_type='settings'`).Scan(&n)
	pool.QueryRow(ctx, `SELECT data::text FROM activity WHERE entity_type='settings' ORDER BY id DESC LIMIT 1`).Scan(&last)
	if n != 5 || !strings.Contains(last, "off for everyone → on by default") || !strings.Contains(last, "Mentioned") {
		t.Fatalf("activity: %d %s", n, last)
	}

	if code, _ := call("PATCH", "/nope", `{"app":true}`); code != 404 {
		t.Fatalf("unknown event: %d", code)
	}
	if code, a := call("DELETE", "", ""); code != 200 || a.Items[2].Key != "ticket_new" || !a.Items[2].App || a.Items[2].Email {
		t.Fatalf("reset: %d %+v", code, a)
	}
	want("reset", follows, "ticket_new", "app")
	want("reset", chose, "ticket_new", "app+email")

	admin = false
	for _, m := range [][2]string{{"GET", ""}, {"PATCH", "/mention"}, {"DELETE", ""}} {
		if code, _ := call(m[0], m[1], `{"app":false}`); code != 403 {
			t.Fatalf("%s as an agent: %d", m[0], code)
		}
	}
}

func TestMergePrefs(t *testing.T) {
	events := append([]Event(nil), Events...)
	for i := range events {
		if events[i].Key == "sla" {
			events[i].EmailLocked = true
		}
	}
	str := func(c choices) string { b, _ := json.Marshal(c); return string(b) }
	stored := choices{"mention": {"email": false}, "sla": {"email": false}}
	for _, c := range []struct {
		change choices
		want   string // JSON, or "" for refused
	}{
		{choices{"ticket_new": {"email": true}}, `{"mention":{"email":false},"sla":{"email":false},"ticket_new":{"email":true}}`},
		{choices{"mention": {"email": true}}, `{"sla":{"email":false}}`},
		{choices{"mention": {"app": true}}, `{"mention":{"email":false},"sla":{"email":false}}`},
		{choices{"sla": {"email": true, "app": false}}, `{"mention":{"email":false},"sla":{"app":false,"email":false}}`},
		{choices{"sla": {"email": false}}, ""},
		{choices{"nope": {"app": true}}, ""},
		{choices{"mention": {"sms": true}}, ""},
	} {
		got, err := MergePrefs(events, stored, c.change)
		if (err != nil) != (c.want == "") || err == nil && str(got) != c.want {
			t.Errorf("%s: %s, %v; want %s", str(c.change), str(got), err, c.want)
		}
	}
	if str(stored) != `{"mention":{"email":false},"sla":{"email":false}}` {
		t.Fatal("the stored map was changed in place")
	}
}
