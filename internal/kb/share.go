package kb

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"errors"
	"html/template"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/microcosm-cc/bluemonday"
	"github.com/yuin/goldmark"
	"github.com/yuin/goldmark/extension"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/activity"
)

type ShareLink struct {
	ID           int64      `json:"id"`
	PageID       int64      `json:"page_id"`
	URL          string     `json:"url,omitempty"` // only returned once, at creation
	ExpiresAt    time.Time  `json:"expires_at"`
	RevokedAt    *time.Time `json:"revoked_at"`
	Views        int        `json:"views"`
	LastViewedAt *time.Time `json:"last_viewed_at"`
	CreatedAt    time.Time  `json:"created_at"`
}

func hashToken(t string) []byte { h := sha256.Sum256([]byte(t)); return h[:] }

// CreateShare issues a read-only link valid for `days` (1–90). The token is
// shown once; only its hash is stored.
func (s *Service) CreateShare(ctx context.Context, pageID int64, days int) (ShareLink, error) {
	if days < 1 || days > 90 {
		return ShareLink{}, invalid("links last 1–90 days")
	}
	if _, err := s.Page(ctx, pageID); err != nil {
		return ShareLink{}, err
	}
	raw := make([]byte, 24)
	if _, err := rand.Read(raw); err != nil {
		return ShareLink{}, err
	}
	token := base64.RawURLEncoding.EncodeToString(raw)
	var l ShareLink
	err := s.DB.QueryRow(ctx, `INSERT INTO share_links (page_id, token_hash, expires_at) VALUES ($1,$2,$3)
		RETURNING id, page_id, expires_at, revoked_at, views, last_viewed_at, created_at`,
		pageID, hashToken(token), s.now().AddDate(0, 0, days)).
		Scan(&l.ID, &l.PageID, &l.ExpiresAt, &l.RevokedAt, &l.Views, &l.LastViewedAt, &l.CreatedAt)
	if err != nil {
		return ShareLink{}, err
	}
	l.URL = strings.TrimRight(s.PublicURL, "/") + "/s/" + token
	_ = activity.Record(ctx, s.DB, "page", pageID, "shared", map[string]any{"days": days})
	return l, nil
}

func (s *Service) Shares(ctx context.Context, pageID int64) ([]ShareLink, error) {
	rows, err := s.DB.Query(ctx, `SELECT id, page_id, '' AS url, expires_at, revoked_at, views, last_viewed_at, created_at
		FROM share_links WHERE page_id=$1 ORDER BY created_at DESC`, pageID)
	if err != nil {
		return nil, err
	}
	out, err := pgx.CollectRows(rows, pgx.RowToStructByPos[ShareLink])
	if out == nil {
		out = []ShareLink{}
	}
	return out, err
}

func (s *Service) RevokeShare(ctx context.Context, id int64) error {
	tag, err := s.DB.Exec(ctx, `UPDATE share_links SET revoked_at=now() WHERE id=$1 AND revoked_at IS NULL`, id)
	if err == nil && tag.RowsAffected() == 0 {
		err = pgx.ErrNoRows
	}
	return err
}

var md = goldmark.New(goldmark.WithExtensions(extension.GFM))

var sharePolicy = func() *bluemonday.Policy {
	p := bluemonday.UGCPolicy()
	p.AllowAttrs("class").Matching(regexp.MustCompile(`^language-[\w-]+$`)).OnElements("code")
	p.AllowAttrs("type", "checked", "disabled").OnElements("input")
	p.AllowElements("input")
	p.RequireNoReferrerOnLinks(true)
	p.AddTargetBlankToFullyQualifiedLinks(true)
	return p
}()

// Wiki links and mentions point at private pages; on a public page they
// become plain text so titles leak, but not URLs or other content.
var mentionRe = regexp.MustCompile(`\[\[([^\[\]|\n]+)(?:\|([^\[\]\n]*))?\]\]`)

func renderPublic(body, token string) template.HTML {
	return renderMarkdown(plainMentions(publicAssets(body, token), nil))
}

// plainMentions rewrites [[links]] for readers outside: a title in links
// (lower case, to its address) becomes a link, anything else plain text.
// Code blocks are left alone, since [[ is also shell syntax.
func plainMentions(body string, links map[string]string) string {
	lines := strings.Split(body, "\n")
	inFence := false
	for i, line := range lines {
		if strings.HasPrefix(strings.TrimSpace(line), "```") {
			inFence = !inFence
			continue
		}
		if !inFence {
			lines[i] = mentionRe.ReplaceAllStringFunc(line, func(m string) string { return plainMention(m, links) })
		}
	}
	return strings.Join(lines, "\n")
}

func plainMention(m string, links map[string]string) string {
	parts := mentionRe.FindStringSubmatch(m)
	t, label := strings.TrimSpace(parts[1]), strings.TrimSpace(parts[2])
	if path := links[strings.ToLower(t)]; path != "" {
		if label == "" {
			label = t
		}
		return "[" + label + "](" + path + ")"
	}
	if label != "" {
		return label
	}
	if i := strings.Index(t, ":"); i > 0 && (strings.EqualFold(t[:i], "ticket") || strings.EqualFold(t[:i], "task") || strings.EqualFold(t[:i], "issue") || strings.EqualFold(t[:i], "drawing")) {
		if strings.EqualFold(t[:i], "issue") { // the older spelling of task
			return "Task " + strings.TrimSpace(t[i+1:])
		}
		return strings.ToUpper(t[:1]) + t[1:i] + " " + strings.TrimSpace(t[i+1:])
	}
	return t
}

