package helpdesk

import (
	"context"
	"testing"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/access"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/testdb"
)

// Upload ids count up, so only the person who uploaded a file may attach it.
func TestUploadsAreTheirUploaders(t *testing.T) {
	ctx := context.Background()
	pool := testdb.New(t, "helpdesk_upload_owner")
	svc := &Service{DB: pool}
	var asha, ravi, mine, old int64
	pool.QueryRow(ctx, `INSERT INTO users (email, password_hash, name) VALUES ('asha@x.io','x','Asha') RETURNING id`).Scan(&asha)
	pool.QueryRow(ctx, `INSERT INTO users (email, password_hash, name) VALUES ('ravi@x.io','x','Ravi') RETURNING id`).Scan(&ravi)
	pool.Exec(ctx, `INSERT INTO files (sha256, size) VALUES ('abc', 3) ON CONFLICT DO NOTHING`)
	pool.QueryRow(ctx, `INSERT INTO uploads (file_sha256, filename, content_type, size, uploaded_by) VALUES ('abc','a.txt','text/plain',3,$1) RETURNING id`, asha).Scan(&mine)
	pool.QueryRow(ctx, `INSERT INTO uploads (file_sha256, filename, content_type, size) VALUES ('abc','old.txt','text/plain',3) RETURNING id`).Scan(&old)
	if mine == 0 || old == 0 {
		t.Fatal("setup failed")
	}
	if up, err := svc.loadUploads(access.WithUser(ctx, asha), []int64{mine, old}); err != nil || len(up) != 2 {
		t.Fatalf("own upload: %v %v", up, err)
	}
	if _, err := svc.loadUploads(access.WithUser(ctx, ravi), []int64{mine}); err == nil {
		t.Fatal("someone else's upload was attached")
	}
	if _, err := svc.loadUploads(ctx, []int64{mine}); err != nil {
		t.Fatalf("a job could not attach: %v", err)
	}
}
