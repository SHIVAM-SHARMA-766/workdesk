// Package entity lets core features (time tracking, links) show any module's
// records by name without querying that module's tables. Each module
// registers a Resolver for its entity type at startup.
package entity

import (
	"context"
	"errors"
	"fmt"
)

// Resolver returns a human label and an in-app link, or an error wrapping
// ErrNotFound when the record does not exist.
type Resolver func(ctx context.Context, id int64) (label, link string, err error)

type Registry map[string]Resolver

var (
	ErrUnknownType = errors.New("unknown entity type")
	ErrNotFound    = errors.New("entity not found")
)

func (r Registry) Resolve(ctx context.Context, typ string, id int64) (string, string, error) {
	f, ok := r[typ]
	if !ok {
		return "", "", fmt.Errorf("%w %q", ErrUnknownType, typ)
	}
	return f(ctx, id)
}
