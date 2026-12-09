package mention

import (
	"slices"
	"testing"
)

func TestMentions(t *testing.T) {
	body := "Hi [[user:7|Asha Rao]] and [[user:3|Ravi]], also [[user:7|Asha]] — not [[user:x|Bad]] or [[ticket:5]]"
	if got := IDs(body); !slices.Equal(got, []int64{7, 3}) {
		t.Fatalf("ids %v", got)
	}
	if got := Plain(body); got != "Hi @Asha Rao and @Ravi, also @Asha — not [[user:x|Bad]] or [[ticket:5]]" {
		t.Fatalf("plain %q", got)
	}
	if got := Snippet("[[user:1]] please\n\nlook at this now", 15); got != "@someone pleas…" {
		t.Fatalf("snippet %q", got)
	}
}
