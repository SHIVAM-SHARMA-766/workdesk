package boards

import (
	"context"
	"fmt"
	"strings"
	"testing"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/access"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/testdb"
)

func TestCommentMentions(t *testing.T) {
	ctx := context.Background()
	pool := testdb.New(t, "boards_mentions")
	svc := &Service{DB: pool}
	p, _ := svc.CreateProject(ctx, ProjectInput{Key: "MN", Name: "Mentions"})
	is, _ := svc.CreateIssue(ctx, p.ID, IssueInput{Title: sp("Rotate keys")})
	user := func(email, modules string) int64 {
		var id int64
		if err := pool.QueryRow(ctx, `INSERT INTO users (email, password_hash, name, role, modules) VALUES ($1,'x',$1,'agent',$2) RETURNING id`, email, modules).Scan(&id); err != nil {
			t.Fatal(err)
		}
		return id
	}
	author, dev, noBoards := user("me@x.io", "{boards}"), user("dev@x.io", "{boards}"), user("tk@x.io", "{tickets}")
	body := fmt.Sprintf("[[user:%d|dev]] can you take this? cc [[user:%d|tk]] [[user:%d|me]]", dev, noBoards, author)
	if _, err := svc.AddComment(access.WithUser(ctx, author), is.ID, body); err != nil {
		t.Fatal(err)
	}
	count := func(uid int64) (n int, text string) {
		pool.QueryRow(ctx, `SELECT count(*), coalesce(max(title || ' | ' || body || ' | ' || href), '') FROM notifications WHERE user_id=$1 AND kind='mention'`, uid).Scan(&n, &text)
		return
	}
	n, text := count(dev)
	if n != 1 || !strings.Contains(text, "MN-1 Rotate keys") || !strings.Contains(text, "@dev can you take this") || !strings.Contains(text, fmt.Sprintf("?issue=%d", is.ID)) {
		t.Fatalf("dev: %d %s", n, text)
	}
	if n, _ := count(noBoards); n != 0 {
		t.Fatal("someone without Boards was told")
	}
	if n, _ := count(author); n != 0 {
		t.Fatal("the author was told")
	}
}
