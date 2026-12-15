package search

import (
	"context"
	"encoding/json"
	"net/http/httptest"
	"testing"
)

func TestPrefixQuery(t *testing.T) {
	for in, want := range map[string]string{
		"devo kube":         "devo:* & kube:*",
		"WD-12":             "wd:* & 12:*",
		"'; drop table x &": "drop:* & table:* & x:*",
		"   ":               "",
		"नमस्ते":            "नमस्ते:*",
	} {
		if got := PrefixQuery(in); got != want {
			t.Errorf("PrefixQuery(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestQuoteless(t *testing.T) {
	for in, want := range map[string]string{
		"Thanks, fixed.\n\nOn Mon, 3 Mar 2026 at 10:00, Ann <a@x.invalid> wrote:\n> it is broken": "Thanks, fixed.",
		"Top line\n> quoted\nbottom line":                    "Top line\nbottom line",
		"> only quoted":                                      "> only quoted",
		"Hi\n-----Original Message-----\nFrom: someone else": "Hi",
	} {
		if got := Quoteless(in); got != want {
			t.Errorf("Quoteless(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestHandlerTypeFilter(t *testing.T) {
	calls := map[string]int{}
	fake := func(key string, types ...string) Searcher {
		return func(_ context.Context, _ string, limit int) ([]Result, error) {
			calls[key] = limit
			var out []Result
			for i, ty := range types {
				out = append(out, Result{Type: ty, ID: int64(i + 1), Title: key, Rank: float64(i)})
			}
			return out, nil
		}
	}
	h := &Handler{Searchers: map[string]Searcher{"ticket": fake("ticket", "ticket"), "crm": fake("crm", "contact", "company")}}
	get := func(url string) (int, []Result) {
		rec := httptest.NewRecorder()
		h.search(rec, httptest.NewRequest("GET", url, nil))
		var body struct{ Items []Result }
		_ = json.Unmarshal(rec.Body.Bytes(), &body)
		return rec.Code, body.Items
	}
	if code, items := get("/api/search?q=ab"); code != 200 || len(items) != 3 || calls["ticket"] != perType {
		t.Fatalf("everything: code %d, %d items, limit %d", code, len(items), calls["ticket"])
	}
	calls = map[string]int{}
	code, items := get("/api/search?q=ab&type=company")
	if code != 200 || len(items) != 1 || items[0].Type != "company" || calls["crm"] != oneType || calls["ticket"] != 0 {
		t.Fatalf("company only: code %d, items %+v, calls %v", code, items, calls)
	}
	if code, _ := get("/api/search?q=ab&type=nope"); code != 400 {
		t.Fatalf("unknown type: code %d, want 400", code)
	}
}
