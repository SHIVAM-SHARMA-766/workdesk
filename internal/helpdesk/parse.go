package helpdesk

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"io"
	"mime"
	"net/mail"
	"regexp"
	"strings"
	"time"

	_ "github.com/emersion/go-message/charset" // decode non-UTF-8 charsets
	gomail "github.com/emersion/go-message/mail"
	"github.com/microcosm-cc/bluemonday"
	"golang.org/x/net/html"
)

const (
	maxPartSize  = 25 << 20
	maxTextChars = 500_000
)

type Address struct {
	Name  string `json:"name"`
	Email string `json:"email"`
}

type Part struct {
	Filename    string
	ContentType string
	ContentID   string
	Inline      bool
	Data        []byte
}

type Parsed struct {
	MessageID string
	InReplyTo string
	Refs      []string
	From      Address
	ReplyTo   []Address
	To, Cc    []Address
	// DeliveredTo: addresses the receiving servers say it was delivered to
	// (Delivered-To, X-Original-To), lower case. They name an alias the
	// mail was Bcc'd or forwarded to.
	DeliveredTo   []string
	Subject       string
	Date          time.Time
	Text          string
	HTML          string // sanitised
	RemoteImages  bool
	AutoSubmitted bool
	Attachments   []Part
	// Unsubscribe (RFC 2369) and one-click support (RFC 8058).
	ListUnsubscribe     string
	ListUnsubscribePost bool
	// Category is the Gmail tab, filled in by sync (not from headers).
	Category string
	// Bounce is set for a delivery-failure report (DSN or a mail server's
	// "undeliverable" notice).
	Bounce *Bounce
}

// Bounce describes a failed delivery.
// It is stored on the message (as JSON) for the conversation card.
type Bounce struct {
	Recipients []string `json:"recipients"` // addresses that could not be reached
	Status     string   `json:"status"`     // enhanced status code, e.g. 5.1.1
	Reason     string   `json:"reason"`     // the server's explanation
	Permanent  bool     `json:"permanent"`  // a hard failure (5.x.x); delays are not
	Original   []string `json:"original"`   // Message-IDs of the mail that bounced
}

var msgIDRe = regexp.MustCompile(`<([^<>\s]+)>`)

// parseIDs extracts Message-IDs from a header like References/In-Reply-To.
func parseIDs(v string) []string {
	var out []string
	for _, m := range msgIDRe.FindAllStringSubmatch(v, -1) {
		out = append(out, m[1])
	}
	if len(out) == 0 {
		if t := strings.Trim(strings.TrimSpace(v), "<>"); t != "" && !strings.ContainsAny(t, " \t") {
			out = append(out, t)
		}
	}
	return out
}

func toAddrs(list []*gomail.Address) []Address {
	out := make([]Address, 0, len(list))
	for _, a := range list {
		out = append(out, Address{Name: a.Name, Email: strings.ToLower(a.Address)})
	}
	return out
}

