package helpdesk

import (
	"context"
	"errors"
	"io"
	"mime"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/auth"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/httpx"
)

type Handler struct {
	Svc    *Service
	Runner *Runner
}

func (h *Handler) Routes(mux *http.ServeMux) {
	r := func(pattern string, f http.HandlerFunc) { mux.HandleFunc(pattern, auth.Require(f)) }
	r("GET /api/mailboxes", h.listMailboxes)
	r("POST /api/mailboxes", h.createMailbox)
	r("PATCH /api/mailboxes/{id}", h.updateMailbox)
	r("DELETE /api/mailboxes/{id}", h.deleteMailbox)
	r("POST /api/mailboxes/{id}/test", h.testMailbox)
	r("POST /api/mailboxes/{id}/sync", h.syncMailbox)
	r("GET /api/blocked-senders", h.listBlocked)
	r("POST /api/blocked-senders", h.addBlocked)
	r("DELETE /api/blocked-senders/{id}", h.removeBlocked)
	r("GET /api/blocked-senders/check", h.checkSender)
	r("GET /api/tickets/spam-due", h.spamDue)
	r("GET /api/mailboxes/oauth-apps", h.listOAuthApps)
	r("PUT /api/mailboxes/oauth-apps/{provider}", h.saveOAuthApp)
	r("DELETE /api/mailboxes/oauth-apps/{provider}", h.deleteOAuthApp)
	r("POST /api/mailboxes/oauth/start", h.startOAuth)
	r("POST /api/mailboxes/oauth/finish", h.finishOAuth)

	r("GET /api/tickets", h.listTickets)
	r("POST /api/tickets", h.compose)
	r("POST /api/tickets/log", h.logTicket)
	r("GET /api/tickets/counts", h.counts)
	r("GET /api/tickets/mailbox-counts", h.mailboxCounts)
	r("GET /api/tickets/export", h.exportTickets)
	r("GET /api/reports/{name}", h.report)
	r("GET /api/tickets/project-counts", h.projectCounts)
	r("POST /api/tickets/bulk", h.bulk)
	r("POST /api/tickets/trash", h.trashAction((*Service).TrashTickets))
	r("POST /api/tickets/restore", h.trashAction((*Service).RestoreTickets))
	r("POST /api/tickets/purge", h.trashAction((*Service).PurgeTickets))
	r("POST /api/tickets/empty-trash", h.emptyTrash)
	r("POST /api/tickets/archive", h.archiveAction((*Service).ArchiveTickets))
	r("POST /api/tickets/unarchive", h.archiveAction((*Service).UnarchiveTickets))
	r("GET /api/tickets/archive-due", h.archiveDue)
	r("POST /api/tickets/bulk-scenario", h.bulkScenario)
	r("GET /api/scenarios", h.listScenarios)
	r("POST /api/scenarios", h.saveScenario)
	r("PATCH /api/scenarios/{id}", h.saveScenario)
	r("DELETE /api/scenarios/{id}", h.deleteScenario)
	r("GET /api/ticket-projects", h.projectCounts)
	r("POST /api/ticket-projects", h.createProject)
	r("PATCH /api/ticket-projects/{id}", h.updateProject)
	r("DELETE /api/ticket-projects/{id}", h.deleteProject)
	r("GET /api/ticket-groups", h.listGroups)
	r("GET /api/teams", h.listTeams)
	r("POST /api/teams", h.saveTeam)
	r("PATCH /api/teams/{id}", h.saveTeam)
	r("DELETE /api/teams/{id}", h.deleteTeam)
	r("GET /api/bounces", h.listBounces)
	r("DELETE /api/bounces/{email}", h.clearBounce)
	r("GET /api/customer-notifications", h.listNotices)
	r("PATCH /api/customer-notifications/{event}", h.updateNotice)
	r("GET /api/sla-policies", h.listPolicies)
	r("POST /api/sla-policies", h.createPolicy)
	r("PATCH /api/sla-policies/{id}", h.updatePolicy)
	r("POST /api/sla-policies/{id}/move", h.movePolicy)
	r("DELETE /api/sla-policies/{id}", h.deletePolicy)
	r("GET /api/business-hours", h.listCalendars)
	r("POST /api/business-hours", h.saveCalendar)
	r("PATCH /api/business-hours/{id}", h.saveCalendar)
	r("DELETE /api/business-hours/{id}", h.deleteCalendar)
	r("GET /api/ticket-fields", h.listFields)
	r("POST /api/ticket-fields", h.createField)
	r("PATCH /api/ticket-fields/{id}", h.updateField)
	r("POST /api/ticket-fields/{id}/move", h.moveField)
	r("DELETE /api/ticket-fields/{id}", h.deleteField)
	r("POST /api/ticket-groups", h.createGroup)
	r("PATCH /api/ticket-groups/{id}", h.updateGroup)
	r("DELETE /api/ticket-groups/{id}", h.deleteGroup)
	r("GET /api/tickets/{id}", h.getTicket)
	r("PATCH /api/tickets/{id}", h.updateTicket)
	r("POST /api/tickets/{id}/scenarios/{sid}", h.runScenario)
	r("POST /api/tickets/{id}/reply", h.reply)
	r("POST /api/tickets/{id}/notes", h.note)
	r("POST /api/tickets/{id}/merge", h.merge)
	r("GET /api/tickets/{id}/related", h.related)
	r("POST /api/tickets/{id}/related", h.linkTicket)
	r("DELETE /api/tickets/{id}/related/{other}", h.unlinkTicket)
	r("POST /api/tickets/{id}/forward", h.forward)
	r("PUT /api/tickets/{id}/cc", h.setCc)
	r("GET /api/ticket-statuses", h.listStatuses)
	r("GET /api/ticket-statuses/{id}", h.getStatus)
	r("POST /api/ticket-statuses", h.saveStatus)
	r("PATCH /api/ticket-statuses/{id}", h.saveStatus)
	r("POST /api/ticket-statuses/{id}/move", h.moveStatus)
	r("DELETE /api/ticket-statuses/{id}", h.deleteStatus)
	r("PUT /api/tickets/{id}/presence", h.presence(true))
	r("DELETE /api/tickets/{id}/presence", h.presence(false))
	r("PUT /api/tickets/{id}/watch", h.watch(true, true))
	r("DELETE /api/tickets/{id}/watch", h.watch(false, true))
	r("PUT /api/tickets/{id}/watchers/{uid}", h.watch(true, false))
	r("DELETE /api/tickets/{id}/watchers/{uid}", h.watch(false, false))
	r("POST /api/tickets/{id}/unsubscribe", h.unsubscribe)
	r("PUT /api/tickets/{id}/tags/{tag}", h.tag(true))
	r("DELETE /api/tickets/{id}/tags/{tag}", h.tag(false))
	r("GET /api/attachments/{id}", h.attachment)
	r("POST /api/uploads", h.upload)
	r("GET /api/messages/{id}/html", h.messageHTML)
	r("GET /api/image-proxy", h.imageProxy)

	r("GET /api/automation-rules", h.listRules)
	r("POST /api/automation-rules", h.saveRule)
	r("PATCH /api/automation-rules/{id}", h.saveRule)
	r("POST /api/automation-rules/{id}/run", h.runRule)
	r("POST /api/automation-rules/preview", h.previewRule)
	r("DELETE /api/automation-rules/{id}", h.deleteRule)

	r("GET /api/saved-views", h.listViews)
	r("POST /api/saved-views", h.createView)
	r("PATCH /api/saved-views/{id}", h.updateView)
	r("DELETE /api/saved-views/{id}", h.deleteView)
	r("GET /api/saved-views/{id}", h.getSavedView)

	r("POST /api/tickets/mail-preview", h.mailPreview)

	r("GET /api/reply-templates", h.listTemplates)
	r("POST /api/reply-templates", h.saveTemplate)
	r("PATCH /api/reply-templates/{id}", h.saveTemplate)
	r("DELETE /api/reply-templates/{id}", h.deleteTemplate)
	r("POST /api/reply-templates/folders/rename", h.renameTemplateFolder)
}

