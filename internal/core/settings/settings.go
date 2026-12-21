// Package settings stores owner preferences. Unknown keys are rejected so the
// API cannot be used as a general key/value store.
package settings

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/activity"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/files"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/httpx"
)

// Settings is the full preference set with its defaults.
type Settings struct {
	// LoadRemoteImages shows email images automatically through the image proxy
	// (sender learns the mail was opened, but not your IP). Gmail does the same.
	LoadRemoteImages bool `json:"load_remote_images"`
	// OrgName is the company name shown in emails and the sidebar.
	OrgName string `json:"org_name"`
	// SystemMailboxID sends workspace mail (invitations, password resets).
	// 0 means the first connected mailbox.
	SystemMailboxID int64 `json:"system_mailbox_id"`
	// Optional modules, off on a new workspace (a helpdesk first). Off hides
	// the module from everyone, admins included; turning it back on keeps
	// what was made before.
	JournalEnabled bool `json:"journal_enabled"` // the private daily log in Knowledge
	CanvasEnabled  bool `json:"canvas_enabled"`  // drawings
	ClipperEnabled bool `json:"clipper_enabled"` // save web pages into Knowledge
	// HelpCentreEnabled serves public articles at /help to anyone, without
	// signing in. Off, /help shows nothing and articles keep their setting.
	HelpCentreEnabled bool `json:"help_centre_enabled"`
	// Locale formats dates, times and numbers for everyone (a BCP 47 tag from
	// Locales); "" follows each person's browser.
	Locale string `json:"locale"`
	// TimeZone is the workspace's zone (IANA name, e.g. Asia/Kolkata): days in
	// reports, dates in workspace mail and day-based entries follow it. ""
	// means UTC on the server and each browser's zone in reports.
	TimeZone string `json:"timezone"`
	// SystemFromName is the sender name on invitations, password resets and
	// notification mail; "" uses the company name, then the mailbox's name.
	SystemFromName string `json:"system_from_name"`
	// Logo is the file (sha256) of the company logo; set through /api/settings/logo.
	Logo string `json:"logo"`
	// ArchiveAfterDays archives resolved and closed tickets that many days
	// after they were closed; 0 never does (one of ArchiveChoices).
	ArchiveAfterDays int `json:"archive_after_days"`
	// SpamDeleteDays moves spam to Trash that many days after it was marked;
	// 0 keeps it (one of SpamChoices).
	SpamDeleteDays int `json:"spam_delete_days"`
}

// ArchiveChoices are the auto-archive delays offered, in days (0 = off).
var ArchiveChoices = map[int]bool{0: true, 30: true, 60: true, 90: true, 180: true, 365: true}

// SpamChoices are the delays offered before spam goes to Trash (0 = keep).
var SpamChoices = map[int]bool{0: true, 7: true, 14: true, 30: true, 60: true, 90: true}

// SpamDeleteAfter is the days spam stays before going to Trash, 0 when kept.
func (s *Store) SpamDeleteAfter(ctx context.Context) int {
	st, err := s.Get(ctx)
	if err != nil || !SpamChoices[st.SpamDeleteDays] {
		return 0
	}
	return st.SpamDeleteDays
}

// ArchiveAfter is the auto-archive delay in days, 0 when off.
func (s *Store) ArchiveAfter(ctx context.Context) int {
	st, err := s.Get(ctx)
	if err != nil || !ArchiveChoices[st.ArchiveAfterDays] {
		return 0
	}
	return st.ArchiveAfterDays
}

// Location is the workspace's time zone (UTC when unset or unknown).
func (s *Store) Location(ctx context.Context) *time.Location {
	st, err := s.Get(ctx)
	if err != nil || st.TimeZone == "" {
		return time.UTC
	}
	if l, err := time.LoadLocation(st.TimeZone); err == nil {
		return l
	}
	return time.UTC
}

// SystemFrom is the sender name for workspace mail ("" lets the mailbox decide).
func (s *Store) SystemFrom(ctx context.Context) string {
	st, err := s.Get(ctx)
	if err != nil {
		return ""
	}
	if n := strings.TrimSpace(st.SystemFromName); n != "" {
		return n
	}
	return strings.TrimSpace(st.OrgName)
}

