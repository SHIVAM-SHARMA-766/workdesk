// Package webhooks sends a signed JSON POST to the workspace's URLs when a
// ticket, contact or company changes (Settings → Webhooks).
//
// Changes reach it through activity.OnRecord, inside the transaction that
// made them: a delivery row per subscribed webhook is written there, so a
// change that rolls back sends nothing. A worker posts the rows, retrying
// with backoff, and keeps a log an admin can read and resend from.
package webhooks

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/netip"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/access"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/activity"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/httpx"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/secret"
)

// Describer returns an entity as JSON-ready data, read on the connection
// that changed it (nil when it no longer exists).
type Describer func(ctx context.Context, q activity.DBTX, id int64) (any, error)

type Service struct {
	DB        *pgxpool.Pool
	Box       *secret.Box
	PublicURL string
	// AllowPrivate lets webhooks reach private and loopback addresses, and
	// plain http (a server on an internal network). Link-local addresses,
	// cloud metadata included, are never reached.
	AllowPrivate bool
	// Describe gives the payload object per entity type: ticket, contact, company.
	Describe map[string]Describer
	// Client overrides the HTTP client (tests).
	Client *http.Client
	Now    func() time.Time

	once sync.Once
	wake chan struct{}
}

func (s *Service) wakeup() chan struct{} {
	s.once.Do(func() { s.wake = make(chan struct{}, 1) })
	return s.wake
}

func (s *Service) now() time.Time {
	if s.Now != nil {
		return s.Now()
	}
	return time.Now()
}

// Event is one kind of change a webhook can subscribe to.
type Event struct {
	Name  string `json:"name"`
	Group string `json:"group"`
	Label string `json:"label"`
	About string `json:"about"`
}

// Events is the catalogue, in the order the settings page shows it.
var Events = []Event{
	{"ticket.created", "Tickets", "Ticket created", "New email from a customer, an email sent from workdesk, or a logged call, chat or visit"},
	{"ticket.updated", "Tickets", "Ticket updated", "Status, priority, assignee, group, client, tags, fields or due date changed, by a person or a rule"},
	{"ticket.customer_replied", "Tickets", "Customer replied", "An email arrived on an existing ticket"},
	{"ticket.agent_replied", "Tickets", "Agent replied", "A reply was sent to the customer"},
	{"ticket.note_added", "Tickets", "Note added", "An internal note was added"},
	{"ticket.merged", "Tickets", "Ticket merged", "The ticket was merged into another; the payload is the merged ticket"},
	{"ticket.trashed", "Tickets", "Ticket moved to Trash", ""},
	{"ticket.restored", "Tickets", "Ticket restored", "Brought back from Trash"},
	{"ticket.deleted", "Tickets", "Ticket deleted for good", "Removed from Trash; only the ticket id is sent"},
	{"contact.created", "Contacts", "Contact created", ""},
	{"contact.updated", "Contacts", "Contact updated", ""},
	{"contact.deleted", "Contacts", "Contact deleted", "Only the contact id is sent"},
	{"company.created", "Companies", "Company created", ""},
	{"company.updated", "Companies", "Company updated", ""},
	{"company.deleted", "Companies", "Company deleted", "Only the company id is sent"},
}

// eventFor maps a recorded activity to a webhook event.
var eventFor = map[string]map[string]string{
	"ticket": {
		"created": "ticket.created", "composed": "ticket.created", "logged": "ticket.created",
		"updated": "ticket.updated", "message_received": "ticket.customer_replied", "replied": "ticket.agent_replied",
		"note_added": "ticket.note_added", "merged_into": "ticket.merged", "trashed": "ticket.trashed",
		"restored_from_trash": "ticket.restored", "deleted_forever": "ticket.deleted",
	},
	"contact": {"created": "contact.created", "updated": "contact.updated", "deleted": "contact.deleted"},
	"company": {"created": "company.created", "updated": "company.updated", "deleted": "company.deleted"},
}

func knownEvent(name string) bool {
	return slices.ContainsFunc(Events, func(e Event) bool { return e.Name == name })
}

const (
	maxWebhooks = 20
	maxHeaders  = 5
	maxAttempts = 6
	// Waits after the 1st..5th failed attempt; the 6th failure gives up.
	keepDeliveries = 30 * 24 * time.Hour
	// A webhook whose deliveries all gave up for this long is turned off.
	disableAfter = 3 * 24 * time.Hour
)

