package crm

import (
	"context"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/auth"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/httpx"
)

type Handler struct{ Svc *Service }

func (h *Handler) Routes(mux *http.ServeMux) {
	r := func(p string, f http.HandlerFunc) { mux.HandleFunc(p, auth.Require(f)) }
	r("GET /api/companies", h.companies)
	r("POST /api/companies", h.saveCompany)
	r("GET /api/companies/{id}", h.company)
	r("GET /api/companies/{id}/history", h.companyHistory)
	r("PATCH /api/companies/{id}", h.saveCompany)
	r("DELETE /api/companies/{id}", h.deleteCompany)
	r("GET /api/contacts", h.contacts)
	r("POST /api/contacts", h.saveContact)
	r("GET /api/contacts/from-tickets", h.requestersPending)
	r("POST /api/contacts/from-tickets", h.fromTickets)
	r("GET /api/contacts/by-email", h.contactByEmail)
	r("GET /api/contacts/{id}", h.contact)
	r("GET /api/contacts/{id}/history", h.contactHistory)
	r("PATCH /api/contacts/{id}", h.saveContact)
	r("DELETE /api/contacts/{id}", h.deleteContact)
	r("POST /api/tickets/{id}/contact", h.fromTicket)
	r("POST /api/interactions", h.addInteraction)
	r("PATCH /api/interactions/{id}", h.editInteraction)
	r("DELETE /api/interactions/{id}", h.deleteInteraction)
	r("GET /api/calendar/events", h.events)
	r("GET /api/calendar/feed", h.feed)
	r("POST /api/calendar/feed", h.rotateFeed)
	r("DELETE /api/calendar/feed", h.revokeFeed)
	mux.HandleFunc("GET /cal/{file}", h.Svc.ServeICS)
}

func fail(w http.ResponseWriter, r *http.Request, err error) {
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		err = httpx.ErrNotFound
	case errors.Is(err, ErrInvalid):
		err = httpx.NewError(http.StatusBadRequest, "invalid", sentence(err, ErrInvalid))
	case errors.Is(err, ErrConflict):
		err = httpx.NewError(http.StatusConflict, "conflict", sentence(err, ErrConflict))
	}
	httpx.Fail(w, r, err)
}

// sentence turns "conflict: a company with that name exists" into
// "A company with that name exists." for people to read.
func sentence(err, kind error) string {
	s := strings.TrimPrefix(err.Error(), kind.Error()+": ")
	if s == "" || s == kind.Error() {
		return "That cannot be saved."
	}
	s = strings.ToUpper(s[:1]) + s[1:]
	if !strings.HasSuffix(s, ".") {
		s += "."
	}
	return s
}

func pid(r *http.Request) (int64, error) {
	if r.PathValue("id") == "" {
		return 0, nil
	}
	v, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil || v <= 0 {
		return 0, pgx.ErrNoRows
	}
	return v, nil
}

// do is the common shape: optional path id, optional JSON body of type T.
func do[T any](status int, f func(ctx context.Context, id int64, in T) (any, error)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		id, err := pid(r)
		if err != nil {
			fail(w, r, err)
			return
		}
		var in T
		// An empty body means "no input" (e.g. POST /api/tickets/{id}/contact).
		if (r.Method == http.MethodPost || r.Method == http.MethodPatch || r.Method == http.MethodPut) && r.ContentLength != 0 {
			if err := httpx.DecodeLimit(w, r, &in, 1<<20); err != nil {
				fail(w, r, err)
				return
			}
		}
		out, err := f(r.Context(), id, in)
		if err != nil {
			fail(w, r, err)
			return
		}
		if out == nil {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		httpx.JSON(w, status, out)
	}
}

type none struct{}

func items(v any, err error) (any, error) {
	if err != nil {
		return nil, err
	}
	return map[string]any{"items": v}, nil
}

func (h *Handler) companies(w http.ResponseWriter, r *http.Request) {
	do(200, func(ctx context.Context, _ int64, _ none) (any, error) {
		return items(h.Svc.Companies(ctx, r.URL.Query().Get("q")))
	})(w, r)
}
func (h *Handler) company(w http.ResponseWriter, r *http.Request) {
	do(200, func(ctx context.Context, id int64, _ none) (any, error) { return h.Svc.CompanyDetail(ctx, id) })(w, r)
}
func (h *Handler) saveCompany(w http.ResponseWriter, r *http.Request) {
	st := http.StatusOK
	if r.Method == http.MethodPost {
		st = http.StatusCreated
	}
	do(st, func(ctx context.Context, id int64, in CompanyInput) (any, error) {
		return h.Svc.SaveCompany(ctx, id, in)
	})(w, r)
}
func (h *Handler) deleteCompany(w http.ResponseWriter, r *http.Request) {
	do(204, func(ctx context.Context, id int64, _ none) (any, error) { return nil, h.Svc.DeleteCompany(ctx, id) })(w, r)
}

