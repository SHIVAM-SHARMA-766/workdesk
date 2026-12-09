// Package mention finds @mentions in notes and comments and tells the
// people mentioned. A mention is written as [[user:7|Asha Rao]] (the editor
// inserts it from the @ picker); the name is only for display.
package mention

import (
	"regexp"
	"slices"
	"strconv"
	"strings"
)

var tokenRe = regexp.MustCompile(`\[\[user:(\d+)(?:\|([^\[\]\n]{0,120}))?\]\]`)

// IDs returns the distinct people mentioned, in order of first mention.
func IDs(body string) []int64 {
	var out []int64
	for _, m := range tokenRe.FindAllStringSubmatch(body, 50) {
		if id, err := strconv.ParseInt(m[1], 10, 64); err == nil && id > 0 && !slices.Contains(out, id) {
			out = append(out, id)
		}
	}
	return out
}

// Plain turns tokens into "@Name" for emails and notification text.
func Plain(body string) string {
	return tokenRe.ReplaceAllStringFunc(body, func(s string) string {
		m := tokenRe.FindStringSubmatch(s)
		if name := strings.TrimSpace(m[2]); name != "" {
			return "@" + name
		}
		return "@someone"
	})
}

// Snippet is a short plain excerpt for a notification.
func Snippet(body string, n int) string {
	s := strings.Join(strings.Fields(Plain(body)), " ")
	if r := []rune(s); len(r) > n {
		return string(r[:n-1]) + "…"
	}
	return s
}
