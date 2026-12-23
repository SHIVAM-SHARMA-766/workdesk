// Package export makes full data exports: one zip with every table as JSON
// lines, the tickets as CSV, knowledge pages as Markdown and, if asked, every
// stored file. Exports run in the background from one consistent snapshot,
// one at a time, are kept for a week and only the owner can start, download
// or delete them. Secrets (password hashes, 2FA secrets, mailbox passwords,
// API keys, session and link tokens) and other people's private journal
// pages are never written.
package export

import (
	"archive/zip"
	"context"
	"crypto/rand"
	"encoding/csv"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/activity"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/files"
)

// Retention is how long a finished export stays downloadable.
const Retention = 7 * 24 * time.Hour

// FormatVersion is bumped when the zip layout changes.
const FormatVersion = 1

// Service makes and keeps exports.
type Service struct {
	DB      *pgxpool.Pool
	Files   *files.Store
	Dir     string // where zips are written (DataDir/exports)
	Version string // workdesk version, written to the manifest

	wg sync.WaitGroup
}

// Job is one export.
type Job struct {
	ID             int64      `json:"id"`
	RequestedBy    *int64     `json:"requested_by"`
	RequestedName  string     `json:"requested_name"`
	Status         string     `json:"status"` // running, done, failed, expired
	IncludeFiles   bool       `json:"include_files"`
	Stage          string     `json:"stage"`
	Step           int        `json:"step"`
	Steps          int        `json:"steps"`
	Rows           int64      `json:"rows"`
	Files          int        `json:"files"`
	MissingFiles   int        `json:"missing_files"`
	Size           int64      `json:"size"`
	Error          string     `json:"error"`
	CreatedAt      time.Time  `json:"created_at"`
	FinishedAt     *time.Time `json:"finished_at"`
	ExpiresAt      *time.Time `json:"expires_at"`
	Downloads      int        `json:"downloads"`
	LastDownloadAt *time.Time `json:"last_download_at"`
	fileName       string
}

const jobSelect = `SELECT e.id, e.requested_by, coalesce(nullif(u.name, ''), u.email, ''), e.status, e.include_files, e.stage, e.step, e.steps,
	e.rows, e.files, e.missing_files, e.size, e.error, e.created_at, e.finished_at, e.expires_at, e.downloads, e.last_download_at, e.file_name
	FROM data_exports e LEFT JOIN users u ON u.id = e.requested_by`

func scanJob(row pgx.Row) (Job, error) {
	var j Job
	err := row.Scan(&j.ID, &j.RequestedBy, &j.RequestedName, &j.Status, &j.IncludeFiles, &j.Stage, &j.Step, &j.Steps,
		&j.Rows, &j.Files, &j.MissingFiles, &j.Size, &j.Error, &j.CreatedAt, &j.FinishedAt, &j.ExpiresAt, &j.Downloads, &j.LastDownloadAt, &j.fileName)
	return j, err
}

var (
	ErrRunning  = errors.New("an export is already running")
	ErrNotFound = errors.New("export not found")
	ErrLowDisk  = errors.New("not enough disk space")
	ErrNotReady = errors.New("export not ready")
)

