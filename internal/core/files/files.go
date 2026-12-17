// Package files stores blobs on disk, content-addressed by SHA-256, so the same
// attachment received twice is kept once. Rows in `files` track what exists.
package files

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

type Exec interface {
	Exec(ctx context.Context, sql string, args ...any) (pgconn.CommandTag, error)
}

// DB is what Prune needs: a pool or a connection, not a transaction (each
// delete stands alone, so one file still in use does not undo the others).
type DB interface {
	Exec
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}

type Store struct{ Dir string }

var shaRe = regexp.MustCompile(`^[0-9a-f]{64}$`)

func (s *Store) path(sum string) string {
	return filepath.Join(s.Dir, sum[:2], sum[2:4], sum)
}

// Put writes r to disk (if not already present) and records it. Returns the hash and size.
func (s *Store) Put(ctx context.Context, db Exec, r io.Reader, maxSize int64) (string, int64, error) {
	if err := os.MkdirAll(s.Dir, 0o750); err != nil {
		return "", 0, err
	}
	tmp, err := os.CreateTemp(s.Dir, ".upload-*")
	if err != nil {
		return "", 0, err
	}
	defer os.Remove(tmp.Name())
	defer tmp.Close()

	h := sha256.New()
	n, err := io.Copy(io.MultiWriter(tmp, h), io.LimitReader(r, maxSize+1))
	if err != nil {
		return "", 0, err
	}
	if n > maxSize {
		return "", 0, fmt.Errorf("file exceeds %d bytes", maxSize)
	}
	if err := tmp.Sync(); err != nil {
		return "", 0, err
	}
	sum := hex.EncodeToString(h.Sum(nil))
	dst := s.path(sum)
	if _, err := os.Stat(dst); errors.Is(err, os.ErrNotExist) {
		if err := os.MkdirAll(filepath.Dir(dst), 0o750); err != nil {
			return "", 0, err
		}
		if err := tmp.Close(); err != nil {
			return "", 0, err
		}
		if err := os.Rename(tmp.Name(), dst); err != nil {
			return "", 0, err
		}
	}
	if _, err := db.Exec(ctx, `INSERT INTO files (sha256, size) VALUES ($1,$2) ON CONFLICT DO NOTHING`, sum, n); err != nil {
		return "", 0, err
	}
	return sum, n, nil
}

func (s *Store) Open(sum string) (*os.File, error) {
	if !shaRe.MatchString(sum) {
		return nil, errors.New("bad file hash")
	}
	return os.Open(s.path(sum))
}

// Prune removes files nothing points at any more (after their ticket was
// deleted for good). A file still used elsewhere (the same attachment on
// another ticket, a task or an article) is kept: its foreign keys refuse the
// delete. The blob is moved aside before it goes, so a Put of the same bytes
// racing with this keeps a file on disk.
func (s *Store) Prune(ctx context.Context, db DB, sums []string) (int, error) {
	n := 0
	for _, sum := range sums {
		if !shaRe.MatchString(sum) {
			continue
		}
		tag, err := db.Exec(ctx, `DELETE FROM files WHERE sha256=$1`, sum)
		if err != nil {
			var pe *pgconn.PgError
			if errors.As(err, &pe) && pe.Code == "23503" {
				continue // still used
			}
			return n, err
		}
		if tag.RowsAffected() == 0 {
			continue
		}
		p := s.path(sum)
		gone := p + ".gone"
		if err := os.Rename(p, gone); err != nil {
			if errors.Is(err, os.ErrNotExist) {
				n++
				continue
			}
			return n, err
		}
		var back bool
		if err := db.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM files WHERE sha256=$1)`, sum).Scan(&back); err != nil || back {
			// Stored again meanwhile: put the bytes back.
			_ = os.Rename(gone, p)
			if err != nil {
				return n, err
			}
			continue
		}
		if err := os.Remove(gone); err != nil {
			return n, err
		}
		n++
	}
	return n, nil
}
