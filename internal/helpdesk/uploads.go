package helpdesk

import (
	"context"
	"errors"
	"io"
	"mime"
	"net/http"
	"path/filepath"
	"strings"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/access"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/httpx"
)

const (
	maxUpload         = 20 << 20 // per file
	maxReplyAttachSum = 20 << 20 // Gmail rejects messages over 25 MB after base64 (+33%)
)

type Upload struct {
	ID          int64  `json:"id"`
	Filename    string `json:"filename"`
	ContentType string `json:"content_type"`
	Size        int64  `json:"size"`
	sha         string
}

// upload accepts one multipart file field named "file" and streams it to the
// file store. The reply then references it by id.
func (h *Handler) upload(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, maxUpload+1<<20)
	mr, err := r.MultipartReader()
	if err != nil {
		fail(w, r, badRequest("Expected multipart/form-data."))
		return
	}
	for {
		part, err := mr.NextPart()
		if errors.Is(err, io.EOF) {
			fail(w, r, badRequest("No file field in upload."))
			return
		}
		if err != nil {
			fail(w, r, badRequest("Upload too large or malformed (max 20 MB)."))
			return
		}
		if part.FormName() != "file" {
			continue
		}
		name := filepath.Base(strings.ReplaceAll(part.FileName(), "\\", "/"))
		if name == "" || name == "." || name == "/" {
			name = "attachment"
		}
		ctype := part.Header.Get("Content-Type")
		if mt, _, err := mime.ParseMediaType(ctype); err != nil || mt == "" {
			ctype = "application/octet-stream"
		} else {
			ctype = mt
		}
		sha, size, err := h.Svc.Files.Put(r.Context(), h.Svc.DB, part, maxUpload)
		if err != nil {
			fail(w, r, badRequest("Upload too large (max 20 MB)."))
			return
		}
		u := Upload{Filename: name, ContentType: ctype, Size: size}
		if err := h.Svc.DB.QueryRow(r.Context(), `INSERT INTO uploads (file_sha256, filename, content_type, size, uploaded_by)
			VALUES ($1,$2,$3,$4,nullif($5::bigint, 0)) RETURNING id`, sha, name, ctype, size, access.User(r.Context())).Scan(&u.ID); err != nil {
			fail(w, r, err)
			return
		}
		httpx.JSON(w, http.StatusCreated, u)
		return
	}
}

func (s *Service) loadUploads(ctx context.Context, ids []int64) ([]Upload, error) {
	if len(ids) == 0 {
		return nil, nil
	}
	if len(ids) > 10 {
		return nil, errors.New("at most 10 attachments per reply")
	}
	// Only your own uploads: upload ids are easy to guess. Without a person
	// (jobs, tests) any; rows from before uploaders were kept have none.
	rows, err := s.DB.Query(ctx, `SELECT id, filename, content_type, size, file_sha256 FROM uploads
		WHERE id = ANY($1) AND ($2::bigint = 0 OR uploaded_by IS NULL OR uploaded_by = $2) ORDER BY id`, ids, access.User(ctx))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []Upload
	var total int64
	for rows.Next() {
		var u Upload
		if err := rows.Scan(&u.ID, &u.Filename, &u.ContentType, &u.Size, &u.sha); err != nil {
			return nil, err
		}
		total += u.Size
		out = append(out, u)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if len(out) != len(ids) {
		return nil, errors.New("an attachment upload was not found (it may have expired)")
	}
	if total > maxReplyAttachSum {
		return nil, errors.New("attachments exceed 20 MB in total")
	}
	return out, nil
}

// PurgeUploads removes upload records never attached to a reply. The blobs stay
// (content-addressed, possibly shared); a file GC can come later.
func (s *Service) PurgeUploads(ctx context.Context) error {
	_, err := s.DB.Exec(ctx, `DELETE FROM uploads WHERE created_at < now() - interval '1 day'`)
	return err
}