func pathID(r *http.Request, name string) (int64, error) {
	id, err := strconv.ParseInt(r.PathValue(name), 10, 64)
	if err != nil || id <= 0 {
		return 0, httpx.ErrNotFound
	}
	return id, nil
}

// fail maps domain errors to HTTP errors.
func fail(w http.ResponseWriter, r *http.Request, err error) {
	var pg *pgconn.PgError
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		err = httpx.ErrNotFound
	case errors.As(err, &pg) && pg.Code == "23505":
		err = httpx.NewError(http.StatusConflict, "duplicate", "That mailbox is already connected.")
	case errors.Is(err, ErrInvalidPatch), errors.Is(err, ErrEmptyBody):
		err = httpx.NewError(http.StatusBadRequest, "invalid", err.Error())
	case errors.Is(err, errSendFailed):
		err = httpx.NewError(http.StatusBadGateway, "send_failed", err.Error())
	case errors.As(err, new(*ErrBouncedRecipient)):
		err = httpx.NewError(http.StatusConflict, "bounced_recipient", err.Error())
	case errors.As(err, new(*ErrTicketChanged)):
		err = httpx.NewError(http.StatusConflict, "ticket_changed", err.Error())
	case errors.As(err, new(*ErrMerged)):
		err = httpx.NewError(http.StatusConflict, "merged", err.Error())
	case errors.As(err, new(*ErrRequiredFields)):
		err = httpx.NewError(http.StatusUnprocessableEntity, "required_fields", err.Error())
	}
	httpx.Fail(w, r, err)
}