// List returns the exports, newest first.
func (s *Service) List(ctx context.Context) ([]Job, error) {
	rows, err := s.DB.Query(ctx, jobSelect+` ORDER BY e.id DESC LIMIT 50`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Job{}
	for rows.Next() {
		j, err := scanJob(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, j)
	}
	return out, rows.Err()
}

// Get returns one export.
func (s *Service) Get(ctx context.Context, id int64) (Job, error) {
	j, err := scanJob(s.DB.QueryRow(ctx, jobSelect+` WHERE e.id = $1`, id))
	if errors.Is(err, pgx.ErrNoRows) {
		return j, ErrNotFound
	}
	return j, err
}

// Estimate is what an export would hold, for the page and the disk check.
type Estimate struct {
	DBBytes    int64 `json:"db_bytes"`
	Files      int   `json:"files"`
	FilesBytes int64 `json:"files_bytes"`
	FreeBytes  int64 `json:"free_bytes"`
}

// Estimate sizes an export made by user me.
func (s *Service) Estimate(ctx context.Context, me int64) (Estimate, error) {
	var e Estimate
	if err := s.DB.QueryRow(ctx, `SELECT pg_database_size(current_database())`).Scan(&e.DBBytes); err != nil {
		return e, err
	}
	if err := s.DB.QueryRow(ctx, `SELECT count(*), coalesce(sum(f.size), 0)::bigint FROM files f WHERE f.sha256 IN (`+fileRefs+`)`, me).
		Scan(&e.Files, &e.FilesBytes); err != nil {
		return e, err
	}
	e.FreeBytes = s.free()
	return e, nil
}

// free is the space left where zips are written (-1 when unknown).
func (s *Service) free() int64 {
	if err := os.MkdirAll(s.Dir, 0o750); err != nil {
		return -1
	}
	var st syscall.Statfs_t
	if err := syscall.Statfs(s.Dir, &st); err != nil {
		return -1
	}
	return int64(st.Bavail) * int64(st.Bsize)
}

// needed is the free space an export asks for: its estimated size plus room
// for the system to keep running.
func needed(e Estimate, withFiles bool) int64 {
	n := e.DBBytes
	if withFiles {
		n += e.FilesBytes
	}
	return n + n/5 + 256<<20
}

// Start records a new export by user me and makes it in the background.
func (s *Service) Start(ctx context.Context, me int64, withFiles bool) (Job, error) {
	est, err := s.Estimate(ctx, me)
	if err != nil {
		return Job{}, err
	}
	if est.FreeBytes >= 0 && est.FreeBytes < needed(est, withFiles) {
		return Job{}, ErrLowDisk
	}
	var id int64
	err = s.DB.QueryRow(ctx, `INSERT INTO data_exports (requested_by, include_files, stage) VALUES ($1, $2, 'Starting')
		ON CONFLICT DO NOTHING RETURNING id`, me, withFiles).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		return Job{}, ErrRunning
	}
	if err != nil {
		return Job{}, err
	}
	_ = activity.Record(ctx, s.DB, "data_export", id, "started", map[string]any{"label": fmt.Sprintf("#%d", id), "include_files": withFiles})
	job, err := s.Get(ctx, id)
	if err != nil {
		return job, err
	}
	s.wg.Add(1)
	go func() {
		defer s.wg.Done()
		s.run(context.WithoutCancel(ctx), id, me, withFiles)
	}()
	return job, nil
}

// Wait blocks until running exports finish (tests and shutdown).
func (s *Service) Wait() { s.wg.Wait() }

// Delete removes a finished export and its file.
func (s *Service) Delete(ctx context.Context, id int64) error {
	j, err := s.Get(ctx, id)
	if err != nil {
		return err
	}
	if j.Status == "running" {
		return ErrRunning
	}
	if j.fileName != "" {
		if err := os.Remove(filepath.Join(s.Dir, j.fileName)); err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
	}
	if _, err := s.DB.Exec(ctx, `DELETE FROM data_exports WHERE id = $1`, id); err != nil {
		return err
	}
	return activity.Record(ctx, s.DB, "data_export", id, "deleted", map[string]any{"label": fmt.Sprintf("#%d", id)})
}

// Open returns a finished export's file for download and counts it.
func (s *Service) Open(ctx context.Context, id int64, count bool) (*os.File, Job, error) {
	j, err := s.Get(ctx, id)
	if err != nil {
		return nil, j, err
	}
	if j.Status != "done" || j.fileName == "" {
		return nil, j, ErrNotReady
	}
	f, err := os.Open(filepath.Join(s.Dir, j.fileName))
	if errors.Is(err, os.ErrNotExist) {
		return nil, j, ErrNotReady
	}
	if err != nil {
		return nil, j, err
	}
	if count {
		_, _ = s.DB.Exec(ctx, `UPDATE data_exports SET downloads = downloads + 1, last_download_at = now() WHERE id = $1`, id)
		_ = activity.Record(ctx, s.DB, "data_export", id, "downloaded", map[string]any{"label": fmt.Sprintf("#%d", id), "size": j.Size})
	}
	return f, j, nil
}

