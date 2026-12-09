package kb

import (
	"context"
	"fmt"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/access"
)

// spaceScope returns the person's allowed spaces (nil: all) and whether they
// may open the journal.
func spaceScope(ctx context.Context) ([]int64, bool) {
	sc := access.From(ctx)
	ids, limited := sc.Limit(access.KB)
	if !limited {
		ids = nil
	}
	return ids, sc.Can("journal")
}

// spaceVisible is the SQL condition for a visible space: the journal follows
// the Journal module; other spaces follow the knowledge scope.
func spaceVisible(alias, scopeArg, journalArg string) string {
	return fmt.Sprintf(`((%[1]s.kind = 'journal' AND %[3]s::bool) OR (%[1]s.kind <> 'journal' AND (%[2]s::bigint[] IS NULL OR %[1]s.id = ANY(%[2]s))))`, alias, scopeArg, journalArg)
}

// ownVisible is the SQL condition for a page the person may see: shared
// pages (no owner) or their own private journal pages.
func ownVisible(userArg string) string {
	return fmt.Sprintf(`(owner_id IS NULL OR owner_id = nullif(%s::bigint, 0))`, userArg)
}
