package helpdesk

import (
	"bytes"
	"regexp"
	"strings"

	"github.com/microcosm-cc/bluemonday"
	"github.com/yuin/goldmark"
	"github.com/yuin/goldmark/extension"
	"github.com/yuin/goldmark/renderer/html"
)

// What an agent writes in the reply box is Markdown (bold, italics, links,
// lists, quotes, code) entered through the editor's toolbar. It becomes the
// HTML part of the email; the plain-text part keeps the words readable
// without the markup. Text the agent did not write (a forwarded email, the
// signature, customer notices) is never read as Markdown.

var mailMD = goldmark.New(
	goldmark.WithExtensions(extension.Strikethrough, extension.Linkify),
	goldmark.WithRendererOptions(html.WithHardWraps()), // a new line in the box is a new line in the email
)

var mailPolicy = func() *bluemonday.Policy {
	p := bluemonday.NewPolicy()
	p.AllowElements("p", "br", "strong", "em", "del", "ul", "ol", "li", "blockquote", "code", "pre", "h1", "h2", "h3", "h4", "hr")
	p.AllowAttrs("href").OnElements("a")
	p.AllowURLSchemes("http", "https", "mailto")
	p.RequireParseableURLs(true)
	p.AddTargetBlankToFullyQualifiedLinks(true)
	p.RequireNoFollowOnLinks(false)
	return p
}()

// Email clients ignore <style>; each element gets its look inline.
var mailStyles = strings.NewReplacer(
	"<p>", `<p style="margin:0 0 12px">`,
	"<ul>", `<ul style="margin:0 0 12px;padding-left:24px">`,
	"<ol>", `<ol style="margin:0 0 12px;padding-left:24px">`,
	"<blockquote>", `<blockquote style="margin:0 0 12px;padding:0 0 0 12px;border-left:3px solid #d4d4d8;color:#52525b">`,
	"<pre>", `<pre style="margin:0 0 12px;padding:8px 10px;background:#f4f4f5;border-radius:6px;white-space:pre-wrap">`,
	"<code>", `<code style="font-family:Menlo,Consolas,monospace;font-size:13px;background:#f4f4f5;padding:1px 4px;border-radius:4px">`,
	"<h1>", `<h1 style="font-size:20px;margin:0 0 12px">`,
	"<h2>", `<h2 style="font-size:18px;margin:0 0 12px">`,
	"<h3>", `<h3 style="font-size:16px;margin:0 0 12px">`,
	"<a ", `<a style="color:#4f46e5" `,
)

// wikiRe: [[page]] / [[issue:WD-3|label]] links from knowledge articles point
// inside workdesk; a customer gets the words only.
var wikiRe = regexp.MustCompile(`\[\[(?:[a-z]+:)?([^\[\]|\n]+)(?:\|([^\[\]\n]*))?\]\]`)

func unwiki(s string) string {
	return wikiRe.ReplaceAllStringFunc(s, func(m string) string {
		p := wikiRe.FindStringSubmatch(m)
		if strings.TrimSpace(p[2]) != "" {
			return p[2]
		}
		return p[1]
	})
}

// markdownHTML renders an agent's Markdown as the inner HTML of an email.
func markdownHTML(md string) string {
	var buf bytes.Buffer
	// "<" is always a character the agent typed, never HTML: raw HTML would
	// be dropped with the rest of its paragraph.
	src := strings.ReplaceAll(unwiki(md), "<", "&lt;")
	if err := mailMD.Convert([]byte(src), &buf); err != nil {
		return textBlock(md)
	}
	return mailStyles.Replace(strings.TrimSpace(mailPolicy.Sanitize(buf.String())))
}

var (
	mdLinkRe   = regexp.MustCompile(`\[([^\]\n]*)\]\(([^)\s]+)\)`)
	mdStrongRe = regexp.MustCompile(`(\*\*|__)(\S(?:.*?\S)?)(\*\*|__)`)
	mdEmRe     = regexp.MustCompile(`(^|[\s(])\*(\S(?:[^*\n]*\S)?)\*`)
	mdStrikeRe = regexp.MustCompile(`~~(\S(?:.*?\S)?)~~`)
	mdCodeRe   = regexp.MustCompile("`([^`\n]+)`")
	mdHeadRe   = regexp.MustCompile(`(?m)^#{1,6}\s+`)
)

// markdownText is the plain-text part: the same words without the markup,
// links written out as "text (address)".
func markdownText(md string) string {
	t := unwiki(md)
	t = mdLinkRe.ReplaceAllStringFunc(t, func(m string) string {
		p := mdLinkRe.FindStringSubmatch(m)
		if p[1] == "" || p[1] == p[2] || "mailto:"+p[1] == p[2] {
			return strings.TrimPrefix(p[2], "mailto:")
		}
		return p[1] + " (" + p[2] + ")"
	})
	t = mdStrongRe.ReplaceAllString(t, "$2")
	t = mdEmRe.ReplaceAllString(t, "$1$2")
	t = mdStrikeRe.ReplaceAllString(t, "$1")
	t = mdCodeRe.ReplaceAllString(t, "$1")
	t = mdHeadRe.ReplaceAllString(t, "")
	return strings.ReplaceAll(t, "```", "")
}

// textBlock is verbatim text as HTML (escaped, line breaks kept).
func textBlock(s string) string {
	var b strings.Builder
	for i, para := range strings.Split(strings.ReplaceAll(strings.TrimSpace(s), "\r\n", "\n"), "\n\n") {
		if i > 0 {
			b.WriteString("<br><br>")
		}
		b.WriteString(strings.ReplaceAll(htmlEscape(para), "\n", "<br>"))
	}
	return b.String()
}

const mailWrap = `<div style="font-family:Arial,sans-serif;font-size:14px;line-height:1.5;color:#18181b">`

// mailParts builds the plain-text and HTML parts of an email: the body (the
// agent's Markdown, or verbatim text), then a verbatim tail, then the
// mailbox signature.
func mailParts(body string, markdown bool, tail, signature string) (text, htmlBody string) {
	words := strings.TrimSpace(body)
	var b strings.Builder
	if markdown {
		text = markdownText(words)
		b.WriteString(markdownHTML(words))
	} else {
		text = words
		b.WriteString(textBlock(words))
	}
	if t := strings.TrimSpace(tail); t != "" {
		if text != "" {
			text += "\n\n"
			b.WriteString(`<div style="margin-top:12px">`)
		} else {
			b.WriteString("<div>")
		}
		text += t
		b.WriteString(textBlock(t) + "</div>")
	}
	if sig := strings.TrimSpace(signature); sig != "" {
		text += "\n\n-- \n" + sig
		b.WriteString(`<div style="margin-top:16px;color:#52525b">-- <br>` + textBlock(sig) + "</div>")
	}
	return text, mailWrap + b.String() + "</div>"
}
