package helpdesk

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/activity"
	"github.com/SHIVAM-SHARMA-766/workdesk/internal/platform/httpx"
)

// Field kinds a ticket field can have.
var fieldKinds = map[string]string{
	"text": "Single-line text", "paragraph": "Paragraph", "number": "Number", "date": "Date",
	"checkbox": "Checkbox", "dropdown": "Dropdown", "multi": "Multi-select",
}

// Choice is one option of a dropdown or multi-select. The id never changes,
// so renaming a choice keeps every ticket that uses it.
type Choice struct {
	ID    string `json:"id"`
	Label string `json:"label"`
}

// Field is a ticket field from Settings → Ticket fields.
type Field struct {
	ID                int64     `json:"id"`
	SystemKey         string    `json:"system_key"` // "type" for the built-in Type
	Label             string    `json:"label"`
	Kind              string    `json:"kind"`
	Choices           []Choice  `json:"choices"`
	Help              string    `json:"help"`
	RequiredOnResolve bool      `json:"required_on_resolve"`
	InFilters         bool      `json:"in_filters"`
	ProjectIDs        []int64   `json:"project_ids"` // nil = every project
	Position          int       `json:"position"`
	Archived          bool      `json:"archived"`
	Used              int       `json:"used"` // tickets with a value
	CreatedAt         time.Time `json:"created_at"`
}

// AppliesTo reports whether the field shows on a ticket in this project.
func (f Field) AppliesTo(project *int64) bool {
	if f.ProjectIDs == nil {
		return true
	}
	return project != nil && slices.Contains(f.ProjectIDs, *project)
}

func (f Field) choice(id string) (Choice, bool) {
	for _, c := range f.Choices {
		if c.ID == id {
			return c, true
		}
	}
	return Choice{}, false
}

const fieldCols = `f.id, coalesce(f.system_key, ''), f.label, f.kind, f.choices, f.help, f.required_on_resolve, f.in_filters,
	f.project_ids, f.position, f.archived,
	(SELECT count(*) FROM tickets t WHERE t.fields ? f.id::text)::int, f.created_at`

func scanField(row pgx.Row) (Field, error) {
	var f Field
	var choices []byte
	err := row.Scan(&f.ID, &f.SystemKey, &f.Label, &f.Kind, &choices, &f.Help, &f.RequiredOnResolve, &f.InFilters,
		&f.ProjectIDs, &f.Position, &f.Archived, &f.Used, &f.CreatedAt)
	if err == nil {
		_ = json.Unmarshal(choices, &f.Choices)
		if f.Choices == nil {
			f.Choices = []Choice{}
		}
	}
	return f, err
}

// Fields lists ticket fields in their order; archived ones only on request.
func (s *Service) Fields(ctx context.Context, withArchived bool) ([]Field, error) {
	rows, err := s.DB.Query(ctx, `SELECT `+fieldCols+` FROM ticket_fields f WHERE $1 OR NOT f.archived ORDER BY f.archived, f.position, f.id`, withArchived)
	if err != nil {
		return nil, err
	}
	out, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (Field, error) { return scanField(r) })
	if out == nil {
		out = []Field{}
	}
	return out, err
}

func (s *Service) field(ctx context.Context, q interface {
	QueryRow(context.Context, string, ...any) pgx.Row
}, id int64) (Field, error) {
	f, err := scanField(q.QueryRow(ctx, `SELECT `+fieldCols+` FROM ticket_fields f WHERE f.id=$1`, id))
	if errors.Is(err, pgx.ErrNoRows) {
		return f, httpx.ErrNotFound
	}
	return f, err
}

// FieldInput is the field form. Fields left nil keep their value on update.
type FieldInput struct {
	Label             *string   `json:"label"`
	Kind              *string   `json:"kind"`
	Choices           *[]Choice `json:"choices"`
	Help              *string   `json:"help"`
	RequiredOnResolve *bool     `json:"required_on_resolve"`
	InFilters         *bool     `json:"in_filters"`
	// ProjectIDs: [] or omitted with AllProjects=true means every project.
	ProjectIDs  *[]int64 `json:"project_ids"`
	AllProjects *bool    `json:"all_projects"`
	Archived    *bool    `json:"archived"`
}