// Parse reads a raw RFC 5322 message.
func Parse(raw []byte) (*Parsed, error) {
	r, err := gomail.CreateReader(bytes.NewReader(raw))
	if err != nil && r == nil {
		return nil, fmt.Errorf("parse message: %w", err)
	}
	h := r.Header
	p := &Parsed{}

	if ids := parseIDs(h.Get("Message-Id")); len(ids) > 0 {
		p.MessageID = ids[0]
	} else {
		sum := sha256.Sum256(raw)
		p.MessageID = "nomsgid-" + hex.EncodeToString(sum[:12]) + "@workdesk.local"
	}
	if ids := parseIDs(h.Get("In-Reply-To")); len(ids) > 0 {
		p.InReplyTo = ids[0]
	}
	p.Refs = parseIDs(h.Get("References"))
	if s, err := h.Subject(); err == nil {
		p.Subject = strings.TrimSpace(s)
	} else {
		p.Subject = h.Get("Subject")
	}
	if d, err := h.Date(); err == nil && !d.IsZero() {
		p.Date = d
	} else {
		p.Date = time.Now()
	}
	if from, err := h.AddressList("From"); err == nil && len(from) > 0 {
		p.From = toAddrs(from)[0]
	} else if raw := h.Get("From"); raw != "" {
		if a, err := mail.ParseAddress(raw); err == nil {
			p.From = Address{Name: a.Name, Email: strings.ToLower(a.Address)}
		}
	}
	if l, err := h.AddressList("Reply-To"); err == nil {
		p.ReplyTo = toAddrs(l)
	}
	if l, err := h.AddressList("To"); err == nil {
		p.To = toAddrs(l)
	}
	if l, err := h.AddressList("Cc"); err == nil {
		p.Cc = toAddrs(l)
	}
	for _, k := range []string{"Delivered-To", "X-Original-To", "X-Forwarded-To"} {
		for _, v := range h.Values(k) {
			for _, e := range strings.Split(v, ",") {
				e = strings.ToLower(strings.Trim(strings.TrimSpace(e), "<>"))
				if strings.Contains(e, "@") && len(p.DeliveredTo) < 10 {
					p.DeliveredTo = append(p.DeliveredTo, e)
				}
			}
		}
	}
	p.AutoSubmitted = isAutomated(h.Get, p.From.Email)
	if lu := strings.TrimSpace(h.Get("List-Unsubscribe")); len(lu) <= 2000 {
		p.ListUnsubscribe = lu
		p.ListUnsubscribePost = strings.Contains(strings.ToLower(h.Get("List-Unsubscribe-Post")), "list-unsubscribe=one-click")
	}

	var htmlRaw, dsnText, origHeaders string
	for {
		part, err := r.NextPart()
		if err == io.EOF {
			break
		}
		if err != nil {
			// Keep whatever was readable; a broken trailing part should not drop the mail.
			break
		}
		data, err := io.ReadAll(io.LimitReader(part.Body, maxPartSize))
		if err != nil {
			continue
		}
		// Delivery reports: the machine-readable status and the headers of the
		// mail that bounced (go-message may present either as an attachment).
		if pct, _, _ := mime.ParseMediaType(part.Header.Get("Content-Type")); pct == "message/delivery-status" || pct == "message/global-delivery-status" {
			dsnText += string(data)
			continue
		} else if pct == "text/rfc822-headers" || pct == "message/rfc822-headers" {
			origHeaders += string(data[:min(len(data), 16384)])
			continue
		} else if pct == "message/rfc822" && len(origHeaders) < 16384 {
			// Keep it as an attachment too: the agent may want the original.
			origHeaders += string(data[:min(len(data), 16384)])
		}
		switch ph := part.Header.(type) {
		case *gomail.InlineHeader:
			ct, params, _ := ph.ContentType()
			cid := strings.Trim(ph.Get("Content-Id"), "<> ")
			switch {
			case ct == "text/plain" && p.Text == "" && cid == "":
				p.Text = string(data)
			case ct == "text/html" && htmlRaw == "" && cid == "":
				htmlRaw = string(data)
			default:
				name := params["name"]
				if cid != "" || name != "" || !strings.HasPrefix(ct, "text/") {
					p.Attachments = append(p.Attachments, Part{Filename: name, ContentType: ct, ContentID: cid, Inline: cid != "", Data: data})
				}
			}
		case *gomail.AttachmentHeader:
			name, _ := ph.Filename()
			ct, _, _ := ph.ContentType()
			cid := strings.Trim(ph.Get("Content-Id"), "<> ")
			disp, _, _ := mime.ParseMediaType(ph.Get("Content-Disposition"))
			inline := cid != "" && disp != "attachment"
			p.Attachments = append(p.Attachments, Part{Filename: name, ContentType: ct, ContentID: cid, Inline: inline, Data: data})
		}
	}

	p.Bounce = detectBounce(h.Get, p, dsnText, origHeaders)

	if htmlRaw != "" {
		p.HTML, p.RemoteImages = SanitizeHTML(htmlRaw)
		if strings.TrimSpace(p.Text) == "" {
			p.Text = htmlToText(htmlRaw)
		}
	}
	p.Text = strings.ReplaceAll(p.Text, "\r\n", "\n")
	if len(p.Text) > maxTextChars {
		p.Text = p.Text[:maxTextChars]
	}
	return p, nil
}

// isAutomated flags auto-replies, bounces and bulk mail so we never answer them
// automatically (mail loops) and can file them separately.
func isAutomated(get func(string) string, from string) bool {
	if v := strings.ToLower(get("Auto-Submitted")); v != "" && v != "no" {
		return true
	}
	switch strings.ToLower(get("Precedence")) {
	case "bulk", "junk", "list", "auto_reply":
		return true
	}
	for _, k := range []string{"X-Autoreply", "X-Autorespond", "X-Auto-Response-Suppress"} {
		if get(k) != "" {
			return true
		}
	}
	if get("List-Unsubscribe") != "" || get("List-Id") != "" {
		return true
	}
	if ct, _, _ := mime.ParseMediaType(get("Content-Type")); ct == "multipart/report" {
		return true
	}
	local := strings.SplitN(from, "@", 2)[0]
	switch local {
	case "mailer-daemon", "postmaster", "noreply", "no-reply", "donotreply", "do-not-reply":
		return true
	}
	return false
}