var backoff = []time.Duration{time.Minute, 5 * time.Minute, 30 * time.Minute, 2 * time.Hour, 8 * time.Hour}

var (
	ErrNotFound   = httpx.NewError(http.StatusNotFound, "not_found", "That webhook does not exist.")
	errTooMany    = httpx.NewError(http.StatusConflict, "too_many", fmt.Sprintf("A workspace can have up to %d webhooks.", maxWebhooks))
	errNoDelivery = httpx.NewError(http.StatusNotFound, "not_found", "That delivery does not exist.")
)

func bad(msg string) error { return httpx.NewError(http.StatusBadRequest, "invalid", msg) }

// Header is a custom request header. Its value is sealed and never shown
// again; Set says one is stored.
type Header struct {
	Name  string `json:"name"`
	Value string `json:"value,omitempty"`
	Set   bool   `json:"set"`
}

type Webhook struct {
	ID           int64      `json:"id"`
	Name         string     `json:"name"`
	URL          string     `json:"url"`
	Events       []string   `json:"events"`
	Active       bool       `json:"active"`
	Headers      []Header   `json:"headers"`
	FailingSince *time.Time `json:"failing_since"`
	DisabledAt   *time.Time `json:"disabled_at"`
	CreatedBy    string     `json:"created_by"`
	CreatedAt    time.Time  `json:"created_at"`
	UpdatedAt    time.Time  `json:"updated_at"`
	Last         *Delivery  `json:"last_delivery"`
	Pending      int        `json:"pending"`
	Failed       int        `json:"failed_7d"`
}

type Delivery struct {
	ID           int64           `json:"id"`
	WebhookID    int64           `json:"webhook_id"`
	Event        string          `json:"event"`
	Status       string          `json:"status"`
	Attempts     int             `json:"attempts"`
	NextAt       *time.Time      `json:"next_at"`
	ResponseCode *int            `json:"response_code"`
	ResponseBody string          `json:"response_body"`
	Error        string          `json:"error"`
	DurationMS   *int            `json:"duration_ms"`
	CreatedAt    time.Time       `json:"created_at"`
	FinishedAt   *time.Time      `json:"finished_at"`
	Payload      json.RawMessage `json:"payload,omitempty"`
}

const hookCols = `w.id, w.name, w.url, w.events, w.active, w.headers_enc, w.failing_since, w.disabled_at,
	coalesce((SELECT coalesce(nullif(u.name, ''), u.email) FROM users u WHERE u.id = w.created_by), ''), w.created_at, w.updated_at,
	(SELECT count(*) FROM webhook_deliveries d WHERE d.webhook_id = w.id AND d.status = 'pending'),
	(SELECT count(*) FROM webhook_deliveries d WHERE d.webhook_id = w.id AND d.status = 'failed' AND d.created_at > now() - interval '7 days'),
	(SELECT json_build_object('id', d.id, 'event', d.event, 'status', d.status, 'attempts', d.attempts, 'response_code', d.response_code,
	        'error', d.error, 'created_at', d.created_at, 'finished_at', d.finished_at)
	   FROM webhook_deliveries d WHERE d.webhook_id = w.id AND d.attempts > 0 ORDER BY d.id DESC LIMIT 1)`

func (s *Service) scan(row pgx.Row) (Webhook, error) {
	var w Webhook
	var headers []byte
	var last []byte
	err := row.Scan(&w.ID, &w.Name, &w.URL, &w.Events, &w.Active, &headers, &w.FailingSince, &w.DisabledAt,
		&w.CreatedBy, &w.CreatedAt, &w.UpdatedAt, &w.Pending, &w.Failed, &last)
	if err != nil {
		return w, err
	}
	hs, err := s.openHeaders(w.ID, headers)
	if err != nil {
		return w, err
	}
	w.Headers = []Header{}
	for _, h := range hs {
		w.Headers = append(w.Headers, Header{Name: h.Name, Set: true})
	}
	if len(last) > 0 {
		w.Last = &Delivery{}
		if err := json.Unmarshal(last, w.Last); err != nil {
			return w, err
		}
	}
	return w, nil
}

