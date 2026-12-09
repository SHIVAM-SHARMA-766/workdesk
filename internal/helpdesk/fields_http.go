package helpdesk

import (
	"net/http"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/httpx"
)

func (h *Handler) listFields(w http.ResponseWriter, r *http.Request) {
	fs, err := h.Svc.Fields(r.Context(), r.URL.Query().Get("archived") == "1")
	if err != nil {
		fail(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"items": fs, "kinds": fieldKinds})
}

func (h *Handler) createField(w http.ResponseWriter, r *http.Request) {
	var in FieldInput
	if err := httpx.Decode(w, r, &in); err != nil {
		fail(w, r, err)
		return
	}
	f, err := h.Svc.CreateField(r.Context(), in)
	if err != nil {
		fail(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusCreated, f)
}

func (h *Handler) updateField(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r, "id")
	if err != nil {
		fail(w, r, err)
		return
	}
	var in FieldInput
	if err := httpx.Decode(w, r, &in); err != nil {
		fail(w, r, err)
		return
	}
	f, err := h.Svc.UpdateField(r.Context(), id, in)
	if err != nil {
		fail(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, f)
}

func (h *Handler) moveField(w http.ResponseWriter, r *http.Request) {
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
	if err := h.Svc.MoveField(r.Context(), id, in.Dir); err != nil {
		fail(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) deleteField(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r, "id")
	if err != nil {
		fail(w, r, err)
		return
	}
	if err := h.Svc.DeleteField(r.Context(), id); err != nil {
		fail(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