var policy = func() *bluemonday.Policy {
	p := bluemonday.UGCPolicy()
	p.AllowURLSchemes("http", "https", "mailto", "cid")
	p.AllowAttrs("width", "height", "align", "valign", "bgcolor", "border", "cellpadding", "cellspacing", "colspan", "rowspan").
		OnElements("table", "tr", "td", "th", "tbody", "thead", "img", "div", "p", "span")
	p.AllowElements("center", "font")
	p.AllowAttrs("color", "face", "size").OnElements("font")
	p.AllowStyles("color", "background-color", "font-family", "font-size", "font-weight", "font-style",
		"text-align", "text-decoration", "line-height", "vertical-align", "white-space",
		"margin", "margin-top", "margin-bottom", "margin-left", "margin-right",
		"padding", "padding-top", "padding-bottom", "padding-left", "padding-right",
		"border", "border-top", "border-bottom", "border-left", "border-right", "border-collapse", "border-radius",
		"width", "max-width", "min-width", "height", "display").Globally()
	p.RequireNoReferrerOnLinks(true)
	p.AddTargetBlankToFullyQualifiedLinks(true)
	return p
}()

// SanitizeHTML strips anything active, then neutralises remote images (tracking
// pixels): their src moves to data-remote-src so nothing loads until asked.
func SanitizeHTML(in string) (string, bool) {
	clean := policy.Sanitize(in)
	doc, err := html.Parse(strings.NewReader(clean))
	if err != nil {
		return clean, false
	}
	remote := false
	var walk func(*html.Node)
	walk = func(n *html.Node) {
		if n.Type == html.ElementNode && n.Data == "img" {
			for i, a := range n.Attr {
				if a.Key == "src" {
					v := strings.TrimSpace(strings.ToLower(a.Val))
					if strings.HasPrefix(v, "http://") || strings.HasPrefix(v, "https://") || strings.HasPrefix(v, "//") {
						n.Attr[i].Key = "data-remote-src"
						remote = true
					}
				}
			}
		}
		for c := n.FirstChild; c != nil; c = c.NextSibling {
			walk(c)
		}
	}
	walk(doc)
	var buf bytes.Buffer
	body := findBody(doc)
	if body == nil {
		return clean, remote
	}
	for c := body.FirstChild; c != nil; c = c.NextSibling {
		_ = html.Render(&buf, c)
	}
	return buf.String(), remote
}

func findBody(n *html.Node) *html.Node {
	if n.Type == html.ElementNode && n.Data == "body" {
		return n
	}
	for c := n.FirstChild; c != nil; c = c.NextSibling {
		if b := findBody(c); b != nil {
			return b
		}
	}
	return nil
}

var blockTags = map[string]bool{"p": true, "div": true, "br": true, "tr": true, "li": true, "h1": true, "h2": true, "h3": true, "h4": true, "blockquote": true, "table": true}

func htmlToText(in string) string {
	z := html.NewTokenizer(strings.NewReader(in))
	var b strings.Builder
	skip := 0
	for {
		switch z.Next() {
		case html.ErrorToken:
			return collapse(b.String())
		case html.StartTagToken, html.SelfClosingTagToken:
			name, _ := z.TagName()
			switch string(name) {
			case "script", "style", "head", "title":
				skip++
			default:
				if blockTags[string(name)] {
					b.WriteByte('\n')
				}
			}
		case html.EndTagToken:
			name, _ := z.TagName()
			switch string(name) {
			case "script", "style", "head", "title":
				if skip > 0 {
					skip--
				}
			}
		case html.TextToken:
			if skip == 0 {
				b.Write(z.Text())
			}
		}
	}
}

var multiNL = regexp.MustCompile(`\n[ \t]*\n[\s]*`)
var multiSpace = regexp.MustCompile(`[ \t\x{00a0}]+`)

func collapse(s string) string {
	s = multiSpace.ReplaceAllString(s, " ")
	s = multiNL.ReplaceAllString(s, "\n\n")
	return strings.TrimSpace(s)
}

var (
	bounceSubjectRe = regexp.MustCompile(`(?i)(delivery status notification|undeliver|returned to sender|delivery (has )?failed|mail delivery (failed|subsystem)|failure notice|could not be delivered|delivery incomplete|message not delivered|non.?delivery)`)
	dsnFieldRe      = regexp.MustCompile(`(?im)^(Final-Recipient|Original-Recipient|Status|Diagnostic-Code|Action):\s*(.+)$`)
	emailRe         = regexp.MustCompile(`[A-Za-z0-9._%+'-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}`)
	foldRe          = regexp.MustCompile(`\r?\n[ \t]+`)
	smtpCodeRe      = regexp.MustCompile(`(?:^|\s)[245]\d\d[ -](?:[245]\.\d{1,3}\.\d{1,3}\s)?`)
	statusRe        = regexp.MustCompile(`\b([245])\.\d{1,3}\.\d{1,3}\b`)
	headerIDRe      = regexp.MustCompile(`(?im)^Message-I[Dd]:\s*(<[^<>\s]+>)`)
)

