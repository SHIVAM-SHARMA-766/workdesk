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
	// Optional context a result type can add: Ref is the short handle people
	// quote (#12, WD-3), Meta the "where" line (requester, space, company),
	// Status/StatusName the state (ticket status, task column) and At when
	// it last changed.
	Ref        string     `json:"ref,omitempty"`
	Meta       string     `json:"meta,omitempty"`
	Done       bool       `json:"done,omitempty"`
	Status     string     `json:"status,omitempty"`
	StatusName string     `json:"status_name,omitempty"`
	At         *time.Time `json:"at,omitempty"`
	Rank       float64    `json:"-"`
}

type Searcher func(ctx context.Context, q string, limit int) ([]Result, error)

// Types maps a result type the page can filter on to the searcher that
// produces it (contacts and companies share one).
var Types = map[string]string{"ticket": "ticket", "issue": "issue", "page": "page", "drawing": "drawing", "contact": "crm", "company": "crm"}

const (
	perType = 8  // results per searcher on the "everything" view
	oneType = 50 // results when the page is narrowed to one type
)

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
	only := r.URL.Query().Get("type")
	if len(q) < 2 || len(q) > 200 {
		httpx.JSON(w, http.StatusOK, map[string]any{"items": []Result{}})
		return
	}
	limit := perType
	if only != "" {
		if _, ok := Types[only]; !ok {
			httpx.Fail(w, r, httpx.NewError(http.StatusBadRequest, "invalid", "Unknown result type."))
			return
		}
		limit = oneType
	}
	var all []Result
	for key, s := range h.Searchers {
		if only != "" && Types[only] != key {
			continue
		}
		if h.Allowed != nil && !h.Allowed(r, key) {
			continue
		}
		res, err := s(r.Context(), q, limit)
		if err != nil {
			httpx.Fail(w, r, err)
			return
		}
		for _, x := range res {
			if only == "" || x.Type == only {
				all = append(all, x)
			}
		}
	}
	sort.SliceStable(all, func(i, j int) bool { return all[i].Rank > all[j].Rank })
	if all == nil {
		all = []Result{}
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"items": all, "limit": limit})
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
	mdTasks    = regexp.MustCompile(`(?m)\[[ xX]\]\s*|^\s*(?:---+|\|?[-:| ]+\|[-:| ]*)\s*$`) // task boxes, rules, table borders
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
	t = mdTasks.ReplaceAllString(t, " ")
	t = strings.ReplaceAll(t, "|", " ")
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

var onWrote = regexp.MustCompile(`(?i)^\s*on .{4,200} wrote:\s*$`)

// Quoteless drops the quoted history from an email body (lines starting
// with ">" and everything after an "On … wrote:" line) so a snippet shows
// what this message said, not the one it answers. When nothing is left the
// body is returned as is.
func Quoteless(body string) string {
	var keep []string
	for _, line := range strings.Split(body, "\n") {
		if onWrote.MatchString(line) || strings.TrimSpace(line) == "-----Original Message-----" {
			break
		}
		if strings.HasPrefix(strings.TrimSpace(line), ">") {
			continue
		}
		keep = append(keep, line)
	}
	if out := strings.TrimSpace(strings.Join(keep, "\n")); out != "" {
		return out
	}
	return body
}
