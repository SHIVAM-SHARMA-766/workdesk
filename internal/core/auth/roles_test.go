package auth

import (
	"slices"
	"testing"
)

func TestAllows(t *testing.T) {
	id := int64(1)
	all := []string{"tickets", "boards", "kb", "contacts"}
	agent := User{Role: RoleAgent, Modules: all}
	viewer := User{Role: RoleViewer, Modules: all}
	custom := User{Role: RoleAgent, Modules: all, RoleID: &id, RolePerms: []string{PermMerge, PermRules, PermPurge, PermTags}}
	narrowed := custom
	narrowed.Scopes = map[string][]int64{"tickets": {1}}
	auditor := User{Role: RoleViewer, Modules: all, RoleID: &id, RolePerms: []string{PermReports, PermReply}}
	noTickets := custom
	noTickets.Modules = []string{"kb"}
	for _, c := range []struct {
		who  string
		u    User
		perm string
		want bool
	}{
		{"admin", User{Role: RoleAdmin}, PermRules, true},
		{"admin, tickets off", User{Role: RoleAdmin, Off: []string{"tickets"}}, PermRules, false},
		{"agent", agent, PermReply, true},
		{"agent", agent, PermRules, false},
		{"viewer", viewer, PermExport, true},
		{"viewer", viewer, PermReply, false},
		{"custom", custom, PermMerge, true},
		{"custom", custom, PermReply, false},
		{"custom", custom, PermRules, true},
		{"custom", custom, PermClients, false},
		{"narrowed", narrowed, PermRules, false}, // works on every client
		{"narrowed", narrowed, PermPurge, true},  // only their own tickets
		{"narrowed", narrowed, PermTags, true},
		{"auditor", auditor, PermReports, true},
		{"auditor", auditor, PermExport, false},
		{"auditor", auditor, PermReply, false}, // read-only whatever the role says
		{"no tickets", noTickets, PermRules, false},
		{"no tickets", noTickets, PermTags, true},
		{"admin", User{Role: RoleAdmin}, "nonsense", false},
	} {
		if got := c.u.Allows(c.perm); got != c.want {
			t.Errorf("%s: Allows(%s) = %v, want %v", c.who, c.perm, got, c.want)
		}
	}
	if got := custom.EffectivePermissions(); !slices.Equal(got, []string{PermMerge, PermRules, PermTags, PermPurge}) {
		t.Errorf("effective %v", got)
	}
}

func TestNeededPerm(t *testing.T) {
	for _, c := range [][4]string{
		{"POST", "/api/tickets", "tickets", PermReply},
		{"GET", "/api/tickets", "tickets", ""},
		{"POST", "/api/tickets/5/forward", "tickets", PermReply},
		{"POST", "/api/tickets/5/notes", "tickets", ""},
		{"POST", "/api/tickets/log", "tickets", ""},
		{"HEAD", "/api/tickets/export", "tickets", PermExport},
		{"POST", "/api/tickets/restore", "tickets", ""},
		{"POST", "/api/tickets/empty-trash", "tickets", PermPurge},
		{"GET", "/api/automation-rules", "automation-rules", ""},
		{"POST", "/api/automation-rules/preview", "automation-rules", PermRules},
		{"POST", "/api/tags", "tags", ""},
		{"DELETE", "/api/tags/3", "tags", PermTags},
		{"GET", "/api/kb/pages/3/shares", "kb", ""},
		{"POST", "/api/kb/pages/3/shares", "kb", PermPublish},
		{"PATCH", "/api/kb/pages/3", "kb", ""},
		{"POST", "/api/projects/3/sprints", "projects", ""},
		{"POST", "/api/projects/3/columns", "projects", PermBoards},
		{"POST", "/api/projects/3/issues", "projects", ""},
		{"DELETE", "/api/issues/3/tags/4", "issues", ""},
	} {
		if got := neededPerm(c[0], c[1], c[2]); got != c[3] {
			t.Errorf("%s %s needs %q, want %q", c[0], c[1], got, c[3])
		}
	}
}