// detectBounce recognises delivery-failure reports and reads who could not
// be reached, why, and which message bounced.
func detectBounce(get func(string) string, p *Parsed, dsn, orig string) *Bounce {
	ct := strings.ToLower(get("Content-Type"))
	report := strings.Contains(ct, "multipart/report") && strings.Contains(ct, "delivery-status")
	failedHdr := strings.TrimSpace(get("X-Failed-Recipients"))
	local := strings.SplitN(p.From.Email, "@", 2)[0]
	daemon := local == "mailer-daemon" || local == "postmaster" || strings.Contains(strings.ToLower(p.From.Name), "mail delivery")
	if !report && failedHdr == "" && !(daemon && bounceSubjectRe.MatchString(p.Subject)) {
		return nil
	}
	b := &Bounce{}
	add := func(e string) {
		e = strings.ToLower(strings.Trim(strings.TrimSpace(e), "<>;,"))
		if e == "" || !strings.Contains(e, "@") || strings.HasPrefix(e, "mailer-daemon@") || strings.HasPrefix(e, "postmaster@") {
			return
		}
		for _, x := range b.Recipients {
			if x == e {
				return
			}
		}
		b.Recipients = append(b.Recipients, e)
	}
	for _, f := range strings.Split(failedHdr, ",") {
		add(f)
	}
	dsn = foldRe.ReplaceAllString(dsn, " ") // unfold continuation lines
	for _, m := range dsnFieldRe.FindAllStringSubmatch(dsn, -1) {
		v := strings.TrimSpace(m[2])
		switch strings.ToLower(m[1]) {
		case "final-recipient", "original-recipient":
			if _, addr, ok := strings.Cut(v, ";"); ok {
				add(addr)
			} else {
				add(v)
			}
		case "status":
			if b.Status == "" {
				b.Status = statusRe.FindString(v)
			}
		case "diagnostic-code":
			if b.Reason == "" {
				if _, r, ok := strings.Cut(v, ";"); ok {
					v = r
				}
				b.Reason = strings.TrimSpace(v)
			}
		}
	}
	body := p.Text
	if len(body) > 20000 {
		body = body[:20000]
	}
	if b.Status == "" {
		b.Status = statusRe.FindString(body)
	}
	if len(b.Recipients) == 0 {
		// No DSN part: take the addresses the notice talks about, minus our own.
		ours := map[string]bool{}
		for _, a := range append(append([]Address{}, p.To...), p.Cc...) {
			ours[strings.ToLower(a.Email)] = true
		}
		for _, e := range emailRe.FindAllString(body, -1) {
			if !ours[strings.ToLower(e)] {
				add(e)
			}
			if len(b.Recipients) >= 5 {
				break
			}
		}
	}
	if b.Reason == "" {
		for _, line := range strings.Split(body, "\n") {
			l := strings.TrimSpace(line)
			low := strings.ToLower(l)
			if len(l) > 12 && (strings.Contains(low, "because") || strings.Contains(low, "couldn't be found") || strings.Contains(low, "does not exist") ||
				strings.Contains(low, "no such user") || strings.Contains(low, "rejected") || statusRe.MatchString(l)) {
				b.Reason = l
				break
			}
		}
	}
	if b.Reason == "" {
		b.Reason = p.Subject
	}
	// "550-5.1.1 The account … 550-5.1.1 does not exist" → the words only.
	b.Reason = strings.Join(strings.Fields(smtpCodeRe.ReplaceAllString(b.Reason, " ")), " ")
	if b.Reason == "" {
		b.Reason = p.Subject
	}
	if r := []rune(b.Reason); len(r) > 300 {
		b.Reason = string(r[:300])
	}
	low := strings.ToLower(p.Subject + " " + b.Reason)
	delayed := strings.Contains(low, "delay") || strings.Contains(low, "temporar") || strings.Contains(low, "will retry") || strings.Contains(low, "still trying")
	b.Permanent = strings.HasPrefix(b.Status, "5") || (b.Status == "" && !delayed)
	for _, m := range headerIDRe.FindAllStringSubmatch(orig+"\n"+body, -1) {
		b.Original = append(b.Original, parseIDs(m[1])...)
	}
	return b
}
