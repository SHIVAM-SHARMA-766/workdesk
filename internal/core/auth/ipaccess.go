package auth

import (
	"context"
	"errors"
	"net/http"
	"net/netip"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/activity"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/httpx"
)

// IP restrictions: while on, the whole API (signing in included) answers only
// to the listed networks. Pages made for customers (/help, /s, /cal) are not
// part of the API and stay open. WORKDESK_ALLOWED_IPS is separate and
// stricter: it closes the whole server, those pages too.

const maxNetworks = 100

// openAnywhere answers from any address: who you are (it says "blocked"),
// signing out, and the name and logo on the sign-in page.
var openAnywhere = map[string]bool{
	"/api/auth/me": true, "/api/auth/logout": true, "/api/branding": true, "/api/branding/logo": true,
}

type dbq interface {
	Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error)
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}

// ipAccess returns whether the restriction is on, and the listed networks.
func ipAccess(ctx context.Context, q dbq) (on bool, nets []netip.Prefix, err error) {
	var list []string
	err = q.QueryRow(ctx, `SELECT coalesce((SELECT value = 'true'::jsonb FROM app_settings WHERE key='ip_access_on'), false),
		coalesce((SELECT array_agg(network) FROM ip_networks), '{}')`).Scan(&on, &list)
	for _, s := range list {
		if p, err := netip.ParsePrefix(s); err == nil {
			nets = append(nets, p)
		}
	}
	return on, nets, err
}

func covers(nets []netip.Prefix, ip netip.Addr) bool {
	ip = ip.Unmap().WithZone("")
	for _, p := range nets {
		if p.Contains(ip) {
			return true
		}
	}
	return false
}

// IPAllowed says whether the caller's address may use the workspace. An error
// must be treated as "no".
func (s *Service) IPAllowed(ctx context.Context) (bool, error) {
	on, nets, err := ipAccess(ctx, s.DB)
	if err != nil {
		return false, err
	}
	return !on || covers(nets, httpx.ClientIP(ctx)), nil
}

func errIPBlocked(ip netip.Addr) error {
	return httpx.NewError(http.StatusForbidden, "ip_blocked", "This workspace cannot be used from your network ("+ip.String()+").")
}

// OpenIPAccess switches the restriction off from the server's command line.
func (s *Service) OpenIPAccess(ctx context.Context) (was bool, err error) {
	err = pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		if was, _, err = ipAccess(ctx, tx); err != nil || !was {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE app_settings SET value='false', updated_at=now() WHERE key='ip_access_on'`); err != nil {
			return err
		}
		return activity.Record(ctx, tx, "settings", 0, "updated", map[string]any{"key": "ip_access", "name": "IP restrictions: turned off from the server"})
	})
	return was, err
}

// parseNetwork reads an address or a range and returns it in one canonical form.
func parseNetwork(in string) (string, error) {
	bad := httpx.NewError(http.StatusBadRequest, "invalid_network", "Enter an address like 203.0.113.7 or a range like 203.0.113.0/24.")
	in = strings.TrimSpace(in)
	var p netip.Prefix
	if strings.Contains(in, "/") {
		var err error
		if p, err = netip.ParsePrefix(in); err != nil {
			return "", bad
		}
	} else {
		a, err := netip.ParseAddr(in)
		if err != nil || a.Zone() != "" {
			return "", bad
		}
		p = netip.PrefixFrom(a.Unmap(), a.Unmap().BitLen())
	}
	if p.Addr().Is4In6() {
		return "", bad
	}
	if p.Bits() == 0 {
		return "", httpx.NewError(http.StatusBadRequest, "invalid_network", "That covers every address. Turn the restriction off instead.")
	}
	return p.Masked().String(), nil
}

type ipNetwork struct {
	ID      int64  `json:"id"`
	Network string `json:"network"`
	Label   string `json:"label"`
	Yours   bool   `json:"yours"` // covers the address asking
}

// outsider is someone signed in from an address the list leaves out.
type outsider struct {
	Name   string    `json:"name"`
	IP     string    `json:"ip"`
	SeenAt time.Time `json:"seen_at"`
}

func (h *Handler) ipRoutes(mux *http.ServeMux) {
	mux.HandleFunc("GET /api/settings/ip-access", Require(adminOnly(h.ipState)))
	mux.HandleFunc("PATCH /api/settings/ip-access", Require(adminOnly(h.ipSwitch)))
	mux.HandleFunc("POST /api/settings/ip-access/networks", Require(adminOnly(h.ipSave)))
	mux.HandleFunc("PUT /api/settings/ip-access/networks/{id}", Require(adminOnly(h.ipSave)))
	mux.HandleFunc("DELETE /api/settings/ip-access/networks/{id}", Require(adminOnly(h.ipDelete)))
}

func adminOnly(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !FromContext(r.Context()).User.IsAdmin() {
			httpx.Fail(w, r, errAdminOnly)
			return
		}
		next(w, r)
	}
}

func (h *Handler) ipState(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	db, ip := h.Svc.DB, httpx.ClientIP(ctx)
	on, nets, err := ipAccess(ctx, db)
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	rows, err := db.Query(ctx, `SELECT id, network, label FROM ip_networks ORDER BY id`)
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	items, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (n ipNetwork, err error) {
		if err = row.Scan(&n.ID, &n.Network, &n.Label); err == nil {
			if p, e := netip.ParsePrefix(n.Network); e == nil {
				n.Yours = covers([]netip.Prefix{p}, ip)
			}
		}
		return
	})
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	// Who the list leaves out, by where they signed in from.
	rows, err = db.Query(ctx, `SELECT coalesce(nullif(u.name, ''), u.email), host(s.ip), max(s.last_seen_at)
		FROM sessions s JOIN users u ON u.id = s.user_id
		WHERE s.mfa_passed AND s.expires_at > now() AND s.ip IS NOT NULL AND u.status = 'active'
		GROUP BY u.id, s.ip ORDER BY 3 DESC`)
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	all, err := pgx.CollectRows(rows, pgx.RowToStructByPos[outsider])
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	out := []outsider{}
	for _, o := range all {
		if a, err := netip.ParseAddr(o.IP); err == nil && !covers(nets, a) {
			out = append(out, o)
		}
	}
	if items == nil {
		items = []ipNetwork{}
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"on": on, "networks": items, "your_ip": ip.String(), "outside": out})
}

// ipChange runs a change with the list locked, and refuses it when it would
// leave the person making it outside.
func (h *Handler) ipChange(w http.ResponseWriter, r *http.Request, fn func(tx pgx.Tx) error) {
	ctx := r.Context()
	err := pgx.BeginFunc(ctx, h.Svc.DB, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `LOCK TABLE ip_networks IN SHARE ROW EXCLUSIVE MODE`); err != nil {
			return err
		}
		if err := fn(tx); err != nil {
			return err
		}
		on, nets, err := ipAccess(ctx, tx)
		if err != nil {
			return err
		}
		if ip := httpx.ClientIP(ctx); on && !covers(nets, ip) {
			return httpx.NewError(http.StatusConflict, "locks_you_out", "That would lock you out: you are on "+ip.String()+", which the list would not include.")
		}
		return nil
	})
	var pg *pgconn.PgError
	if errors.As(err, &pg) && pg.Code == "23505" {
		err = httpx.NewError(http.StatusConflict, "duplicate", "That network is already on the list.")
	}
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	h.ipState(w, r)
}

func recordIP(ctx context.Context, tx pgx.Tx, what string) error {
	return activity.Record(ctx, tx, "settings", 0, "updated", map[string]any{"key": "ip_access", "name": "IP restrictions: " + what})
}

func (h *Handler) ipSwitch(w http.ResponseWriter, r *http.Request) {
	var in struct {
		On *bool `json:"on"`
	}
	if err := httpx.Decode(w, r, &in); err != nil {
		httpx.Fail(w, r, err)
		return
	}
	if in.On == nil {
		httpx.Fail(w, r, httpx.NewError(http.StatusBadRequest, "invalid_setting", "Say whether to turn it on or off."))
		return
	}
	ctx := r.Context()
	h.ipChange(w, r, func(tx pgx.Tx) error {
		was, _, err := ipAccess(ctx, tx)
		if err != nil || was == *in.On {
			return err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO app_settings (key, value) VALUES ('ip_access_on', to_jsonb($1::boolean))
			ON CONFLICT (key) DO UPDATE SET value=EXCLUDED.value, updated_at=now()`, *in.On); err != nil {
			return err
		}
		if *in.On {
			return recordIP(ctx, tx, "turned on")
		}
		return recordIP(ctx, tx, "turned off")
	})
}