func (s *Service) List(ctx context.Context) ([]Webhook, error) {
	rows, err := s.DB.Query(ctx, `SELECT `+hookCols+` FROM webhooks w ORDER BY lower(w.name), w.id`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []Webhook{}
	for rows.Next() {
		w, err := s.scan(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, w)
	}
	return out, rows.Err()
}

func (s *Service) Get(ctx context.Context, id int64) (Webhook, error) {
	w, err := s.scan(s.DB.QueryRow(ctx, `SELECT `+hookCols+` FROM webhooks w WHERE w.id=$1`, id))
	if errors.Is(err, pgx.ErrNoRows) {
		return w, ErrNotFound
	}
	return w, err
}

// Input creates or changes a webhook; nil fields are left as they are.
// Headers replaces the list; a header sent without a value keeps the value
// stored under that name.
type Input struct {
	Name    *string   `json:"name"`
	URL     *string   `json:"url"`
	Events  *[]string `json:"events"`
	Active  *bool     `json:"active"`
	Headers *[]Header `json:"headers"`
}

var reservedHeaders = map[string]bool{"host": true, "content-type": true, "content-length": true, "user-agent": true,
	"connection": true, "transfer-encoding": true, "te": true, "upgrade": true, "trailer": true, "expect": true}

func (s *Service) checkURL(raw string) (string, error) {
	raw = strings.TrimSpace(raw)
	u, err := url.Parse(raw)
	if raw == "" || len(raw) > 2000 || err != nil || u.Host == "" || u.Hostname() == "" {
		return "", bad("Enter the full address that should receive the webhook, starting with https://.")
	}
	switch {
	case u.Scheme == "https":
	case u.Scheme == "http" && s.AllowPrivate:
	case u.Scheme == "http":
		return "", bad("Use an https:// address: webhooks carry customer data.")
	default:
		return "", bad("The address must start with https://.")
	}
	if u.User != nil {
		return "", bad("Leave the user name and password out of the address. Add an Authorization header instead.")
	}
	if u.Fragment != "" {
		return "", bad("The address cannot have a # part.")
	}
	if ip, err := netip.ParseAddr(strings.Trim(u.Hostname(), "[]")); err == nil && blocked(ip, s.AllowPrivate) {
		return "", bad("That address is on a private or local network, which webhooks cannot reach from this server.")
	}
	return u.String(), nil
}

func (s *Service) validate(ctx context.Context, w *Webhook, in Input, stored []Header) ([]Header, error) {
	if in.Name != nil {
		w.Name = strings.TrimSpace(*in.Name)
	}
	if w.Name == "" || len([]rune(w.Name)) > 100 {
		return nil, bad("Give the webhook a name of 1–100 characters.")
	}
	if in.URL != nil {
		u, err := s.checkURL(*in.URL)
		if err != nil {
			return nil, err
		}
		w.URL = u
	} else if w.URL == "" {
		return nil, bad("Enter the address that should receive the webhook.")
	}
	if in.Events != nil {
		w.Events = []string{}
		for _, e := range *in.Events {
			if !knownEvent(e) {
				return nil, bad("Unknown event " + strconv.Quote(e) + ".")
			}
			if !slices.Contains(w.Events, e) {
				w.Events = append(w.Events, e)
			}
		}
	}
	if len(w.Events) == 0 {
		return nil, bad("Choose at least one event.")
	}
	if in.Active != nil {
		w.Active = *in.Active
	}
	if in.Headers == nil {
		return stored, nil
	}
	if len(*in.Headers) > maxHeaders {
		return nil, bad(fmt.Sprintf("Up to %d custom headers.", maxHeaders))
	}
	out := []Header{}
	seen := map[string]bool{}
	for _, h := range *in.Headers {
		name := strings.TrimSpace(h.Name)
		key := strings.ToLower(name)
		if name == "" && h.Value == "" {
			continue
		}
		if name == "" || len(name) > 100 || strings.IndexFunc(name, func(r rune) bool {
			return !(r == '-' || r == '_' || (r >= '0' && r <= '9') || (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z'))
		}) >= 0 {
			return nil, bad("Header names use letters, digits and dashes, like Authorization or X-Api-Key.")
		}
		if reservedHeaders[key] || strings.HasPrefix(key, "x-workdesk-") {
			return nil, bad("workdesk sets the " + name + " header itself.")
		}
		if seen[key] {
			return nil, bad("The " + name + " header is listed twice.")
		}
		seen[key] = true
		val := h.Value
		if val == "" {
			i := slices.IndexFunc(stored, func(o Header) bool { return strings.EqualFold(o.Name, name) })
			if i < 0 {
				return nil, bad("Enter a value for the " + name + " header.")
			}
			val = stored[i].Value
		}
		if len(val) > 2000 || strings.ContainsAny(val, "\r\n") {
			return nil, bad("The " + name + " header's value must be one line of up to 2000 characters.")
		}
		out = append(out, Header{Name: name, Value: val})
	}
	return out, nil
}

func (s *Service) sealHeaders(id int64, hs []Header) ([]byte, error) {
	if len(hs) == 0 {
		return nil, nil
	}
	b, err := json.Marshal(hs)
	if err != nil {
		return nil, err
	}
	return s.Box.Seal(b, aad("headers", id))
}

func (s *Service) openHeaders(id int64, enc []byte) ([]Header, error) {
	if len(enc) == 0 {
		return nil, nil
	}
	b, err := s.Box.Open(enc, aad("headers", id))
	if err != nil {
		return nil, err
	}
	var hs []Header
	return hs, json.Unmarshal(b, &hs)
}

func aad(kind string, id int64) []byte {
	return []byte("webhook-" + kind + ":" + strconv.FormatInt(id, 10))
}

func newSecret() (string, error) {
	b := make([]byte, 24)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return "whsec_" + base64.RawURLEncoding.EncodeToString(b), nil
}

// Create adds a webhook and returns it with its signing secret, the one
// time it is sent without asking.
func (s *Service) Create(ctx context.Context, in Input) (Webhook, string, error) {
	w := Webhook{Active: true}
	hs, err := s.validate(ctx, &w, in, nil)
	if err != nil {
		return w, "", err
	}
	sec, err := newSecret()
	if err != nil {
		return w, "", err
	}
	var id int64
	err = pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		var n int
		if err := tx.QueryRow(ctx, `SELECT count(*) FROM webhooks`).Scan(&n); err != nil {
			return err
		}
		if n >= maxWebhooks {
			return errTooMany
		}
		if err := tx.QueryRow(ctx, `INSERT INTO webhooks (name, url, secret_enc, events, active, created_by)
			VALUES ($1,$2,'\x00',$3,$4,nullif($5::bigint, 0)) RETURNING id`, w.Name, w.URL, w.Events, w.Active, access.User(ctx)).Scan(&id); err != nil {
			return err
		}
		enc, err := s.Box.Seal([]byte(sec), aad("secret", id))
		if err != nil {
			return err
		}
		hb, err := s.sealHeaders(id, hs)
		if err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `UPDATE webhooks SET secret_enc=$2, headers_enc=$3 WHERE id=$1`, id, enc, hb); err != nil {
			return err
		}
		return activity.Record(ctx, tx, "webhook", id, "created", map[string]any{"name": w.Name, "url": w.URL, "events": strings.Join(w.Events, ", ")})
	})
	if err != nil {
		return w, "", err
	}
	w, err = s.Get(ctx, id)
	return w, sec, err
}