func (h *Handler) contacts(w http.ResponseWriter, r *http.Request) {
	cid, _ := strconv.ParseInt(r.URL.Query().Get("company"), 10, 64)
	do(200, func(ctx context.Context, _ int64, _ none) (any, error) {
		return items(h.Svc.Contacts(ctx, r.URL.Query().Get("q"), cid))
	})(w, r)
}
func (h *Handler) contact(w http.ResponseWriter, r *http.Request) {
	do(200, func(ctx context.Context, id int64, _ none) (any, error) { return h.Svc.ContactDetail(ctx, id) })(w, r)
}
func (h *Handler) contactByEmail(w http.ResponseWriter, r *http.Request) {
	// "Is this sender a contact?" is a normal question: answer null, not 404.
	do(200, func(ctx context.Context, _ int64, _ none) (any, error) {
		c, err := h.Svc.ContactByEmail(ctx, r.URL.Query().Get("email"))
		if errors.Is(err, pgx.ErrNoRows) {
			return map[string]any{"contact": nil}, nil
		}
		if err != nil {
			return nil, err
		}
		return map[string]any{"contact": c}, nil
	})(w, r)
}
func (h *Handler) saveContact(w http.ResponseWriter, r *http.Request) {
	st := http.StatusOK
	if r.Method == http.MethodPost {
		st = http.StatusCreated
	}
	do(st, func(ctx context.Context, id int64, in ContactInput) (any, error) {
		return h.Svc.SaveContact(ctx, id, in)
	})(w, r)
}
func (h *Handler) deleteContact(w http.ResponseWriter, r *http.Request) {
	do(204, func(ctx context.Context, id int64, _ none) (any, error) { return nil, h.Svc.DeleteContact(ctx, id) })(w, r)
}
func (h *Handler) fromTicket(w http.ResponseWriter, r *http.Request) {
	do(200, func(ctx context.Context, id int64, _ none) (any, error) {
		c, created, err := h.Svc.FromTicket(ctx, id)
		if err != nil {
			return nil, err
		}
		return map[string]any{"contact": c, "created": created}, nil
	})(w, r)
}

func (h *Handler) requestersPending(w http.ResponseWriter, r *http.Request) {
	do(200, func(ctx context.Context, _ int64, _ none) (any, error) {
		n, err := h.Svc.RequestersWithoutContact(ctx)
		return map[string]int{"pending": n}, err
	})(w, r)
}
func (h *Handler) fromTickets(w http.ResponseWriter, r *http.Request) {
	do(200, func(ctx context.Context, _ int64, _ none) (any, error) {
		n, err := h.Svc.ContactsFromTickets(ctx)
		return map[string]int{"created": n}, err
	})(w, r)
}

func (h *Handler) addInteraction(w http.ResponseWriter, r *http.Request) {
	do(201, func(ctx context.Context, _ int64, in InteractionInput) (any, error) {
		return h.Svc.AddInteraction(ctx, in)
	})(w, r)
}
func (h *Handler) editInteraction(w http.ResponseWriter, r *http.Request) {
	do(200, func(ctx context.Context, id int64, in InteractionEdit) (any, error) {
		return h.Svc.EditInteraction(ctx, id, in)
	})(w, r)
}
func (h *Handler) deleteInteraction(w http.ResponseWriter, r *http.Request) {
	do(204, func(ctx context.Context, id int64, _ none) (any, error) {
		return nil, h.exec(ctx, `DELETE FROM interactions WHERE id=$1`, id)
	})(w, r)
}

func (h *Handler) exec(ctx context.Context, sql string, id int64) error {
	tag, err := h.Svc.DB.Exec(ctx, sql, id)
	if err == nil && tag.RowsAffected() == 0 {
		err = pgx.ErrNoRows
	}
	return err
}

func (h *Handler) events(w http.ResponseWriter, r *http.Request) {
	from, err1 := time.Parse(time.RFC3339, r.URL.Query().Get("from"))
	to, err2 := time.Parse(time.RFC3339, r.URL.Query().Get("to"))
	if errors.Join(err1, err2) != nil || to.Before(from) || to.Sub(from) > 400*24*time.Hour {
		fail(w, r, invalid("from/to must be RFC3339 and at most ~13 months apart"))
		return
	}
	do(200, func(ctx context.Context, _ int64, _ none) (any, error) { return items(h.Svc.Events(ctx, from, to)) })(w, r)
}
func (h *Handler) feed(w http.ResponseWriter, r *http.Request) {
	do(200, func(ctx context.Context, _ int64, _ none) (any, error) { return h.Svc.Feed(ctx) })(w, r)
}
func (h *Handler) rotateFeed(w http.ResponseWriter, r *http.Request) {
	do(201, func(ctx context.Context, _ int64, _ none) (any, error) {
		u, err := h.Svc.RotateFeed(ctx)
		return map[string]string{"url": u}, err
	})(w, r)
}
func (h *Handler) revokeFeed(w http.ResponseWriter, r *http.Request) {
	do(204, func(ctx context.Context, _ int64, _ none) (any, error) { return nil, h.Svc.RevokeFeed(ctx) })(w, r)
}
