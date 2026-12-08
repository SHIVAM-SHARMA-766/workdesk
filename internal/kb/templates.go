package kb

import (
	"strings"
	"time"
)

type Template struct {
	Key         string `json:"key"`
	Name        string `json:"name"`
	Description string `json:"description"`
	Body        string `json:"body"`
}

// {{title}} and {{date}} are filled at creation.
var templates = []Template{
	{"runbook", "Runbook", "Steps to operate or recover a system", `# {{title}}

**Owner:** · **Last verified:** {{date}}

## When to use
What alert, symptom or request triggers this runbook.

## Prerequisites
- Access needed
- Tools

## Steps
1. Check …
   ` + "```bash\n   # command\n   ```" + `
2. …

## Verify
How to confirm it worked.

## Rollback
How to undo.

## Related
<!-- Link pages with [[Page title]], work with [[ticket:12]] or [[issue:WD-3]]. -->
`},
	{"postmortem", "Postmortem", "Blameless incident review", `# {{title}}

**Date:** {{date}} · **Severity:** · **Duration:**

## Summary
One paragraph: what happened, impact, how it was fixed.

## Impact
Who/what was affected and for how long.

## Timeline (IST)
| Time | Event |
|------|-------|
|      | Detected |
|      | Mitigated |
|      | Resolved |

## Root cause

## What went well

## What went wrong

## Action items
- [ ] …
<!-- Track each action as an issue and mention it here, e.g. [[issue:WD-3]]. -->
`},
	{"adr", "ADR", "Architecture decision record", `# {{title}}

**Status:** Proposed · **Date:** {{date}}

## Context
What forces are at play; what problem needs a decision.

## Options considered
1. **Option A** — pros / cons
2. **Option B** — pros / cons

## Decision
We will …

## Consequences
What becomes easier, what becomes harder, what we must watch.
`},
	{"interview", "Interview notes", "One interview round", `# {{title}}

**Company:** · **Role:** · **Round:** · **Date:** {{date}}
**Interviewer(s):**

## Questions asked
1. Q:
   - My answer:
   - Better answer:

## Things they cared about

## My questions to them

## How it went / next steps
- [ ] Send thank-you note
- [ ] Follow up on
`},
	{"meeting", "Meeting notes", "Agenda, notes, decisions, actions", `# {{title}}

**Date:** {{date}} · **Attendees:**

## Agenda
1.

## Notes

## Decisions

## Action items
- [ ]
`},
	{"article", "KB article", "Problem and solution, e.g. from a ticket", `# {{title}}

## Problem

## Cause

## Solution

## Applies to
`},
}

var dailyTemplate = `## Plan
- [ ]

## Log

## Learned

## Tomorrow
`

func templateByKey(key string) (Template, bool) {
	for _, t := range templates {
		if t.Key == key {
			return t, true
		}
	}
	return Template{}, false
}

func (t Template) render(title string, now time.Time) string {
	return strings.NewReplacer("{{title}}", title, "{{date}}", now.Format("2006-01-02")).Replace(t.Body)
}
