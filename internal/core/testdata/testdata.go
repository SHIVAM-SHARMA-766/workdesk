// Package testdata finds and removes what automated tests leave in a
// workspace, so a demo or a fresh customer install shows only real work.
//
// It matches only names the test suites use on purpose: an "E2E " prefix,
// addresses at example.invalid (a domain that can never receive mail) and
// e2e-*.example company domains, plus a few fixed patterns older one-off test
// scripts used. Nothing a person typed by hand is touched unless it copies
// those exact patterns, and Find lists everything before Remove deletes it.
package testdata

import (
	"context"
	"fmt"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Kind is one sort of thing tests leave behind.
type Kind struct {
	Name  string // plural, for people: "tickets"
	table string
	label string // SQL for what to show
	where string // SQL that picks test data
	// before runs in the removing transaction, given the ids, before the delete.
	before func(ctx context.Context, tx pgx.Tx, ids []int64) error
	// kept picks test data that is left alone on purpose, and keptWhy says why.
	kept, keptWhy string
}

const testCompany = `(name LIKE 'E2E %' OR name ~ '^Acme [a-z0-9]{4}$' OR EXISTS (SELECT 1 FROM company_domains d
	WHERE d.company_id = companies.id AND d.domain ~ '^e2e-[a-z0-9-]+\.example$'))`

// Order matters: children before what they point at, people last.
var kinds = []Kind{
	{Name: "tickets", table: "tickets", label: `'#' || id || ' ' || subject`,
		// Subjects come from outside ("E2E encryption question" is a real
		// customer's), so an "E2E " subject counts only when the workspace
		// wrote to itself, as the suites do; otherwise the address decides.
		where: `lower(requester_email) LIKE '%@example.invalid' OR (subject LIKE 'E2E %'
			AND lower(requester_email) IN (SELECT lower(email) FROM mailboxes))`,
		before: rememberMessages},
	{Name: "board tasks", table: "issues", label: `title`, where: `title LIKE 'E2E %'`},
	{Name: "boards", table: "projects", label: `key || ' ' || name`, where: `name LIKE 'E2E %' OR name ~ '^Job hunt [0-9]{4}$'`},
	{Name: "drawings", table: "drawings", label: `title`,
		where: `title LIKE 'E2E %' OR title ~ '^Prod architecture [a-z0-9]{4}$' OR title = 'hang test'`},
	{Name: "knowledge base pages", table: "pages", label: `title`, where: `title LIKE 'E2E %'`},
	{Name: "knowledge base categories", table: "spaces", label: `name`, where: `name LIKE 'E2E %'`},
	{Name: "contacts", table: "contacts", label: `name`,
		// Names come from senders' display names, so only the addresses decide.
		where: `(EXISTS (SELECT 1 FROM contact_emails e WHERE e.contact_id = contacts.id)
			AND NOT EXISTS (SELECT 1 FROM contact_emails e WHERE e.contact_id = contacts.id AND e.email NOT LIKE '%@example.invalid'))`},
	// A company still holding old recruiting applications is left alone, as
	// the app does: deleting it would take them with it.
	{Name: "companies", table: "companies", label: `name`,
		where:   testCompany + ` AND NOT EXISTS (SELECT 1 FROM applications a WHERE a.company_id = companies.id)`,
		kept:    testCompany + ` AND EXISTS (SELECT 1 FROM applications a WHERE a.company_id = companies.id)`,
		keptWhy: "they still hold old recruiting applications, which would go with them"},
	{Name: "saved views", table: "saved_views", label: `name`, where: `name LIKE 'E2E %'`},
	{Name: "automation rules", table: "automation_rules", label: `name`, where: `name LIKE 'E2E %'`},
	{Name: "scenarios", table: "scenarios", label: `name`, where: `name LIKE 'E2E %'`},
	{Name: "reply templates", table: "reply_templates", label: `name`, where: `name LIKE 'E2E %'`},
	{Name: "customer notices", table: "customer_notices", label: `subject`, where: `subject LIKE 'E2E %'`},
	{Name: "SLA policies", table: "sla_policies", label: `name`, where: `name LIKE 'E2E %'`},
	{Name: "business hours", table: "business_calendars", label: `name`, where: `name LIKE 'E2E %'`},
	{Name: "ticket statuses", table: "ticket_statuses", label: `name`, where: `name LIKE 'E2E %'`},
	{Name: "ticket fields", table: "ticket_fields", label: `label`, where: `label LIKE 'E2E %'`},
	{Name: "tags", table: "tags", label: `name`, where: `name LIKE 'E2E %'`},
	{Name: "teams", table: "teams", label: `name`, where: `name LIKE 'E2E %'`},
	{Name: "ticket groups", table: "ticket_groups", label: `name`, where: `name LIKE 'E2E %'`},
	{Name: "clients", table: "ticket_projects", label: `key || ' ' || name`, where: `name LIKE 'E2E %'`},
	{Name: "people", table: "users", label: `email`, where: `lower(email) LIKE '%@example.invalid' AND role <> 'owner'`},
}

// Item is one match.
type Item struct {
	ID    int64
	Label string
}

// Group is the matches of one kind. Why is set for test data kept on purpose.
type Group struct {
	Kind  string
	Items []Item
	Why   string
}

// Kept lists test data that is left alone on purpose, with the reason.
func Kept(ctx context.Context, db *pgxpool.Pool) ([]Group, error) {
	var out []Group
	for _, k := range kinds {
		if k.kept == "" {
			continue
		}
		items, err := find(ctx, db, Kind{table: k.table, label: k.label, where: k.kept})
		if err != nil {
			return nil, fmt.Errorf("%s: %w", k.Name, err)
		}
		if len(items) > 0 {
			out = append(out, Group{Kind: k.Name, Items: items, Why: k.keptWhy})
		}
	}
	return out, nil
}

// Find lists the test data in the workspace, kinds with no matches left out.
func Find(ctx context.Context, db *pgxpool.Pool) ([]Group, error) {
	var out []Group
	for _, k := range kinds {
		items, err := find(ctx, db, k)
		if err != nil {
			return nil, fmt.Errorf("%s: %w", k.Name, err)
		}
		if len(items) > 0 {
			out = append(out, Group{Kind: k.Name, Items: items})
		}
	}
	return out, nil
}

type querier interface {
	Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
}

func find(ctx context.Context, q querier, k Kind) ([]Item, error) {
	rows, err := q.Query(ctx, `SELECT id, `+k.label+` FROM `+k.table+` WHERE `+k.where+` ORDER BY id`)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowToStructByPos[Item])
}

