package helpdesk

import (
	"strings"
	"testing"
)

func TestMailParts(t *testing.T) {
	md := "Hi **Priya**,\nsee [the guide](https://docs.acme.io/x) and *note* this:\n\n- one\n- two\n\n> quoted\n\n<script>alert(1)</script> [bad](javascript:alert(1)) [[issue:WD-3|the task]] snake_case_name"
	text, html := mailParts(md, true, "---------- Forwarded message ---------\nSubject: **not bold** [x](https://evil.io)", "Acme Support\nhttps://acme.io")
	for _, want := range []string{
		`<strong>Priya</strong>`, `Priya</strong>,<br>`, `<a style="color:#4f46e5" href="https://docs.acme.io/x"`, `<em>note</em>`,
		`<ul style=`, `<li>one</li>`, `<blockquote style=`, `the task`, `snake_case_name`, `&lt;script&gt;alert(1)&lt;/script&gt;`,
		`Subject: **not bold** [x](https://evil.io)`, // a forwarded email is never formatted
		`-- <br>Acme Support<br>https://acme.io`,
	} {
		if !strings.Contains(html, want) {
			t.Errorf("html lacks %q:\n%s", want, html)
		}
	}
	for _, bad := range []string{"<script", "javascript:", "[[issue", `href="https://evil.io"`} {
		if strings.Contains(html, bad) {
			t.Errorf("html has %q:\n%s", bad, html)
		}
	}
	for _, want := range []string{"Hi Priya,", "see the guide (https://docs.acme.io/x) and note this:", "- one", "> quoted", "the task", "snake_case_name", "Subject: **not bold**", "\n\n-- \nAcme Support"} {
		if !strings.Contains(text, want) {
			t.Errorf("text lacks %q:\n%s", want, text)
		}
	}
	// Verbatim mode (notices) keeps markup as typed and escapes HTML.
	_, plain := mailParts("Hi **{{x}}** <b>", false, "", "")
	if !strings.Contains(plain, "Hi **{{x}}** &lt;b&gt;") {
		t.Errorf("verbatim: %s", plain)
	}
}