func badRequest(msg string) error { return httpx.NewError(http.StatusBadRequest, "invalid", msg) }

func (h *Handler) listMailboxes(w http.ResponseWriter, r *http.Request) {
	mbs, err := h.Svc.Mailboxes(r.Context())
	if err != nil {
		fail(w, r, err)
		return
	}
	if mbs == nil {
		mbs = []*Mailbox{}
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"items": mbs})
}

func (h *Handler) createMailbox(w http.ResponseWriter, r *http.Request) {
	var in MailboxInput
	if err := httpx.Decode(w, r, &in); err != nil {
		fail(w, r, err)
		return
	}
	m, err := h.Svc.CreateMailbox(r.Context(), in)
	if err != nil {
		var pg *pgconn.PgError
		var he *httpx.Error
		if errors.As(err, &pg) || errors.As(err, &he) {
			fail(w, r, err)
		} else {
			fail(w, r, badRequest(err.Error()))
		}
		return
	}
	httpx.JSON(w, http.StatusCreated, m)
}

func (h *Handler) updateMailbox(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r, "id")
	if err != nil {
		fail(w, r, err)
		return
	}
	cur, err := h.Svc.Mailbox(r.Context(), id)
	if err != nil {
		fail(w, r, err)
		return
	}
	// PATCH: start from the current values so a partial body (say, only
	// "enabled") never blanks the name, colour or signature.
	in := MailboxInput{Email: cur.Email, DisplayName: cur.DisplayName, Color: cur.Color, IMAPHost: cur.IMAPHost, IMAPPort: cur.IMAPPort,
		SMTPHost: cur.SMTPHost, SMTPPort: cur.SMTPPort, Username: cur.Username, Signature: cur.Signature, ImportDays: cur.ImportDays}
	if err := httpx.Decode(w, r, &in); err != nil {
		fail(w, r, err)
		return
	}
	m, err := h.Svc.UpdateMailbox(r.Context(), id, in)
	if err != nil {
		var pg *pgconn.PgError
		var he *httpx.Error
		if errors.Is(err, pgx.ErrNoRows) || errors.As(err, &pg) || errors.As(err, &he) {
			fail(w, r, err)
		} else {
			fail(w, r, badRequest(err.Error()))
		}
		return
	}
	httpx.JSON(w, http.StatusOK, m)
}

