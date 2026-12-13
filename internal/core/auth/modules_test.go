package auth

import (
	"slices"
	"testing"
)

// A module switched off for the workspace is closed to everyone, admins too,
// and drops out of the list the browser gets.
func TestWorkspaceModulesOff(t *testing.T) {
	owner := User{Role: RoleOwner, Off: []string{"canvas", "clipper"}}
	agent := User{Role: RoleAgent, Modules: []string{"tickets", "canvas"}, Off: []string{"canvas"}}
	if owner.Can("canvas") || agent.Can("canvas") {
		t.Fatal("canvas is off for the workspace")
	}
	if !owner.Can("journal") || !owner.Can("tickets") || !agent.Can("tickets") {
		t.Fatal("modules that are on stay open")
	}
	if slices.Contains(owner.EffectiveModules(), "canvas") || !slices.Contains(owner.EffectiveModules(), "boards") {
		t.Fatalf("owner modules %v", owner.EffectiveModules())
	}
	if got := agent.EffectiveModules(); !slices.Equal(got, []string{"tickets"}) {
		t.Fatalf("agent modules %v", got)
	}
}