func (s *Service) Update(ctx context.Context, id int64, in Input) (Webhook, error) {
	err := pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		var w Webhook
		var enc []byte
		err := tx.QueryRow(ctx, `SELECT name, url, events, active, headers_enc FROM webhooks WHERE id=$1 FOR UPDATE`, id).
			Scan(&w.Name, &w.URL, &w.Events, &w.Active, &enc)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return err
		}
		before := w
		stored, err := s.openHeaders(id, enc)
		if err != nil {
			return err
		}
		hs, err := s.validate(ctx, &w, in, stored)
		if err != nil {
			return err
		}
		hb, err := s.sealHeaders(id, hs)
		if err != nil {
			return err
		}
		// Turning it back on starts the failure clock again.
		if _, err := tx.Exec(ctx, `UPDATE webhooks SET name=$2, url=$3, events=$4, active=$5, headers_enc=$6, updated_at=now(),
			disabled_at = CASE WHEN $5 THEN NULL ELSE disabled_at END,
			failing_since = CASE WHEN $5 AND NOT active THEN NULL ELSE failing_since END WHERE id=$1`,
			id, w.Name, w.URL, w.Events, w.Active, hb); err != nil {
			return err
		}
		changes := map[string]any{"name": w.Name}
		if before.Name != w.Name {
			changes["renamed_from"] = before.Name
		}
		if before.URL != w.URL {
			changes["url"] = w.URL
		}
		if !slices.Equal(before.Events, w.Events) {
			changes["events"] = strings.Join(w.Events, ", ")
		}
		if before.Active != w.Active {
			changes["active"] = w.Active
		}
		if in.Headers != nil {
			names := []string{}
			for _, h := range hs {
				names = append(names, h.Name)
			}
			changes["headers"] = strings.Join(names, ", ")
		}
		return activity.Record(ctx, tx, "webhook", id, "updated", changes)
	})
	if err != nil {
		return Webhook{}, err
	}
	return s.Get(ctx, id)
}