func fieldErr(msg string) error { return httpx.NewError(http.StatusBadRequest, "invalid_field", msg) }

func newChoiceID() string {
	b := make([]byte, 5)
	_, _ = rand.Read(b)
	return "c" + hex.EncodeToString(b)
}

// cleanChoices trims labels, keeps known ids, gives new ones an id and
// refuses blanks and duplicates.
func cleanChoices(in []Choice) ([]Choice, error) {
	if len(in) == 0 {
		return nil, fieldErr("Add at least one choice.")
	}
	if len(in) > 200 {
		return nil, fieldErr("A field can have at most 200 choices.")
	}
	out := make([]Choice, 0, len(in))
	seenLabel, seenID := map[string]bool{}, map[string]bool{}
	for _, c := range in {
		c.Label = strings.TrimSpace(c.Label)
		if c.Label == "" || len([]rune(c.Label)) > 60 {
			return nil, fieldErr("Each choice needs a name of 1–60 characters.")
		}
		if seenLabel[strings.ToLower(c.Label)] {
			return nil, fieldErr(fmt.Sprintf("The choice “%s” appears twice.", c.Label))
		}
		seenLabel[strings.ToLower(c.Label)] = true
		if c.ID == "" || seenID[c.ID] || len(c.ID) > 40 {
			c.ID = newChoiceID()
		}
		seenID[c.ID] = true
		out = append(out, c)
	}
	return out, nil
}

func (s *Service) checkProjects(ctx context.Context, ids []int64) error {
	if len(ids) == 0 {
		return nil
	}
	var n int
	if err := s.DB.QueryRow(ctx, `SELECT count(*) FROM ticket_projects WHERE id = ANY($1)`, ids).Scan(&n); err != nil {
		return err
	}
	if n != len(ids) {
		return fieldErr("Some of the picked projects no longer exist.")
	}
	return nil
}

func labelTaken(err error) error {
	if err != nil && strings.Contains(err.Error(), "ticket_fields_label_key") {
		return httpx.NewError(http.StatusConflict, "label_taken", "Another field already has this name.")
	}
	return err
}

// CreateField adds a custom field at the end of the list.
func (s *Service) CreateField(ctx context.Context, in FieldInput) (Field, error) {
	if in.Label == nil || in.Kind == nil {
		return Field{}, fieldErr("A field needs a name and a kind.")
	}
	label := strings.TrimSpace(*in.Label)
	if label == "" || len([]rune(label)) > 60 {
		return Field{}, fieldErr("Field name must be 1–60 characters.")
	}
	if _, ok := fieldKinds[*in.Kind]; !ok {
		return Field{}, fieldErr("Unknown field kind.")
	}
	choices := []Choice{}
	if *in.Kind == "dropdown" || *in.Kind == "multi" {
		if in.Choices == nil {
			return Field{}, fieldErr("Add at least one choice.")
		}
		var err error
		if choices, err = cleanChoices(*in.Choices); err != nil {
			return Field{}, err
		}
	}
	var projects []int64
	if in.ProjectIDs != nil && len(*in.ProjectIDs) > 0 && (in.AllProjects == nil || !*in.AllProjects) {
		projects = *in.ProjectIDs
		if err := s.checkProjects(ctx, projects); err != nil {
			return Field{}, err
		}
	}
	help := ""
	if in.Help != nil {
		help = strings.TrimSpace(*in.Help)
	}
	if len([]rune(help)) > 300 {
		return Field{}, fieldErr("Help text must be at most 300 characters.")
	}
	req := in.RequiredOnResolve != nil && *in.RequiredOnResolve
	filters := in.InFilters == nil || *in.InFilters
	cj, _ := json.Marshal(choices)
	var id int64
	err := s.DB.QueryRow(ctx, `INSERT INTO ticket_fields (label, kind, choices, help, required_on_resolve, in_filters, project_ids, position)
		VALUES ($1,$2,$3,$4,$5,$6,$7, coalesce((SELECT max(position) + 1 FROM ticket_fields), 0)) RETURNING id`,
		label, *in.Kind, cj, help, req, filters, projects).Scan(&id)
	if err != nil {
		return Field{}, labelTaken(err)
	}
	_ = activity.Record(ctx, s.DB, "ticket_field", id, "created", map[string]any{"label": label, "kind": *in.Kind})
	return s.field(ctx, s.DB, id)
}

