package search

import (
	"strings"
	"testing"
)

func TestSnippet(t *testing.T) {
	if got := Snippet("# Title\n\nSee [the docs](https://x.io) and [[issue:WD-3|the task]]\n> **bold**", "docs", 140); got != "Title See the docs and the task bold" {
		t.Fatalf("plain: %q", got)
	}
	if got := Snippet("## Plan\n- [ ] Log\n- [x] Learned\n\n| a | b |\n|---|---|\n| 1 | 2 |", "plan", 140); got != "Plan Log Learned a b 1 2" {
		t.Fatalf("tasks and tables: %q", got)
	}
	long := strings.Repeat("alpha beta gamma ", 40) + "kubernetes rollout " + strings.Repeat("delta epsilon ", 40)
	got := Snippet(long, "kubernetes", 80)
	if !strings.Contains(got, "kubernetes") || !strings.HasPrefix(got, "…") || !strings.HasSuffix(got, "…") || len([]rune(got)) > 82 {
		t.Fatalf("window: %q", got)
	}
	if strings.Contains(got, "…a ") || strings.HasPrefix(got, "…lpha") {
		t.Fatalf("cut mid-word: %q", got)
	}
}