// Remove deletes all test data in one transaction (all or nothing) and
// returns what it removed. It matches again inside the transaction, so what
// goes is exactly what matched at that moment.
func Remove(ctx context.Context, db *pgxpool.Pool) ([]Group, error) {
	var out []Group
	err := pgx.BeginFunc(ctx, db, func(tx pgx.Tx) error {
		for _, k := range kinds {
			items, err := find(ctx, tx, k)
			if err != nil {
				return fmt.Errorf("%s: %w", k.Name, err)
			}
			if len(items) == 0 {
				continue
			}
			ids := make([]int64, len(items))
			for i, it := range items {
				ids[i] = it.ID
			}
			if k.before != nil {
				if err := k.before(ctx, tx, ids); err != nil {
					return fmt.Errorf("%s: %w", k.Name, err)
				}
			}
			if _, err := tx.Exec(ctx, `DELETE FROM `+k.table+` WHERE id = ANY($1)`, ids); err != nil {
				return fmt.Errorf("%s: %w", k.Name, err)
			}
			out = append(out, Group{Kind: k.Name, Items: items})
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return out, nil
}

// Mail of a removed ticket is remembered by Message-ID, so a later full
// resync of the mailbox (a new UIDVALIDITY) does not bring it back.
func rememberMessages(ctx context.Context, tx pgx.Tx, ids []int64) error {
	_, err := tx.Exec(ctx, `INSERT INTO forgotten_messages (mailbox_id, message_id)
		SELECT mailbox_id, message_id FROM messages WHERE ticket_id = ANY($1) AND mailbox_id IS NOT NULL AND message_id <> ''
		ON CONFLICT DO NOTHING`, ids)
	return err
}