// UpdateField changes a field. The kind is fixed once created; removing a
// choice clears it from the tickets that had it.
func (s *Service) UpdateField(ctx context.Context, id int64, in FieldInput) (Field, error) {
	cur, err := s.field(ctx, s.DB, id)
	if err != nil {
		return Field{}, err
	}
	if in.Kind != nil && *in.Kind != cur.Kind {
		return Field{}, fieldErr("A field's kind cannot change. Create a new field instead.")
	}
	label := cur.Label
	if in.Label != nil {
		label = strings.TrimSpace(*in.Label)
		if label == "" || len([]rune(label)) > 60 {
			return Field{}, fieldErr("Field name must be 1–60 characters.")
		}
	}
	choices := cur.Choices
	var removed []string
	if in.Choices != nil && (cur.Kind == "dropdown" || cur.Kind == "multi") {
		if choices, err = cleanChoices(*in.Choices); err != nil {
			return Field{}, err
		}
		for _, c := range cur.Choices {
			if !slices.ContainsFunc(choices, func(n Choice) bool { return n.ID == c.ID }) {
				removed = append(removed, c.ID)
			}
		}
	}
	help := cur.Help
	if in.Help != nil {
		help = strings.TrimSpace(*in.Help)
		if len([]rune(help)) > 300 {
			return Field{}, fieldErr("Help text must be at most 300 characters.")
		}
	}
	projects := cur.ProjectIDs
	if in.AllProjects != nil && *in.AllProjects {
		projects = nil
	} else if in.ProjectIDs != nil {
		projects = *in.ProjectIDs
		if len(projects) == 0 {
			projects = nil
		} else if err := s.checkProjects(ctx, projects); err != nil {
			return Field{}, err
		}
	}
	req, filters, archived := cur.RequiredOnResolve, cur.InFilters, cur.Archived
	if in.RequiredOnResolve != nil {
		req = *in.RequiredOnResolve
	}
	if in.InFilters != nil {
		filters = *in.InFilters
	}
	if in.Archived != nil {
		archived = *in.Archived
	}
	cj, _ := json.Marshal(choices)
	key := strconv.FormatInt(id, 10)
	err = pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `UPDATE ticket_fields SET label=$2, choices=$3, help=$4, required_on_resolve=$5, in_filters=$6,
			project_ids=$7, archived=$8, updated_at=now() WHERE id=$1`, id, label, cj, help, req, filters, projects, archived); err != nil {
			return labelTaken(err)
		}
		if len(removed) > 0 {
			if cur.Kind == "dropdown" {
				if _, err := tx.Exec(ctx, `UPDATE tickets SET fields = fields - $1 WHERE fields->>$1 = ANY($2)`, key, removed); err != nil {
					return err
				}
			} else if _, err := tx.Exec(ctx, `UPDATE tickets SET fields = jsonb_set(fields, ARRAY[$1],
				(SELECT coalesce(jsonb_agg(e), '[]') FROM jsonb_array_elements(fields->$1) e WHERE NOT (e #>> '{}') = ANY($2)))
				WHERE fields->$1 ?| $2`, key, removed); err != nil {
				return err
			}
		}
		return activity.Record(ctx, tx, "ticket_field", id, "updated", map[string]any{"label": label, "removed_choices": len(removed)})
	})
	if err != nil {
		return Field{}, err
	}
	return s.field(ctx, s.DB, id)
}

