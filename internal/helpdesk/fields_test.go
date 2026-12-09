package helpdesk

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"net/url"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/files"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/httpx"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/secret"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/testdb"
)

func ptr[T any](v T) *T { return &v }

func raw(v any) json.RawMessage { b, _ := json.Marshal(v); return b }

func TestTicketFields(t *testing.T) {
	ctx := context.Background()
	pool := testdb.New(t, "helpdesk_fields")
	key := make([]byte, 32)
	rand.Read(key)
	box, _ := secret.New(key)
	svc := &Service{DB: pool, Box: box, Files: &files.Store{Dir: t.TempDir()},
		SMTP: func(context.Context, *Mailbox, string, string, []string, []byte) error { return nil }}
	pw := "pw"
	mbA, _ := svc.CreateMailbox(ctx, MailboxInput{Email: "acme@x.io", Password: &pw})
	mbB, _ := svc.CreateMailbox(ctx, MailboxInput{Email: "globex@x.io", Password: &pw})
	newTicket := func(mb *Mailbox, subj string) int64 {
		id, err := svc.Compose(ctx, ComposeInput{MailboxID: mb.ID, To: []string{"c@x.io"}, Subject: subj, Body: "b"})
		if err != nil {
			t.Fatal(err)
		}
		return id
	}
	tA, tB := newTicket(mbA, "Acme one"), newTicket(mbB, "Globex one")

	// The built-in Type exists with its choices and cannot be deleted.
	fs, _ := svc.Fields(ctx, false)
	if len(fs) != 1 || fs[0].SystemKey != "type" || len(fs[0].Choices) != 5 {
		t.Fatalf("seeded fields: %+v", fs)
	}
	typ := fs[0]
	if err := svc.DeleteField(ctx, typ.ID); err == nil {
		t.Fatal("deleted the built-in Type")
	}

	// Validation.
	bad := []FieldInput{
		{Label: ptr(""), Kind: ptr("text")},
		{Label: ptr("X"), Kind: ptr("colour")},
		{Label: ptr("Env"), Kind: ptr("dropdown")},
		{Label: ptr("Env"), Kind: ptr("dropdown"), Choices: &[]Choice{{Label: "Prod"}, {Label: "prod"}}},
		{Label: ptr(strings.Repeat("x", 61)), Kind: ptr("text")},
	}
	for _, in := range bad {
		if _, err := svc.CreateField(ctx, in); err == nil {
			t.Fatalf("accepted %+v", in)
		}
	}
	if _, err := svc.CreateField(ctx, FieldInput{Label: ptr("type"), Kind: ptr("text")}); err == nil || !strings.Contains(err.Error(), "already has this name") {
		t.Fatalf("duplicate label: %v", err)
	}

	env, err := svc.CreateField(ctx, FieldInput{Label: ptr("Environment"), Kind: ptr("dropdown"), Help: ptr("Where it broke"),
		Choices: &[]Choice{{Label: "Production"}, {Label: "Staging"}, {Label: "Dev"}}, RequiredOnResolve: ptr(true)})
	if err != nil {
		t.Fatal(err)
	}
	apps, _ := svc.CreateField(ctx, FieldInput{Label: ptr("Apps"), Kind: ptr("multi"), Choices: &[]Choice{{Label: "Web"}, {Label: "API"}, {Label: "Mobile"}}})
	acct, _ := svc.CreateField(ctx, FieldInput{Label: ptr("Account ID"), Kind: ptr("text")})
	cost, _ := svc.CreateField(ctx, FieldInput{Label: ptr("Cost"), Kind: ptr("number")})
	when, _ := svc.CreateField(ctx, FieldInput{Label: ptr("Seen on"), Kind: ptr("date")})
	vip, _ := svc.CreateField(ctx, FieldInput{Label: ptr("VIP"), Kind: ptr("checkbox")})
	acmeOnly, _ := svc.CreateField(ctx, FieldInput{Label: ptr("Acme region"), Kind: ptr("text"), ProjectIDs: &[]int64{*mbA.ProjectID}})
	if env.Choices[0].ID == "" || env.Choices[0].ID == env.Choices[1].ID {
		t.Fatalf("choice ids: %+v", env.Choices)
	}
	prod, staging := env.Choices[0].ID, env.Choices[1].ID
	k := func(f Field) string { return itoa(f.ID) }

	// Values: each kind is checked and stored typed.
	upd := func(id int64, p TicketPatch) error { _, err := svc.UpdateTicket(ctx, id, p); return err }
	if err := upd(tA, TicketPatch{Fields: map[string]json.RawMessage{
		k(typ): raw("incident"), k(env): raw(prod), k(apps): raw([]string{apps.Choices[0].ID, apps.Choices[1].ID, apps.Choices[0].ID}),
		k(acct): raw("  AC-77  "), k(cost): raw("12.5"), k(when): raw("2026-12-01"), k(vip): raw(true), k(acmeOnly): raw("ap-south-1"),
	}}); err != nil {
		t.Fatal(err)
	}
	got, _ := svc.GetTicket(ctx, tA, false)
	fv := got.Ticket.Fields
	if fv[k(typ)] != "incident" || fv[k(env)] != prod || fv[k(acct)] != "AC-77" || fv[k(cost)] != 12.5 || fv[k(when)] != "2026-12-01" || fv[k(vip)] != true {
		t.Fatalf("stored values: %+v", fv)
	}
	if a, _ := fv[k(apps)].([]any); len(a) != 2 {
		t.Fatalf("multi deduped: %+v", fv[k(apps)])
	}
	for _, p := range []map[string]json.RawMessage{
		{k(env): raw("nope")}, {k(cost): raw("abc")}, {k(when): raw("12/01/2026")}, {k(vip): raw("yes")}, {"999999": raw("x")},
		{k(acct): raw(strings.Repeat("x", 256))},
	} {
		if err := upd(tA, TicketPatch{Fields: p}); !errors.Is(err, ErrInvalidPatch) {
			t.Fatalf("accepted %v: %v", p, err)
		}
	}
	// A field limited to Acme's project is refused on a Globex ticket.
	if err := upd(tB, TicketPatch{Fields: map[string]json.RawMessage{k(acmeOnly): raw("x")}}); !errors.Is(err, ErrInvalidPatch) {
		t.Fatalf("field outside its projects: %v", err)
	}
	// History names fields by label.
	var hist string
	pool.QueryRow(ctx, `SELECT data::text FROM activity WHERE entity_type='ticket' AND entity_id=$1 AND data ? 'fields' ORDER BY id DESC LIMIT 1`, tA).Scan(&hist)
	if !strings.Contains(hist, "Environment") || !strings.Contains(hist, "Production") || !strings.Contains(hist, "Incident") {
		t.Fatalf("history: %s", hist)
	}

	// Required on resolve: Globex ticket has no Environment yet.
	err = upd(tB, TicketPatch{Status: ptr("resolved")})
	var req *ErrRequiredFields
	if !errors.As(err, &req) || len(req.Labels) != 1 || req.Labels[0] != "Environment" {
		t.Fatalf("required on resolve: %v", err)
	}
	// Filling it in the same update resolves it.
	if err := upd(tB, TicketPatch{Status: ptr("resolved"), Fields: map[string]json.RawMessage{k(env): raw(staging)}}); err != nil {
		t.Fatal(err)
	}
	// Bulk resolve: tickets missing required fields are reported, not failed.
	tC := newTicket(mbA, "Acme two")
	res, err := svc.BulkUpdate(ctx, BulkInput{IDs: []int64{tA, tC}, Patch: TicketPatch{Status: ptr("resolved")}})
	if err != nil || res.Updated != 1 || len(res.NeedsFields) != 1 || res.NeedsFields[0] != tC {
		t.Fatalf("bulk: %+v %v", res, err)
	}
	upd(tA, TicketPatch{Status: ptr("open")})

	// Filters.
	count := func(q string) int {
		v, _ := url.ParseQuery(q)
		n, err := svc.CountTickets(ctx, filterFromValues(v))
		if err != nil {
			t.Fatal(err)
		}
		return n
	}
	if n := count("view=all&f" + k(env) + "=" + prod); n != 1 {
		t.Fatalf("dropdown filter: %d", n)
	}
	if n := count("view=all&f" + k(env) + "=" + prod + "," + staging); n != 2 {
		t.Fatalf("dropdown any-of: %d", n)
	}
	if n := count("view=all&f" + k(env) + "=none"); n != 1 {
		t.Fatalf("dropdown none: %d", n)
	}
	if n := count("view=all&f" + k(apps) + "=" + apps.Choices[1].ID); n != 1 {
		t.Fatalf("multi filter: %d", n)
	}
	if n := count("view=all&f" + k(vip) + "=yes"); n != 1 {
		t.Fatalf("checkbox yes: %d", n)
	}
	if n := count("view=all&f" + k(vip) + "=no"); n != 2 {
		t.Fatalf("checkbox no: %d", n)
	}
	if n := count("view=all&f" + k(typ) + "=incident"); n != 1 {
		t.Fatalf("type filter: %d", n)
	}
	if p := cleanParams(map[string]string{"f" + k(env): prod, "fx": "1", "f": "2"}); p["f"+k(env)] != prod || len(p) != 1 {
		t.Fatalf("saved view params: %v", p)
	}

	// Renaming a choice keeps the value; removing one clears it.
	env.Choices[0].Label = "Prod"
	if _, err := svc.UpdateField(ctx, env.ID, FieldInput{Choices: &env.Choices}); err != nil {
		t.Fatal(err)
	}
	got, _ = svc.GetTicket(ctx, tA, false)
	if got.Ticket.Fields[k(env)] != prod {
		t.Fatal("rename lost the value")
	}
	if _, err := svc.UpdateField(ctx, env.ID, FieldInput{Choices: &[]Choice{env.Choices[1], env.Choices[2]}}); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.UpdateField(ctx, apps.ID, FieldInput{Choices: &[]Choice{apps.Choices[1], apps.Choices[2]}}); err != nil {
		t.Fatal(err)
	}
	got, _ = svc.GetTicket(ctx, tA, false)
	if _, ok := got.Ticket.Fields[k(env)]; ok {
		t.Fatal("removed choice still on the ticket")
	}
	if a, _ := got.Ticket.Fields[k(apps)].([]any); len(a) != 1 || a[0] != apps.Choices[1].ID {
		t.Fatalf("multi after removal: %v", got.Ticket.Fields[k(apps)])
	}
	if _, err := svc.UpdateField(ctx, env.ID, FieldInput{Kind: ptr("text")}); err == nil {
		t.Fatal("kind changed")
	}

	// Order, archive, delete.
	if err := svc.MoveField(ctx, vip.ID, -1); err != nil {
		t.Fatal(err)
	}
	fs, _ = svc.Fields(ctx, false)
	if fs[5].ID != vip.ID || fs[6].ID != when.ID {
		t.Fatalf("move: %v %v", fs[5].Label, fs[6].Label)
	}
	svc.UpdateField(ctx, cost.ID, FieldInput{Archived: ptr(true)})
	if err := upd(tA, TicketPatch{Fields: map[string]json.RawMessage{k(cost): raw(3)}}); !errors.Is(err, ErrInvalidPatch) {
		t.Fatal("archived field accepted a value")
	}
	if err := svc.DeleteField(ctx, acct.ID); err != nil {
		t.Fatal(err)
	}
	var left int
	pool.QueryRow(ctx, `SELECT count(*) FROM tickets WHERE fields ? $1`, k(acct)).Scan(&left)
	if left != 0 {
		t.Fatal("deleted field left values behind")
	}
	if err := svc.DeleteField(ctx, acct.ID); !errors.Is(err, httpx.ErrNotFound) {
		t.Fatalf("delete twice: %v", err)
	}

	// Rules can set fields.
	r := Rule{Name: "Mark VIP", Actions: []Action{{Type: "set_field", Value: k(vip) + "=yes"}, {Type: "set_field", Value: k(typ) + "=question"},
		{Type: "set_field", Value: k(apps) + "=" + apps.Choices[2].ID}}}
	if err := pgx.BeginFunc(ctx, pool, func(tx pgx.Tx) error { return runRule(ctx, tx, r, tC, true) }); err != nil {
		t.Fatal(err)
	}
	got, _ = svc.GetTicket(ctx, tC, false)
	if got.Ticket.Fields[k(vip)] != true || got.Ticket.Fields[k(typ)] != "question" {
		t.Fatalf("rule set_field: %v", got.Ticket.Fields)
	}
	if (&Rule{Name: "x", Conditions: []Condition{{Field: "subject", Op: "contains", Value: "x"}}, Actions: []Action{{Type: "set_field", Value: "abc"}}}).validate() == nil {
		t.Fatal("bad set_field accepted")
	}
}
