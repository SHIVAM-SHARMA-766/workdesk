package kb

import (
	"context"
	"encoding/xml"
	"errors"
	"fmt"
	"html/template"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
	"unicode"

	"github.com/jackc/pgx/v5"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/activity"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/auth"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/search"
)

// Site is the workspace's public help centre: whether it is on, and the
// company name and logo it shows.
type Site struct {
	On   bool
	Name string
	Logo string // file id, "" when none
}

func (s *Service) site(ctx context.Context) Site {
	if s.Site == nil {
		return Site{}
	}
	return s.Site(ctx)
}

// PublicArticle is the public copy of an article: what the world sees, and
// the page version it was copied from.
type PublicArticle struct {
	URL          string     `json:"url"`
	Title        string     `json:"title"`
	Version      int        `json:"version"`
	Stale        bool       `json:"stale"` // the article changed since
	PublicAt     time.Time  `json:"public_at"`
	UpdatedAt    time.Time  `json:"updated_at"`
	Views        int        `json:"views"` // not counting signed-in people
	LastViewedAt *time.Time `json:"last_viewed_at"`
}

// publicFrom is the public articles with their categories. The trigger
// already removes withdrawn articles; the conditions are a second lock.
const publicFrom = ` FROM public_articles a JOIN pages p ON p.id = a.page_id JOIN spaces c ON c.id = p.space_id
	WHERE c.kind = 'normal' AND p.owner_id IS NULL AND p.published_at IS NOT NULL `

// slug makes the readable part of a public address: "12-reset-your-password".
func slug(id int64, title string) string {
	var b strings.Builder
	b.WriteString(strconv.FormatInt(id, 10))
	n, dash := 0, true
	for _, r := range strings.ToLower(title) {
		if n >= 60 {
			break
		}
		if unicode.IsLetter(r) || unicode.IsDigit(r) || unicode.IsMark(r) {
			if dash {
				b.WriteByte('-')
				dash = false
			}
			b.WriteRune(r)
			n++
		} else {
			dash = true
		}
	}
	return b.String()
}

func slugID(v string) int64 {
	head, _, _ := strings.Cut(v, "-")
	id, err := strconv.ParseInt(head, 10, 64)
	if err != nil || id <= 0 {
		return 0
	}
	return id
}

func articlePath(id int64, title string) string { return "/help/a/" + url.PathEscape(slug(id, title)) }

func (s *Service) absolute(path string) string { return strings.TrimRight(s.PublicURL, "/") + path }

// Public returns an article's public copy, or nil when it is not public.
func (s *Service) Public(ctx context.Context, id int64) (*PublicArticle, error) {
	var a PublicArticle
	err := s.DB.QueryRow(ctx, `SELECT a.title, a.version, (a.title, a.body) IS DISTINCT FROM (p.title, p.body), a.public_at, a.updated_at, a.views, a.last_viewed_at
		FROM public_articles a JOIN pages p ON p.id = a.page_id WHERE a.page_id=$1`, id).
		Scan(&a.Title, &a.Version, &a.Stale, &a.PublicAt, &a.UpdatedAt, &a.Views, &a.LastViewedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	a.URL = s.absolute(articlePath(id, a.Title))
	return &a, nil
}

// MakePublic puts a published article on the public help centre, or updates
// its public copy. version is the page version the caller saw (0 skips the
// check), so nobody publishes text they have not read.
func (s *Service) MakePublic(ctx context.Context, id int64, version int) (*PublicArticle, error) {
	if !s.site(ctx).On {
		return nil, fmt.Errorf("%w: the public help centre is off. An admin can turn it on in Settings", ErrConflict)
	}
	err := pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		p, err := scanPage(tx.QueryRow(ctx, `SELECT `+pageCols+` FROM pages WHERE id=$1 FOR UPDATE`, id))
		if err != nil {
			return err
		}
		if p.PublishedAt == nil {
			return invalid("publish the article first: drafts cannot be public")
		}
		if version != 0 && version != p.Version {
			return fmt.Errorf("%w: this article was changed elsewhere (version %d, you have %d). Reload to see the latest", ErrConflict, p.Version, version)
		}
		if strings.TrimSpace(p.Body) == "" {
			return invalid("the article is empty: write something before making it public")
		}
		var created bool
		if err := tx.QueryRow(ctx, `INSERT INTO public_articles (page_id, title, body, version) VALUES ($1,$2,$3,$4)
			ON CONFLICT (page_id) DO UPDATE SET title=excluded.title, body=excluded.body, version=excluded.version,
				updated_at = CASE WHEN (public_articles.title, public_articles.body) IS DISTINCT FROM (excluded.title, excluded.body) THEN now() ELSE public_articles.updated_at END
			RETURNING xmax = 0`, id, p.Title, p.Body, p.Version).Scan(&created); err != nil {
			return err
		}
		action := "public_updated"
		if created {
			action = "made_public"
		}
		return activity.Record(ctx, tx, "page", id, action, map[string]any{"title": p.Title})
	})
	if err != nil {
		return nil, err
	}
	return s.Public(ctx, id)
}

