package boards

import (
	"errors"
	"net/http"
	"strconv"
	"strings"
	"unicode"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/auth"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/httpx"
)

type Handler struct{ Svc *Service }

func (h *Handler) Routes(mux *http.ServeMux) {
	r := func(p string, f http.HandlerFunc) { mux.HandleFunc(p, auth.Require(f)) }
	r("GET /api/projects", h.listProjects)
	r("POST /api/projects", h.createProject)
	r("PATCH /api/projects/{id}", h.updateProject)
	r("GET /api/projects/{id}/board", h.board)
	r("GET /api/projects/{id}/meta", h.meta)
	r("POST /api/projects/{id}/columns", h.addColumn)
	r("PATCH /api/columns/{id}", h.updateColumn)
	r("DELETE /api/columns/{id}", h.deleteColumn)
	r("GET /api/projects/{id}/sprints", h.listSprints)
	r("POST /api/projects/{id}/sprints", h.createSprint)
	r("PATCH /api/sprints/{id}", h.updateSprint)

	r("GET /api/issues", h.listIssues)
	r("POST /api/projects/{id}/issues", h.createIssue)
	r("GET /api/issues/{id}", h.getIssue)
	r("GET /api/issues/by-key/{key}", h.issueByKey)
	r("PATCH /api/issues/{id}", h.updateIssue)
	r("DELETE /api/issues/{id}", h.deleteIssue)
	r("POST /api/issues/{id}/move", h.move)
	r("POST /api/issues/{id}/checklist", h.addChecklist)
	r("PATCH /api/checklist/{id}", h.updateChecklist)
	r("DELETE /api/checklist/{id}", h.deleteChecklist)
	r("POST /api/issues/{id}/comments", h.addComment)
	r("PATCH /api/comments/{id}", h.editComment)
	r("POST /api/issues/{id}/attachments", h.uploadAttachment)
	r("GET /api/issue-attachments/{id}", h.attachmentFile)
	r("DELETE /api/issue-attachments/{id}", h.deleteAttachment)
	// Not under /api/issues/{id}/…: that would clash with /api/issues/by-key/{key}.
	r("GET /api/thread/issue/{id}", h.thread)
	r("DELETE /api/comments/{id}", h.deleteComment)
	r("PUT /api/issues/{id}/tags/{tag}", h.tag(true))
	r("DELETE /api/issues/{id}/tags/{tag}", h.tag(false))
	r("POST /api/tickets/{id}/issue", h.fromTicket)
}

func fail(w http.ResponseWriter, r *http.Request, err error) {
	var pg *pgconn.PgError
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		err = httpx.ErrNotFound
	case errors.Is(err, ErrInvalid):
		err = httpx.NewError(http.StatusBadRequest, "invalid", sentence(err, ErrInvalid))
	case errors.Is(err, ErrConflict):
		err = httpx.NewError(http.StatusConflict, "conflict", sentence(err, ErrConflict))
	case errors.Is(err, ErrForbidden):
		err = httpx.NewError(http.StatusForbidden, "forbidden", sentence(err, ErrForbidden))
	case errors.As(err, &pg) && pg.Code == "23505":
		err = httpx.NewError(http.StatusConflict, "duplicate", "That already exists.")
	}
	httpx.Fail(w, r, err)
}

// sentence turns "invalid: title must be…" into "Title must be…".
func sentence(err, kind error) string {
	msg := strings.TrimPrefix(err.Error(), kind.Error()+": ")
	if msg == "" {
		return msg
	}
	r := []rune(msg)
	r[0] = unicode.ToUpper(r[0])
	return string(r)
}

func pathID(r *http.Request, name string) (int64, error) {
	id, err := strconv.ParseInt(r.PathValue(name), 10, 64)
	if err != nil || id <= 0 {
		return 0, pgx.ErrNoRows
	}
	return id, nil
}

// handle decodes a JSON body into T (unless T is struct{}), calls f and writes the result.
func handle[T any](status int, f func(r *http.Request, id int64, in T) (any, error)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		var id int64
		if r.PathValue("id") != "" {
			var err error
			if id, err = pathID(r, "id"); err != nil {
				fail(w, r, err)
				return
			}
		}
		var in T
		if r.Method != http.MethodGet && r.Method != http.MethodDelete {
			if err := httpx.Decode(w, r, &in); err != nil {
				fail(w, r, err)
				return
			}
		}
		out, err := f(r, id, in)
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

func (h *Handler) listProjects(w http.ResponseWriter, r *http.Request) {
	ps, err := h.Svc.Projects(r.Context(), r.URL.Query().Get("archived") == "1")
	if err != nil {
		fail(w, r, err)
		return
	}
	if ps == nil {
		ps = []Project{}
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"items": ps})
}

