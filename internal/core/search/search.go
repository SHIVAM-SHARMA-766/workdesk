// Package search runs one query across modules (tickets, issues, pages) for
// the search page. Each module registers a Searcher.
package search

import (
	"context"
	"net/http"
	"regexp"
	"sort"
	"strings"
	"time"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/httpx"
)

type Result struct {
	Type    string `json:"type"`
	ID      int64  `json:"id"`
	Title   string `json:"title"`
	Snippet string `json:"snippet"`
	Href    string `json:"href"`
	// Optional context a result type can add (tickets: status and last mail).
	Status     string     `json:"status,omitempty"`
	StatusName string     `json:"status_name,omitempty"`
	At         *time.Time `json:"at,omitempty"`
	Rank       float64    `json:"-"`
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

var (
	mdLink     = regexp.MustCompile(`!?\[([^\]]*)\]\([^)]*\)`)                      // [text](url), ![alt](src)
	mdWiki     = regexp.MustCompile(`\[\[(?:[a-z]+:)?([^\]|]*)(?:\|([^\]]*))?\]\]`) // [[page]], [[issue:WD-3|label]]
	mdMarks    = regexp.MustCompile("(?m)^\\s*(?:#{1,6}|>|[-*+]|\\d+\\.)\\s+|[*_`~]{1,3}|<[^>]+>")
	whitespace = regexp.MustCompile(`\s+`)
)

// Snippet turns a Markdown body into plain text around the first search
// word: about max runes, cut at word boundaries, with … where text is left out.
func Snippet(body, q string, max int) string {
	t := mdWiki.ReplaceAllStringFunc(body, func(m string) string {
		p := mdWiki.FindStringSubmatch(m)
		if p[2] != "" {
			return p[2]
		}
		return p[1]
	})
	t = mdLink.ReplaceAllString(t, "$1")
	t = mdMarks.ReplaceAllString(t, " ")
	t = strings.TrimSpace(whitespace.ReplaceAllString(t, " "))
	r := []rune(t)
	if len(r) <= max {
		return t
	}
	start := 0
	low := strings.ToLower(t)
	for _, w := range strings.Fields(strings.ToLower(q)) {
		if i := strings.Index(low, w); i >= 0 {
			start = max/4 - len([]rune(low[:i]))
			start = -start
			break
		}
	}
	if start < 0 {
		start = 0
	}
	if start > len(r)-max {
		start = len(r) - max
	}
	end := start + max
	// Move the cuts to the nearest space so words are not split.
	for start > 0 && start < len(r) && r[start-1] != ' ' {
		start++
	}
	for end < len(r) && end > start && r[end] != ' ' {
		end--
	}
	out := strings.TrimSpace(string(r[start:end]))
	if start > 0 {
		out = "…" + out
	}
	if end < len(r) {
		out += "…"
	}
	return out
}