// MoveField swaps a field with its neighbour (dir -1 up, +1 down).
func (s *Service) MoveField(ctx context.Context, id int64, dir int) error {
	return pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		rows, err := tx.Query(ctx, `SELECT id FROM ticket_fields WHERE NOT archived ORDER BY position, id FOR UPDATE`)
		if err != nil {
			return err
		}
		ids, err := pgx.CollectRows(rows, pgx.RowTo[int64])
		if err != nil {
			return err
		}
		i := slices.Index(ids, id)
		j := i + dir
		if i < 0 {
			return httpx.ErrNotFound
		}
		if j < 0 || j >= len(ids) {
			return nil
		}
		ids[i], ids[j] = ids[j], ids[i]
		for pos, fid := range ids {
			if _, err := tx.Exec(ctx, `UPDATE ticket_fields SET position=$2 WHERE id=$1`, fid, pos); err != nil {
				return err
			}
		}
		return nil
	})
}

// DeleteField removes a custom field and its values from every ticket. The
// built-in Type can be archived but not deleted.
func (s *Service) DeleteField(ctx context.Context, id int64) error {
	f, err := s.field(ctx, s.DB, id)
	if err != nil {
		return err
	}
	if f.SystemKey != "" {
		return httpx.NewError(http.StatusConflict, "system_field", f.Label+" is built in: archive it to hide it.")
	}
	return pgx.BeginFunc(ctx, s.DB, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `UPDATE tickets SET fields = fields - $1 WHERE fields ? $1`, strconv.FormatInt(id, 10)); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx, `DELETE FROM ticket_fields WHERE id=$1`, id); err != nil {
			return err
		}
		return activity.Record(ctx, tx, "ticket_field", id, "deleted", map[string]any{"label": f.Label})
	})
}

// --- values on tickets ---

// normalise checks one value against its field and returns what to store
// (nil = clear) and how to show it in the history.
func (f Field) normalise(raw json.RawMessage) (any, string, error) {
	if len(raw) == 0 || string(raw) == "null" || string(raw) == `""` || string(raw) == "[]" {
		return nil, "", nil
	}
	bad := func(what string) (any, string, error) {
		return nil, "", fmt.Errorf("%w: %s %s", ErrInvalidPatch, f.Label, what)
	}
	switch f.Kind {
	case "text", "paragraph":
		var v string
		if json.Unmarshal(raw, &v) != nil {
			return bad("needs text")
		}
		v = strings.TrimSpace(v)
		max := 255
		if f.Kind == "paragraph" {
			max = 10000
		}
		if len([]rune(v)) > max {
			return bad(fmt.Sprintf("is too long (%d characters max)", max))
		}
		if v == "" {
			return nil, "", nil
		}
		return v, v, nil
	case "number":
		var v float64
		if json.Unmarshal(raw, &v) != nil {
			var s string
			if json.Unmarshal(raw, &s) != nil {
				return bad("needs a number")
			}
			p, err := strconv.ParseFloat(strings.TrimSpace(s), 64)
			if err != nil {
				return bad("needs a number")
			}
			v = p
		}
		if math.IsNaN(v) || math.IsInf(v, 0) || math.Abs(v) > 1e15 {
			return bad("is out of range")
		}
		return v, strconv.FormatFloat(v, 'f', -1, 64), nil
	case "date":
		var v string
		if json.Unmarshal(raw, &v) != nil {
			return bad("needs a date")
		}
		if _, err := time.Parse("2006-01-02", v); err != nil {
			return bad("needs a date (YYYY-MM-DD)")
		}
		return v, v, nil
	case "checkbox":
		var v bool
		if json.Unmarshal(raw, &v) != nil {
			return bad("needs yes or no")
		}
		if !v {
			return nil, "", nil // unticked = no value, like an empty field
		}
		return true, "Yes", nil
	case "dropdown":
		var v string
		if json.Unmarshal(raw, &v) != nil {
			return bad("needs one of its choices")
		}
		c, ok := f.choice(v)
		if !ok {
			return bad("needs one of its choices")
		}
		return c.ID, c.Label, nil
	case "multi":
		var vs []string
		if json.Unmarshal(raw, &vs) != nil {
			return bad("needs a list of its choices")
		}
		ids, labels := []string{}, []string{}
		for _, v := range vs {
			c, ok := f.choice(v)
			if !ok {
				return bad("has a choice it does not offer")
			}
			if !slices.Contains(ids, c.ID) {
				ids, labels = append(ids, c.ID), append(labels, c.Label)
			}
		}
		if len(ids) == 0 {
			return nil, "", nil
		}
		return ids, strings.Join(labels, ", "), nil
	}
	return bad("has an unknown kind")
}