func (s *Service) Delete(ctx context.Context, id int64) error {
	return pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		var name string
		err := tx.QueryRow(ctx, `DELETE FROM webhooks WHERE id=$1 RETURNING name`, id).Scan(&name)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return err
		}
		return activity.Record(ctx, tx, "webhook", id, "deleted", map[string]any{"name": name})
	})
}

// Secret returns the signing secret.
func (s *Service) Secret(ctx context.Context, id int64) (string, error) {
	var enc []byte
	err := s.DB.QueryRow(ctx, `SELECT secret_enc FROM webhooks WHERE id=$1`, id).Scan(&enc)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", ErrNotFound
	}
	if err != nil {
		return "", err
	}
	b, err := s.Box.Open(enc, aad("secret", id))
	return string(b), err
}

// RotateSecret replaces the signing secret; deliveries not yet sent are
// signed with the new one.
func (s *Service) RotateSecret(ctx context.Context, id int64) (string, error) {
	sec, err := newSecret()
	if err != nil {
		return "", err
	}
	enc, err := s.Box.Seal([]byte(sec), aad("secret", id))
	if err != nil {
		return "", err
	}
	err = pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		var name string
		err := tx.QueryRow(ctx, `UPDATE webhooks SET secret_enc=$2, updated_at=now() WHERE id=$1 RETURNING name`, id, enc).Scan(&name)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrNotFound
		}
		if err != nil {
			return err
		}
		return activity.Record(ctx, tx, "webhook", id, "secret_rotated", map[string]any{"name": name})
	})
	return sec, err
}

// Test queues a "ping" delivery, sent even while the webhook is off.
func (s *Service) Test(ctx context.Context, id int64) (Delivery, error) {
	var name string
	if err := s.DB.QueryRow(ctx, `SELECT name FROM webhooks WHERE id=$1`, id).Scan(&name); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return Delivery{}, ErrNotFound
		}
		return Delivery{}, err
	}
	payload, err := json.Marshal(map[string]any{"event": "ping", "occurred_at": s.now().UTC(), "actor": s.actor(ctx, s.DB),
		"webhook": map[string]any{"id": id, "name": name}})
	if err != nil {
		return Delivery{}, err
	}
	var did int64
	if err := s.DB.QueryRow(ctx, `INSERT INTO webhook_deliveries (webhook_id, event, payload) VALUES ($1,'ping',$2) RETURNING id`, id, payload).Scan(&did); err != nil {
		return Delivery{}, err
	}
	s.poke()
	return s.Delivery(ctx, id, did)
}

const deliveryCols = `id, webhook_id, event, status, attempts, CASE WHEN status = 'pending' THEN next_at END, response_code, response_body, error, duration_ms, created_at, finished_at, payload`

func scanDelivery(row pgx.Row) (Delivery, error) {
	var d Delivery
	err := row.Scan(&d.ID, &d.WebhookID, &d.Event, &d.Status, &d.Attempts, &d.NextAt, &d.ResponseCode, &d.ResponseBody, &d.Error,
		&d.DurationMS, &d.CreatedAt, &d.FinishedAt, &d.Payload)
	return d, err
}