// Run tidies up after a restart, then expires old exports every hour.
func (s *Service) Run(ctx context.Context) {
	s.Recover(ctx)
	t := time.NewTicker(time.Hour)
	defer t.Stop()
	for {
		if err := s.Expire(ctx); err != nil {
			slog.Warn("export: expire", "err", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

// Recover marks exports a restart cut short as failed and removes their
// half-written files.
func (s *Service) Recover(ctx context.Context) {
	if _, err := s.DB.Exec(ctx, `UPDATE data_exports SET status = 'failed', error = 'Stopped when workdesk restarted. Start it again.',
		finished_at = now() WHERE status = 'running'`); err != nil {
		slog.Warn("export: reset running", "err", err)
	}
	if parts, _ := filepath.Glob(filepath.Join(s.Dir, "*.part")); len(parts) > 0 {
		for _, p := range parts {
			_ = os.Remove(p)
		}
	}
}

// Expire removes the files of exports past their date, and zips no export
// knows about.
func (s *Service) Expire(ctx context.Context) error {
	rows, err := s.DB.Query(ctx, `UPDATE data_exports SET status = 'expired' WHERE status = 'done' AND expires_at <= now() RETURNING id, file_name`)
	if err != nil {
		return err
	}
	type gone struct {
		id   int64
		name string
	}
	var expired []gone
	for rows.Next() {
		var g gone
		if err := rows.Scan(&g.id, &g.name); err != nil {
			rows.Close()
			return err
		}
		expired = append(expired, g)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	for _, g := range expired {
		if g.name != "" {
			_ = os.Remove(filepath.Join(s.Dir, g.name))
		}
		_ = activity.Record(ctx, s.DB, "data_export", g.id, "expired", map[string]any{"label": fmt.Sprintf("#%d", g.id)})
	}
	keep := map[string]bool{}
	krows, err := s.DB.Query(ctx, `SELECT file_name FROM data_exports WHERE status IN ('done', 'running') AND file_name <> ''`)
	if err != nil {
		return err
	}
	for krows.Next() {
		var n string
		if err := krows.Scan(&n); err != nil {
			krows.Close()
			return err
		}
		keep[n] = true
	}
	krows.Close()
	zips, _ := filepath.Glob(filepath.Join(s.Dir, "*.zip"))
	for _, z := range zips {
		if !keep[filepath.Base(z)] {
			_ = os.Remove(z)
		}
	}
	return krows.Err()
}

// --- making one ---

// Tables never exported: sign-in secrets and bookkeeping.
var skipTables = map[string]bool{
	"sessions": true, "user_tokens": true, "recovery_codes": true, "goose_db_version": true, "data_exports": true,
	"webhook_deliveries": true,
}

// Columns never exported besides any *_enc, *_hash and search vectors.
var skipColumns = map[string]bool{
	"users.totp_last_step": true, "users.failed_logins": true, "users.locked_until": true,
}

// privatePages are other people's journal pages, left out of the export.
const privatePages = `(SELECT id FROM pages WHERE owner_id IS NOT NULL AND owner_id <> $1)`

// rowFilters keep private pages (and what hangs off them) out.
var rowFilters = map[string]string{
	"pages":           `id NOT IN ` + privatePages,
	"page_versions":   `page_id NOT IN ` + privatePages,
	"page_assets":     `page_id NOT IN ` + privatePages,
	"public_articles": `page_id NOT IN ` + privatePages,
	"share_links":     `page_id NOT IN ` + privatePages,
	"page_links":      `src_page_id NOT IN ` + privatePages + ` AND (dst_page_id IS NULL OR dst_page_id NOT IN ` + privatePages + `)`,
	"links":           `NOT ((src_type = 'page' AND src_id IN ` + privatePages + `) OR (dst_type = 'page' AND dst_id IN ` + privatePages + `))`,
	"entity_tags":     `NOT (entity_type = 'page' AND entity_id IN ` + privatePages + `)`,
	"time_entries":    `NOT (entity_type = 'page' AND entity_id IN ` + privatePages + `)`,
	"activity":        `NOT (entity_type = 'page' AND entity_id IN ` + privatePages + `)`,
}

// fileRefs lists every stored file an export carries ($1 = the exporter).
// FileColumns must name each column it reads.
const fileRefs = `SELECT file_sha256 FROM attachments UNION SELECT file_sha256 FROM uploads
	UNION SELECT file_sha256 FROM page_assets WHERE page_id NOT IN ` + privatePages + `
	UNION SELECT file_sha256 FROM issue_attachments UNION SELECT file_sha256 FROM drawing_files
	UNION SELECT thumb_sha256 FROM drawings WHERE thumb_sha256 IS NOT NULL
	UNION SELECT resume_sha256 FROM applications WHERE resume_sha256 IS NOT NULL`

// FileColumns are the columns that point at stored files (checked by a test
// so a new one is not forgotten).
var FileColumns = []string{"attachments.file_sha256", "uploads.file_sha256", "page_assets.file_sha256", "issue_attachments.file_sha256",
	"drawing_files.file_sha256", "drawings.thumb_sha256", "applications.resume_sha256"}

// LeftOut is written to the manifest and shown on the page.
var LeftOut = []string{
	"Passwords, two-factor secrets and recovery codes",
	"Mailbox app passwords and API keys, webhook signing secrets and headers",
	"The webhook delivery log",
	"Sign-in sessions, invitation and reset links, and the secret part of share and calendar links",
	"Other people's private journal pages",
}

type maker struct {
	s     *Service
	tx    pgx.Tx
	zw    *zip.Writer
	root  string
	id    int64
	me    int64
	step  int
	steps int
	rows  int64
	nfile int
	miss  int
	at    time.Time
	count map[string]int64
}

func (s *Service) run(ctx context.Context, id, me int64, withFiles bool) {
	name, err := s.make(ctx, id, me, withFiles)
	if err != nil {
		slog.Warn("export failed", "id", id, "err", err)
		msg := err.Error()
		if len(msg) > 300 {
			msg = msg[:300]
		}
		_, _ = s.DB.Exec(context.Background(), `UPDATE data_exports SET status = 'failed', error = $2, finished_at = now(), stage = '' WHERE id = $1`, id, msg)
		if name != "" {
			_ = os.Remove(filepath.Join(s.Dir, name+".part"))
		}
		_ = activity.Record(context.Background(), s.DB, "data_export", id, "failed", map[string]any{"label": fmt.Sprintf("#%d", id), "error": msg})
	}
}

func (s *Service) make(ctx context.Context, id, me int64, withFiles bool) (string, error) {
	if err := os.MkdirAll(s.Dir, 0o750); err != nil {
		return "", err
	}
	var rnd [8]byte
	if _, err := rand.Read(rnd[:]); err != nil {
		return "", err
	}
	name := fmt.Sprintf("export-%d-%s.zip", id, hex.EncodeToString(rnd[:]))
	part := filepath.Join(s.Dir, name+".part")
	out, err := os.OpenFile(part, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o600)
	if err != nil {
		return "", err
	}
	defer out.Close()

	tx, err := s.DB.BeginTx(ctx, pgx.TxOptions{IsoLevel: pgx.RepeatableRead, AccessMode: pgx.ReadOnly})
	if err != nil {
		return name, err
	}
	defer tx.Rollback(context.Background())

	tables, err := exportTables(ctx, tx)
	if err != nil {
		return name, err
	}
	now := time.Now().UTC()
	m := &maker{s: s, tx: tx, zw: zip.NewWriter(out), root: "workdesk-export-" + now.Format("2006-01-02") + "/", id: id, me: me,
		steps: len(tables) + 3, at: now, count: map[string]int64{}}
	if withFiles {
		m.steps++
	}
	if err := m.text("README.txt", readme); err != nil {
		return name, err
	}
	for _, t := range tables {
		if err := m.progress(ctx, "Copying "+strings.ReplaceAll(t, "_", " ")); err != nil {
			return name, err
		}
		if err := m.table(ctx, t); err != nil {
			return name, fmt.Errorf("%s: %w", t, err)
		}
	}
	if err := m.progress(ctx, "Writing tickets.csv"); err != nil {
		return name, err
	}
	if err := m.ticketsCSV(ctx); err != nil {
		return name, fmt.Errorf("tickets.csv: %w", err)
	}
	if err := m.progress(ctx, "Writing knowledge pages"); err != nil {
		return name, err
	}
	if err := m.pages(ctx); err != nil {
		return name, fmt.Errorf("knowledge: %w", err)
	}
	if withFiles {
		if err := m.progress(ctx, "Copying files"); err != nil {
			return name, err
		}
		if err := m.files(ctx); err != nil {
			return name, fmt.Errorf("files: %w", err)
		}
	}
	if err := m.progress(ctx, "Finishing"); err != nil {
		return name, err
	}
	if err := m.manifest(ctx, withFiles); err != nil {
		return name, err
	}
	if err := m.zw.Close(); err != nil {
		return name, err
	}
	if err := out.Sync(); err != nil {
		return name, err
	}
	st, err := out.Stat()
	if err != nil {
		return name, err
	}
	if err := out.Close(); err != nil {
		return name, err
	}
	if err := os.Rename(part, filepath.Join(s.Dir, name)); err != nil {
		return name, err
	}
	_, err = s.DB.Exec(ctx, `UPDATE data_exports SET status = 'done', stage = '', step = steps, rows = $2, files = $3, missing_files = $4,
		size = $5, file_name = $6, finished_at = now(), expires_at = now() + $7::interval WHERE id = $1`,
		id, m.rows, m.nfile, m.miss, st.Size(), name, fmt.Sprintf("%d seconds", int(Retention.Seconds())))
	if err != nil {
		_ = os.Remove(filepath.Join(s.Dir, name))
	}
	return name, err
}

// exportTables lists the tables an export copies, in name order.
func exportTables(ctx context.Context, q pgx.Tx) ([]string, error) {
	rows, err := q.Query(ctx, `SELECT tablename FROM pg_tables WHERE schemaname = current_schema() ORDER BY tablename`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []string
	for rows.Next() {
		var t string
		if err := rows.Scan(&t); err != nil {
			return nil, err
		}
		if !skipTables[t] {
			out = append(out, t)
		}
	}
	return out, rows.Err()
}

// skipColumn reports whether a column holds a secret or a search index.
func skipColumn(table, col, udt string) bool {
	return udt == "tsvector" || strings.HasSuffix(col, "_enc") || strings.HasSuffix(col, "_hash") || skipColumns[table+"."+col]
}

func (m *maker) progress(ctx context.Context, stage string) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	m.step++
	_, err := m.s.DB.Exec(ctx, `UPDATE data_exports SET stage = $2, step = $3, steps = $4, rows = $5, files = $6 WHERE id = $1`,
		m.id, stage, m.step, m.steps, m.rows, m.nfile)
	return err
}

func (m *maker) create(name string, store bool) (io.Writer, error) {
	h := &zip.FileHeader{Name: m.root + name, Modified: m.at, Method: zip.Deflate}
	if store {
		h.Method = zip.Store
	}
	return m.zw.CreateHeader(h)
}

func (m *maker) text(name, body string) error {
	w, err := m.create(name, false)
	if err != nil {
		return err
	}
	_, err = io.WriteString(w, body)
	return err
}

func (m *maker) table(ctx context.Context, t string) error {
	crows, err := m.tx.Query(ctx, `SELECT column_name, udt_name FROM information_schema.columns
		WHERE table_schema = current_schema() AND table_name = $1 ORDER BY ordinal_position`, t)
	if err != nil {
		return err
	}
	var cols []string
	for crows.Next() {
		var c, udt string
		if err := crows.Scan(&c, &udt); err != nil {
			crows.Close()
			return err
		}
		if !skipColumn(t, c, udt) {
			cols = append(cols, pgx.Identifier{c}.Sanitize())
		}
	}
	crows.Close()
	if err := crows.Err(); err != nil {
		return err
	}
	if len(cols) == 0 {
		return nil
	}
	q := `SELECT row_to_json(x)::text FROM (SELECT ` + strings.Join(cols, ", ") + ` FROM ` + pgx.Identifier{t}.Sanitize()
	var args []any
	if f, ok := rowFilters[t]; ok {
		q += ` WHERE ` + f
		args = append(args, m.me)
	}
	q += ` ORDER BY 1) x`
	rows, err := m.tx.Query(ctx, q, args...)
	if err != nil {
		return err
	}
	defer rows.Close()
	w, err := m.create("data/"+t+".jsonl", false)
	if err != nil {
		return err
	}
	var n int64
	for rows.Next() {
		var line string
		if err := rows.Scan(&line); err != nil {
			return err
		}
		if _, err := io.WriteString(w, line+"\n"); err != nil {
			return err
		}
		n++
	}
	if err := rows.Err(); err != nil {
		return err
	}
	m.count[t] = n
	m.rows += n
	return nil
}

func (m *maker) ticketsCSV(ctx context.Context) error {
	rows, err := m.tx.Query(ctx, `SELECT t.id, t.subject, t.requester_name, t.requester_email,
		coalesce(cs.name, initcap(t.status)), t.priority, coalesce(nullif(mb.display_name, ''), mb.email, ''),
		coalesce(pr.name, ''), coalesce(g.name, ''), coalesce(nullif(au.name, ''), au.email, ''),
		coalesce((SELECT string_agg(tg.name, '; ' ORDER BY lower(tg.name)) FROM entity_tags et JOIN tags tg ON tg.id = et.tag_id
		          WHERE et.entity_type = 'ticket' AND et.entity_id = t.id), ''),
		t.created_at, t.last_message_at, t.message_count, t.deleted_at
		FROM tickets t LEFT JOIN mailboxes mb ON mb.id = t.mailbox_id LEFT JOIN ticket_statuses cs ON cs.id = t.status_id
		LEFT JOIN ticket_projects pr ON pr.id = t.project_id LEFT JOIN ticket_groups g ON g.id = t.group_id
		LEFT JOIN users au ON au.id = t.assignee_id ORDER BY t.id`)
	if err != nil {
		return err
	}
	defer rows.Close()
	w, err := m.create("tickets.csv", false)
	if err != nil {
		return err
	}
	cw := csv.NewWriter(w)
	_ = cw.Write([]string{"ID", "Subject", "Requester", "Requester email", "Status", "Priority", "Mailbox", "Client", "Group", "Agent", "Tags",
		"Created (UTC)", "Last message (UTC)", "Messages", "Deleted (UTC)"})
	for rows.Next() {
		var (
			id                                                         int64
			subj, rname, remail, status, prio, mb, proj, grp, ag, tags string
			created                                                    time.Time
			last, deleted                                              *time.Time
			msgs                                                       int
		)
		if err := rows.Scan(&id, &subj, &rname, &remail, &status, &prio, &mb, &proj, &grp, &ag, &tags, &created, &last, &msgs, &deleted); err != nil {
			return err
		}
		lastS := ""
		if last != nil {
			lastS = last.UTC().Format(time.RFC3339)
		}
		deletedS := "" // in Trash since then
		if deleted != nil {
			deletedS = deleted.UTC().Format(time.RFC3339)
		}
		rec := []string{strconv.FormatInt(id, 10), subj, rname, remail, status, prio, mb, proj, grp, ag, tags, created.UTC().Format(time.RFC3339), lastS, strconv.Itoa(msgs), deletedS}
		for i := range rec {
			rec[i] = csvSafe(rec[i])
		}
		if err := cw.Write(rec); err != nil {
			return err
		}
	}
	cw.Flush()
	if err := cw.Error(); err != nil {
		return err
	}
	return rows.Err()
}

// csvSafe stops a spreadsheet from running a cell as a formula.
func csvSafe(s string) string {
	if s != "" && strings.ContainsRune("=+-@\t\r", rune(s[0])) {
		return "'" + s
	}
	return s
}

type page struct {
	id, space int64
	parent    *int64
	title     string
	body      string
	created   time.Time
	updated   time.Time
}

// pages writes each knowledge page as Markdown under knowledge/<space>/,
// nested like the page tree.
func (m *maker) pages(ctx context.Context) error {
	spaces := map[int64]string{}
	srows, err := m.tx.Query(ctx, `SELECT id, name FROM spaces ORDER BY id`)
	if err != nil {
		return err
	}
	for srows.Next() {
		var id int64
		var n string
		if err := srows.Scan(&id, &n); err != nil {
			srows.Close()
			return err
		}
		spaces[id] = n
	}
	srows.Close()
	if err := srows.Err(); err != nil {
		return err
	}
	rows, err := m.tx.Query(ctx, `SELECT id, space_id, parent_id, title, body, created_at, updated_at FROM pages
		WHERE id NOT IN `+privatePages+` ORDER BY space_id, position, id`, m.me)
	if err != nil {
		return err
	}
	byID := map[int64]*page{}
	var list []*page
	for rows.Next() {
		p := &page{}
		if err := rows.Scan(&p.id, &p.space, &p.parent, &p.title, &p.body, &p.created, &p.updated); err != nil {
			rows.Close()
			return err
		}
		byID[p.id] = p
		list = append(list, p)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	// Folder names per space, made unique among siblings.
	spaceDir := map[int64]string{}
	usedSpace := map[string]bool{}
	ids := make([]int64, 0, len(spaces))
	for id := range spaces {
		ids = append(ids, id)
	}
	sort.Slice(ids, func(i, j int) bool { return ids[i] < ids[j] })
	for _, id := range ids {
		d := uniqueName(safeName(spaces[id]), id, usedSpace)
		spaceDir[id] = d
	}
	names := map[int64]string{}
	used := map[string]bool{} // "parent key/name" lower-cased
	for _, p := range list {
		key := fmt.Sprintf("s%d", p.space)
		if p.parent != nil {
			key = fmt.Sprintf("p%d", *p.parent)
		}
		n := safeName(p.title)
		if used[key+"/"+strings.ToLower(n)] {
			n = fmt.Sprintf("%s (%d)", n, p.id)
		}
		used[key+"/"+strings.ToLower(n)] = true
		names[p.id] = n
	}
	for _, p := range list {
		parts := []string{names[p.id]}
		seen := map[int64]bool{p.id: true}
		for cur := p; cur.parent != nil; {
			up, ok := byID[*cur.parent]
			if !ok || seen[up.id] {
				break
			}
			seen[up.id] = true
			parts = append([]string{names[up.id]}, parts...)
			cur = up
		}
		dir, ok := spaceDir[p.space]
		if !ok {
			dir = fmt.Sprintf("Space %d", p.space)
		}
		title, _ := json.Marshal(p.title)
		front := fmt.Sprintf("---\ntitle: %s\nworkdesk_page_id: %d\ncreated: %s\nupdated: %s\n---\n\n",
			title, p.id, p.created.UTC().Format(time.RFC3339), p.updated.UTC().Format(time.RFC3339))
		if err := m.text("knowledge/"+dir+"/"+strings.Join(parts, "/")+".md", front+p.body); err != nil {
			return err
		}
	}
	return nil
}

// safeName makes a title usable as a file or folder name everywhere.
func safeName(s string) string {
	s = strings.Map(func(r rune) rune {
		if r < 32 || strings.ContainsRune(`/\:*?"<>|`, r) {
			return '-'
		}
		return r
	}, s)
	s = strings.Trim(strings.TrimSpace(s), ".")
	if r := []rune(s); len(r) > 80 {
		s = strings.TrimSpace(string(r[:80]))
	}
	if s == "" {
		s = "Untitled"
	}
	return s
}

func uniqueName(n string, id int64, used map[string]bool) string {
	if used[strings.ToLower(n)] {
		n = fmt.Sprintf("%s (%d)", n, id)
	}
	used[strings.ToLower(n)] = true
	return n
}

func (m *maker) files(ctx context.Context) error {
	rows, err := m.tx.Query(ctx, `SELECT f.sha256 FROM files f WHERE f.sha256 IN (`+fileRefs+`) ORDER BY 1`, m.me)
	if err != nil {
		return err
	}
	var sums []string
	for rows.Next() {
		var s string
		if err := rows.Scan(&s); err != nil {
			rows.Close()
			return err
		}
		sums = append(sums, s)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	for i, sum := range sums {
		if i%100 == 0 {
			if err := ctx.Err(); err != nil {
				return err
			}
			_, _ = m.s.DB.Exec(ctx, `UPDATE data_exports SET stage = $2, files = $3 WHERE id = $1`,
				m.id, fmt.Sprintf("Copying files (%d of %d)", i, len(sums)), m.nfile)
		}
		if len(sum) < 4 {
			m.miss++
			continue
		}
		f, err := m.s.Files.Open(sum)
		if err != nil {
			m.miss++
			continue
		}
		w, err := m.create("files/"+sum[:2]+"/"+sum, true)
		if err == nil {
			_, err = io.Copy(w, f)
		}
		f.Close()
		if err != nil {
			return err
		}
		m.nfile++
	}
	return nil
}

func (m *maker) manifest(ctx context.Context, withFiles bool) error {
	var org string
	_ = m.tx.QueryRow(ctx, `SELECT value #>> '{}' FROM app_settings WHERE key = 'org_name'`).Scan(&org)
	var byName, byEmail string
	_ = m.tx.QueryRow(ctx, `SELECT name, email FROM users WHERE id = $1`, m.me).Scan(&byName, &byEmail)
	man := map[string]any{
		"format":           "workdesk-export",
		"format_version":   FormatVersion,
		"workdesk_version": m.s.Version,
		"organisation":     org,
		"exported_at":      m.at.Format(time.RFC3339),
		"exported_by":      map[string]any{"id": m.me, "name": byName, "email": byEmail},
		"tables":           m.count,
		"rows":             m.rows,
		"files_included":   withFiles,
		"files":            m.nfile,
		"missing_files":    m.miss,
		"left_out":         LeftOut,
	}
	b, err := json.MarshalIndent(man, "", "  ")
	if err != nil {
		return err
	}
	return m.text("manifest.json", string(b)+"\n")
}

const readme = `workdesk data export
====================

Everything your workspace holds, from one consistent moment.

manifest.json      When and by whom this was made, the workdesk version,
                   and how many rows each table has.
tickets.csv        Every ticket, one row each, for spreadsheets.
knowledge/         Every knowledge page as Markdown, one folder per space,
                   nested like the page tree. The front matter carries the
                   page id, which matches data/pages.jsonl.
data/<table>.jsonl Every table, one JSON object per line, with the same
                   column names as the database. This is the complete,
                   lossless copy: tickets, messages (data/messages.jsonl,
                   text_body and html_body), notes, statuses, fields, tags,
                   boards and tasks, comments, knowledge pages and their
                   versions, canvas drawings, contacts, companies, people,
                   teams, rules, SLA policies, templates, notifications and
                   the activity log. Some tables keep older names:
                   projects are boards, issues are board tasks and
                   ticket_projects are clients.
files/             Present when files were included: every attachment, page
                   image, canvas image and résumé, stored once by content as
                   files/<first two letters>/<sha256>. Tables point at them
                   through their file_sha256 (or thumb_sha256,
                   resume_sha256) column; the original file name and type
                   are on that row (for example data/attachments.jsonl).

Left out on purpose: passwords, two-factor secrets and recovery codes,
mailbox app passwords and API keys, sign-in sessions, invitation and reset
links, the secret part of share and calendar links, and other people's
private journal pages.

Times are UTC (ISO 8601). Ids are stable: a row's id in one table matches
the *_id columns in others (ticket_id, user_id, project_id and so on).
`
