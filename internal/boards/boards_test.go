package boards

import (
	"context"
	"errors"
	"strconv"
	"testing"
	"time"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/entity"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/links"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/timetrack"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/helpdesk"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/testdb"
)

type fakeTickets map[int64]*helpdesk.TicketBrief

func (f fakeTickets) TicketBrief(_ context.Context, id int64) (*helpdesk.TicketBrief, error) {
	if b, ok := f[id]; ok {
		return b, nil
	}
	return nil, entity.ErrNotFound
}

func (f fakeTickets) AddTaskNote(context.Context, int64, int64, string) error { return nil }

func (f fakeTickets) TicketThread(context.Context, []int64) ([]helpdesk.ThreadTicket, []helpdesk.ThreadItem, error) {
	return nil, nil, nil
}

func sp(s string) *string { return &s }
func ip(i int64) *int64   { return &i }

func TestBoards(t *testing.T) {
	ctx := context.Background()
	pool := testdb.New(t, "boards")
	svc := &Service{DB: pool, Tickets: fakeTickets{7: {ID: 7, Subject: "VPN down for Ravi", RequesterName: "Ravi", RequesterEmail: "ravi@x.io", FirstText: "Cannot connect\nsince morning"}}}

	if _, err := svc.CreateProject(ctx, ProjectInput{Key: "w", Name: "x"}); !errors.Is(err, ErrInvalid) {
		t.Fatalf("bad key accepted: %v", err)
	}
	p, err := svc.CreateProject(ctx, ProjectInput{Key: "wd", Name: "Workdesk"})
	if err != nil || p.Key != "WD" {
		t.Fatalf("project: %+v %v", p, err)
	}
	if _, err := svc.CreateProject(ctx, ProjectInput{Key: "WD", Name: "Again"}); !errors.Is(err, ErrConflict) {
		t.Fatalf("duplicate key: %v", err)
	}
	cols, _ := svc.Columns(ctx, p.ID)
	if len(cols) != 5 || cols[2].Name != "In progress" || *cols[2].WIPLimit != 3 {
		t.Fatalf("default columns: %+v", cols)
	}
	todo, doing, done := cols[1].ID, cols[2].ID, cols[4].ID

	var ids []int64
	for _, title := range []string{"One", "Two", "Three"} {
		is, err := svc.CreateIssue(ctx, p.ID, IssueInput{Title: sp(title)})
		if err != nil {
			t.Fatal(err)
		}
		ids = append(ids, is.ID)
	}
	first, _ := svc.Issue(ctx, ids[0])
	if first.Key != "WD-1" || first.ColumnID != todo || first.Type != "task" {
		t.Fatalf("issue defaults: %+v", first)
	}

	// Drag "Three" between "One" and "Two".
	if _, err := svc.Move(ctx, ids[2], MoveInput{ColumnID: todo, AfterID: ids[0], BeforeID: ids[1]}); err != nil {
		t.Fatal(err)
	}
	b, _ := svc.Board(ctx, p.ID, BoardFilter{})
	var order []string
	for _, is := range b.Issues {
		order = append(order, is.Title)
	}
	if len(order) != 3 || order[0] != "One" || order[1] != "Three" || order[2] != "Two" {
		t.Fatalf("order after move: %v", order)
	}

	// Positions squeezed together force a renumber, and order survives.
	pool.Exec(ctx, `UPDATE issues SET position = 1 WHERE id=$1`, ids[0])
	pool.Exec(ctx, `UPDATE issues SET position = 1 + 1e-9 WHERE id=$1`, ids[2])
	if _, err := svc.Move(ctx, ids[1], MoveInput{ColumnID: todo, AfterID: ids[0], BeforeID: ids[2]}); err != nil {
		t.Fatal(err)
	}
	b, _ = svc.Board(ctx, p.ID, BoardFilter{})
	if b.Issues[0].ID != ids[0] || b.Issues[1].ID != ids[1] || b.Issues[2].ID != ids[2] {
		t.Fatalf("renumber broke order: %+v", b.Issues)
	}

	// Done stamps completed_at; moving back clears it.
	r, _ := svc.Move(ctx, ids[0], MoveInput{ColumnID: done})
	if r.Issue.CompletedAt == nil || r.Issue.ColumnCategory != "done" {
		t.Fatalf("done: %+v", r.Issue)
	}
	r, _ = svc.Move(ctx, ids[0], MoveInput{ColumnID: todo})
	if r.Issue.CompletedAt != nil {
		t.Fatal("completed_at not cleared")
	}

	// WIP limit 3 on In progress: the 4th card is allowed but flagged.
	var wip bool
	for i := 0; i < 4; i++ {
		is, _ := svc.CreateIssue(ctx, p.ID, IssueInput{Title: sp("w"), ColumnID: ip(doing)})
		_ = is
		res, err := svc.Move(ctx, is.ID, MoveInput{ColumnID: doing})
		if err != nil {
			t.Fatal(err)
		}
		wip = res.WIPExceeded
	}
	if !wip {
		t.Fatal("WIP limit not flagged")
	}

	// Subtasks: one level only, counted on the parent, hidden from the board.
	sub, err := svc.CreateIssue(ctx, p.ID, IssueInput{Title: sp("Sub"), ParentID: ip(ids[0])})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := svc.CreateIssue(ctx, p.ID, IssueInput{Title: sp("SubSub"), ParentID: ip(sub.ID)}); !errors.Is(err, ErrInvalid) {
		t.Fatalf("nested subtask: %v", err)
	}
	if _, err := svc.UpdateIssue(ctx, ids[0], IssueInput{ParentID: ip(ids[1])}); !errors.Is(err, ErrInvalid) {
		t.Fatalf("parent with subtasks became a subtask: %v", err)
	}
	if _, err := svc.CreateIssue(ctx, p.ID, IssueInput{Title: sp("x"), Type: sp("saga")}); !errors.Is(err, ErrInvalid) {
		t.Fatalf("bad type: %v", err)
	}
	ck, _ := svc.AddChecklistItem(ctx, ids[0], "write tests")
	svc.AddChecklistItem(ctx, ids[0], "deploy")
	done2 := true
	svc.UpdateChecklistItem(ctx, ck.ID, nil, &done2)
	d, err := svc.Detail(ctx, ids[0])
	if err != nil || d.Issue.SubtaskCount != 1 || d.Issue.ChecklistTotal != 2 || d.Issue.ChecklistDone != 1 || len(d.Subtasks) != 1 {
		t.Fatalf("detail: %+v %v", d, err)
	}
	b, _ = svc.Board(ctx, p.ID, BoardFilter{})
	for _, is := range b.Issues {
		if is.ID == sub.ID {
			t.Fatal("subtask shown on board")
		}
	}

	// Update fields, clear them again.
	is, err := svc.UpdateIssue(ctx, ids[1], IssueInput{DueDate: sp("2026-12-24"), EstimateHours: f64(3.5), Priority: sp("high")})
	if err != nil || is.DueDate == nil || *is.DueDate != "2026-12-24" || *is.EstimateHours != 3.5 || is.Priority != "high" {
		t.Fatalf("update: %+v %v", is, err)
	}
	if due, _ := svc.ListIssues(ctx, IssueListFilter{DueFrom: "2026-12-01", DueTo: "2026-12-31"}); len(due) != 1 || due[0].ID != ids[1] {
		t.Fatalf("due range: %+v", due)
	}
	is, _ = svc.UpdateIssue(ctx, ids[1], IssueInput{DueDate: sp(""), EstimateHours: f64(-1)})
	if is.DueDate != nil || is.EstimateHours != nil {
		t.Fatalf("clear: %+v", is)
	}

	// Sprints: one active per project; the board follows the active sprint; close moves leftovers.
	s1, _ := svc.CreateSprint(ctx, p.ID, SprintInput{Name: "Sprint 1", StartsOn: sp("2026-12-07"), EndsOn: sp("2026-12-20")})
	s2, _ := svc.CreateSprint(ctx, p.ID, SprintInput{Name: "Sprint 2"})
	if _, err := svc.CreateSprint(ctx, p.ID, SprintInput{Name: "bad", StartsOn: sp("2026-12-10"), EndsOn: sp("2026-12-01")}); !errors.Is(err, ErrInvalid) {
		t.Fatalf("bad dates: %v", err)
	}
	if _, err := svc.UpdateSprint(ctx, s1.ID, SprintInput{State: "active"}); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.UpdateSprint(ctx, s2.ID, SprintInput{State: "active"}); !errors.Is(err, ErrConflict) {
		t.Fatalf("second active sprint: %v", err)
	}
	svc.UpdateIssue(ctx, ids[0], IssueInput{SprintID: ip(s1.ID)})
	svc.UpdateIssue(ctx, ids[1], IssueInput{SprintID: ip(s1.ID)})
	svc.Move(ctx, ids[1], MoveInput{ColumnID: done})
	b, _ = svc.Board(ctx, p.ID, BoardFilter{})
	if b.Sprint != itoa(s1.ID) || len(b.Issues) != 2 {
		t.Fatalf("board should follow active sprint: %s %d", b.Sprint, len(b.Issues))
	}
	closed, err := svc.UpdateSprint(ctx, s1.ID, SprintInput{State: "closed", MoveTo: ip(s2.ID)})
	if err != nil || closed.State != "closed" || closed.Done != 1 {
		t.Fatalf("close: %+v %v", closed, err)
	}
	if moved, _ := svc.Issue(ctx, ids[0]); moved.SprintID == nil || *moved.SprintID != s2.ID {
		t.Fatalf("unfinished issue not moved: %+v", moved.SprintID)
	}
	if kept, _ := svc.Issue(ctx, ids[1]); kept.SprintID == nil || *kept.SprintID != s1.ID {
		t.Fatal("finished issue should stay in the closed sprint")
	}

	// Column rules.
	if err := svc.DeleteColumn(ctx, todo); !errors.Is(err, ErrConflict) {
		t.Fatalf("deleting a non-empty column: %v", err)
	}

	// Ticket -> issue, linked both ways through the entity registry.
	fromT, err := svc.FromTicket(ctx, 7, p.ID, nil)
	if err != nil || fromT.Title != "VPN down for Ravi" {
		t.Fatalf("from ticket: %+v %v", fromT, err)
	}
	if _, err := svc.FromTicket(ctx, 999, p.ID, nil); err == nil {
		t.Fatal("unknown ticket accepted")
	}
	ents := entity.Registry{
		"ticket": func(_ context.Context, id int64) (string, string, error) {
			if id == 7 {
				return "#7 VPN down for Ravi", "/inbox?t=7", nil
			}
			return "", "", entity.ErrNotFound
		},
		"issue": svc.ResolveIssue,
	}
	ls := &links.Service{DB: pool, Entities: ents}
	tl, err := ls.For(ctx, "ticket", 7)
	if err != nil || len(tl) != 1 || tl[0].Type != "issue" || tl[0].Label != fromT.Key+" VPN down for Ravi" || tl[0].Kind != "converted" {
		t.Fatalf("ticket links: %+v %v", tl, err)
	}
	if il, _ := ls.For(ctx, "issue", fromT.ID); len(il) != 1 || il[0].Label != "#7 VPN down for Ravi" {
		t.Fatalf("issue links: %+v", il)
	}

	// Time tracking: one running timer; switching stops the previous one.
	clock := time.Date(2026, 12, 8, 10, 0, 0, 0, time.Local)
	tt := &timetrack.Service{DB: pool, Entities: ents, Now: func() time.Time { return clock }}
	if _, err := tt.Start(ctx, "issue", 424242); !errors.Is(err, timetrack.ErrInvalid) {
		t.Fatalf("timer on missing issue: %v", err)
	}
	if _, err := tt.Start(ctx, "page", 1); !errors.Is(err, timetrack.ErrInvalid) {
		t.Fatalf("timer on unsupported type: %v", err)
	}
	tt.Start(ctx, "issue", ids[0])
	clock = clock.Add(25 * time.Minute)
	tt.Start(ctx, "ticket", 7)
	run, _ := tt.Running(ctx)
	if run == nil || run.EntityType != "ticket" || run.Label != "#7 VPN down for Ravi" {
		t.Fatalf("running: %+v", run)
	}
	clock = clock.Add(10 * time.Minute)
	stopped, _ := tt.Stop(ctx)
	if stopped == nil || stopped.Minutes != 10 {
		t.Fatalf("stop: %+v", stopped)
	}
	if again, _ := tt.Stop(ctx); again != nil {
		t.Fatal("nothing should be running")
	}
	if _, err := tt.AddManual(ctx, timetrack.ManualInput{EntityType: "issue", EntityID: ids[0], Minutes: 50, On: "2026-12-07", Note: "pairing"}); err != nil {
		t.Fatal(err)
	}
	if _, err := tt.AddManual(ctx, timetrack.ManualInput{EntityType: "issue", EntityID: ids[0], Minutes: 5, On: "2026-12-09"}); !errors.Is(err, timetrack.ErrInvalid) {
		t.Fatalf("future manual entry: %v", err)
	}
	items, total, _ := tt.List(ctx, "issue", ids[0])
	if len(items) != 2 || total != 75 {
		t.Fatalf("issue time: %d entries, %d min", len(items), total)
	}
	tot, _ := tt.TotalsFor(ctx, "issue", []int64{ids[0], ids[1]})
	if tot[ids[0]] != 75 || tot[ids[1]] != 0 {
		t.Fatalf("totals: %v", tot)
	}

	// Dates are days in the workspace's time zone: at 20:00 UTC on the 8th it
	// is already the 9th in India, so "2026-12-09" is today, not the future.
	clock = time.Date(2026, 12, 8, 20, 0, 0, 0, time.UTC)
	if _, err := tt.AddManual(ctx, timetrack.ManualInput{EntityType: "issue", EntityID: ids[1], Minutes: 5, On: "2026-12-09"}); !errors.Is(err, timetrack.ErrInvalid) {
		t.Fatalf("UTC workspace: the 9th should be the future: %v", err)
	}
	ist, _ := time.LoadLocation("Asia/Kolkata")
	tt.Loc = func(context.Context) *time.Location { return ist }
	if e, err := tt.AddManual(ctx, timetrack.ManualInput{EntityType: "issue", EntityID: ids[1], Minutes: 5, On: "2026-12-09"}); err != nil || !e.EndedAt.Equal(clock) {
		t.Fatalf("today in India: %+v %v", e, err)
	}
	e, err := tt.AddManual(ctx, timetrack.ManualInput{EntityType: "issue", EntityID: ids[1], Minutes: 5, On: "2026-12-07"})
	if err != nil || e.EndedAt.In(ist).Format("2006-01-02 15:04") != "2026-12-07 18:00" {
		t.Fatalf("earlier day in India: %+v %v", e, err)
	}
}

func f64(f float64) *float64 { return &f }
func itoa(i int64) string    { return strconv.FormatInt(i, 10) }
