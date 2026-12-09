package helpdesk

import (
	"context"
	"crypto/rand"
	"testing"

	"github.com/jackc/pgx/v5"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/files"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/secret"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/testdb"
)

func TestRuleAssign(t *testing.T) {
	ctx := context.Background()
	pool := testdb.New(t, "helpdesk_rule_assign")
	key := make([]byte, 32)
	rand.Read(key)
	box, _ := secret.New(key)
	svc := &Service{DB: pool, Box: box, Files: &files.Store{Dir: t.TempDir()},
		SMTP: func(context.Context, *Mailbox, string, string, []string, []byte) error { return nil }}
	pw := "pw"
	mb, _ := svc.CreateMailbox(ctx, MailboxInput{Email: "support@x.io", Password: &pw})
	person := func(email, role, status string, modules string) int64 {
		var id int64
		if err := pool.QueryRow(ctx, `INSERT INTO users (email, password_hash, name, role, status, modules) VALUES ($1,'x',$1,$2,$3,$4) RETURNING id`,
			email, role, status, modules).Scan(&id); err != nil {
			t.Fatal(err)
		}
		return id
	}
	asha := person("asha@x.io", "agent", "active", "{tickets}")
	gone := person("gone@x.io", "agent", "deactivated", "{tickets}")
	view := person("view@x.io", "viewer", "active", "{tickets}")
	noTk := person("boards@x.io", "agent", "active", "{boards}")
	ravi := person("ravi@x.io", "agent", "active", "{tickets}")

	rule := Rule{Name: "Round robin", Enabled: true, Conditions: []Condition{{Field: "subject", Op: "contains", Value: "x"}},
		Actions: []Action{{Type: "assign_round_robin", Value: itoa(asha) + "," + itoa(gone) + "," + itoa(view) + "," + itoa(noTk) + "," + itoa(ravi)}}}
	if err := rule.validate(); err != nil {
		t.Fatal(err)
	}
	if err := pool.QueryRow(ctx, `INSERT INTO automation_rules (name, enabled, position, conditions, actions, stop) VALUES ($1, true, 0, '[]', '[]', false) RETURNING id`, rule.Name).Scan(&rule.ID); err != nil {
		t.Fatal(err)
	}
	ticket := func() int64 {
		id, err := svc.Compose(ctx, ComposeInput{MailboxID: mb.ID, To: []string{"c@x.io"}, Subject: "Help x", Body: "b"})
		if err != nil {
			t.Fatal(err)
		}
		return id
	}
	assignee := func(id int64) int64 {
		var a *int64
		pool.QueryRow(ctx, `SELECT assignee_id FROM tickets WHERE id=$1`, id).Scan(&a)
		if a == nil {
			return 0
		}
		return *a
	}
	run := func(r Rule, id int64) {
		if err := pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error { return runRule(ctx, tx, r, id, true) }); err != nil {
			t.Fatal(err)
		}
	}
	// Turns go asha, ravi, asha… skipping the deactivated, the viewer and
	// the person without Tickets.
	var got []int64
	for i := 0; i < 4; i++ {
		id := ticket()
		run(rule, id)
		got = append(got, assignee(id))
	}
	if got[0] != asha || got[1] != ravi || got[2] != asha || got[3] != ravi {
		t.Fatalf("round-robin order: %v (asha %d ravi %d)", got, asha, ravi)
	}
	// Each assignment told the person, and is in the ticket's history.
	var n int
	pool.QueryRow(ctx, `SELECT count(*) FROM notifications WHERE user_id=$1 AND body LIKE '%Round robin%'`, asha).Scan(&n)
	if n != 2 {
		t.Fatalf("asha notifications: %d", n)
	}
	pool.QueryRow(ctx, `SELECT count(*) FROM activity WHERE entity_type='ticket' AND data->>'by_rule'='Round robin'`).Scan(&n)
	if n != 4 {
		t.Fatalf("assignment history: %d", n)
	}

	// A ticket someone owns is left alone.
	id := ticket()
	pool.Exec(ctx, `UPDATE tickets SET assignee_id=$2 WHERE id=$1`, id, ravi)
	run(Rule{Name: "Fixed", Actions: []Action{{Type: "assign", Value: itoa(asha)}}}, id)
	if assignee(id) != ravi {
		t.Fatal("rule overrode a manual assignment")
	}
	// Assign to one person; nobody eligible means nothing happens.
	id = ticket()
	run(Rule{Name: "Fixed", Actions: []Action{{Type: "assign", Value: itoa(gone)}}}, id)
	if assignee(id) != 0 {
		t.Fatal("assigned to a deactivated person")
	}
	run(Rule{Name: "Fixed", Actions: []Action{{Type: "assign", Value: itoa(asha)}}}, id)
	if assignee(id) != asha {
		t.Fatal("assign action did nothing")
	}
	// Validation.
	for _, bad := range []Action{{Type: "assign", Value: "x"}, {Type: "assign_round_robin", Value: itoa(asha)}} {
		r := Rule{Name: "Bad", Conditions: rule.Conditions, Actions: []Action{bad}}
		if r.validate() == nil {
			t.Fatalf("accepted %+v", bad)
		}
	}
}
