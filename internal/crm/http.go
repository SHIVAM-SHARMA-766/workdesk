package crm

import (
	"context"
	"errors"
	"io"
	"mime"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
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
	r("PATCH /api/companies/{id}", h.saveCompany)
	r("DELETE /api/companies/{id}", h.deleteCompany)
	r("GET /api/contacts", h.contacts)
	r("POST /api/contacts", h.saveContact)
	r("GET /api/contacts/by-email", h.contactByEmail)
	r("GET /api/contacts/{id}", h.contact)
	r("PATCH /api/contacts/{id}", h.saveContact)
	r("DELETE /api/contacts/{id}", h.deleteContact)
	r("POST /api/tickets/{id}/contact", h.fromTicket)
	r("POST /api/interactions", h.addInteraction)
	r("DELETE /api/interactions/{id}", h.deleteInteraction)
	r("GET /api/applications", h.pipeline)
	r("POST /api/applications", h.createApp)
	r("GET /api/applications/{id}", h.app)
	r("PATCH /api/applications/{id}", h.updateApp)
	r("DELETE /api/applications/{id}", h.deleteApp)
	r("POST /api/applications/{id}/move", h.moveApp)
	r("POST /api/applications/{id}/rounds", h.addRound)
	r("PATCH /api/rounds/{id}", h.updateRound)
	r("DELETE /api/rounds/{id}", h.deleteRound)
	r("PUT /api/applications/{id}/offer", h.saveOffer)
	r("DELETE /api/applications/{id}/offer", h.deleteOffer)
	r("PUT /api/applications/{id}/resume", h.putResume)
	r("GET /api/applications/{id}/resume", h.getResume)
	r("GET /api/offers", h.offers)
	r("GET /api/questions", h.questions)
	r("GET /api/questions/topics", h.topics)
	r("POST /api/questions", h.saveQuestion)
	r("PATCH /api/questions/{id}", h.saveQuestion)
	r("DELETE /api/questions/{id}", h.deleteQuestion)
	r("GET /api/calendar/events", h.events)
	r("GET /api/crm/upcoming", h.upcoming)
	r("GET /api/calendar/feed", h.feed)
	r("POST /api/calendar/feed", h.rotateFeed)
	r("DELETE /api/calendar/feed", h.revokeFeed)
	mux.HandleFunc("GET /cal/{file}", h.Svc.ServeICS)
}

var resumePath = regexp.MustCompile(`^/api/applications/\d+/resume$`)

// IsRawUpload lets resume files through RequireJSON (CSRF header still required).
func IsRawUpload(r *http.Request) bool {
	mt, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
	_, ok := resumeTypes[mt]
	return r.Method == http.MethodPut && ok && resumePath.MatchString(r.URL.Path)
}

func fail(w http.ResponseWriter, r *http.Request, err error) {
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		err = httpx.ErrNotFound
	case errors.Is(err, ErrInvalid):
		err = httpx.NewError(http.StatusBadRequest, "invalid", err.Error())
	case errors.Is(err, ErrConflict):
		err = httpx.NewError(http.StatusConflict, "conflict", err.Error())
	}
	httpx.Fail(w, r, err)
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

