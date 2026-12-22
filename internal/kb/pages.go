// Package kb is the knowledge hub: spaces, a page tree of Markdown pages,
// [[wiki links]] with backlinks, version history, templates, a daily journal,
// web clips, ticket -> article, and read-only share links.
package kb

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/access"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/activity"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/entity"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/files"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/links"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/helpdesk"
)

type TicketSource interface {
	TicketBrief(ctx context.Context, id int64) (*helpdesk.TicketBrief, error)
}

type Service struct {
	DB      *pgxpool.Pool
	Tickets TicketSource
	// IssueIDByKey maps "WD-12" to an issue id (provided by boards).
	IssueIDByKey func(ctx context.Context, key string) (int64, error)
	PublicURL    string
	Files        *files.Store
	Now          func() time.Time
	// Loc is the workspace's time zone, for dates written into pages and shares.
	Loc func(context.Context) *time.Location
	// Site is the public help centre (nil: off).
	Site func(context.Context) Site
}

func (s *Service) loc(ctx context.Context) *time.Location {
	if s.Loc != nil {
		return s.Loc(ctx)
	}
	return time.UTC
}

func (s *Service) now() time.Time {
	if s.Now != nil {
		return s.Now()
	}
	return time.Now()
}

var (
	ErrInvalid  = errors.New("invalid")
	ErrConflict = errors.New("conflict")
)

func invalid(format string, a ...any) error {
	return fmt.Errorf("%w: %s", ErrInvalid, fmt.Sprintf(format, a...))
}

// versionWindow: saves closer together than this update the latest snapshot
// instead of creating a new one (autosave would otherwise create hundreds).
const versionWindow = 10 * time.Minute

type Page struct {
	ID        int64     `json:"id"`
	SpaceID   int64     `json:"space_id"`
	ParentID  *int64    `json:"parent_id"`
	Title     string    `json:"title"`
	Body      string    `json:"body"`
	Position  float64   `json:"position"`
	DailyDate *string   `json:"daily_date"`
	SourceURL string    `json:"source_url"`
	Version   int       `json:"version"`
	CreatedAt time.Time `json:"created_at"`
	UpdatedAt time.Time `json:"updated_at"`
	// PublishedAt is set on published knowledge articles; nil is a draft
	// (journal and clipped pages are never published).
	PublishedAt *time.Time `json:"published_at"`
}

const pageCols = `id, space_id, parent_id, title, body, position, to_char(daily_date, 'YYYY-MM-DD'), source_url, version, created_at, updated_at, published_at`

func scanPage(row pgx.Row) (Page, error) {
	var p Page
	err := row.Scan(&p.ID, &p.SpaceID, &p.ParentID, &p.Title, &p.Body, &p.Position, &p.DailyDate, &p.SourceURL, &p.Version, &p.CreatedAt, &p.UpdatedAt, &p.PublishedAt)
	return p, err
}

func (s *Service) Page(ctx context.Context, id int64) (Page, error) {
	return scanPage(s.DB.QueryRow(ctx, `SELECT `+pageCols+` FROM pages WHERE id=$1`, id))
}

// PageByTitle resolves a [[wiki link]] target (case-insensitive, oldest wins).
func (s *Service) PageByTitle(ctx context.Context, title string) (Page, error) {
	scope, journal := spaceScope(ctx)
	return scanPage(s.DB.QueryRow(ctx, `SELECT `+pageCols+` FROM pages WHERE lower(title)=lower($1) AND `+ownVisible("$4")+`
		AND space_id IN (SELECT s.id FROM spaces s WHERE `+spaceVisible("s", "$2", "$3")+`) ORDER BY id LIMIT 1`, strings.TrimSpace(title), scope, journal, access.User(ctx)))
}

type TreeNode struct {
	ID        int64     `json:"id"`
	ParentID  *int64    `json:"parent_id"`
	Title     string    `json:"title"`
	Position  float64   `json:"position"`
	DailyDate *string   `json:"daily_date"`
	UpdatedAt time.Time `json:"updated_at"`
	Draft     bool      `json:"draft"` // an unpublished article in a knowledge category
	Public    bool      `json:"public"`
}

