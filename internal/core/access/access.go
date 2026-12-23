// Package access carries what the signed-in person may see inside each
// module (which ticket projects, boards and knowledge spaces) through the
// request context, so every module can narrow its queries the same way.
package access

import (
	"context"
	"slices"
)

// Modules that can be narrowed to some items.
const (
	Tickets = "tickets" // ticket_projects.id
	Boards  = "boards"  // projects.id (board projects)
	KB      = "kb"      // spaces.id
)

var Scopable = []string{Tickets, Boards, KB}

// Scope lists the allowed ids per module. A module missing from the map is
// unrestricted. A nil *Scope (admins, background jobs, tests) allows all.
type Scope struct {
	Limits map[string][]int64
	// Modules the person can open at all (tickets, boards, kb, canvas,
	// contacts, journal); nil means every module.
	Modules []string
	// Permissions the person's role gives them (auth/roles.go).
	Permissions []string
}

// ManageScenarios lets someone who is not an admin change shared scenarios.
// It is here because that handler checks it itself: anyone may change their
// own scenarios, so the path alone does not say.
const ManageScenarios = "manage_scenarios"

// Has reports whether the person's role gives them a permission. It is false
// without a scope: admins and jobs are asked about first.
func (s *Scope) Has(permission string) bool {
	return s != nil && slices.Contains(s.Permissions, permission)
}

// Can reports whether a module is open to the person at all.
func (s *Scope) Can(module string) bool {
	return s == nil || s.Modules == nil || slices.Contains(s.Modules, module)
}

type ctxKey struct{}

func With(ctx context.Context, s *Scope) context.Context { return context.WithValue(ctx, ctxKey{}, s) }

func From(ctx context.Context) *Scope { s, _ := ctx.Value(ctxKey{}).(*Scope); return s }

// Limit returns the allowed ids and true when the module is narrowed.
func (s *Scope) Limit(module string) ([]int64, bool) {
	if s == nil || s.Limits == nil {
		return nil, false
	}
	ids, ok := s.Limits[module]
	if ok && ids == nil {
		ids = []int64{}
	}
	return ids, ok
}

// Allows reports whether one item is visible.
func (s *Scope) Allows(module string, id int64) bool {
	ids, limited := s.Limit(module)
	return !limited || slices.Contains(ids, id)
}

// LimitFor is Limit read straight from a context.
func LimitFor(ctx context.Context, module string) ([]int64, bool) { return From(ctx).Limit(module) }

// AllowsIn is Allows read straight from a context.
func AllowsIn(ctx context.Context, module string, id int64) bool { return From(ctx).Allows(module, id) }

type viaKey struct{}

// WithVia says the request comes through something other than the person's
// own browser (an API token), for the audit log.
func WithVia(ctx context.Context, via string) context.Context {
	return context.WithValue(ctx, viaKey{}, via)
}

// Via is what WithVia stored, "" for the browser.
func Via(ctx context.Context) string { v, _ := ctx.Value(viaKey{}).(string); return v }

type userKey struct{}

// WithUser records who is making the request (set for everyone, admins too).
func WithUser(ctx context.Context, id int64) context.Context {
	return context.WithValue(ctx, userKey{}, id)
}

// User is the signed-in person's id, or 0 outside a request (jobs, CLI, tests).
func User(ctx context.Context) int64 { id, _ := ctx.Value(userKey{}).(int64); return id }