// setFields merges field values into a ticket inside UpdateTicket's
// transaction and notes each change (by label) in changes["fields"].
func (s *Service) setFields(ctx context.Context, tx pgx.Tx, id int64, in map[string]json.RawMessage, changes map[string]any) error {
	var project *int64
	var curRaw []byte
	if err := tx.QueryRow(ctx, `SELECT project_id, fields FROM tickets WHERE id=$1`, id).Scan(&project, &curRaw); err != nil {
		return err
	}
	cur := map[string]any{}
	_ = json.Unmarshal(curRaw, &cur)
	noted := map[string]string{}
	for key, raw := range in {
		fid, err := strconv.ParseInt(key, 10, 64)
		if err != nil {
			return fmt.Errorf("%w: unknown field %q", ErrInvalidPatch, key)
		}
		f, err := s.field(ctx, tx, fid)
		if err != nil || f.Archived || !f.AppliesTo(project) {
			return fmt.Errorf("%w: unknown field %q", ErrInvalidPatch, key)
		}
		v, shown, err := f.normalise(raw)
		if err != nil {
			return err
		}
		before, _ := json.Marshal(cur[key])
		after, _ := json.Marshal(v)
		if string(before) == string(after) {
			continue
		}
		if v == nil {
			delete(cur, key)
		} else {
			cur[key] = v
		}
		noted[f.Label] = shown
	}
	if len(noted) == 0 {
		return nil
	}
	b, _ := json.Marshal(cur)
	if _, err := tx.Exec(ctx, `UPDATE tickets SET fields=$2 WHERE id=$1`, id, b); err != nil {
		return err
	}
	changes["fields"] = noted
	return nil
}

// missingRequired lists the labels of fields a ticket must have filled in
// before it is resolved or closed.
func (s *Service) missingRequired(ctx context.Context, tx pgx.Tx, id int64) ([]string, error) {
	var project *int64
	var raw []byte
	if err := tx.QueryRow(ctx, `SELECT project_id, fields FROM tickets WHERE id=$1`, id).Scan(&project, &raw); err != nil {
		return nil, err
	}
	vals := map[string]any{}
	_ = json.Unmarshal(raw, &vals)
	rows, err := tx.Query(ctx, `SELECT `+fieldCols+` FROM ticket_fields f WHERE f.required_on_resolve AND NOT f.archived ORDER BY f.position, f.id`)
	if err != nil {
		return nil, err
	}
	fields, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (Field, error) { return scanField(r) })
	if err != nil {
		return nil, err
	}
	var missing []string
	for _, f := range fields {
		if f.AppliesTo(project) && vals[strconv.FormatInt(f.ID, 10)] == nil {
			missing = append(missing, f.Label)
		}
	}
	return missing, nil
}

// ErrRequiredFields is returned when resolving a ticket with empty required fields.
type ErrRequiredFields struct{ Labels []string }

func (e *ErrRequiredFields) Error() string {
	return "Fill in " + strings.Join(e.Labels, ", ") + " before resolving or closing this ticket."
}

// --- filters ---