// MakePrivate takes an article off the public help centre.
func (s *Service) MakePrivate(ctx context.Context, id int64) error {
	return pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		var title string
		if err := tx.QueryRow(ctx, `DELETE FROM public_articles WHERE page_id=$1 RETURNING title`, id).Scan(&title); err != nil {
			return err
		}
		return activity.Record(ctx, tx, "page", id, "made_private", map[string]any{"title": title})
	})
}

func (h *Handler) makePublic(w http.ResponseWriter, r *http.Request) {
	pid, err := id(r, "id")
	if err != nil {
		fail(w, r, err)
		return
	}
	if in, ok := decode[struct {
		Version int `json:"version"`
	}](w, r); ok {
		a, err := h.Svc.MakePublic(r.Context(), pid, in.Version)
		reply(w, r, http.StatusOK, a, err)
	}
}

func (h *Handler) makePrivate(w http.ResponseWriter, r *http.Request) {
	pid, err := id(r, "id")
	if err == nil {
		err = h.Svc.MakePrivate(r.Context(), pid)
	}
	reply(w, r, http.StatusNoContent, nil, err)
}

// --- the public site: server-rendered, no scripts, no sign-in ---

type publicRef struct {
	Title, Path, Snippet, Category string
	Updated                        time.Time
}

type publicCategory struct {
	Name, Description, Color, Path string
	Count                          int
	Articles                       []publicRef
}

func (s *Service) publicRoutes(mux *http.ServeMux) {
	site := func(f func(http.ResponseWriter, *http.Request, Site) error) http.HandlerFunc {
		return func(w http.ResponseWriter, r *http.Request) {
			st := s.site(r.Context())
			err := error(pgx.ErrNoRows)
			if st.On {
				err = f(w, r, st)
			}
			switch {
			case errors.Is(err, pgx.ErrNoRows):
				s.publicPage(w, r, st, http.StatusNotFound, map[string]any{"Kind": "gone", "Title": "Page not found"})
			case err != nil:
				http.Error(w, "Something went wrong. Please try again.", http.StatusInternalServerError)
			}
		}
	}
	mux.HandleFunc("GET /help", site(s.publicHome))
	mux.HandleFunc("GET /help/c/{slug}", site(s.publicCategory))
	mux.HandleFunc("GET /help/a/{slug}", site(s.publicArticle))
	mux.HandleFunc("GET /help/sitemap.xml", site(s.publicSitemap))
	mux.HandleFunc("GET /help/i/{aid}", s.publicImage)
	mux.HandleFunc("GET /help/", site(func(w http.ResponseWriter, r *http.Request, _ Site) error {
		if r.URL.Path == "/help/" {
			http.Redirect(w, r, "/help", http.StatusMovedPermanently)
			return nil
		}
		return pgx.ErrNoRows
	}))
}

const perPublicCategory = 6

