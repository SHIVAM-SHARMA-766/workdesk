package export

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/access"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/auth"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/files"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/testdb"
)

func TestDataExport(t *testing.T) {
	ctx := context.Background()
	pool := testdb.New(t, "core_export")
	one := func(sql string, args ...any) int64 {
		t.Helper()
		var id int64
		if err := pool.QueryRow(ctx, sql, args...).Scan(&id); err != nil {
			t.Fatal(err)
		}
		return id
	}
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, sql, args...); err != nil {
			t.Fatal(err)
		}
	}
	owner := one(`INSERT INTO users (email, password_hash, name, role, totp_secret_enc) VALUES ('owner@acme.io', 'HASH-SECRET-1', 'Olu', 'owner', '\xdeadbeef') RETURNING id`)
	admin := one(`INSERT INTO users (email, password_hash, name, role) VALUES ('asha@acme.io', 'HASH-SECRET-2', 'Asha', 'admin') RETURNING id`)
	agent := one(`INSERT INTO users (email, password_hash, name, role) VALUES ('ben@acme.io', 'HASH-SECRET-3', 'Ben', 'agent') RETURNING id`)
	exec(`INSERT INTO sessions (user_id, token_hash, expires_at) VALUES ($1, '\x0102', now() + interval '1 day')`, owner)
	mb := one(`INSERT INTO mailboxes (email, username, password_enc, gemini_key_enc) VALUES ('support@acme.io', 'support@acme.io', '\xcafe', '\xbeef') RETURNING id`)
	st := one(`INSERT INTO ticket_statuses (name, base, color, sla) VALUES ('On hold', 'open', '#f59e0b', 'pause') RETURNING id`)
	tk := one(`INSERT INTO tickets (mailbox_id, subject, requester_email, requester_name, status_id) VALUES ($1, '=Printer jam', 'cust@example.invalid', 'Cust', $2) RETURNING id`, mb, st)
	msg := one(`INSERT INTO messages (ticket_id, mailbox_id, direction, from_email, subject, text_body) VALUES ($1, $2, 'in', 'cust@example.invalid', 'Printer jam', 'It jams on page two.') RETURNING id`, tk, mb)
	store := &files.Store{Dir: t.TempDir()}
	sum, _, err := store.Put(ctx, pool, strings.NewReader("PDF-BYTES-OF-THE-INVOICE"), 1<<20)
	if err != nil {
		t.Fatal(err)
	}
	exec(`INSERT INTO attachments (message_id, file_sha256, filename, content_type, size) VALUES ($1, $2, 'invoice.pdf', 'application/pdf', 24)`, msg, sum)
	space := one(`INSERT INTO spaces (key, name) VALUES ('ops', 'Ops / Runbooks') RETURNING id`)
	parent := one(`INSERT INTO pages (space_id, title, body) VALUES ($1, 'Restart: the API', '# Restart') RETURNING id`, space)
	exec(`INSERT INTO pages (space_id, parent_id, title, body) VALUES ($1, $2, 'Check logs', 'tail -f')`, space, parent)
	mine := one(`INSERT INTO pages (space_id, title, body, owner_id) VALUES ($1, 'Olu diary', 'my day', $2) RETURNING id`, space, owner)
	theirs := one(`INSERT INTO pages (space_id, title, body, owner_id) VALUES ($1, 'Asha secret diary', 'private words', $2) RETURNING id`, space, admin)
	exec(`INSERT INTO activity (entity_type, entity_id, action, data) VALUES ('page', $1, 'created', '{"title":"Asha secret diary"}'), ('page', $2, 'created', '{"title":"Olu diary"}')`, theirs, mine)

	svc := &Service{DB: pool, Files: store, Dir: filepath.Join(t.TempDir(), "exports"), Version: "test"}
	as := func(id int64, role string) context.Context {
		c := access.WithUser(ctx, id)
		return auth.WithSession(c, &auth.Session{UserID: id, MFAPassed: true, User: auth.User{ID: id, Role: role}})
	}
	mux := http.NewServeMux()
	svc.Routes(mux, func(h http.HandlerFunc) http.HandlerFunc { return h })
	call := func(c context.Context, method, path, body string, hdr ...string) *httptest.ResponseRecorder {
		t.Helper()
		r := httptest.NewRequest(method, path, strings.NewReader(body)).WithContext(c)
		r.Header.Set("Content-Type", "application/json")
		for i := 0; i+1 < len(hdr); i += 2 {
			r.Header.Set(hdr[i], hdr[i+1])
		}
		w := httptest.NewRecorder()
		mux.ServeHTTP(w, r)
		return w
	}
	code := func(w *httptest.ResponseRecorder) string {
		var e struct {
			Error struct{ Code string } `json:"error"`
		}
		_ = json.Unmarshal(w.Body.Bytes(), &e)
		return strconv.Itoa(w.Code) + " " + e.Error.Code
	}

	// Who may do what.
	if got := code(call(as(agent, "agent"), "GET", "/api/data-exports", "")); got != "403 admin_only" {
		t.Fatalf("agent list: %s", got)
	}
	w := call(as(admin, "admin"), "GET", "/api/data-exports", "")
	var page struct {
		Owner    bool     `json:"owner"`
		Estimate Estimate `json:"estimate"`
		LeftOut  []string `json:"left_out"`
	}
	if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &page) != nil || page.Owner || page.Estimate.Files != 1 || page.Estimate.FilesBytes != 24 || len(page.LeftOut) == 0 {
		t.Fatalf("admin list: %d %s", w.Code, w.Body)
	}
	if got := code(call(as(admin, "admin"), "POST", "/api/data-exports", `{"include_files":true}`)); got != "403 owner_only" {
		t.Fatalf("admin start: %s", got)
	}

	// One at a time.
	exec(`INSERT INTO data_exports (requested_by, include_files) VALUES ($1, false)`, owner)
	if got := code(call(as(owner, "owner"), "POST", "/api/data-exports", `{"include_files":true}`)); got != "409 export_running" {
		t.Fatalf("second start: %s", got)
	}
	// A restart fails what was running.
	svc.Recover(ctx)
	var stale string
	_ = pool.QueryRow(ctx, `SELECT status || ':' || error FROM data_exports ORDER BY id LIMIT 1`).Scan(&stale)
	if !strings.HasPrefix(stale, "failed:Stopped when workdesk restarted") {
		t.Fatalf("recover: %s", stale)
	}

	w = call(as(owner, "owner"), "POST", "/api/data-exports", `{"include_files":true}`)
	var job Job
	if w.Code != 201 || json.Unmarshal(w.Body.Bytes(), &job) != nil || job.Status != "running" || !job.IncludeFiles {
		t.Fatalf("start: %d %s", w.Code, w.Body)
	}
	svc.Wait()
	job, err = svc.Get(ctx, job.ID)
	if err != nil || job.Status != "done" || job.Size == 0 || job.Files != 1 || job.MissingFiles != 0 || job.Rows == 0 || job.Step != job.Steps || job.ExpiresAt == nil ||
		job.ExpiresAt.Sub(*job.FinishedAt) < Retention-time.Minute {
		t.Fatalf("job: %+v %v", job, err)
	}

	// Download: owner only; a resumed range does not count again.
	if got := code(call(as(admin, "admin"), "GET", "/api/data-exports/"+strconv.FormatInt(job.ID, 10)+"/download", "")); got != "403 owner_only" {
		t.Fatalf("admin download: %s", got)
	}
	w = call(as(owner, "owner"), "GET", "/api/data-exports/"+strconv.FormatInt(job.ID, 10)+"/download", "")
	if w.Code != 200 || w.Header().Get("Content-Type") != "application/zip" || !strings.Contains(w.Header().Get("Content-Disposition"), "workdesk-export-") || int64(w.Body.Len()) != job.Size {
		t.Fatalf("download: %d %v %d", w.Code, w.Header(), w.Body.Len())
	}
	zipBytes := w.Body.Bytes()
	if w := call(as(owner, "owner"), "GET", "/api/data-exports/"+strconv.FormatInt(job.ID, 10)+"/download", "", "Range", "bytes=10-"); w.Code != 206 {
		t.Fatalf("range: %d", w.Code)
	}
	if j, _ := svc.Get(ctx, job.ID); j.Downloads != 1 || j.LastDownloadAt == nil {
		t.Fatalf("downloads: %d", j.Downloads)
	}

	// What is inside.
	zr, err := zip.NewReader(bytes.NewReader(zipBytes), int64(len(zipBytes)))
	if err != nil {
		t.Fatal(err)
	}
	entries := map[string]string{}
	var all strings.Builder
	for _, f := range zr.File {
		rc, err := f.Open()
		if err != nil {
			t.Fatal(err)
		}
		b, _ := io.ReadAll(rc)
		rc.Close()
		name := f.Name[strings.Index(f.Name, "/")+1:]
		if !strings.HasPrefix(f.Name, "workdesk-export-") {
			t.Fatalf("root: %s", f.Name)
		}
		entries[name] = string(b)
		all.Write(b)
	}
	for _, want := range []string{"README.txt", "manifest.json", "tickets.csv", "data/tickets.jsonl", "data/messages.jsonl", "data/users.jsonl",
		"data/mailboxes.jsonl", "data/ticket_statuses.jsonl", "data/activity.jsonl", "files/" + sum[:2] + "/" + sum,
		"knowledge/Ops - Runbooks/Restart- the API.md", "knowledge/Ops - Runbooks/Restart- the API/Check logs.md", "knowledge/Ops - Runbooks/Olu diary.md"} {
		if _, ok := entries[want]; !ok {
			keys := make([]string, 0, len(entries))
			for k := range entries {
				keys = append(keys, k)
			}
			sort.Strings(keys)
			t.Fatalf("missing %s in %v", want, keys)
		}
	}
	for _, gone := range []string{"data/sessions.jsonl", "data/user_tokens.jsonl", "data/recovery_codes.jsonl", "data/goose_db_version.jsonl", "data/data_exports.jsonl"} {
		if _, ok := entries[gone]; ok {
			t.Fatalf("%s exported", gone)
		}
	}
	for _, secret := range []string{"HASH-SECRET", "password_hash", "totp_secret", "password_enc", "gemini_key", "token_hash", "Asha secret diary", "private words"} {
		if strings.Contains(all.String(), secret) {
			t.Fatalf("export holds %q", secret)
		}
	}
	if entries["files/"+sum[:2]+"/"+sum] != "PDF-BYTES-OF-THE-INVOICE" {
		t.Fatal("file content")
	}
	if !strings.Contains(entries["tickets.csv"], "'=Printer jam") || !strings.Contains(entries["tickets.csv"], "On hold") {
		t.Fatalf("tickets.csv: %s", entries["tickets.csv"])
	}
	if !strings.Contains(entries["data/messages.jsonl"], "It jams on page two.") || !strings.Contains(entries["data/pages.jsonl"], "Olu diary") {
		t.Fatal("jsonl rows")
	}
	var row map[string]any
	if err := json.Unmarshal([]byte(strings.SplitN(entries["data/tickets.jsonl"], "\n", 2)[0]), &row); err != nil || row["subject"] != "=Printer jam" || row["search"] != nil {
		t.Fatalf("ticket row: %v %v", row, err)
	}
	if md := entries["knowledge/Ops - Runbooks/Restart- the API.md"]; !strings.HasPrefix(md, "---\ntitle: \"Restart: the API\"\nworkdesk_page_id: "+strconv.FormatInt(parent, 10)) || !strings.HasSuffix(md, "# Restart") {
		t.Fatalf("markdown: %q", md)
	}
	var man struct {
		Tables  map[string]int64      `json:"tables"`
		Files   int                   `json:"files"`
		By      struct{ Name string } `json:"exported_by"`
		Version string                `json:"workdesk_version"`
	}
	if err := json.Unmarshal([]byte(entries["manifest.json"]), &man); err != nil || man.Tables["pages"] != 3 || man.Tables["tickets"] != 1 || man.Files != 1 || man.By.Name != "Olu" || man.Version != "test" {
		t.Fatalf("manifest: %+v %v", man, err)
	}

	// Every column that points at a stored file is carried.
	rows, err := pool.Query(ctx, `SELECT table_name || '.' || column_name FROM information_schema.columns
		WHERE table_schema = current_schema() AND column_name LIKE '%sha256' AND table_name <> 'files' ORDER BY 1`)
	if err != nil {
		t.Fatal(err)
	}
	var cols []string
	for rows.Next() {
		var c string
		_ = rows.Scan(&c)
		cols = append(cols, c)
	}
	rows.Close()
	want := append([]string(nil), FileColumns...)
	sort.Strings(want)
	if strings.Join(cols, ",") != strings.Join(want, ",") {
		t.Fatalf("file columns in the schema %v, export knows %v", cols, want)
	}

	// The audit trail.
	var acts string
	_ = pool.QueryRow(ctx, `SELECT string_agg(action, ',' ORDER BY id) FROM activity WHERE entity_type = 'data_export' AND entity_id = $1`, job.ID).Scan(&acts)
	if acts != "started,downloaded" {
		t.Fatalf("activity: %s", acts)
	}

	// Expiry removes the file; downloading then says so.
	exec(`UPDATE data_exports SET expires_at = now() - interval '1 minute' WHERE id = $1`, job.ID)
	stray := filepath.Join(svc.Dir, "export-999-stray.zip")
	if err := os.WriteFile(stray, []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := svc.Expire(ctx); err != nil {
		t.Fatal(err)
	}
	if j, _ := svc.Get(ctx, job.ID); j.Status != "expired" {
		t.Fatalf("expired: %s", j.Status)
	}
	if left, _ := filepath.Glob(filepath.Join(svc.Dir, "*")); len(left) != 0 {
		t.Fatalf("files left: %v", left)
	}
	if got := code(call(as(owner, "owner"), "GET", "/api/data-exports/"+strconv.FormatInt(job.ID, 10)+"/download", "")); got != "409 not_ready" {
		t.Fatalf("expired download: %s", got)
	}

	// Delete: owner only.
	if got := code(call(as(admin, "admin"), "DELETE", "/api/data-exports/"+strconv.FormatInt(job.ID, 10), "")); got != "403 owner_only" {
		t.Fatalf("admin delete: %s", got)
	}
	if w := call(as(owner, "owner"), "DELETE", "/api/data-exports/"+strconv.FormatInt(job.ID, 10), ""); w.Code != 204 {
		t.Fatalf("delete: %d %s", w.Code, w.Body)
	}
	if got := code(call(as(owner, "owner"), "GET", "/api/data-exports/"+strconv.FormatInt(job.ID, 10), "")); got != "404 not_found" {
		t.Fatalf("after delete: %s", got)
	}

	// Without files: no files/ folder.
	w = call(as(owner, "owner"), "POST", "/api/data-exports", `{"include_files":false}`)
	if w.Code != 201 {
		t.Fatalf("start 2: %d %s", w.Code, w.Body)
	}
	_ = json.Unmarshal(w.Body.Bytes(), &job)
	svc.Wait()
	f, j, err := svc.Open(ctx, job.ID, false)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	zr, err = zip.NewReader(f, j.Size)
	if err != nil {
		t.Fatal(err)
	}
	for _, e := range zr.File {
		if strings.Contains(e.Name, "/files/") {
			t.Fatalf("files in a no-files export: %s", e.Name)
		}
	}
	if j.Files != 0 {
		t.Fatalf("files counted: %d", j.Files)
	}
}

func TestSafeName(t *testing.T) {
	for in, want := range map[string]string{"a/b": "a-b", "  ..x.. ": "x", "": "Untitled", "C:\\d": "C--d", strings.Repeat("é", 90): strings.Repeat("é", 80)} {
		if got := safeName(in); got != want {
			t.Errorf("safeName(%q) = %q, want %q", in, got, want)
		}
	}
}