func (h *Handler) deleteMailbox(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r, "id")
	if err == nil {
		err = h.Svc.DeleteMailbox(r.Context(), id)
	}
	if err != nil {
		fail(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) testMailbox(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r, "id")
	if err != nil {
		fail(w, r, err)
		return
	}
	m, err := h.Svc.Mailbox(r.Context(), id)
	if err != nil {
		fail(w, r, err)
		return
	}
	n, err := h.Svc.TestConnection(r.Context(), m)
	if err != nil {
		httpx.JSON(w, http.StatusOK, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"ok": true, "inbox_messages": n})
}

func (h *Handler) syncMailbox(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r, "id")
	if err != nil {
		fail(w, r, err)
		return
	}
	if h.Runner != nil {
		h.Runner.Trigger(id)
	}
	httpx.JSON(w, http.StatusAccepted, map[string]any{"queued": true})
}

func (h *Handler) listTickets(w http.ResponseWriter, r *http.Request) {
	res, err := h.Svc.ListTickets(r.Context(), filterFromValues(r.URL.Query()))
	if err != nil {
		fail(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, res)
}

// filterFromValues reads list filters from URL-style values: the ticket
// list query string and saved views' params use the same keys.
func filterFromValues(q url.Values) ListFilter {
	limit, _ := strconv.Atoi(q.Get("limit"))
	offset, _ := strconv.Atoi(q.Get("offset"))
	project, _ := strconv.ParseInt(q.Get("project"), 10, 64)
	group, _ := strconv.ParseInt(q.Get("group"), 10, 64)
	if q.Get("group") == "none" {
		group = -1
	}
	split := func(k string) []string {
		if v := q.Get(k); v != "" {
			return strings.Split(v, ",")
		}
		return nil
	}
	ids := func(vs []string) []int64 {
		var out []int64
		for _, v := range vs {
			if v == "none" {
				out = append(out, 0)
			} else if n, err := strconv.ParseInt(v, 10, 64); err == nil && n > 0 {
				out = append(out, n)
			}
		}
		return out
	}
	// Dates are days in the browser's zone (?tz=), else the server's: a
	// date, or one relative to today (saved views keep rolling).
	loc := locFrom(q)
	day := func(k string, plus int) *time.Time {
		t, ok := parseDay(q.Get(k), loc, time.Now())
		if !ok {
			return nil
		}
		t = t.AddDate(0, 0, plus)
		return &t
	}
	return ListFilter{
		View: q.Get("view"), MailboxIDs: ids(split("mailbox")), TagIDs: ids(split("tag")), Query: q.Get("q"), Cursor: q.Get("cursor"), Offset: offset, Limit: limit,
		ProjectID: project, GroupID: group, Statuses: split("status"), Priorities: split("priority"), Sources: split("source"), Companies: ids(split("company")),
		CreatedGTE: day("from", 0), CreatedLT: day("to", 1),
		ActiveGTE: day("active_from", 0), ActiveLT: day("active_to", 1), ResolvedGTE: day("resolved_from", 0), ResolvedLT: day("resolved_to", 1),
		DueGTE: day("due_from", 0), DueLT: day("due_to", 1), Unread: q.Get("unread") == "1", Auto: q.Get("auto"), Match: q.Get("match"), Sort: q.Get("sort"),
		ProjectIDs: ids(split("projects")), GroupIDs: ids(split("groups")), Categories: split("category"), Due: q.Get("due"),
		Assignees: assignees(split("assignee")), Fields: fieldFilters(q), Teams: teamFilter(split("team")),
	}
}

func (h *Handler) counts(w http.ResponseWriter, r *http.Request) {
	c, err := h.Svc.Counts(r.Context(), filterFromValues(r.URL.Query()).MailboxIDs...)
	if err != nil {
		fail(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, c)
}

func (h *Handler) getTicket(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r, "id")
	if err != nil {
		fail(w, r, err)
		return
	}
	// A script reading tickets with an API token is not the person reading them.
	peek := r.URL.Query().Get("peek") == "1" || auth.FromContext(r.Context()).Token != nil
	d, err := h.Svc.GetTicket(r.Context(), id, !peek)
	if err != nil {
		fail(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, d)
}

func (h *Handler) updateTicket(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r, "id")
	if err != nil {
		fail(w, r, err)
		return
	}
	var p TicketPatch
	if err := httpx.Decode(w, r, &p); err != nil {
		fail(w, r, err)
		return
	}
	t, err := h.Svc.UpdateTicket(r.Context(), id, p)
	if err != nil {
		fail(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusOK, t)
}

// mailPreview shows an email as the customer will get it: the agent's words
// rendered, and the signature (the sender's own plus the mailbox one).
// own_signature previews an unsaved personal signature.
func (h *Handler) mailPreview(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Body         string  `json:"body"`
		MailboxID    int64   `json:"mailbox_id"`
		OwnSignature *string `json:"own_signature"`
	}
	if err := httpx.DecodeLimit(w, r, &in, 1<<20); err != nil {
		fail(w, r, err)
		return
	}
	var mb *Mailbox
	if in.MailboxID > 0 {
		var err error
		if mb, err = h.Svc.Mailbox(r.Context(), in.MailboxID); err != nil {
			fail(w, r, err)
			return
		}
	}
	sig, err := h.Svc.SignaturePreview(r.Context(), mb, in.OwnSignature)
	if err != nil {
		fail(w, r, err)
		return
	}
	text, html := mailParts(in.Body, true, "", sig)
	httpx.JSON(w, http.StatusOK, map[string]string{"text": text, "html": html})
}

func (h *Handler) reply(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r, "id")
	if err != nil {
		fail(w, r, err)
		return
	}
	var in ReplyInput
	if err := httpx.Decode(w, r, &in); err != nil {
		fail(w, r, err)
		return
	}
	// Once the user hits send, finish sending and recording even if they close
	// the tab: a cancelled context could deliver the mail but skip the record.
	ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), 90*time.Second)
	defer cancel()
	m, err := h.Svc.Reply(ctx, id, in)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) || errors.Is(err, ErrEmptyBody) || errors.Is(err, ErrInvalidPatch) || errors.As(err, new(*ErrBouncedRecipient)) || errors.As(err, new(*ErrTicketChanged)) || errors.As(err, new(*ErrMerged)) {
			fail(w, r, err)
		} else {
			fail(w, r, httpx.NewError(http.StatusBadGateway, "send_failed", err.Error()))
		}
		return
	}
	httpx.JSON(w, http.StatusCreated, m)
}