func (s *Service) Delivery(ctx context.Context, hook, id int64) (Delivery, error) {
	d, err := scanDelivery(s.DB.QueryRow(ctx, `SELECT `+deliveryCols+` FROM webhook_deliveries WHERE id=$1 AND webhook_id=$2`, id, hook))
	if errors.Is(err, pgx.ErrNoRows) {
		return d, errNoDelivery
	}
	return d, err
}

// Deliveries lists a webhook's log, newest first; status narrows to
// pending, ok or failed; before pages.
func (s *Service) Deliveries(ctx context.Context, hook int64, status string, before int64, limit int) ([]Delivery, error) {
	if _, err := s.Get(ctx, hook); err != nil {
		return nil, err
	}
	if limit <= 0 || limit > 100 {
		limit = 50
	}
	rows, err := s.DB.Query(ctx, `SELECT `+deliveryCols+` FROM webhook_deliveries
		WHERE webhook_id=$1 AND ($2 = '' OR status = $2) AND ($3 = 0 OR id < $3) ORDER BY id DESC LIMIT $4`, hook, status, before, limit)
	if err != nil {
		return nil, err
	}
	out, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (Delivery, error) { return scanDelivery(r) })
	if out == nil {
		out = []Delivery{}
	}
	return out, err
}

// Resend sends a finished delivery again now, with a fresh set of attempts.
func (s *Service) Resend(ctx context.Context, hook, id int64) (Delivery, error) {
	tag, err := s.DB.Exec(ctx, `UPDATE webhook_deliveries SET status='pending', attempts=0, next_at=now(), finished_at=NULL
		WHERE id=$1 AND webhook_id=$2 AND status <> 'pending'`, id, hook)
	if err != nil {
		return Delivery{}, err
	}
	if tag.RowsAffected() == 0 {
		if d, err := s.Delivery(ctx, hook, id); err != nil {
			return d, err
		}
	}
	s.poke()
	return s.Delivery(ctx, hook, id)
}

// Queue is the activity hook: it writes a delivery per active webhook that
// subscribes to the event, in the caller's transaction.
func (s *Service) Queue(ctx context.Context, db activity.DBTX, e activity.Recorded) error {
	event := eventFor[e.EntityType][e.Action]
	if event == "" {
		return nil
	}
	rows, err := db.Query(ctx, `SELECT id FROM webhooks WHERE active AND $1 = ANY(events) ORDER BY id`, event)
	if err != nil {
		return err
	}
	hooks, err := pgx.CollectRows(rows, pgx.RowTo[int64])
	if err != nil || len(hooks) == 0 {
		return err
	}
	changes := map[string]any{}
	for k, v := range e.Data {
		if k != "via" {
			changes[k] = v
		}
	}
	body := map[string]any{"event": event, "occurred_at": s.now().UTC(), "actor": s.actor(ctx, db), "changes": changes,
		e.EntityType + "_id": e.EntityID}
	if v, ok := e.Data["via"]; ok {
		body["via"] = v
	}
	var obj any
	if d := s.Describe[e.EntityType]; d != nil && !strings.HasSuffix(event, ".deleted") {
		if obj, err = d(ctx, db, e.EntityID); err != nil {
			return err
		}
	}
	body[e.EntityType] = obj
	if e.EntityType == "ticket" && s.PublicURL != "" {
		body["url"] = strings.TrimRight(s.PublicURL, "/") + "/tickets/" + strconv.FormatInt(e.EntityID, 10)
	}
	payload, err := json.Marshal(body)
	if err != nil {
		return err
	}
	for _, h := range hooks {
		if _, err := db.Exec(ctx, `INSERT INTO webhook_deliveries (webhook_id, event, payload) VALUES ($1,$2,$3)`, h, event, payload); err != nil {
			return err
		}
	}
	s.poke()
	return nil
}

// actor is the signed-in person behind a change, or nil for rules, mail
// and other background work.
func (s *Service) actor(ctx context.Context, db activity.DBTX) any {
	uid := access.User(ctx)
	if uid == 0 {
		return nil
	}
	var name, email string
	if err := db.QueryRow(ctx, `SELECT name, email FROM users WHERE id=$1`, uid).Scan(&name, &email); err != nil {
		return nil
	}
	return map[string]any{"id": uid, "name": name, "email": email}
}

func (s *Service) poke() {
	select {
	case s.wakeup() <- struct{}{}:
	default:
	}
}
