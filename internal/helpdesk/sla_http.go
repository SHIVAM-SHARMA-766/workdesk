package helpdesk

import (
	"net/http"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/httpx"
)

func (h *Handler) listPolicies(w http.ResponseWriter, r *http.Request) {
	ps, err := h.Svc.Policies(r.Context())
	if err != nil {
		fail(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"items": ps})
}

func (h *Handler) createPolicy(w http.ResponseWriter, r *http.Request) {
	var in PolicyInput
	if err := httpx.Decode(w, r, &in); err != nil {
		fail(w, r, err)
		return
	}
	p, err := h.Svc.CreatePolicy(r.Context(), in)
	if err != nil {
		fail(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusCreated, p)
}

func (h *Handler) updatePolicy(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r, "id")
	if err != nil {
		fail(w, r, err)
		return
	}
	var in PolicyInput
	if err := httpx.Decode(w, r, &in); err != nil {
		fail(w, r, err)
		return
	}
	p, err := h.Svc.UpdatePolicy(r.Context(), id, in)
	if err != nil {
		fail(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, p)
}

func (h *Handler) movePolicy(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r, "id")
	if err != nil {
		fail(w, r, err)
		return
	}
	var in struct {
		Dir int `json:"dir"`
	}
	if err := httpx.Decode(w, r, &in); err != nil {
		fail(w, r, err)
		return
	}
	if in.Dir != -1 && in.Dir != 1 {
		fail(w, r, badRequest("dir must be -1 or 1"))
		return
	}
	if err := h.Svc.MovePolicy(r.Context(), id, in.Dir); err != nil {
		fail(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) deletePolicy(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r, "id")
	if err != nil {
		fail(w, r, err)
		return
	}
	if err := h.Svc.DeletePolicy(r.Context(), id); err != nil {
		fail(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) listCalendars(w http.ResponseWriter, r *http.Request) {
	cs, err := h.Svc.Calendars(r.Context())
	if err != nil {
		fail(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"items": cs})
}

// saveCalendar creates (POST) or replaces (PATCH /{id}) a calendar.
func (h *Handler) saveCalendar(w http.ResponseWriter, r *http.Request) {
	var id int64
	if r.Method == http.MethodPatch {
		var err error
		if id, err = pathID(r, "id"); err != nil {
			fail(w, r, err)
			return
		}
	}
	var in struct {
		Name     string     `json:"name"`
		TimeZone string     `json:"time_zone"`
		AllDay   bool       `json:"all_day"`
		Week     [7]DaySpan `json:"week"`
		Holidays []Holiday  `json:"holidays"`
	}
	if err := httpx.Decode(w, r, &in); err != nil {
		fail(w, r, err)
		return
	}
	c, err := h.Svc.SaveCalendar(r.Context(), id, Calendar{Name: in.Name, TimeZone: in.TimeZone, AllDay: in.AllDay, Week: in.Week, Holidays: in.Holidays})
	if err != nil {
		fail(w, r, err)
		return
	}
	status := http.StatusOK
	if id == 0 {
		status = http.StatusCreated
	}
	httpx.JSON(w, status, c)
}

func (h *Handler) deleteCalendar(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r, "id")
	if err != nil {
		fail(w, r, err)
		return
	}
	if err := h.Svc.DeleteCalendar(r.Context(), id); err != nil {
		fail(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