func (s *Service) publicHome(w http.ResponseWriter, r *http.Request, st Site) error {
	q := strings.TrimSpace(strings.ToValidUTF8(strings.ReplaceAll(r.URL.Query().Get("q"), "\x00", ""), ""))
	if rs := []rune(q); len(rs) > 100 {
		q = string(rs[:100])
	}
	if q != "" {
		items, err := s.publicSearch(r.Context(), q)
		if err != nil {
			return err
		}
		return s.publicPage(w, r, st, http.StatusOK, map[string]any{"Kind": "search", "Title": "Search: " + q, "Q": q, "Items": items, "NoIndex": true})
	}
	cats, err := s.publicCategories(r.Context(), 0, perPublicCategory)
	if err != nil {
		return err
	}
	return s.publicPage(w, r, st, http.StatusOK, map[string]any{"Kind": "home", "Categories": cats, "Canonical": s.absolute("/help")})
}

// publicCategories lists categories that have public articles, each with its
// first `limit` in tree order (0: all of them). only narrows to one category.
func (s *Service) publicCategories(ctx context.Context, only int64, limit int) ([]publicCategory, error) {
	rows, err := s.DB.Query(ctx, `SELECT id, name, description, color, n, page_id, title, updated_at FROM (
		SELECT c.id, c.name, c.description, c.color, c.position AS cpos, count(*) OVER (PARTITION BY c.id) AS n, a.page_id, a.title, a.updated_at,
			row_number() OVER (PARTITION BY c.id ORDER BY p.parent_id IS NOT NULL, p.position, lower(a.title)) AS i`+publicFrom+`AND ($1 = 0 OR c.id = $1)) x
		WHERE $2 = 0 OR i <= $2 ORDER BY cpos, lower(name), id, i`, only, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []publicCategory
	var last int64
	for rows.Next() {
		var cid, pid int64
		var c publicCategory
		var a publicRef
		if err := rows.Scan(&cid, &c.Name, &c.Description, &c.Color, &c.Count, &pid, &a.Title, &a.Updated); err != nil {
			return nil, err
		}
		if cid != last {
			last = cid
			c.Path = "/help/c/" + url.PathEscape(slug(cid, c.Name))
			out = append(out, c)
		}
		a.Path = articlePath(pid, a.Title)
		cur := &out[len(out)-1]
		cur.Articles = append(cur.Articles, a)
	}
	return out, rows.Err()
}

func (s *Service) publicSearch(ctx context.Context, q string) ([]publicRef, error) {
	tq := search.PrefixQuery(q)
	if tq == "" {
		return nil, nil
	}
	rows, err := s.DB.Query(ctx, `SELECT a.page_id, a.title, left(a.body, 20000), c.name, a.updated_at`+publicFrom+`
		AND a.search @@ to_tsquery('simple', $1) ORDER BY ts_rank(a.search, to_tsquery('simple', $1)) DESC, a.updated_at DESC LIMIT 30`, tq)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, func(row pgx.CollectableRow) (publicRef, error) {
		var a publicRef
		var id int64
		var body string
		err := row.Scan(&id, &a.Title, &body, &a.Category, &a.Updated)
		a.Path, a.Snippet = articlePath(id, a.Title), search.Snippet(plainMentions(body, nil), q, 180)
		return a, err
	})
}

func (s *Service) publicCategory(w http.ResponseWriter, r *http.Request, st Site) error {
	id := slugID(r.PathValue("slug"))
	if id == 0 {
		return pgx.ErrNoRows
	}
	cats, err := s.publicCategories(r.Context(), id, 0)
	if err != nil {
		return err
	}
	if len(cats) == 0 {
		return pgx.ErrNoRows
	}
	c := cats[0]
	if r.PathValue("slug") != slug(id, c.Name) {
		http.Redirect(w, r, c.Path, http.StatusFound)
		return nil
	}
	return s.publicPage(w, r, st, http.StatusOK, map[string]any{"Kind": "category", "Title": c.Name, "Category": c, "Description": c.Description, "Canonical": s.absolute(c.Path)})
}

