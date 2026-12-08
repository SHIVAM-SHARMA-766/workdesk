// Package testdb gives each integration test its own freshly migrated Postgres
// schema, so packages can run tests in parallel against one database.
package testdb

import (
	"context"
	"fmt"
	"os"
	"regexp"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/db"
)

var unsafe = regexp.MustCompile(`[^a-z0-9_]`)

// New returns a pool bound to schema "t_<name>", dropped and recreated first.
// Skips the test when WORKDESK_TEST_DATABASE_URL is not set.
func New(t *testing.T, name string) *pgxpool.Pool {
	t.Helper()
	url := os.Getenv("WORKDESK_TEST_DATABASE_URL")
	if url == "" {
		t.Skip("WORKDESK_TEST_DATABASE_URL not set (run `make test`)")
	}
	schema := "t_" + unsafe.ReplaceAllString(strings.ToLower(name), "_")
	ctx := context.Background()

	admin, err := pgxpool.New(ctx, url)
	if err != nil {
		t.Fatal(err)
	}
	_, err = admin.Exec(ctx, fmt.Sprintf(`DROP SCHEMA IF EXISTS %s CASCADE; CREATE SCHEMA %s`, schema, schema))
	admin.Close()
	if err != nil {
		t.Fatal(err)
	}

	cfg, err := pgxpool.ParseConfig(url)
	if err != nil {
		t.Fatal(err)
	}
	cfg.ConnConfig.RuntimeParams["search_path"] = schema
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(pool.Close)
	if err := db.Migrate(ctx, pool); err != nil {
		t.Fatal(err)
	}
	return pool
}
