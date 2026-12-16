package kb

import (
	"strings"
	"testing"
)

// A shared page shows a task mention as plain text, in both spellings.
func TestPublicTaskMention(t *testing.T) {
	got := string(renderPublic("A [[task:WD-3]], B [[issue:WD-4]], C [[ticket:5]], D [[issue:WD-6|the fix]]", "tok"))
	for _, want := range []string{"A Task WD-3", "B Task WD-4", "C Ticket 5", "D the fix"} {
		if !strings.Contains(got, want) {
			t.Errorf("missing %q in %q", want, got)
		}
	}
}
