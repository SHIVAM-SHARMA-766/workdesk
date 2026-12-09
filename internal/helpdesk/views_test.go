package helpdesk

import (
	"bytes"
	"encoding/json"
	"net/http/httptest"
	"strconv"
	"testing"
)

// callView runs a saved-views handler and decodes its JSON answer.
func callView(t *testing.T, h *Handler, method, path string, id int64, body any, out any) int {
	t.Helper()
	b, _ := json.Marshal(body)
	req := httptest.NewRequest(method, path, bytes.NewReader(b))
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
	}
	if out != nil {
		_ = json.Unmarshal(rec.Body.Bytes(), out)
	}
	return rec.Code
}