// Tree returns a space's pages flat; the client nests them by parent_id.
func (s *Service) Tree(ctx context.Context, spaceID int64) ([]TreeNode, error) {
	rows, err := s.DB.Query(ctx, `SELECT id, parent_id, title, position, to_char(daily_date, 'YYYY-MM-DD'), updated_at,
		published_at IS NULL AND (SELECT kind FROM spaces WHERE id=$1) = 'normal', EXISTS (SELECT 1 FROM public_articles a WHERE a.page_id = pages.id)
		FROM pages WHERE space_id=$1 AND `+ownVisible("$2")+` ORDER BY daily_date DESC NULLS LAST, position, lower(title)`, spaceID, access.User(ctx))
	if err != nil {
		return nil, err
	}
	items, err := pgx.CollectRows(rows, pgx.RowToStructByPos[TreeNode])
	if items == nil {
		items = []TreeNode{}
	}
	return items, err
}

// --- links ---

var wikiRe = regexp.MustCompile(`\[\[([^\[\]|\n]{1,200})(?:\|[^\[\]\n]{0,200})?\]\]`)

type parsedLinks struct {
	titles   []string // wiki page titles
	tickets  []int64
	issues   []string // keys like WD-12
	drawings []int64
}

func parseLinks(body string) parsedLinks {
	var out parsedLinks
	seen := map[string]bool{}
	// Skip fenced code blocks: [[x]] inside ``` is code, not a link.
	inFence := false
	for _, line := range strings.Split(body, "\n") {
		if strings.HasPrefix(strings.TrimSpace(line), "```") {
			inFence = !inFence
			continue
		}
		if inFence {
			continue
		}
		for _, m := range wikiRe.FindAllStringSubmatch(line, -1) {
			target := strings.TrimSpace(m[1])
			low := strings.ToLower(target)
			if target == "" || seen[low] {
				continue
			}
			seen[low] = true
			switch {
			case strings.HasPrefix(low, "ticket:"):
				var id int64
				if _, err := fmt.Sscanf(strings.TrimSpace(target[7:]), "%d", &id); err == nil && id > 0 {
					out.tickets = append(out.tickets, id)
				}
			case strings.HasPrefix(low, "drawing:"):
				var id int64
				if _, err := fmt.Sscanf(strings.TrimSpace(target[8:]), "%d", &id); err == nil && id > 0 {
					out.drawings = append(out.drawings, id)
				}
			case strings.HasPrefix(low, "task:"), strings.HasPrefix(low, "issue:"): // issue: is the older spelling
				out.issues = append(out.issues, strings.ToUpper(strings.TrimSpace(target[strings.Index(target, ":")+1:])))
			default:
				out.titles = append(out.titles, target)
			}
		}
	}
	return out
}

