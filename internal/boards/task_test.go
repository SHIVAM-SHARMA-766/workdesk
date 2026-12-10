package boards

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"testing"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/access"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/files"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/testdb"
)

func fp(f float64) *float64 { return &f }

// WD-7: reporter, story points, epics, history, comments and attachments.
func TestTaskPage(t *testing.T) {
	ctx := context.Background()
	pool := testdb.New(t, "boards_task")
	svc := &Service{DB: pool, Files: &files.Store{Dir: t.TempDir()}}
	user := func(email, role string) int64 {
		var id int64
		if err := pool.QueryRow(ctx, `INSERT INTO users (email, password_hash, name, role, modules) VALUES ($1,'x',$2,$3,'{boards}') RETURNING id`,
			email, strings.Split(email, "@")[0], role).Scan(&id); err != nil {
			t.Fatal(err)
		}
		return id
	}
	asha, ravi, boss := user("asha@x.io", "agent"), user("ravi@x.io", "agent"), user("boss@x.io", "admin")
	as := func(uid int64) context.Context { return access.WithUser(ctx, uid) }
	p, _ := svc.CreateProject(ctx, ProjectInput{Key: "TP", Name: "Task page"})
	other, _ := svc.CreateProject(ctx, ProjectInput{Key: "OT", Name: "Other"})
	cols, _ := svc.Columns(ctx, p.ID)
	done := cols[4].ID

	// Reporter: the creator by default, someone else when given, none when cleared.
	a, err := svc.CreateIssue(as(asha), p.ID, IssueInput{Title: sp("Login page"), StoryPoints: fp(3)})
	if err != nil || a.ReporterID == nil || *a.ReporterID != asha || a.ReporterName != "asha" || a.StoryPoints == nil || *a.StoryPoints != 3 {
		t.Fatalf("create: %+v %v", a, err)
	}
	if b, _ := svc.CreateIssue(as(asha), p.ID, IssueInput{Title: sp("For Ravi"), ReporterID: ip(ravi)}); b.ReporterID == nil || *b.ReporterID != ravi {
		t.Fatalf("given reporter: %+v", b)
	}
	if _, err := svc.CreateIssue(as(asha), p.ID, IssueInput{Title: sp("x"), ReporterID: ip(99999)}); err == nil {
		t.Fatal("unknown reporter accepted")
	}

	// Story points: at most one decimal, at most 999; negative clears.
	for _, bad := range []float64{1.25, 1000} {
		if _, err := svc.UpdateIssue(ctx, a.ID, IssueInput{StoryPoints: fp(bad)}); !errors.Is(err, ErrInvalid) {
			t.Fatalf("points %v accepted: %v", bad, err)
		}
	}
	if is, _ := svc.UpdateIssue(ctx, a.ID, IssueInput{StoryPoints: fp(0.5)}); *is.StoryPoints != 0.5 {
		t.Fatalf("half point: %+v", is.StoryPoints)
	}

	// History: field-by-field, with who did it; a no-op records nothing.
	before := countActivity(t, svc, a.ID, "updated")
	if _, err := svc.UpdateIssue(as(ravi), a.ID, IssueInput{Title: sp("Login page v2"), Priority: sp("high"), StoryPoints: fp(5), ReporterID: ip(0)}); err != nil {
		t.Fatal(err)
	}
	var data []byte
	var actor *int64
	if err := pool.QueryRow(ctx, `SELECT data, actor_id FROM activity WHERE entity_type='issue' AND entity_id=$1 AND action='updated' ORDER BY id DESC LIMIT 1`, a.ID).
		Scan(&data, &actor); err != nil {
		t.Fatal(err)
	}
	var ev struct {
		Changes map[string][]string `json:"changes"`
	}
	_ = json.Unmarshal(data, &ev)
	if actor == nil || *actor != ravi || fmt.Sprint(ev.Changes["title"]) != "[Login page Login page v2]" || fmt.Sprint(ev.Changes["priority"]) != "[normal high]" ||
		fmt.Sprint(ev.Changes["story_points"]) != "[0.5 5]" || fmt.Sprint(ev.Changes["reporter"]) != "[asha ]" {
		t.Fatalf("history: actor %v %s", actor, data)
	}
	if _, err := svc.UpdateIssue(ctx, a.ID, IssueInput{Title: sp("Login page v2")}); err != nil {
		t.Fatal(err)
	}
	if n := countActivity(t, svc, a.ID, "updated"); n != before+1 {
		t.Fatalf("no-op update recorded: %d -> %d", before, n)
	}
	if _, err := svc.Move(ctx, a.ID, MoveInput{ColumnID: cols[2].ID}); err != nil {
		t.Fatal(err)
	}
	var moved string
	pool.QueryRow(ctx, `SELECT data::text FROM activity WHERE entity_id=$1 AND action='moved' ORDER BY id DESC LIMIT 1`, a.ID).Scan(&moved)
	if !strings.Contains(moved, `"from": "To do"`) || !strings.Contains(moved, `"to": "In progress"`) {
		t.Fatalf("moved: %s", moved)
	}

	// Epics hold issues; the board leaves epics out and filters by epic.
	epic, err := svc.CreateIssue(ctx, p.ID, IssueInput{Title: sp("Accounts"), Type: sp("epic")})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := svc.UpdateIssue(ctx, a.ID, IssueInput{EpicID: ip(epic.ID)}); err != nil {
		t.Fatal(err)
	}
	b, _ := svc.CreateIssue(ctx, p.ID, IssueInput{Title: sp("Signup"), EpicID: ip(epic.ID), StoryPoints: fp(2), ColumnID: ip(done)})
	loose, _ := svc.CreateIssue(ctx, p.ID, IssueInput{Title: sp("Unrelated")})
	sub, _ := svc.CreateIssue(ctx, p.ID, IssueInput{Title: sp("Login tests"), ParentID: ip(a.ID)})
	if sub.EpicID == nil || *sub.EpicID != epic.ID || sub.EpicKey != epic.Key {
		t.Fatalf("subtask follows its parent's epic: %+v", sub)
	}
	e, _ := svc.Issue(ctx, epic.ID)
	if e.EpicTotal != 2 || e.EpicDone != 1 || e.EpicPoints != 7 || e.EpicPointsDone != 2 {
		t.Fatalf("epic progress: %+v", e)
	}
	d, _ := svc.Detail(ctx, epic.ID)
	if len(d.EpicIssues) != 2 || d.Project.Key != "TP" || len(d.Epics) != 1 {
		t.Fatalf("epic detail: %d issues, %+v", len(d.EpicIssues), d.Epics)
	}
	board, _ := svc.Board(ctx, p.ID, BoardFilter{Sprint: "all"})
	for _, is := range board.Issues {
		if is.Type == "epic" {
			t.Fatal("epic on the board")
		}
	}
	if len(board.Epics) != 1 || board.Epics[0].Key != epic.Key {
		t.Fatalf("board epics: %+v", board.Epics)
	}
	keys := func(f BoardFilter) string {
		f.Sprint = "all"
		b, err := svc.Board(ctx, p.ID, f)
		if err != nil {
			t.Fatal(err)
		}
		var out []string
		for _, is := range b.Issues {
			out = append(out, is.Title)
		}
		return strings.Join(out, ",")
	}
	if got := keys(BoardFilter{Epic: fmt.Sprint(epic.ID)}); got != "Login page v2,Signup" {
		t.Fatalf("epic filter: %s", got)
	}
	if got := keys(BoardFilter{Epic: "none"}); strings.Contains(got, "Login") || !strings.Contains(got, "Unrelated") {
		t.Fatalf("no-epic filter: %s", got)
	}
	if items, _ := svc.ListIssues(ctx, IssueListFilter{ProjectID: p.ID, Type: "epic"}); len(items) != 1 {
		t.Fatalf("epics list: %d", len(items))
	}

	// The rules.
	rules := []struct {
		name string
		err  error
	}{
		{"subtask sets an epic", func() error {
			_, err := svc.UpdateIssue(ctx, sub.ID, IssueInput{EpicID: ip(epic.ID)})
			return err
		}()},
		{"subtask under an epic", func() error {
			_, err := svc.CreateIssue(ctx, p.ID, IssueInput{Title: sp("x"), ParentID: ip(epic.ID)})
			return err
		}()},
		{"epic in an epic", func() error {
			_, err := svc.CreateIssue(ctx, p.ID, IssueInput{Title: sp("x"), Type: sp("epic"), EpicID: ip(epic.ID)})
			return err
		}()},
		{"epic that is not an epic", func() error {
			_, err := svc.UpdateIssue(ctx, loose.ID, IssueInput{EpicID: ip(b.ID)})
			return err
		}()},
		{"epic from another project", func() error {
			oe, _ := svc.CreateIssue(ctx, other.ID, IssueInput{Title: sp("Other epic"), Type: sp("epic")})
			_, err := svc.UpdateIssue(ctx, loose.ID, IssueInput{EpicID: ip(oe.ID)})
			return err
		}()},
		{"epic stops being one while it holds issues", func() error {
			_, err := svc.UpdateIssue(ctx, epic.ID, IssueInput{Type: sp("story")})
			return err
		}()},
		{"issue with subtasks becomes an epic", func() error {
			_, err := svc.UpdateIssue(ctx, a.ID, IssueInput{Type: sp("epic")})
			return err
		}()},
	}
	for _, r := range rules {
		if !errors.Is(r.err, ErrInvalid) {
			t.Errorf("%s: %v", r.name, r.err)
		}
	}
	// Becoming a subtask leaves the epic.
	if is, err := svc.UpdateIssue(ctx, b.ID, IssueInput{ParentID: ip(loose.ID)}); err != nil || is.ParentID == nil {
		t.Fatalf("to subtask: %+v %v", is, err)
	}
	var epicID *int64
	pool.QueryRow(ctx, `SELECT epic_id FROM issues WHERE id=$1`, b.ID).Scan(&epicID)
	if epicID != nil {
		t.Fatal("subtask kept its own epic")
	}

	// Comments: the author edits; others cannot; an admin can delete.
	c, err := svc.AddComment(as(asha), a.ID, "first take")
	if err != nil || c.AuthorID == nil || *c.AuthorID != asha {
		t.Fatalf("comment: %+v %v", c, err)
	}
	if _, err := svc.EditComment(as(ravi), c.ID, "hijack"); !errors.Is(err, ErrForbidden) {
		t.Fatalf("someone else edited: %v", err)
	}
	if ec, err := svc.EditComment(as(asha), c.ID, "second take"); err != nil || ec.Body != "second take" || !ec.UpdatedAt.After(ec.CreatedAt) {
		t.Fatalf("edit: %+v %v", ec, err)
	}
	if err := svc.DeleteComment(as(ravi), c.ID); !errors.Is(err, ErrForbidden) {
		t.Fatalf("someone else deleted: %v", err)
	}
	if err := svc.DeleteComment(as(boss), c.ID); err != nil {
		t.Fatalf("admin delete: %v", err)
	}

	// Mentions in the description: only people newly mentioned are told.
	mentions := func(uid int64) (n int) {
		pool.QueryRow(ctx, `SELECT count(*) FROM notifications WHERE user_id=$1 AND kind='mention'`, uid).Scan(&n)
		return
	}
	desc := fmt.Sprintf("Needs [[user:%d|ravi]] to review", ravi)
	if _, err := svc.UpdateIssue(as(asha), loose.ID, IssueInput{Description: &desc}); err != nil {
		t.Fatal(err)
	}
	desc += fmt.Sprintf(" and [[user:%d|boss]] to sign off", boss)
	if _, err := svc.UpdateIssue(as(asha), loose.ID, IssueInput{Description: &desc}); err != nil {
		t.Fatal(err)
	}
	if mentions(ravi) != 1 || mentions(boss) != 1 {
		t.Fatalf("description mentions: ravi %d boss %d", mentions(ravi), mentions(boss))
	}

	// Attachments: stored, typed by their bytes, listed, removed with a trace.
	png := "\x89PNG\r\n\x1a\n" + strings.Repeat("\x00", 40)
	img, err := svc.AddAttachment(as(asha), a.ID, "../screen shot.png", "image/png", strings.NewReader(png))
	if err != nil || img.Filename != "screen shot.png" || img.ContentType != "image/png" || img.Size != int64(len(png)) || img.UploaderName != "asha" {
		t.Fatalf("png: %+v %v", img, err)
	}
	fake, err := svc.AddAttachment(ctx, a.ID, "evil.png", "image/png", strings.NewReader("<html><script>alert(1)</script></html>"))
	if err != nil || fake.ContentType != "application/octet-stream" {
		t.Fatalf("html passed off as png: %+v %v", fake, err)
	}
	if _, err := svc.AddAttachment(ctx, a.ID, "empty.txt", "text/plain", strings.NewReader("")); !errors.Is(err, ErrInvalid) {
		t.Fatalf("empty file: %v", err)
	}
	list, _ := svc.Attachments(ctx, a.ID)
	if len(list) != 2 || !strings.HasPrefix(list[0].URL, "/api/issue-attachments/") {
		t.Fatalf("list: %+v", list)
	}
	if err := svc.DeleteAttachment(ctx, fake.ID); err != nil {
		t.Fatal(err)
	}
	if countActivity(t, svc, a.ID, "attached") != 2 || countActivity(t, svc, a.ID, "attachment_removed") != 1 {
		t.Fatal("attachment history")
	}

	// Links go to the task page.
	if _, href, _ := svc.ResolveIssue(ctx, a.ID); href != "/tasks/"+a.Key {
		t.Fatalf("href: %s", href)
	}
}

func countActivity(t *testing.T, svc *Service, id int64, action string) (n int) {
	t.Helper()
	if err := svc.DB.QueryRow(context.Background(), `SELECT count(*) FROM activity WHERE entity_type='issue' AND entity_id=$1 AND action=$2`, id, action).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}