func (s *Service) publicArticle(w http.ResponseWriter, r *http.Request, st Site) error {
	id := slugID(r.PathValue("slug"))
	if id == 0 {
		return pgx.ErrNoRows
	}
	var (
		title, body, category string
		cid                   int64
		updated               time.Time
	)
	if err := s.DB.QueryRow(r.Context(), `SELECT a.title, a.body, a.updated_at, c.id, c.name`+publicFrom+`AND a.page_id=$1`, id).
		Scan(&title, &body, &updated, &cid, &category); err != nil {
		return err
	}
	// The number finds the article, so a link survives a new title.
	path := articlePath(id, title)
	if r.PathValue("slug") != slug(id, title) {
		http.Redirect(w, r, path, http.StatusFound)
		return nil
	}
	links, err := s.publicTitles(r.Context(), body)
	if err != nil {
		return err
	}
	// The team reading its own articles is not a view.
	if r.Method == http.MethodGet && auth.FromContext(r.Context()) == nil {
		_, _ = s.DB.Exec(r.Context(), `UPDATE public_articles SET views = views + 1, last_viewed_at = now() WHERE page_id=$1`, id)
	}
	return s.publicPage(w, r, st, http.StatusOK, map[string]any{
		"Kind": "article", "Title": title, "ShowTitle": !strings.HasPrefix(strings.TrimSpace(body), "# "),
		"Body":        renderMarkdown(plainMentions(assetRe.ReplaceAllString(body, "/help/i/$1"), links)),
		"Description": search.Snippet(plainMentions(body, nil), "", 160), "Canonical": s.absolute(path),
		"Back": category, "BackPath": "/help/c/" + url.PathEscape(slug(cid, category)),
		"Updated": updated.In(s.loc(r.Context())).Format("2 Jan 2006"),
	})
}

// publicTitles maps the [[titles]] a body links to onto the public articles
// among them; links to anything else become plain text.
func (s *Service) publicTitles(ctx context.Context, body string) (map[string]string, error) {
	var titles []string
	for _, t := range parseLinks(body).titles {
		titles = append(titles, strings.ToLower(t))
	}
	out := map[string]string{}
	if len(titles) == 0 {
		return out, nil
	}
	rows, err := s.DB.Query(ctx, `SELECT a.page_id, a.title, lower(p.title)`+publicFrom+`AND (lower(p.title) = ANY($1) OR lower(a.title) = ANY($1)) ORDER BY a.page_id DESC`, titles)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var id int64
		var title, now string
		if err := rows.Scan(&id, &title, &now); err != nil {
			return nil, err
		}
		out[strings.ToLower(title)], out[now] = articlePath(id, title), articlePath(id, title)
	}
	return out, rows.Err()
}

// publicImage serves an image that a public article's public copy shows;
// images only in later edits stay private.
func (s *Service) publicImage(w http.ResponseWriter, r *http.Request) {
	aid, err := strconv.ParseInt(r.PathValue("aid"), 10, 64)
	if err != nil || aid <= 0 || !s.site(r.Context()).On {
		http.NotFound(w, r)
		return
	}
	var sha, mt string
	err = s.DB.QueryRow(r.Context(), `SELECT f.file_sha256, f.mime_type FROM page_assets f WHERE f.id=$1 AND f.page_id IN (SELECT a.page_id`+publicFrom+
		`AND a.body ~ ('/api/kb/assets/' || $1::bigint || '([^0-9]|$)'))`, aid).Scan(&sha, &mt)
	if err != nil {
		http.NotFound(w, r)
		return
	}
	s.serveAsset(w, r, sha, mt)
}

// publicSitemap lists the public articles for search engines.
func (s *Service) publicSitemap(w http.ResponseWriter, r *http.Request, _ Site) error {
	cats, err := s.publicCategories(r.Context(), 0, 0)
	if err != nil {
		return err
	}
	type loc struct {
		Loc     string `xml:"loc"`
		LastMod string `xml:"lastmod,omitempty"`
	}
	set := struct {
		XMLName xml.Name `xml:"http://www.sitemaps.org/schemas/sitemap/0.9 urlset"`
		URLs    []loc    `xml:"url"`
	}{URLs: []loc{{Loc: s.absolute("/help")}}}
	for _, c := range cats {
		set.URLs = append(set.URLs, loc{Loc: s.absolute(c.Path)})
		for _, a := range c.Articles {
			set.URLs = append(set.URLs, loc{s.absolute(a.Path), a.Updated.UTC().Format("2006-01-02")})
		}
	}
	w.Header().Set("Content-Type", "application/xml; charset=utf-8")
	_, _ = w.Write([]byte(xml.Header))
	return xml.NewEncoder(w).Encode(set)
}

