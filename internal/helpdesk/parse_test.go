package helpdesk

import (
	"strings"
	"testing"
)

const sampleMultipart = "From: \"Asha Rao\" <Asha@Example.com>\r\n" +
	"To: me@gmail.com\r\n" +
	"Cc: Ops <ops@example.com>\r\n" +
	"Subject: =?UTF-8?B?SW50ZXJ2aWV3IOKAkyBuZXh0IHN0ZXBz?=\r\n" +
	"Date: Mon, 07 Dec 2026 10:00:00 +0530\r\n" +
	"Message-ID: <abc123@mail.example.com>\r\n" +
	"In-Reply-To: <root@mail.example.com>\r\n" +
	"References: <root@mail.example.com> <mid@mail.example.com>\r\n" +
	"MIME-Version: 1.0\r\n" +
	"Content-Type: multipart/mixed; boundary=\"B1\"\r\n" +
	"\r\n" +
	"--B1\r\n" +
	"Content-Type: multipart/alternative; boundary=\"B2\"\r\n" +
	"\r\n" +
	"--B2\r\n" +
	"Content-Type: text/plain; charset=utf-8\r\n" +
	"\r\n" +
	"Hi, round two is on Friday.\r\n" +
	"--B2\r\n" +
	"Content-Type: text/html; charset=utf-8\r\n" +
	"\r\n" +
	"<p style=\"color:red;position:fixed\">Hi, <b>round two</b> is on Friday.</p>" +
	"<script>alert(1)</script><img src=\"https://track.example.com/p.gif\"><img src=\"cid:logo1\">" +
	"<a href=\"javascript:alert(1)\">x</a><a href=\"https://example.com\">site</a>\r\n" +
	"--B2--\r\n" +
	"--B1\r\n" +
	"Content-Type: application/pdf; name=\"jd.pdf\"\r\n" +
	"Content-Disposition: attachment; filename=\"jd.pdf\"\r\n" +
	"Content-Transfer-Encoding: base64\r\n" +
	"\r\n" +
	"JVBERi0xLjQK\r\n" +
	"--B1--\r\n"

func TestParseMultipart(t *testing.T) {
	p, err := Parse([]byte(sampleMultipart))
	if err != nil {
		t.Fatal(err)
	}
	if p.MessageID != "abc123@mail.example.com" || p.InReplyTo != "root@mail.example.com" || len(p.Refs) != 2 {
		t.Fatalf("ids: %q %q %v", p.MessageID, p.InReplyTo, p.Refs)
	}
	if p.Subject != "Interview – next steps" {
		t.Fatalf("subject %q", p.Subject)
	}
	if p.From.Email != "asha@example.com" || p.From.Name != "Asha Rao" || len(p.Cc) != 1 {
		t.Fatalf("addrs %+v %+v", p.From, p.Cc)
	}
	if !strings.Contains(p.Text, "round two is on Friday") {
		t.Fatalf("text %q", p.Text)
	}
	for _, bad := range []string{"<script", "javascript:", "position", ` src="https://track`} {
		if strings.Contains(p.HTML, bad) {
			t.Fatalf("sanitised html still has %q: %s", bad, p.HTML)
		}
	}
	for _, good := range []string{"color: red", "<b>round two</b>", `data-remote-src="https://track.example.com/p.gif"`, `src="cid:logo1"`, `target="_blank"`} {
		if !strings.Contains(p.HTML, good) {
			t.Fatalf("sanitised html lost %q: %s", good, p.HTML)
		}
	}
	if !p.RemoteImages {
		t.Fatal("remote image not flagged")
	}
	if len(p.Attachments) != 1 || p.Attachments[0].Filename != "jd.pdf" || string(p.Attachments[0].Data) != "%PDF-1.4\n" {
		t.Fatalf("attachments %+v", p.Attachments)
	}
	if p.AutoSubmitted {
		t.Fatal("human mail flagged automated")
	}
}

func TestParseAutomatedAndMissingID(t *testing.T) {
	raw := "From: MAILER-DAEMON@gmail.com\r\nSubject: Delivery Status Notification\r\nAuto-Submitted: auto-replied\r\n\r\nUndeliverable"
	p, err := Parse([]byte(raw))
	if err != nil {
		t.Fatal(err)
	}
	if !p.AutoSubmitted {
		t.Fatal("bounce not flagged")
	}
	if !strings.HasPrefix(p.MessageID, "nomsgid-") {
		t.Fatalf("synthetic id %q", p.MessageID)
	}
	p2, _ := Parse([]byte(raw))
	if p2.MessageID != p.MessageID {
		t.Fatal("synthetic id must be stable for dedupe")
	}
}

func TestHTMLOnlyGetsText(t *testing.T) {
	raw := "From: a@b.com\r\nContent-Type: text/html\r\n\r\n<html><head><style>p{}</style></head><body><p>Hello</p><p>World&nbsp;!</p></body></html>"
	p, err := Parse([]byte(raw))
	if err != nil {
		t.Fatal(err)
	}
	if p.Text != "Hello\nWorld !" {
		t.Fatalf("%q", p.Text)
	}
}
