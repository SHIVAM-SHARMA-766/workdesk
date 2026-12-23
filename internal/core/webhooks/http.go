package webhooks

import (
	"net/http"
	"strconv"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/httpx"
)

// Routes registers the admin API; require must allow admins only.
func (s *Service) Routes(mux *http.ServeMux, require func(http.HandlerFunc) http.HandlerFunc) {
	mux.HandleFunc("GET /api/webhooks/events", require(func(w http.ResponseWriter, r *http.Request) {
		httpx.JSON(w, http.StatusOK, Events)
	}))
	mux.HandleFunc("GET /api/webhooks", require(func(w http.ResponseWriter, r *http.Request) {
		list, err := s.List(r.Context())
		reply(w, r, list, err)
	}))
	mux.HandleFunc("POST /api/webhooks", require(func(w http.ResponseWriter, r *http.Request) {
		var in Input
		if err := httpx.Decode(w, r, &in); err != nil {
			httpx.Fail(w, r, err)
			return
		}
		hook, sec, err := s.Create(r.Context(), in)
		if err != nil {
			httpx.Fail(w, r, err)
			return
		}
		httpx.JSON(w, http.StatusCreated, map[string]any{"webhook": hook, "secret": sec})
	}))
	mux.HandleFunc("GET /api/webhooks/{id}", require(withID(func(w http.ResponseWriter, r *http.Request, id int64) {
		hook, err := s.Get(r.Context(), id)
		reply(w, r, hook, err)
	})))
	mux.HandleFunc("PATCH /api/webhooks/{id}", require(withID(func(w http.ResponseWriter, r *http.Request, id int64) {
		var in Input
		if err := httpx.Decode(w, r, &in); err != nil {
			httpx.Fail(w, r, err)
			return
		}
		hook, err := s.Update(r.Context(), id, in)
		reply(w, r, hook, err)
	})))
	mux.HandleFunc("DELETE /api/webhooks/{id}", require(withID(func(w http.ResponseWriter, r *http.Request, id int64) {
		if err := s.Delete(r.Context(), id); err != nil {
			httpx.Fail(w, r, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	})))
	mux.HandleFunc("GET /api/webhooks/{id}/secret", require(withID(func(w http.ResponseWriter, r *http.Request, id int64) {
		sec, err := s.Secret(r.Context(), id)
		w.Header().Set("Cache-Control", "no-store")
		reply(w, r, map[string]string{"secret": sec}, err)
	})))
	mux.HandleFunc("POST /api/webhooks/{id}/secret", require(withID(func(w http.ResponseWriter, r *http.Request, id int64) {
		sec, err := s.RotateSecret(r.Context(), id)
		w.Header().Set("Cache-Control", "no-store")
		reply(w, r, map[string]string{"secret": sec}, err)
	})))
	mux.HandleFunc("POST /api/webhooks/{id}/test", require(withID(func(w http.ResponseWriter, r *http.Request, id int64) {
		d, err := s.Test(r.Context(), id)
		if err != nil {
			httpx.Fail(w, r, err)
			return
		}
		httpx.JSON(w, http.StatusAccepted, d)
	})))
	mux.HandleFunc("GET /api/webhooks/{id}/deliveries", require(withID(func(w http.ResponseWriter, r *http.Request, id int64) {
		q := r.URL.Query()
		status := q.Get("status")
		if status != "" && status != "pending" && status != "ok" && status != "failed" {
			httpx.Fail(w, r, bad("status is pending, ok or failed."))
			return
		}
		before, _ := strconv.ParseInt(q.Get("before"), 10, 64)
		limit, _ := strconv.Atoi(q.Get("limit"))
		list, err := s.Deliveries(r.Context(), id, status, before, limit)
		reply(w, r, list, err)
	})))
	mux.HandleFunc("GET /api/webhooks/{id}/deliveries/{did}", require(withID(func(w http.ResponseWriter, r *http.Request, id int64) {
		did, _ := strconv.ParseInt(r.PathValue("did"), 10, 64)
		d, err := s.Delivery(r.Context(), id, did)
		reply(w, r, d, err)
	})))
	mux.HandleFunc("POST /api/webhooks/{id}/deliveries/{did}/resend", require(withID(func(w http.ResponseWriter, r *http.Request, id int64) {
		did, _ := strconv.ParseInt(r.PathValue("did"), 10, 64)
		d, err := s.Resend(r.Context(), id, did)
		reply(w, r, d, err)
	})))
}

func withID(fn func(http.ResponseWriter, *http.Request, int64)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
		if err != nil || id <= 0 {
			httpx.Fail(w, r, ErrNotFound)
			return
		}
		fn(w, r, id)
	}
}

func reply(w http.ResponseWriter, r *http.Request, v any, err error) {
	if err != nil {
		httpx.Fail(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, v)
}