func (h *Handler) compose(w http.ResponseWriter, r *http.Request) {
	var in ComposeInput
	if err := httpx.Decode(w, r, &in); err != nil {
		fail(w, r, err)
		return
	}
	ctx, cancel := context.WithTimeout(context.WithoutCancel(r.Context()), 90*time.Second)
	defer cancel()
	id, err := h.Svc.Compose(ctx, in)
	if errors.As(err, new(*ErrPropertiesUnsaved)) {
		httpx.JSON(w, http.StatusCreated, map[string]any{"ticket_id": id, "properties_saved": false})
		return
	}
	if err != nil {
		if errors.As(err, new(*httpx.Error)) || errors.Is(err, pgx.ErrNoRows) || errors.Is(err, ErrEmptyBody) || errors.Is(err, ErrInvalidPatch) || errors.As(err, new(*ErrBouncedRecipient)) {
			fail(w, r, err)
		} else {
			fail(w, r, httpx.NewError(http.StatusBadGateway, "send_failed", err.Error()))
		}
		return
	}
	httpx.JSON(w, http.StatusCreated, map[string]any{"ticket_id": id, "properties_saved": true})
}

// logTicket opens a ticket for a call, chat or visit; nothing is sent.
func (h *Handler) logTicket(w http.ResponseWriter, r *http.Request) {
	var in LogInput
	if err := httpx.Decode(w, r, &in); err != nil {
		fail(w, r, err)
		return
	}
	id, err := h.Svc.LogTicket(r.Context(), in)
	if err != nil {
		fail(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusCreated, map[string]any{"ticket_id": id})
}

func (h *Handler) note(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r, "id")
	if err != nil {
		fail(w, r, err)
		return
	}
	var in struct {
		Body string `json:"body"`
	}
	if err := httpx.Decode(w, r, &in); err != nil {
		fail(w, r, err)
		return
	}
	m, err := h.Svc.AddNote(r.Context(), id, in.Body)
	if err != nil {
		fail(w, r, err)
		return
	}
	httpx.JSON(w, http.StatusCreated, m)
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

// Content types safe to show inline; everything else is forced to download so
// an attached HTML/SVG file can never run in our origin.
var inlineSafe = map[string]bool{
	"image/png": true, "image/jpeg": true, "image/gif": true, "image/webp": true, "application/pdf": true, "text/plain": true,
}

func (h *Handler) attachment(w http.ResponseWriter, r *http.Request) {
	id, err := pathID(r, "id")
	if err != nil {
		fail(w, r, err)
		return
	}
	sha, name, ctype, err := h.Svc.AttachmentFile(r.Context(), id)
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
	ctype = strings.ToLower(ctype)
	disp := "attachment"
	if inlineSafe[ctype] && r.URL.Query().Get("download") != "1" {
		disp = "inline"
	} else {
		ctype = "application/octet-stream"
	}
	if name == "" {
		name = "attachment-" + strconv.FormatInt(id, 10)
	}
	w.Header().Set("Content-Type", ctype)
	w.Header().Set("Content-Disposition", mime.FormatMediaType(disp, map[string]string{"filename": name}))
	w.Header().Set("Content-Security-Policy", "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox")
	w.Header().Set("Cache-Control", "private, max-age=86400")
	_, _ = io.Copy(w, f)
}

// assignees reads ?assignee=me,none,12: -1 is the caller, 0 is nobody.
func assignees(vs []string) []int64 {
	var out []int64
	for _, v := range vs {
		switch v {
		case "me":
			out = append(out, -1)
		case "none":
			out = append(out, 0)
		default:
			if n, err := strconv.ParseInt(v, 10, 64); err == nil && n > 0 {
				out = append(out, n)
			}
		}
	}
	return out
}

// fieldFilters reads ?f12=choice,choice&f15=yes into field filters.
func fieldFilters(q url.Values) map[int64][]string {
	out := map[int64][]string{}
	for k, vs := range q {
		if len(k) < 2 || k[0] != 'f' {
			continue
		}
		id, err := strconv.ParseInt(k[1:], 10, 64)
		if err != nil || id <= 0 || len(vs) == 0 || vs[0] == "" {
			continue
		}
		out[id] = strings.Split(vs[0], ",")
	}
	return out
}

// teamFilter reads ?team=3,mine ("mine" = the caller's teams, as -1).
func teamFilter(vs []string) []int64 {
	var out []int64
	for _, v := range vs {
		if v == "mine" {
			out = append(out, -1)
		} else if n, err := strconv.ParseInt(v, 10, 64); err == nil && n > 0 {
			out = append(out, n)
		}
	}
	return out
}

// parseDay reads a filter day: "2026-12-17", "today", or days from today
// such as "-6d" and "+1d" (at most ten years either way). It returns the
// start of that day in loc.
func parseDay(v string, loc *time.Location, now time.Time) (time.Time, bool) {
	if t, err := time.ParseInLocation("2006-01-02", v, loc); err == nil {
		return t, true
	}
	if strings.HasPrefix(v, " ") { // a "+" in a hand-typed URL arrives as a space
		v = "+" + v[1:]
	}
	n := 0
	switch {
	case v == "today":
	case len(v) >= 3 && (v[0] == '-' || v[0] == '+') && v[len(v)-1] == 'd':
		k, err := strconv.Atoi(v[1 : len(v)-1])
		if err != nil || k < 0 || k > 3660 {
			return time.Time{}, false
		}
		n = k
		if v[0] == '-' {
			n = -k
		}
	default:
		return time.Time{}, false
	}
	d := now.In(loc)
	return time.Date(d.Year(), d.Month(), d.Day()+n, 0, 0, 0, 0, loc), true
}