// fieldFilterSQL turns ?f<id>=… filters into conditions. Dropdowns and
// multi-selects take choice ids (and "none"); checkboxes take "yes"/"no".
func fieldFilterSQL(filters map[int64][]string, kinds map[int64]string, arg func(any) string) []string {
	var conds []string
	ids := make([]int64, 0, len(filters))
	for id := range filters {
		ids = append(ids, id)
	}
	slices.Sort(ids)
	for _, id := range ids {
		vals := filters[id]
		key := arg(strconv.FormatInt(id, 10))
		switch kinds[id] {
		case "dropdown", "multi":
			var picks []string
			none := false
			for _, v := range vals {
				if v == "none" {
					none = true
				} else if v != "" {
					picks = append(picks, v)
				}
			}
			var parts []string
			if len(picks) > 0 {
				if kinds[id] == "dropdown" {
					parts = append(parts, "t.fields->>"+key+" = ANY("+arg(picks)+")")
				} else {
					parts = append(parts, "t.fields->"+key+" ?| "+arg(picks))
				}
			}
			if none {
				parts = append(parts, "NOT t.fields ? "+key)
			}
			if len(parts) > 0 {
				conds = append(conds, "("+strings.Join(parts, " OR ")+")")
			}
		case "checkbox":
			yes, no := slices.Contains(vals, "yes"), slices.Contains(vals, "no")
			switch {
			case yes && !no:
				conds = append(conds, "t.fields ? "+key)
			case no && !yes:
				conds = append(conds, "NOT t.fields ? "+key)
			}
		}
	}
	return conds
}

// fieldKindsByID maps field ids to kinds for the filters in use.
func (s *Service) fieldKindsByID(ctx context.Context, ids []int64) (map[int64]string, error) {
	out := map[int64]string{}
	if len(ids) == 0 {
		return out, nil
	}
	rows, err := s.DB.Query(ctx, `SELECT id, kind FROM ticket_fields WHERE id = ANY($1)`, ids)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var id int64
		var k string
		if err := rows.Scan(&id, &k); err != nil {
			return nil, err
		}
		out[id] = k
	}
	return out, rows.Err()
}

func (s *Service) resolveFieldFilters(ctx context.Context, f *ListFilter) error {
	if len(f.Fields) == 0 {
		return nil
	}
	ids := make([]int64, 0, len(f.Fields))
	for id := range f.Fields {
		ids = append(ids, id)
	}
	var err error
	f.fieldKinds, err = s.fieldKindsByID(ctx, ids)
	return err
}

// ruleSetField applies a rule's "set_field" action ("<field id>=<value>").
// Dropdowns take a choice id, multi-selects add one, checkboxes take
// yes/no, text, number and date take the value as written. A field that is
// archived or not used in the ticket's project is skipped.
func ruleSetField(ctx context.Context, tx pgx.Tx, ticketID int64, spec string) error {
	k, v, _ := strings.Cut(spec, "=")
	fid, err := strconv.ParseInt(k, 10, 64)
	if err != nil {
		return nil
	}
	f, err := scanField(tx.QueryRow(ctx, `SELECT `+fieldCols+` FROM ticket_fields f WHERE f.id=$1`, fid))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	var project *int64
	var raw []byte
	if err := tx.QueryRow(ctx, `SELECT project_id, fields FROM tickets WHERE id=$1`, ticketID).Scan(&project, &raw); err != nil {
		return err
	}
	if f.Archived || !f.AppliesTo(project) {
		return nil
	}
	cur := map[string]any{}
	_ = json.Unmarshal(raw, &cur)
	var in json.RawMessage
	switch f.Kind {
	case "checkbox":
		in = json.RawMessage(strconv.FormatBool(v == "yes" || v == "true"))
	case "number":
		in, _ = json.Marshal(v)
	case "multi":
		have, _ := cur[k].([]any)
		ids := []string{}
		for _, h := range have {
			if s, ok := h.(string); ok {
				ids = append(ids, s)
			}
		}
		in, _ = json.Marshal(append(ids, v))
	default:
		in, _ = json.Marshal(v)
	}
	val, _, err := f.normalise(in)
	if err != nil {
		return nil // a stale rule value (e.g. a removed choice) does nothing
	}
	if val == nil {
		delete(cur, k)
	} else {
		cur[k] = val
	}
	b, _ := json.Marshal(cur)
	_, err = tx.Exec(ctx, `UPDATE tickets SET fields=$2 WHERE id=$1`, ticketID, b)
	return err
}
