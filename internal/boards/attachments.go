package boards

import (
	"bufio"
	"context"
	"errors"
	"io"
	"mime"
	"net/http"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/access"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/activity"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/httpx"
)

const (
	// MaxAttachment caps one file attached to a task.
	MaxAttachment = 20 << 20
	// maxAttachments per task keeps one task from filling the disk.
	maxAttachments = 100
)

type Attachment struct {
	ID           int64     `json:"id"`
	Filename     string    `json:"filename"`
	ContentType  string    `json:"content_type"`
	Size         int64     `json:"size"`
	UploadedBy   *int64    `json:"uploaded_by"`
	UploaderName string    `json:"uploader_name"`
	CreatedAt    time.Time `json:"created_at"`
	URL          string    `json:"url"`
}

func attachmentURL(id int64) string { return "/api/issue-attachments/" + strconv.FormatInt(id, 10) }

var attachPath = regexp.MustCompile(`^/api/issues/\d+/attachments$`)

// IsRawUpload lets multipart bodies through the JSON-only middleware for the
// task attachment upload (and nothing else in boards).
func IsRawUpload(r *http.Request) bool {
	if r.Method != http.MethodPost || !attachPath.MatchString(r.URL.Path) {
		return false
	}
	mt, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
	return mt == "multipart/form-data"
}

// Types shown in the browser; everything else is served as a download so an
// attached HTML or SVG file can never run in our origin.
var inlineSafe = map[string]bool{
	"image/png": true, "image/jpeg": true, "image/gif": true, "image/webp": true, "application/pdf": true, "text/plain": true,
}

// storedType decides the type kept for a file: an inline-safe type is kept
// only when the bytes really are that type.
func storedType(declared string, head []byte) string {
	mt, _, err := mime.ParseMediaType(declared)
	if err != nil || mt == "" {
		return "application/octet-stream"
	}
	mt = strings.ToLower(mt)
	if !inlineSafe[mt] {
		return mt
	}
	sniffed, _, _ := mime.ParseMediaType(http.DetectContentType(head))
	if sniffed == mt {
		return mt
	}
	return "application/octet-stream"
}

func cleanFilename(n string) string {
	n = filepath.Base(strings.ReplaceAll(n, "\\", "/"))
	n = strings.Map(func(r rune) rune {
		if r < 32 || r == 127 {
			return -1
		}
		return r
	}, strings.TrimSpace(n))
	if n == "" || n == "." || n == "/" {
		n = "file"
	}
	if r := []rune(n); len(r) > 200 {
		ext := filepath.Ext(n)
		if len([]rune(ext)) > 20 {
			ext = ""
		}
		n = string(r[:200-len([]rune(ext))]) + ext
	}
	return n
}