func (s *Service) publicPage(w http.ResponseWriter, r *http.Request, st Site, status int, data map[string]any) error {
	// Only a live site names the company: with it off, /help says nothing.
	name := strings.TrimSpace(st.Name)
	if !st.On {
		name, st.Logo = "", ""
	}
	data["Site"], data["On"], data["Logo"] = "Help centre", st.On, ""
	if name != "" {
		data["Site"] = name + " Help"
	}
	if st.Logo != "" {
		data["Logo"] = "/api/branding/logo?v=" + st.Logo
	}
	for _, k := range []string{"Title", "Q", "Canonical", "Description", "NoIndex"} {
		if _, ok := data[k]; !ok {
			data[k] = ""
		}
	}
	h := w.Header()
	h.Set("Content-Type", "text/html; charset=utf-8")
	h.Set("Cache-Control", "no-cache") // a withdrawn article is gone on the next visit
	h.Set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' https: data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
	if status != http.StatusOK {
		data["NoIndex"] = true
	}
	w.WriteHeader(status)
	_ = helpTpl.Execute(w, data)
	return nil
}

var helpTpl = template.Must(template.New("help").Parse(`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>{{if .Title}}{{.Title}} · {{end}}{{.Site}}</title>
{{if .NoIndex}}<meta name="robots" content="noindex">{{end}}
{{if .Description}}<meta name="description" content="{{.Description}}">{{end}}
{{if .Canonical}}<link rel="canonical" href="{{.Canonical}}">{{end}}
<style>
:root{color-scheme:light dark;--bg:#fafafa;--card:#fff;--text:#18181b;--soft:#52525b;--line:#e4e4e7;--code:#f4f4f5;--link:#4338ca}
@media (prefers-color-scheme:dark){:root{--bg:#09090b;--card:#18181b;--text:#e4e4e7;--soft:#a1a1aa;--line:#3f3f46;--code:#27272a;--link:#a5b4fc}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--text);font:16px/1.65 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;overflow-wrap:break-word}
a{color:var(--link)} a:focus-visible,input:focus-visible,button:focus-visible{outline:2px solid var(--link);outline-offset:2px}
header{background:var(--card);border-bottom:1px solid var(--line)}
.bar,main,footer{max-width:60rem;margin:0 auto;padding:0 1.25rem}
.bar{display:flex;flex-wrap:wrap;align-items:center;gap:.75rem 1.5rem;padding-top:.9rem;padding-bottom:.9rem}
.brand{display:flex;align-items:center;gap:.6rem;font-weight:600;color:var(--text);text-decoration:none;margin-right:auto}
.brand img{height:28px;max-width:140px;object-fit:contain}
form{display:flex;gap:.5rem;flex:1 1 16rem;max-width:26rem}
.home form{max-width:none;margin:1.25rem 0 2.5rem}
input{flex:1;min-width:0;font:inherit;font-size:16px;padding:.45rem .75rem;border:1px solid var(--line);border-radius:8px;background:var(--card);color:var(--text)}
button{font:inherit;padding:.45rem .9rem;border:0;border-radius:8px;background:#4f46e5;color:#fff;cursor:pointer}
main{padding-top:2rem;padding-bottom:3rem}
h1,h2,h3{line-height:1.25} h1{font-size:1.9rem;margin:0 0 1rem}
.soft{color:var(--soft)} .crumbs{font-size:.875rem;margin:0 0 1.25rem}
.grid{display:grid;gap:1rem;grid-template-columns:repeat(auto-fill,minmax(min(100%,17rem),1fr))}
.cat{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:1.1rem 1.25rem}
.cat h2{font-size:1.05rem;margin:0} .cat h2 a{color:var(--text);text-decoration:none} .cat h2 a:hover{text-decoration:underline}
.cat p{margin:.25rem 0 0;font-size:.875rem} .cat ul{list-style:none;margin:.75rem 0 0;padding:0} .cat li{margin:.35rem 0}
.list{list-style:none;margin:0;padding:0} .list li{border-top:1px solid var(--line);padding:.8rem 0} .list p{margin:.15rem 0 0;font-size:.875rem}
article{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:clamp(1.25rem,4vw,2.5rem)}
article>:first-child{margin-top:0} article img{max-width:100%;height:auto;border-radius:6px}
pre{background:var(--code);padding:1rem;border-radius:8px;overflow:auto;font-size:.875rem} code{font-family:ui-monospace,Menlo,monospace}
:not(pre)>code{background:var(--code);padding:.1rem .3rem;border-radius:4px;font-size:.9em}
table{border-collapse:collapse;display:block;overflow-x:auto} th,td{border:1px solid var(--line);padding:.4rem .6rem;text-align:left}
blockquote{margin:1rem 0;padding-left:1rem;border-left:3px solid var(--line);color:var(--soft)}
</style></head><body>
{{define "search"}}<form action="/help" method="get" role="search"><input type="search" name="q" value="{{.Q}}" maxlength="100" placeholder="Search for an answer" aria-label="Search the help centre"><button>Search</button></form>{{end}}
{{if .On}}<header><div class="bar"><a class="brand" href="/help">{{if .Logo}}<img src="{{.Logo}}" alt="">{{end}}{{.Site}}</a>{{if ne .Kind "home"}}{{template "search" .}}{{end}}</div></header>{{end}}
<main{{if eq .Kind "home"}} class="home"{{end}}>
{{if eq .Kind "home"}}
<h1>How can we help?</h1>
{{if .Categories}}{{template "search" .}}
<div class="grid">{{range .Categories}}<section class="cat"><h2><a href="{{.Path}}">{{.Name}}</a></h2>{{if .Description}}<p class="soft">{{.Description}}</p>{{end}}
<ul>{{range .Articles}}<li><a href="{{.Path}}">{{.Title}}</a></li>{{end}}</ul>{{if gt .Count (len .Articles)}}<p><a href="{{.Path}}">All {{.Count}} articles</a></p>{{end}}</section>{{end}}</div>
{{else}}<p class="soft">There are no articles here yet.</p>{{end}}
{{else if eq .Kind "search"}}
<h1>Results for “{{.Q}}”</h1>
{{if .Items}}<ul class="list">{{range .Items}}<li><a href="{{.Path}}">{{.Title}}</a> <span class="soft">· {{.Category}}</span>{{if .Snippet}}<p class="soft">{{.Snippet}}</p>{{end}}</li>{{end}}</ul>
{{else}}<p class="soft">No article matches. Try fewer or different words, or <a href="/help">browse all categories</a>.</p>{{end}}
{{else if eq .Kind "category"}}
<p class="crumbs"><a href="/help">All categories</a></p>
<h1>{{.Category.Name}}</h1>{{if .Category.Description}}<p class="soft">{{.Category.Description}}</p>{{end}}
<ul class="list">{{range .Category.Articles}}<li><a href="{{.Path}}">{{.Title}}</a></li>{{end}}</ul>
{{else if eq .Kind "article"}}
<p class="crumbs"><a href="/help">All categories</a> › <a href="{{.BackPath}}">{{.Back}}</a></p>
<article>{{if .ShowTitle}}<h1>{{.Title}}</h1>{{end}}
{{.Body}}</article>
<p class="soft">Updated {{.Updated}}</p>
{{else}}
<h1>Page not found</h1><p class="soft">This page does not exist, or is no longer public.{{if .On}} <a href="/help">Browse the help centre</a>{{end}}</p>
{{end}}
</main></body></html>`))
