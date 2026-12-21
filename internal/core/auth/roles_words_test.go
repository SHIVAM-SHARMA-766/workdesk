package auth

import (
	"os"
	"regexp"
	"slices"
	"testing"
)

// The browser has its own list with labels; the two must name the same keys
// with the same rules.
func TestPermissionsMatchTheWeb(t *testing.T) {
	src, err := os.ReadFile("../../../web/src/lib/permissions.ts")
	if err != nil {
		t.Skip("web sources not here")
	}
	flag := func(line, f string) bool { return regexp.MustCompile(`\b` + f + `: true`).MatchString(line) }
	var keys []string
	for _, m := range regexp.MustCompile(`(?m)^  \{ key: '([a-z_]+)',(?: module: '([a-z]+)',)?(.*)$`).FindAllStringSubmatch(string(src), -1) {
		keys = append(keys, m[1])
		d, ok := findPerm(m[1])
		if !ok {
			t.Errorf("the web lists %s, the server does not", m[1])
			continue
		}
		if d.module != m[2] || d.manage != flag(m[3], "manage") || d.read != flag(m[3], "read") || d.whole != flag(m[3], "whole") {
			t.Errorf("%s differs: server %+v, web %s", m[1], d, m[0])
		}
	}
	for _, d := range permDefs {
		if !slices.Contains(keys, d.key) {
			t.Errorf("the web has no words for %s", d.key)
		}
	}
}
