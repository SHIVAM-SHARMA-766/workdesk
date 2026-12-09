package helpdesk

import (
	"bytes"

	"encoding/json"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/access"
	"net/http/httptest"
	"strconv"
	"testing"
)

// viewUser is who callView acts as (saved views belong to one person).
var viewUser int64

// callView runs a saved-views handler as viewUser and decodes its JSON answer.
func callView(t *testing.T, h *Handler, method, path string, id int64, body any, out any) int {
	t.Helper()
	b, _ := json.Marshal(body)
	req := httptest.NewRequest(method, path, bytes.NewReader(b))
	req = req.WithContext(access.WithUser(req.Context(), viewUser))
	if id > 0 {
		req.SetPathValue("id", strconv.FormatInt(id, 10))
	}
	rec := httptest.NewRecorder()
	switch method {
	case "GET":
		h.listViews(rec, req)
	case "POST":
		h.createView(rec, req)
	case "PATCH":
		h.updateView(rec, req)
	case "DELETE":
		h.deleteView(rec, req)
	}
	if out != nil {
		_ = json.Unmarshal(rec.Body.Bytes(), out)
	}
	return rec.Code
}
