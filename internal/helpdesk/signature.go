package helpdesk

import (
	"context"
	"errors"
	"regexp"
	"strings"

	"github.com/jackc/pgx/v5"

	"github.com/SHIVAM-SHARMA-766/workdesk/internal/core/access"
)

// maxSignature caps a mailbox or personal signature, in characters.
const maxSignature = 2000

// Placeholders a mailbox signature may use.
const (
	phAgentName = "{{agent.name}}"
	phAgentSig  = "{{agent.signature}}"
)

// sender is the person an email goes out for. Automatic mail (notices,
// unsubscribe confirmations) has none and carries the mailbox signature only.
type sender struct{ name, signature string }

// senderOf loads the signed-in person; nil when nobody is (background work).
func (s *Service) senderOf(ctx context.Context) (*sender, error) {
	uid := access.User(ctx)
	if uid == 0 {
		return nil, nil
	}
	var x sender
	err := s.DB.QueryRow(ctx, `SELECT name, signature FROM users WHERE id=$1`, uid).Scan(&x.name, &x.signature)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	return &x, err
}

var blankRuns = regexp.MustCompile(`\n{3,}`)

// signatureFor builds the signature under an email: the sender's own
// signature (unless the mailbox turns those off), then the mailbox one.
// The mailbox signature may place it with {{agent.signature}} and name the
// sender with {{agent.name}}; a line left empty by a placeholder is dropped.
func signatureFor(mb *Mailbox, who *sender) string {
	name, own := "", ""
	if who != nil {
		name = strings.TrimSpace(who.name)
		if mb == nil || mb.AgentSignatures {
			own = strings.TrimSpace(who.signature)
		}
	}
	tpl := ""
	if mb != nil {
		tpl = strings.TrimSpace(strings.ReplaceAll(mb.Signature, "\r\n", "\n"))
	}
	placed := strings.Contains(tpl, phAgentSig)
	var lines []string
	for _, line := range strings.Split(tpl, "\n") {
		had := strings.Contains(line, phAgentSig) || strings.Contains(line, phAgentName)
		line = strings.ReplaceAll(line, phAgentSig, own)
		line = strings.ReplaceAll(line, phAgentName, name)
		if had && strings.TrimSpace(line) == "" {
			continue
		}
		lines = append(lines, strings.TrimRight(line, " \t"))
	}
	out := strings.Join(lines, "\n")
	if !placed && own != "" {
		out = own + "\n\n" + out
	}
	return strings.TrimSpace(blankRuns.ReplaceAllString(out, "\n\n"))
}

// SignaturePreview is the signature the signed-in person's replies from mb
// would carry; own, when given, stands in for their saved signature.
func (s *Service) SignaturePreview(ctx context.Context, mb *Mailbox, own *string) (string, error) {
	who, err := s.senderOf(ctx)
	if err != nil {
		return "", err
	}
	if own != nil {
		if who == nil {
			who = &sender{}
		}
		who.signature = *own
	}
	return signatureFor(mb, who), nil
}