func (h *Handler) addInteraction(w http.ResponseWriter, r *http.Request) {
	do(201, func(ctx context.Context, _ int64, in InteractionInput) (any, error) {
		return h.Svc.AddInteraction(ctx, in)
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

func (h *Handler) pipeline(w http.ResponseWriter, r *http.Request) {
	do(200, func(ctx context.Context, _ int64, _ none) (any, error) {
		return items(h.Svc.Pipeline(ctx, r.URL.Query().Get("q"), r.URL.Query().Get("all") == "1"))
	})(w, r)
}
func (h *Handler) createApp(w http.ResponseWriter, r *http.Request) {
	do(201, func(ctx context.Context, _ int64, in AppInput) (any, error) { return h.Svc.CreateApp(ctx, in) })(w, r)
}
func (h *Handler) app(w http.ResponseWriter, r *http.Request) {
	do(200, func(ctx context.Context, id int64, _ none) (any, error) { return h.Svc.AppDetail(ctx, id) })(w, r)
}
func (h *Handler) updateApp(w http.ResponseWriter, r *http.Request) {
	do(200, func(ctx context.Context, id int64, in AppInput) (any, error) { return h.Svc.UpdateApp(ctx, id, in) })(w, r)
}
func (h *Handler) deleteApp(w http.ResponseWriter, r *http.Request) {
	do(204, func(ctx context.Context, id int64, _ none) (any, error) { return nil, h.Svc.DeleteApp(ctx, id) })(w, r)
}
func (h *Handler) moveApp(w http.ResponseWriter, r *http.Request) {
	do(200, func(ctx context.Context, id int64, in MoveInput) (any, error) { return h.Svc.Move(ctx, id, in) })(w, r)
}
func (h *Handler) addRound(w http.ResponseWriter, r *http.Request) {
	do(201, func(ctx context.Context, id int64, in RoundInput) (any, error) { return h.Svc.AddRound(ctx, id, in) })(w, r)
}
func (h *Handler) updateRound(w http.ResponseWriter, r *http.Request) {
	do(200, func(ctx context.Context, id int64, in RoundInput) (any, error) { return h.Svc.UpdateRound(ctx, id, in) })(w, r)
}
func (h *Handler) deleteRound(w http.ResponseWriter, r *http.Request) {
	do(204, func(ctx context.Context, id int64, _ none) (any, error) {
		return nil, h.exec(ctx, `DELETE FROM interview_rounds WHERE id=$1`, id)
	})(w, r)
}
func (h *Handler) saveOffer(w http.ResponseWriter, r *http.Request) {
	do(200, func(ctx context.Context, id int64, in OfferInput) (any, error) { return h.Svc.SaveOffer(ctx, id, in) })(w, r)
}
func (h *Handler) deleteOffer(w http.ResponseWriter, r *http.Request) {
	do(204, func(ctx context.Context, id int64, _ none) (any, error) {
		return nil, h.exec(ctx, `DELETE FROM offers WHERE application_id=$1`, id)
	})(w, r)
}
func (h *Handler) offers(w http.ResponseWriter, r *http.Request) {
	do(200, func(ctx context.Context, _ int64, _ none) (any, error) { return items(h.Svc.Offers(ctx)) })(w, r)
}

func (h *Handler) putResume(w http.ResponseWriter, r *http.Request) {
	id, err := pid(r)
	if err != nil {
		fail(w, r, err)
		return
	}
	mt, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
	name, _ := url.QueryUnescape(r.Header.Get("X-Filename"))
	if err := h.Svc.PutResume(r.Context(), id, mt, name, http.MaxBytesReader(w, r.Body, 10<<20+1)); err != nil {
		fail(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) getResume(w http.ResponseWriter, r *http.Request) {
	id, err := pid(r)
	if err != nil {
		fail(w, r, err)
		return
	}
	sha, name, err := h.Svc.Resume(r.Context(), id)
	if err != nil {
		fail(w, r, err)
		return
	}
	f, err := h.Svc.Files.Open(sha)
	if err != nil {
		fail(w, r, err)
		return
	}
	defer f.Close()
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": name}))
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; sandbox")
	_, _ = io.Copy(w, f)
}

func (h *Handler) questions(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	cid, _ := strconv.ParseInt(q.Get("company"), 10, 64)
	aid, _ := strconv.ParseInt(q.Get("application"), 10, 64)
	do(200, func(ctx context.Context, _ int64, _ none) (any, error) {
		return items(h.Svc.Questions(ctx, QuestionFilter{Query: q.Get("q"), CompanyID: cid, ApplicationID: aid, Topic: q.Get("topic")}))
	})(w, r)
}
func (h *Handler) topics(w http.ResponseWriter, r *http.Request) {
	do(200, func(ctx context.Context, _ int64, _ none) (any, error) { return items(h.Svc.Topics(ctx)) })(w, r)
}
func (h *Handler) saveQuestion(w http.ResponseWriter, r *http.Request) {
	st := http.StatusOK
	if r.Method == http.MethodPost {
		st = http.StatusCreated
	}
	do(st, func(ctx context.Context, id int64, in QuestionInput) (any, error) {
		return h.Svc.SaveQuestion(ctx, id, in)
	})(w, r)
}
func (h *Handler) deleteQuestion(w http.ResponseWriter, r *http.Request) {
	do(204, func(ctx context.Context, id int64, _ none) (any, error) {
		return nil, h.exec(ctx, `DELETE FROM questions WHERE id=$1`, id)
	})(w, r)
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
func (h *Handler) upcoming(w http.ResponseWriter, r *http.Request) {
	do(200, func(ctx context.Context, _ int64, _ none) (any, error) { return items(h.Svc.Upcoming(ctx)) })(w, r)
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