func renderMarkdown(body string) template.HTML {
	var buf bytes.Buffer
	if err := md.Convert([]byte(body), &buf); err != nil {
		return template.HTML(template.HTMLEscapeString(body))
	}
	return template.HTML(sharePolicy.SanitizeBytes(buf.Bytes())) // #nosec G203 -- sanitised above
}

var shareTpl = template.Must(template.New("share").Parse(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><title>{{.Title}}</title>
<style>
body{margin:0;background:#fafafa;color:#18181b;font:16px/1.65 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{max-width:46rem;margin:0 auto;padding:3rem 1.25rem 4rem;background:#fff;min-height:100vh;box-sizing:border-box}
h1,h2,h3{line-height:1.25} h1{font-size:2rem;margin-top:0} a{color:#4f46e5}
pre{background:#f4f4f5;padding:1rem;border-radius:8px;overflow:auto;font-size:.875rem} code{font-family:ui-monospace,Menlo,monospace}
:not(pre)>code{background:#f4f4f5;padding:.1rem .3rem;border-radius:4px;font-size:.9em}
table{border-collapse:collapse;width:100%} th,td{border:1px solid #e4e4e7;padding:.4rem .6rem;text-align:left}
blockquote{margin:0;padding-left:1rem;border-left:3px solid #e4e4e7;color:#52525b} img{max-width:100%}
footer{margin-top:3rem;font-size:.8rem;color:#a1a1aa}
@media (prefers-color-scheme:dark){body{background:#09090b;color:#e4e4e7}main{background:#18181b}pre,:not(pre)>code{background:#27272a}th,td{border-color:#3f3f46}a{color:#818cf8}}
</style></head><body><main>
{{if .ShowTitle}}<h1>{{.Title}}</h1>{{end}}
{{.Body}}
<footer>Shared read-only from workdesk · updated {{.Updated}} · link expires {{.Expires}}</footer>
</main></body></html>`))

var goneTpl = `<!doctype html><meta charset="utf-8"><meta name="robots" content="noindex"><title>Link unavailable</title>
<body style="font:16px system-ui;padding:3rem;text-align:center;color:#52525b"><h1>This link is no longer available</h1><p>It may have expired or been revoked.</p></body>`

// ServeShare renders a shared page. Unknown, expired and revoked tokens all
// get the same 404 so tokens cannot be probed.
func (s *Service) ServeShare(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("X-Robots-Tag", "noindex, nofollow")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' https: data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
	token := r.PathValue("token")
	gone := func() {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.WriteHeader(http.StatusNotFound)
		_, _ = w.Write([]byte(goneTpl))
	}
	if len(token) < 20 || len(token) > 64 {
		gone()
		return
	}
	var (
		linkID  int64
		expires time.Time
		p       Page
	)
	err := s.DB.QueryRow(r.Context(), `SELECT l.id, l.expires_at, p.title, p.body, p.updated_at FROM share_links l
		JOIN pages p ON p.id = l.page_id WHERE l.token_hash=$1 AND l.revoked_at IS NULL AND l.expires_at > $2`,
		hashToken(token), s.now()).Scan(&linkID, &expires, &p.Title, &p.Body, &p.UpdatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		gone()
		return
	}
	if err != nil {
		http.Error(w, "error", http.StatusInternalServerError)
		return
	}
	_, _ = s.DB.Exec(r.Context(), `UPDATE share_links SET views = views + 1, last_viewed_at = now() WHERE id=$1`, linkID)
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	_ = shareTpl.Execute(w, map[string]any{
		"Title":     p.Title,
		"ShowTitle": !strings.HasPrefix(strings.TrimSpace(p.Body), "# "),
		"Body":      renderPublic(p.Body, token),
		"Updated":   p.UpdatedAt.In(s.loc(r.Context())).Format("2 Jan 2006"),
		"Expires":   expires.In(s.loc(r.Context())).Format("2 Jan 2006"),
	})
}

// ServeShareAsset serves an image of a shared page through its share link.
// Only assets of that page are reachable, and a dead link serves nothing.
func (s *Service) ServeShareAsset(w http.ResponseWriter, r *http.Request) {
	token := r.PathValue("token")
	aid, err := strconv.ParseInt(r.PathValue("aid"), 10, 64)
	if err != nil || aid <= 0 || len(token) < 20 || len(token) > 64 {
		http.NotFound(w, r)
		return
	}
	var pageID int64
	err = s.DB.QueryRow(r.Context(), `SELECT page_id FROM share_links WHERE token_hash=$1 AND revoked_at IS NULL AND expires_at > $2`,
		hashToken(token), s.now()).Scan(&pageID)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	sha, mt, err := s.asset(r.Context(), aid, pageID)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("X-Robots-Tag", "noindex, nofollow")
	s.serveAsset(w, r, sha, mt)
}
