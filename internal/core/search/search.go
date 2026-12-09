// Package search runs one query across modules (tickets, issues, pages) for
// the Ctrl+K palette. Each module registers a Searcher.
package search

import (
	"context"
	"net/http"
	"sort"
	"strings"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/httpx"
)

type Result struct {
	Type    string  `json:"type"`
	ID      int64   `json:"id"`
	Title   string  `json:"title"`
	Snippet string  `json:"snippet"`
	Href    string  `json:"href"`
	Rank    float64 `json:"-"`
}

type Searcher func(ctx context.Context, q string, limit int) ([]Result, error)

type Handler struct {
	Searchers map[string]Searcher
	// Allowed reports whether the caller may see results of a searcher
	// (module access); nil allows everything.
	Allowed func(r *http.Request, key string) bool
}

func (h *Handler) Routes(mux *http.ServeMux, wrap func(http.HandlerFunc) http.HandlerFunc) {
	mux.HandleFunc("GET /api/search", wrap(h.search))
}

func (h *Handler) search(w http.ResponseWriter, r *http.Request) {
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	if len(q) < 2 || len(q) > 200 {
		httpx.JSON(w, http.StatusOK, map[string]any{"items": []Result{}})
		return
	}
	var all []Result
	for key, s := range h.Searchers {
		if h.Allowed != nil && !h.Allowed(r, key) {
			continue
		}
		res, err := s(r.Context(), q, 8)
		if err != nil {
			httpx.Fail(w, r, err)
			return
		}
		all = append(all, res...)
	}
	sort.SliceStable(all, func(i, j int) bool { return all[i].Rank > all[j].Rank })
	if len(all) > 20 {
		all = all[:20]
	}
	if all == nil {
		all = []Result{}
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"items": all})
}

// PrefixQuery turns user input into a safe to_tsquery string with prefix
// matching on every word: "devo kube" -> "devo:* & kube:*". Returns "" when
// nothing searchable remains.
func PrefixQuery(q string) string {
	var parts []string
	for _, w := range strings.Fields(q) {
		var b strings.Builder
		for _, r := range w {
			if r == '_' || r == '-' || r == '.' || ('0' <= r && r <= '9') || ('a' <= r && r <= 'z') || ('A' <= r && r <= 'Z') || r > 127 {
				if r == '-' || r == '.' {
					r = ' '
				}
				b.WriteRune(r)
			}
		}
		for _, piece := range strings.Fields(b.String()) {
			parts = append(parts, strings.ToLower(piece)+":*")
		}
		if len(parts) >= 8 {
			break
		}
	}
	return strings.Join(parts, " & ")
}