// syncLinks rewrites a page's outgoing wiki links and ticket/issue mentions.
func (s *Service) syncLinks(ctx context.Context, tx pgx.Tx, pageID int64, body string) error {
	pl := parseLinks(body)
	if _, err := tx.Exec(ctx, `DELETE FROM page_links WHERE src_page_id=$1`, pageID); err != nil {
		return err
	}
	for _, t := range pl.titles {
		if _, err := tx.Exec(ctx, `INSERT INTO page_links (src_page_id, dst_title, dst_page_id)
			VALUES ($1, $2, (SELECT id FROM pages WHERE lower(title)=lower($2) AND id <> $1
				AND (owner_id IS NULL OR owner_id = (SELECT owner_id FROM pages WHERE id=$1)) ORDER BY id LIMIT 1))
			ON CONFLICT DO NOTHING`, pageID, t); err != nil {
			return err
		}
	}
	if _, err := tx.Exec(ctx, `DELETE FROM links WHERE src_type='page' AND src_id=$1 AND kind='mention'`, pageID); err != nil {
		return err
	}
	for _, id := range pl.tickets {
		if s.Tickets == nil {
			break
		}
		if _, err := s.Tickets.TicketBrief(ctx, id); err == nil {
			if err := links.Add(ctx, tx, "page", pageID, "ticket", id, "mention"); err != nil {
				return err
			}
		}
	}
	for _, id := range pl.drawings {
		var ok bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM drawings WHERE id=$1)`, id).Scan(&ok); err != nil {
			return err
		}
		if ok {
			if err := links.Add(ctx, tx, "page", pageID, "drawing", id, "mention"); err != nil {
				return err
			}
		}
	}
	if s.IssueIDByKey != nil {
		for _, key := range pl.issues {
			if id, err := s.IssueIDByKey(ctx, key); err == nil {
				if err := links.Add(ctx, tx, "page", pageID, "issue", id, "mention"); err != nil {
					return err
				}
			}
		}
	}
	return nil
}

// adoptLinks points dangling [[links]] at a page that now exists under that title.
func adoptLinks(ctx context.Context, tx pgx.Tx, pageID int64, title string) error {
	_, err := tx.Exec(ctx, `UPDATE page_links SET dst_page_id=$1 WHERE dst_page_id IS NULL AND lower(dst_title)=lower($2) AND src_page_id <> $1`, pageID, title)
	return err
}

// --- create / update ---

type PageInput struct {
	SpaceID  *int64   `json:"space_id"`
	ParentID *int64   `json:"parent_id"` // 0 = move to top level
	Title    *string  `json:"title"`
	Body     *string  `json:"body"`
	Template string   `json:"template"`
	Position *float64 `json:"position"`
	Version  int      `json:"version"` // expected current version for updates (0 = skip check)
	// Published publishes (true) or unpublishes (false) a knowledge article.
	// On create, nil means a draft.
	Published *bool `json:"published"`
	// CompanyID links a new page to that company (Contacts), in the same
	// transaction, so a company's research and requirements live with it.
	CompanyID *int64 `json:"company_id"`
}

func cleanTitle(t string) (string, error) {
	t = strings.Join(strings.Fields(t), " ")
	if t == "" || len([]rune(t)) > 200 {
		return "", invalid("title must be 1–200 characters")
	}
	if strings.ContainsAny(t, "[]|") {
		return "", invalid("title cannot contain [ ] or | (they are wiki-link syntax)")
	}
	return t, nil
}

func (s *Service) CreatePage(ctx context.Context, in PageInput) (Page, error) {
	if in.SpaceID == nil {
		return Page{}, invalid("space is required")
	}
	title := "Untitled"
	if in.Title != nil {
		var err error
		if title, err = cleanTitle(*in.Title); err != nil {
			return Page{}, err
		}
	}
	body := ""
	if in.Template != "" {
		tpl, ok := templateByKey(in.Template)
		if !ok {
			return Page{}, invalid("unknown template %q", in.Template)
		}
		body = tpl.render(title, s.now().In(s.loc(ctx)))
	}
	if in.Body != nil {
		body = *in.Body
	}
	var id int64
	err := pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		var err error
		id, err = s.insertPage(ctx, tx, *in.SpaceID, in.ParentID, title, body, nil, "")
		if err != nil {
			return err
		}
		if in.CompanyID != nil {
			if err := linkCompany(ctx, tx, *in.CompanyID, id); err != nil {
				return err
			}
		}
		if in.Published == nil || !*in.Published {
			return nil
		}
		tag, err := tx.Exec(ctx, `UPDATE pages SET published_at = now() WHERE id=$1
			AND (SELECT kind FROM spaces WHERE id = pages.space_id) = 'normal'`, id)
		if err == nil && tag.RowsAffected() == 0 {
			err = invalid("only knowledge base articles can be published")
		}
		return err
	})
	if err != nil {
		return Page{}, err
	}
	return s.Page(ctx, id)
}

// linkCompany ties a page to a company the person can see in Contacts.
func linkCompany(ctx context.Context, tx pgx.Tx, companyID, pageID int64) error {
	if !access.From(ctx).Can("contacts") {
		return invalid("you do not have access to contacts")
	}
	var name string
	if err := tx.QueryRow(ctx, `SELECT name FROM companies WHERE id=$1`, companyID).Scan(&name); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return invalid("company not found")
		}
		return err
	}
	if _, err := tx.Exec(ctx, `INSERT INTO links (src_type, src_id, dst_type, dst_id, kind) VALUES ('company', $1, 'page', $2, 'related')
		ON CONFLICT DO NOTHING`, companyID, pageID); err != nil {
		return err
	}
	return activity.Record(ctx, tx, "company", companyID, "linked", map[string]any{"to": "page", "id": pageID, "name": name})
}

func (s *Service) insertPage(ctx context.Context, tx pgx.Tx, spaceID int64, parentID *int64, title, body string, daily *string, source string) (int64, error) {
	// Every new page (create, clip, daily log, ticket article) lands in a space the person can open.
	if ok, err := s.spaceAllowed(ctx, spaceID); err != nil {
		return 0, err
	} else if !ok {
		return 0, invalid("you do not have access to that space")
	}
	if parentID != nil && *parentID == 0 {
		parentID = nil
	}
	if parentID != nil {
		var ps int64
		if err := tx.QueryRow(ctx, `SELECT space_id FROM pages WHERE id=$1`, *parentID).Scan(&ps); err != nil {
			return 0, invalid("parent page not found")
		}
		if ps != spaceID {
			return 0, invalid("parent page is in another space")
		}
	}
	var id int64
	// Pages in the journal belong to their writer; everything else is shared.
	err := tx.QueryRow(ctx, `INSERT INTO pages (space_id, parent_id, title, body, daily_date, source_url, position, owner_id)
		VALUES ($1, $2, $3, $4, $5::date, $6,
		        coalesce((SELECT max(position) FROM pages WHERE space_id=$1 AND parent_id IS NOT DISTINCT FROM $2), 0) + 1024,
		        CASE WHEN (SELECT kind FROM spaces WHERE id=$1) = 'journal' THEN nullif($7::bigint, 0) END)
		RETURNING id`, spaceID, parentID, title, body, daily, source, access.User(ctx)).Scan(&id)
	if err != nil {
		if strings.Contains(err.Error(), "foreign key") {
			return 0, invalid("space not found")
		}
		return 0, err
	}
	if _, err := tx.Exec(ctx, `INSERT INTO page_versions (page_id, version, title, body, created_at, updated_at) VALUES ($1, 1, $2, $3, $4, $4)`, id, title, body, s.now()); err != nil {
		return 0, err
	}
	if err := s.syncLinks(ctx, tx, id, body); err != nil {
		return 0, err
	}
	if err := adoptLinks(ctx, tx, id, title); err != nil {
		return 0, err
	}
	return id, activity.Record(ctx, tx, "page", id, "created", map[string]any{"title": title})
}

// UpdatePage saves title/body/placement. A stale Version (edited elsewhere
// since it was loaded) is refused with ErrConflict instead of overwriting.
func (s *Service) UpdatePage(ctx context.Context, id int64, in PageInput) (Page, error) {
	err := pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		cur, err := scanPage(tx.QueryRow(ctx, `SELECT `+pageCols+` FROM pages WHERE id=$1 FOR UPDATE`, id))
		if err != nil {
			return err
		}
		if in.Version != 0 && in.Version != cur.Version {
			return fmt.Errorf("%w: this page was changed elsewhere (version %d, you have %d). Reload to see the latest", ErrConflict, cur.Version, in.Version)
		}
		title, body := cur.Title, cur.Body
		if in.Title != nil {
			if title, err = cleanTitle(*in.Title); err != nil {
				return err
			}
		}
		if in.Body != nil {
			if len(*in.Body) > 2_000_000 {
				return invalid("page is too large (2 MB max)")
			}
			body = *in.Body
		}
		spaceID, parentID := cur.SpaceID, cur.ParentID
		if in.SpaceID != nil && *in.SpaceID != cur.SpaceID {
			if ok, err := s.spaceAllowed(ctx, *in.SpaceID); err != nil {
				return err
			} else if !ok {
				return invalid("you do not have access to that space")
			}
			spaceID, parentID = *in.SpaceID, nil
			// Children move with their parent.
			if _, err := tx.Exec(ctx, `WITH RECURSIVE sub AS (SELECT id FROM pages WHERE parent_id=$1
				UNION ALL SELECT p.id FROM pages p JOIN sub ON p.parent_id = sub.id)
				UPDATE pages SET space_id=$2 WHERE id IN (SELECT id FROM sub)`, id, spaceID); err != nil {
				return err
			}
		}
		if in.ParentID != nil {
			if *in.ParentID == 0 {
				parentID = nil
			} else {
				var cycle bool
				if err := tx.QueryRow(ctx, `WITH RECURSIVE up AS (SELECT id, parent_id FROM pages WHERE id=$1
					UNION ALL SELECT p.id, p.parent_id FROM pages p JOIN up ON p.id = up.parent_id)
					SELECT EXISTS (SELECT 1 FROM up WHERE id=$2)`, *in.ParentID, id).Scan(&cycle); err != nil {
					return err
				}
				if cycle {
					return invalid("a page cannot be moved under itself or its subpages")
				}
				var ps int64
				if err := tx.QueryRow(ctx, `SELECT space_id FROM pages WHERE id=$1`, *in.ParentID).Scan(&ps); err != nil {
					return invalid("parent page not found")
				}
				if ps != spaceID {
					return invalid("parent page is in another space")
				}
				parentID = in.ParentID
			}
		}
		pos := cur.Position
		if in.Position != nil {
			pos = *in.Position
		}
		if in.Published != nil || spaceID != cur.SpaceID {
			var kind string
			if err := tx.QueryRow(ctx, `SELECT kind FROM spaces WHERE id=$1`, spaceID).Scan(&kind); err != nil {
				return err
			}
			if in.Published != nil && *in.Published && kind != "normal" {
				return invalid("only knowledge base articles can be published")
			}
			publish := cur.PublishedAt != nil
			if in.Published != nil {
				publish = *in.Published
			}
			// Leaving the knowledge base (into the journal or clips) unpublishes the subtree.
			if kind != "normal" {
				publish = false
				if _, err := tx.Exec(ctx, `WITH RECURSIVE sub AS (SELECT id FROM pages WHERE parent_id=$1
					UNION ALL SELECT p.id FROM pages p JOIN sub ON p.parent_id = sub.id)
					UPDATE pages SET published_at = NULL WHERE id IN (SELECT id FROM sub)`, id); err != nil {
					return err
				}
			}
			if publish != (cur.PublishedAt != nil) {
				if _, err := tx.Exec(ctx, `UPDATE pages SET published_at = CASE WHEN $2 THEN now() END WHERE id=$1`, id, publish); err != nil {
					return err
				}
				action := "unpublished"
				if publish {
					action = "published"
				}
				if err := activity.Record(ctx, tx, "page", id, action, map[string]any{"title": title}); err != nil {
					return err
				}
			}
		}
		changed := title != cur.Title || body != cur.Body
		next := cur.Version
		if changed {
			next++
		}
		if _, err := tx.Exec(ctx, `UPDATE pages SET title=$2, body=$3, space_id=$4, parent_id=$5, position=$6, version=$7,
			updated_at = CASE WHEN $8 THEN now() ELSE updated_at END WHERE id=$1`,
			id, title, body, spaceID, parentID, pos, next, changed); err != nil {
			return err
		}
		if spaceID != cur.SpaceID {
			// Into the journal: the mover owns it (private). Out of it: shared again.
			if _, err := tx.Exec(ctx, `WITH RECURSIVE sub AS (SELECT id FROM pages WHERE id=$1
				UNION ALL SELECT p.id FROM pages p JOIN sub ON p.parent_id = sub.id)
				UPDATE pages SET owner_id = CASE WHEN (SELECT kind FROM spaces WHERE id=$2) = 'journal' THEN nullif($3::bigint, 0) END
				WHERE id IN (SELECT id FROM sub)`, id, spaceID, access.User(ctx)); err != nil {
				return err
			}
		}
		if !changed {
			return nil
		}
		// Snapshot, coalescing rapid autosaves into the latest version row.
		now := s.now()
		tag, err := tx.Exec(ctx, `UPDATE page_versions SET title=$2, body=$3, version=$4, updated_at=$6
			WHERE id = (SELECT id FROM page_versions WHERE page_id=$1 ORDER BY version DESC LIMIT 1)
			  AND updated_at > $5 AND version > 1`, id, title, body, next, now.Add(-versionWindow), now)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			if _, err := tx.Exec(ctx, `INSERT INTO page_versions (page_id, version, title, body, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,$5)`, id, next, title, body, now); err != nil {
				return err
			}
		}
		if body != cur.Body {
			if err := s.syncLinks(ctx, tx, id, body); err != nil {
				return err
			}
		}
		if title != cur.Title {
			if err := adoptLinks(ctx, tx, id, title); err != nil {
				return err
			}
			if err := activity.Record(ctx, tx, "page", id, "renamed", map[string]any{"from": cur.Title, "to": title}); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return Page{}, err
	}
	return s.Page(ctx, id)
}

func (s *Service) DeletePage(ctx context.Context, id int64) (int, error) {
	var n int
	err := pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `WITH RECURSIVE sub AS (SELECT id FROM pages WHERE id=$1
			UNION ALL SELECT p.id FROM pages p JOIN sub ON p.parent_id = sub.id) SELECT id FROM sub`, id)
		if err != nil {
			return err
		}
		ids, err := pgx.CollectRows(rows, pgx.RowTo[int64])
		if err != nil {
			return err
		}
		if len(ids) == 0 {
			return pgx.ErrNoRows
		}
		n = len(ids)
		if _, err := tx.Exec(ctx, `DELETE FROM links WHERE (src_type='page' AND src_id = ANY($1)) OR (dst_type='page' AND dst_id = ANY($1))`, ids); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `DELETE FROM entity_tags WHERE entity_type='page' AND entity_id = ANY($1)`, ids); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `DELETE FROM pages WHERE id=$1`, id); err != nil {
			return err
		}
		return activity.Record(ctx, tx, "page", id, "deleted", map[string]any{"pages": n})
	})
	return n, err
}

// --- detail extras ---

type PageRef struct {
	ID      int64  `json:"id"`
	Title   string `json:"title"`
	SpaceID int64  `json:"space_id"`
}

type PageDetail struct {
	Page      Page             `json:"page"`
	Space     Space            `json:"space"`
	Path      []PageRef        `json:"path"` // ancestors, root first
	Children  []PageRef        `json:"children"`
	Backlinks []PageRef        `json:"backlinks"`
	Missing   []string         `json:"missing"`  // [[links]] to pages that do not exist yet
	Resolved  map[string]int64 `json:"resolved"` // lower(title) -> page id, for rendering links
	Public    *PublicArticle   `json:"public"`   // its public copy, null when it has none
}

func (s *Service) Detail(ctx context.Context, id int64) (*PageDetail, error) {
	p, err := s.Page(ctx, id)
	if err != nil {
		return nil, err
	}
	d := &PageDetail{Page: p, Resolved: map[string]int64{}}
	if d.Space, err = s.Space(ctx, p.SpaceID); err != nil {
		return nil, err
	}
	if d.Public, err = s.Public(ctx, id); err != nil {
		return nil, err
	}
	refs := func(sql string, args ...any) ([]PageRef, error) {
		rows, err := s.DB.Query(ctx, sql, args...)
		if err != nil {
			return nil, err
		}
		out, err := pgx.CollectRows(rows, pgx.RowToStructByPos[PageRef])
		if out == nil {
			out = []PageRef{}
		}
		return out, err
	}
	if d.Path, err = refs(`WITH RECURSIVE up AS (SELECT id, parent_id, title, space_id, 0 AS depth FROM pages WHERE id=(SELECT parent_id FROM pages WHERE id=$1)
		UNION ALL SELECT p.id, p.parent_id, p.title, p.space_id, up.depth + 1 FROM pages p JOIN up ON p.id = up.parent_id)
		SELECT id, title, space_id FROM up ORDER BY depth DESC`, id); err != nil {
		return nil, err
	}
	if d.Children, err = refs(`SELECT id, title, space_id FROM pages WHERE parent_id=$1 AND `+ownVisible("$2")+` ORDER BY position, lower(title)`, id, access.User(ctx)); err != nil {
		return nil, err
	}
	scope, journal := spaceScope(ctx)
	if d.Backlinks, err = refs(`SELECT DISTINCT p.id, p.title, p.space_id FROM page_links l JOIN pages p ON p.id = l.src_page_id
		WHERE l.dst_page_id=$1 AND (p.owner_id IS NULL OR p.owner_id = $4) AND p.space_id IN (SELECT s.id FROM spaces s WHERE `+spaceVisible("s", "$2", "$3")+`) ORDER BY p.title`, id, scope, journal, access.User(ctx)); err != nil {
		return nil, err
	}
	rows, err := s.DB.Query(ctx, `SELECT dst_title, dst_page_id FROM page_links WHERE src_page_id=$1`, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	d.Missing = []string{}
	for rows.Next() {
		var t string
		var dst *int64
		if err := rows.Scan(&t, &dst); err != nil {
			return nil, err
		}
		if dst == nil {
			d.Missing = append(d.Missing, t)
		} else {
			d.Resolved[strings.ToLower(t)] = *dst
		}
	}
	return d, rows.Err()
}

// --- versions ---

type Version struct {
	ID        int64     `json:"id"`
	Version   int       `json:"version"`
	Title     string    `json:"title"`
	Body      string    `json:"body,omitempty"`
	CreatedAt time.Time `json:"created_at"`
	UpdatedAt time.Time `json:"updated_at"`
}

func (s *Service) Versions(ctx context.Context, pageID int64) ([]Version, error) {
	rows, err := s.DB.Query(ctx, `SELECT id, version, title, '' AS body, created_at, updated_at FROM page_versions
		WHERE page_id=$1 ORDER BY version DESC LIMIT 200`, pageID)
	if err != nil {
		return nil, err
	}
	out, err := pgx.CollectRows(rows, pgx.RowToStructByPos[Version])
	if out == nil {
		out = []Version{}
	}
	return out, err
}

func (s *Service) VersionBody(ctx context.Context, pageID, versionID int64) (Version, error) {
	var v Version
	err := s.DB.QueryRow(ctx, `SELECT id, version, title, body, created_at, updated_at FROM page_versions WHERE page_id=$1 AND id=$2`,
		pageID, versionID).Scan(&v.ID, &v.Version, &v.Title, &v.Body, &v.CreatedAt, &v.UpdatedAt)
	return v, err
}

// Restore saves an old version as the newest one (history is never rewritten).
func (s *Service) Restore(ctx context.Context, pageID, versionID int64) (Page, error) {
	v, err := s.VersionBody(ctx, pageID, versionID)
	if err != nil {
		return Page{}, err
	}
	// Force a fresh snapshot rather than coalescing into the latest one.
	if _, err := s.DB.Exec(ctx, `UPDATE page_versions SET updated_at = updated_at - interval '1 year'
		WHERE id = (SELECT id FROM page_versions WHERE page_id=$1 ORDER BY version DESC LIMIT 1)`, pageID); err != nil {
		return Page{}, err
	}
	p, err := s.UpdatePage(ctx, pageID, PageInput{Title: &v.Title, Body: &v.Body})
	if err == nil {
		_ = activity.Record(ctx, s.DB, "page", pageID, "restored", map[string]any{"version": v.Version})
	}
	return p, err
}

// ResolvePage implements entity.Resolver for "page".
func (s *Service) ResolvePage(ctx context.Context, id int64) (string, string, error) {
	var title string
	err := s.DB.QueryRow(ctx, `SELECT title FROM pages WHERE id=$1`, id).Scan(&title)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", "", fmt.Errorf("page %d: %w", id, entity.ErrNotFound)
	}
	return title, fmt.Sprintf("/kb/%d", id), err
}
