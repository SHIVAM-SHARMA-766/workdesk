package search

import "testing"

func TestPrefixQuery(t *testing.T) {
	for in, want := range map[string]string{
		"devo kube":         "devo:* & kube:*",
		"WD-12":             "wd:* & 12:*",
		"'; drop table x &": "drop:* & table:* & x:*",
		"   ":               "",
		"नमस्ते":            "नमस्ते:*",
	} {
		if got := PrefixQuery(in); got != want {
			t.Errorf("PrefixQuery(%q) = %q, want %q", in, got, want)
		}
	}
}
