package helpdesk

import (
	"context"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/access"
)

// scopeArg is the person's allowed ticket projects as a SQL argument, or nil
// (NULL: no limit) when they see every project.
func scopeArg(ctx context.Context) []int64 {
	if ids, limited := access.LimitFor(ctx, access.Tickets); limited {
		return ids
	}
	return nil
}
