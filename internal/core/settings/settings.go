// Package settings stores owner preferences. Unknown keys are rejected so the
// API cannot be used as a general key/value store.
package settings

import (
	"context"
	"encoding/json"
	"net/http"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/activity"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/httpx"
)

// Settings is the full preference set with its defaults.
type Settings struct {
	// LoadRemoteImages shows email images automatically through the image proxy
	// (sender learns the mail was opened, but not your IP). Gmail does the same.
	LoadRemoteImages bool `json:"load_remote_images"`
}

func Defaults() Settings { return Settings{LoadRemoteImages: true} }

type Store struct{ DB *pgxpool.Pool }

func (s *Store) Get(ctx context.Context) (Settings, error) {
	out := Defaults()
	rows, err := s.DB.Query(ctx, `SELECT key, value FROM app_settings`)
	if err != nil {
		return out, err
	}
	defer rows.Close()
	m := map[string]json.RawMessage{}
	for rows.Next() {
		var k string
		var v json.RawMessage
		if err := rows.Scan(&k, &v); err != nil {
			return out, err
		}
		m[k] = v
	}
	if err := rows.Err(); err != nil {
		return out, err
	}
	// Overlay stored values onto defaults through JSON, field by field.
	b, _ := json.Marshal(m)
	_ = json.Unmarshal(b, &out)
	return out, nil
}

func (s *Store) handleGet(w http.ResponseWriter, r *http.Request) {
	st, err := s.Get(r.Context())
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, st)
}

func (s *Store) handlePatch(w http.ResponseWriter, r *http.Request) {
	var in map[string]json.RawMessage
	if err := httpx.Decode(w, r, &in); err != nil {
		httpx.Fail(w, r, err)
		return
	}
	known := map[string]bool{"load_remote_images": true}
	for k, v := range in {
		if !known[k] {
			httpx.Fail(w, r, httpx.NewError(http.StatusBadRequest, "unknown_setting", "Unknown setting "+k+"."))
			return
		}
		// Validate the type by round-tripping through the struct.
		probe := Defaults()
		if err := json.Unmarshal([]byte(`{"`+k+`":`+string(v)+`}`), &probe); err != nil {
			httpx.Fail(w, r, httpx.NewError(http.StatusBadRequest, "invalid_setting", "Invalid value for "+k+"."))
			return
		}
	}
	for k, v := range in {
		if _, err := s.DB.Exec(r.Context(), `INSERT INTO app_settings (key, value) VALUES ($1,$2)
			ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_at=now()`, k, []byte(v)); err != nil {
			httpx.Fail(w, r, err)
			return
		}
		_ = activity.Record(r.Context(), s.DB, "settings", 0, "updated", map[string]any{"key": k})
	}
	s.handleGet(w, r)
}

// Routes registers GET/PATCH /api/settings behind the given auth wrapper.
func (s *Store) Routes(mux *http.ServeMux, wrap func(http.HandlerFunc) http.HandlerFunc) {
	mux.HandleFunc("GET /api/settings", wrap(s.handleGet))
	mux.HandleFunc("PATCH /api/settings", wrap(s.handlePatch))
}