func named(network, label string) string {
	if label == "" {
		return network
	}
	return network + " (" + label + ")"
}

// ipSave adds a network, or changes one when the path has its id.
func (h *Handler) ipSave(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Network string `json:"network"`
		Label   string `json:"label"`
	}
	if err := httpx.Decode(w, r, &in); err != nil {
		httpx.Fail(w, r, err)
		return
	}
	network, err := parseNetwork(in.Network)
	label := strings.Join(strings.Fields(in.Label), " ")
	if err == nil && len([]rune(label)) > 60 {
		err = httpx.NewError(http.StatusBadRequest, "invalid_label", "Keep the name under 60 characters.")
	}
	var id int64
	if v := r.PathValue("id"); v != "" && err == nil {
		if id, err = strconv.ParseInt(v, 10, 64); err != nil {
			err = httpx.ErrNotFound
		}
	}
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	ctx := r.Context()
	h.ipChange(w, r, func(tx pgx.Tx) error {
		if id == 0 {
			var n int
			if err := tx.QueryRow(ctx, `SELECT count(*) FROM ip_networks`).Scan(&n); err != nil {
				return err
			}
			if n >= maxNetworks {
				return httpx.NewError(http.StatusConflict, "too_many", "The list is full (100). Use a range to cover several addresses.")
			}
			if _, err := tx.Exec(ctx, `INSERT INTO ip_networks (network, label) VALUES ($1,$2)`, network, label); err != nil {
				return err
			}
			return recordIP(ctx, tx, "added "+named(network, label))
		}
		var oldNet, oldLabel string
		err := tx.QueryRow(ctx, `SELECT network, label FROM ip_networks WHERE id=$1`, id).Scan(&oldNet, &oldLabel)
		if errors.Is(err, pgx.ErrNoRows) {
			return httpx.ErrNotFound
		}
		if err != nil || (oldNet == network && oldLabel == label) {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE ip_networks SET network=$2, label=$3 WHERE id=$1`, id, network, label); err != nil {
			return err
		}
		return recordIP(ctx, tx, "changed "+named(oldNet, oldLabel)+" to "+named(network, label))
	})
}

func (h *Handler) ipDelete(w http.ResponseWriter, r *http.Request) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil {
		httpx.Fail(w, r, httpx.ErrNotFound)
		return
	}
	ctx := r.Context()
	h.ipChange(w, r, func(tx pgx.Tx) error {
		var network, label string
		err := tx.QueryRow(ctx, `DELETE FROM ip_networks WHERE id=$1 RETURNING network, label`, id).Scan(&network, &label)
		if errors.Is(err, pgx.ErrNoRows) {
			return httpx.ErrNotFound
		}
		if err != nil {
			return err
		}
		return recordIP(ctx, tx, "removed "+named(network, label))
	})
}