// Locales are the date formats offered in Settings (the web app lists the same).
var Locales = map[string]bool{"": true, "en-IN": true, "en-GB": true, "en-US": true, "en-AU": true, "de-DE": true, "fr-FR": true, "es-ES": true, "pt-BR": true, "ja-JP": true}

func Defaults() Settings { return Settings{LoadRemoteImages: true} }

// OffModules lists the optional modules switched off for the workspace
// ("journal", "canvas", "clipper"). On a read error nothing is switched off,
// so a database hiccup never hides someone's work.
func (s *Store) OffModules(ctx context.Context) []string {
	st, err := s.Get(ctx)
	if err != nil {
		return nil
	}
	var off []string
	if !st.JournalEnabled {
		off = append(off, "journal")
	}
	if !st.CanvasEnabled {
		off = append(off, "canvas")
	}
	if !st.ClipperEnabled {
		off = append(off, "clipper")
	}
	return off
}

// OrgName returns the company name, or "" when unset.
func (s *Store) OrgName(ctx context.Context) string {
	st, err := s.Get(ctx)
	if err != nil {
		return ""
	}
	return st.OrgName
}

type Store struct {
	DB    *pgxpool.Pool
	Files *files.Store // the logo
}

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
	known := map[string]bool{"load_remote_images": true, "org_name": true, "system_mailbox_id": true, "journal_enabled": true, "canvas_enabled": true, "clipper_enabled": true, "help_centre_enabled": true, "locale": true,
		"timezone": true, "system_from_name": true, "archive_after_days": true, "spam_delete_days": true}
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
		if k == "org_name" && len([]rune(strings.TrimSpace(probe.OrgName))) > 80 {
			httpx.Fail(w, r, httpx.NewError(http.StatusBadRequest, "invalid_setting", "Company name must be at most 80 characters."))
			return
		}
		if k == "system_from_name" && (len([]rune(strings.TrimSpace(probe.SystemFromName))) > 80 || strings.ContainsAny(probe.SystemFromName, "\r\n<>\"")) {
			httpx.Fail(w, r, httpx.NewError(http.StatusBadRequest, "invalid_setting", "Sender name must be at most 80 characters, without quotes or angle brackets."))
			return
		}
		if k == "timezone" && probe.TimeZone != "" {
			if _, err := time.LoadLocation(probe.TimeZone); err != nil || !strings.Contains(probe.TimeZone, "/") && probe.TimeZone != "UTC" {
				httpx.Fail(w, r, httpx.NewError(http.StatusBadRequest, "invalid_setting", "Pick a time zone from the list."))
				return
			}
		}
		if k == "spam_delete_days" && !SpamChoices[probe.SpamDeleteDays] {
			httpx.Fail(w, r, httpx.NewError(http.StatusBadRequest, "invalid_setting", "Pick how long from the list."))
			return
		}
		if k == "archive_after_days" && !ArchiveChoices[probe.ArchiveAfterDays] {
			httpx.Fail(w, r, httpx.NewError(http.StatusBadRequest, "invalid_setting", "Pick how long from the list."))
			return
		}
		if k == "locale" && !Locales[probe.Locale] {
			httpx.Fail(w, r, httpx.NewError(http.StatusBadRequest, "invalid_setting", "Pick a date format from the list."))
			return
		}
		if k == "system_mailbox_id" && probe.SystemMailboxID != 0 {
			var ok bool
			if err := s.DB.QueryRow(r.Context(), `SELECT EXISTS (SELECT 1 FROM mailboxes WHERE id=$1)`, probe.SystemMailboxID).Scan(&ok); err != nil || !ok {
				httpx.Fail(w, r, httpx.NewError(http.StatusBadRequest, "invalid_setting", "That mailbox does not exist."))
				return
			}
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
	mux.HandleFunc("PUT /api/settings/logo", wrap(s.putLogo))
	mux.HandleFunc("DELETE /api/settings/logo", wrap(s.deleteLogo))
	// Public: the sign-in page and shared article pages show the name and logo.
	mux.HandleFunc("GET /api/branding", s.branding)
	mux.HandleFunc("GET /api/branding/logo", s.logo)
}