// AddAttachment stores one file for a task.
func (s *Service) AddAttachment(ctx context.Context, issueID int64, name, declared string, body io.Reader) (Attachment, error) {
	if s.Files == nil {
		return Attachment{}, errors.New("file store not configured")
	}
	var n int
	if err := s.DB.QueryRow(ctx, `SELECT count(*) FROM issue_attachments WHERE issue_id=$1`, issueID).Scan(&n); err != nil {
		return Attachment{}, err
	}
	if n >= maxAttachments {
		return Attachment{}, invalid("a task can hold at most %d files", maxAttachments)
	}
	br := bufio.NewReaderSize(body, 512)
	head, _ := br.Peek(512)
	if len(head) == 0 {
		return Attachment{}, invalid("the file is empty")
	}
	ctype := storedType(declared, head)
	sum, size, err := s.Files.Put(ctx, s.DB, br, MaxAttachment)
	if err != nil {
		var mbe *http.MaxBytesError
		if errors.As(err, &mbe) || strings.Contains(err.Error(), "exceeds") {
			return Attachment{}, invalid("files can be at most %d MB", MaxAttachment>>20)
		}
		return Attachment{}, err
	}
	name = cleanFilename(name)
	var id int64
	err = pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		if err := tx.QueryRow(ctx, `INSERT INTO issue_attachments (issue_id, file_sha256, filename, content_type, size, uploaded_by)
			VALUES ($1,$2,$3,$4,$5, nullif($6::bigint, 0)) RETURNING id`, issueID, sum, name, ctype, size, access.User(ctx)).Scan(&id); err != nil {
			if strings.Contains(err.Error(), "foreign key") {
				return pgx.ErrNoRows
			}
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE issues SET updated_at=now() WHERE id=$1`, issueID); err != nil {
			return err
		}
		return activity.Record(ctx, tx, "issue", issueID, "attached", map[string]any{"name": name})
	})
	if err != nil {
		return Attachment{}, err
	}
	return s.attachment(ctx, id)
}

const attachmentSelect = `SELECT a.id, a.filename, a.content_type, a.size, a.uploaded_by, coalesce(nullif(u.name, ''), u.email, ''), a.created_at, ''
	FROM issue_attachments a LEFT JOIN users u ON u.id = a.uploaded_by`

func (s *Service) attachment(ctx context.Context, id int64) (Attachment, error) {
	rows, err := s.DB.Query(ctx, attachmentSelect+` WHERE a.id=$1`, id)
	if err != nil {
		return Attachment{}, err
	}
	a, err := pgx.CollectExactlyOneRow(rows, pgx.RowToStructByPos[Attachment])
	a.URL = attachmentURL(a.ID)
	return a, err
}

func (s *Service) Attachments(ctx context.Context, issueID int64) ([]Attachment, error) {
	rows, err := s.DB.Query(ctx, attachmentSelect+` WHERE a.issue_id=$1 ORDER BY a.id`, issueID)
	if err != nil {
		return nil, err
	}
	out, err := pgx.CollectRows(rows, pgx.RowToStructByPos[Attachment])
	for i := range out {
		out[i].URL = attachmentURL(out[i].ID)
	}
	if out == nil {
		out = []Attachment{}
	}
	return out, err
}

func (s *Service) DeleteAttachment(ctx context.Context, id int64) error {
	return pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		var issueID int64
		var name string
		if err := tx.QueryRow(ctx, `DELETE FROM issue_attachments WHERE id=$1 RETURNING issue_id, filename`, id).Scan(&issueID, &name); err != nil {
			return err
		}
		return activity.Record(ctx, tx, "issue", issueID, "attachment_removed", map[string]any{"name": name})
	})
}

// --- HTTP ---

func (h *Handler) uploadAttachment(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r, "id")
	if err != nil {
		fail(w, r, err)
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, MaxAttachment+1<<20)
	mr, err := r.MultipartReader()
	if err != nil {
		fail(w, r, invalid("expected multipart/form-data"))
		return
	}
	for {
		part, err := mr.NextPart()
		if errors.Is(err, io.EOF) {
			fail(w, r, invalid("no file in the upload"))
			return
		}
		if err != nil {
			fail(w, r, invalid("upload too large or malformed (at most %d MB)", MaxAttachment>>20))
			return
		}
		if part.FormName() != "file" {
			continue
		}
		a, err := h.Svc.AddAttachment(r.Context(), id, part.FileName(), part.Header.Get("Content-Type"), part)
		if err != nil {
			fail(w, r, err)
			return
		}
		httpx.JSON(w, http.StatusCreated, a)
		return
	}
}

func (h *Handler) attachmentFile(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r, "id")
	if err != nil {
		fail(w, r, err)
		return
	}
	var sha, name, ctype string
	if err := h.Svc.DB.QueryRow(r.Context(), `SELECT file_sha256, filename, content_type FROM issue_attachments WHERE id=$1`, id).
		Scan(&sha, &name, &ctype); err != nil {
		fail(w, r, err)
		return
	}
	f, err := h.Svc.Files.Open(sha)
	if err != nil {
		fail(w, r, err)
		return
	}
	defer f.Close()
	disp := "attachment"
	if inlineSafe[ctype] && r.URL.Query().Get("download") != "1" {
		disp = "inline"
	} else {
		ctype = "application/octet-stream"
	}
	w.Header().Set("Content-Type", ctype)
	w.Header().Set("Content-Disposition", mime.FormatMediaType(disp, map[string]string{"filename": name}))
	w.Header().Set("Content-Security-Policy", "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cache-Control", "private, max-age=86400")
	_, _ = io.Copy(w, f)
}

func (h *Handler) deleteAttachment(w http.ResponseWriter, r *http.Request) {
	handle(http.StatusNoContent, func(r *http.Request, id int64, _ none) (any, error) {
		return nil, h.Svc.DeleteAttachment(r.Context(), id)
	})(w, r)
}