func (h *Handler) createProject(w http.ResponseWriter, r *http.Request) {
	handle(http.StatusCreated, func(r *http.Request, _ int64, in ProjectInput) (any, error) {
		return h.Svc.CreateProject(r.Context(), in)
	})(w, r)
}

func (h *Handler) updateProject(w http.ResponseWriter, r *http.Request) {
	handle(http.StatusOK, func(r *http.Request, id int64, in ProjectInput) (any, error) {
		return h.Svc.UpdateProject(r.Context(), id, in)
	})(w, r)
}

func (h *Handler) board(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r, "id")
	if err != nil {
		fail(w, r, err)
		return
	}
	q := r.URL.Query()
	tag, _ := strconv.ParseInt(q.Get("tag"), 10, 64)
	b, err := h.Svc.Board(r.Context(), id, BoardFilter{Sprint: q.Get("sprint"), Query: q.Get("q"), TagID: tag, Assignee: q.Get("assignee"), Epic: q.Get("epic")})
	if err != nil {
		fail(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, b)
}

func (h *Handler) meta(w http.ResponseWriter, r *http.Request) {
	handle(http.StatusOK, func(r *http.Request, id int64, _ none) (any, error) { return h.Svc.Meta(r.Context(), id) })(w, r)
}

func (h *Handler) addColumn(w http.ResponseWriter, r *http.Request) {
	handle(http.StatusCreated, func(r *http.Request, id int64, in ColumnInput) (any, error) {
		return h.Svc.AddColumn(r.Context(), id, in)
	})(w, r)
}

func (h *Handler) updateColumn(w http.ResponseWriter, r *http.Request) {
	handle(http.StatusOK, func(r *http.Request, id int64, in ColumnInput) (any, error) {
		return h.Svc.UpdateColumn(r.Context(), id, in)
	})(w, r)
}

func (h *Handler) deleteColumn(w http.ResponseWriter, r *http.Request) {
	handle(http.StatusNoContent, func(r *http.Request, id int64, _ none) (any, error) { return nil, h.Svc.DeleteColumn(r.Context(), id) })(w, r)
}

func (h *Handler) listSprints(w http.ResponseWriter, r *http.Request) {
	handle(http.StatusOK, func(r *http.Request, id int64, _ none) (any, error) {
		sp, err := h.Svc.Sprints(r.Context(), id)
		if sp == nil {
			sp = []Sprint{}
		}
		return map[string]any{"items": sp}, err
	})(w, r)
}

func (h *Handler) createSprint(w http.ResponseWriter, r *http.Request) {
	handle(http.StatusCreated, func(r *http.Request, id int64, in SprintInput) (any, error) {
		return h.Svc.CreateSprint(r.Context(), id, in)
	})(w, r)
}

func (h *Handler) updateSprint(w http.ResponseWriter, r *http.Request) {
	handle(http.StatusOK, func(r *http.Request, id int64, in SprintInput) (any, error) {
		return h.Svc.UpdateSprint(r.Context(), id, in)
	})(w, r)
}

func (h *Handler) listIssues(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	pid, _ := strconv.ParseInt(q.Get("project"), 10, 64)
	limit, _ := strconv.Atoi(q.Get("limit"))
	ticket, err := strconv.ParseInt(q.Get("ticket"), 10, 64)
	if q.Has("ticket") && (err != nil || ticket <= 0) {
		fail(w, r, invalid("ticket must be a ticket number"))
		return
	}
	items, err := h.Svc.ListIssues(r.Context(), IssueListFilter{ProjectID: pid, DueFrom: q.Get("due_from"), DueTo: q.Get("due_to"),
		Open: q.Get("open") == "1", Query: q.Get("q"), Limit: limit, Assignee: q.Get("assignee"), Type: q.Get("type"), Epic: q.Get("epic"), TicketID: ticket})
	if err != nil {
		fail(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"items": items})
}

func (h *Handler) createIssue(w http.ResponseWriter, r *http.Request) {
	handle(http.StatusCreated, func(r *http.Request, id int64, in IssueInput) (any, error) {
		return h.Svc.CreateIssue(r.Context(), id, in)
	})(w, r)
}

func (h *Handler) getIssue(w http.ResponseWriter, r *http.Request) {
	handle(http.StatusOK, func(r *http.Request, id int64, _ none) (any, error) { return h.Svc.Detail(r.Context(), id) })(w, r)
}

func (h *Handler) updateIssue(w http.ResponseWriter, r *http.Request) {
	handle(http.StatusOK, func(r *http.Request, id int64, in IssueInput) (any, error) {
		return h.Svc.UpdateIssue(r.Context(), id, in)
	})(w, r)
}

func (h *Handler) deleteIssue(w http.ResponseWriter, r *http.Request) {
	handle(http.StatusNoContent, func(r *http.Request, id int64, _ none) (any, error) { return nil, h.Svc.DeleteIssue(r.Context(), id) })(w, r)
}

func (h *Handler) move(w http.ResponseWriter, r *http.Request) {
	handle(http.StatusOK, func(r *http.Request, id int64, in MoveInput) (any, error) { return h.Svc.Move(r.Context(), id, in) })(w, r)
}

type textIn struct {
	Text *string `json:"text"`
	Done *bool   `json:"done"`
	Body string  `json:"body"`
}

func (h *Handler) addChecklist(w http.ResponseWriter, r *http.Request) {
	handle(http.StatusCreated, func(r *http.Request, id int64, in textIn) (any, error) {
		t := ""
		if in.Text != nil {
			t = *in.Text
		}
		return h.Svc.AddChecklistItem(r.Context(), id, t)
	})(w, r)
}

func (h *Handler) updateChecklist(w http.ResponseWriter, r *http.Request) {
	handle(http.StatusOK, func(r *http.Request, id int64, in textIn) (any, error) {
		return h.Svc.UpdateChecklistItem(r.Context(), id, in.Text, in.Done)
	})(w, r)
}

func (h *Handler) deleteChecklist(w http.ResponseWriter, r *http.Request) {
	handle(http.StatusNoContent, func(r *http.Request, id int64, _ none) (any, error) {
		return nil, h.Svc.DeleteChecklistItem(r.Context(), id)
	})(w, r)
}

func (h *Handler) addComment(w http.ResponseWriter, r *http.Request) {
	handle(http.StatusCreated, func(r *http.Request, id int64, in textIn) (any, error) {
		return h.Svc.AddComment(r.Context(), id, in.Body)
	})(w, r)
}

func (h *Handler) editComment(w http.ResponseWriter, r *http.Request) {
	handle(http.StatusOK, func(r *http.Request, id int64, in textIn) (any, error) {
		return h.Svc.EditComment(r.Context(), id, in.Body)
	})(w, r)
}

func (h *Handler) deleteComment(w http.ResponseWriter, r *http.Request) {
	handle(http.StatusNoContent, func(r *http.Request, id int64, _ none) (any, error) {
		return nil, h.Svc.DeleteComment(r.Context(), id)
	})(w, r)
}

func (h *Handler) tag(on bool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		id, err := pathID(r, "id")
		if err != nil {
			fail(w, r, err)
			return
		}
		tag, err := pathID(r, "tag")
		if err != nil {
			fail(w, r, err)
			return
		}
		if err := h.Svc.SetTag(r.Context(), id, tag, on); err != nil {
			fail(w, r, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}
}

func (h *Handler) fromTicket(w http.ResponseWriter, r *http.Request) {
	handle(http.StatusCreated, func(r *http.Request, id int64, in struct {
		ProjectID int64  `json:"project_id"`
		ColumnID  *int64 `json:"column_id"`
	}) (any, error) {
		return h.Svc.FromTicket(r.Context(), id, in.ProjectID, in.ColumnID)
	})(w, r)
}

// issueByKey resolves "WD-12" for [[issue:WD-12]] links in the knowledge hub.
func (h *Handler) issueByKey(w http.ResponseWriter, r *http.Request) {
	id, err := h.Svc.IssueIDByKey(r.Context(), r.PathValue("key"))
	if err != nil {
		fail(w, r, pgx.ErrNoRows)
		return
	}
	is, err := h.Svc.Issue(r.Context(), id)
	if err != nil {
		fail(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]int64{"id": is.ID, "project_id": is.ProjectID})
}

// thread: the linked tickets' emails, for the task's "Ticket thread" tab.
func (h *Handler) thread(w http.ResponseWriter, r *http.Request) {
	id, err := strconv.ParseInt(r.PathValue("id"), 10, 64)
	if err != nil {
		fail(w, r, pgx.ErrNoRows)
		return
	}
	t, err := h.Svc.Thread(r.Context(), id)
	if err != nil {
		fail(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, t)
}
