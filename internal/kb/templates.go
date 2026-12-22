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
	// Group: "help" for answers to customers' questions, "team" for internal docs.
	Group string `json:"group"`
}

// {{title}} and {{date}} are filled at creation. Help-centre templates come first.
var templates = []Template{
	{"howto", "How-to", "Steps to get something done", `# {{title}}

A sentence on what this helps with.

## Before you start
- What the customer needs (plan, permission, details)

## Steps
1. Go to …
2. Choose …
3. …

## Didn't work?
What to check next, or how to reach us.
`, "help"},
	{"article", "Troubleshooting", "A problem, its cause and the fix", `# {{title}}

## Problem
What the customer sees.

## Cause

## Solution

## Applies to
`, "help"},
	{"faq", "FAQ", "Short questions with short answers", `# {{title}}

### Question one?
Answer.

### Question two?
Answer.
`, "help"},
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
<!-- Link pages with [[Page title]], work with [[ticket:12]] or [[task:WD-3]]. -->
`, "team"},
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
<!-- Track each action as a task and mention it here, e.g. [[task:WD-3]]. -->
`, "team"},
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
`, "team"},
	{"company", "Company profile", "What a company needs, who is who, research with sources", `# {{title}}

**Updated:** {{date}} · **Website:** · **Where:**

## At a glance
What they do, how big they are, what stage they are at.

## What they need
- Must have:
- Nice to have:
- Timeline or deadline:

## People
| Name | Role | Notes |
|------|------|-------|
|      |      |       |

## Research
What we found, newest first. Say where each point comes from.

## Open questions
- 

## Next steps
- [ ] 

## Sources
- 
`, "team"},
	{"meeting", "Meeting notes", "Agenda, notes, decisions, actions", `# {{title}}

**Date:** {{date}} · **Attendees:**

## Agenda
1.

## Notes

## Decisions

## Action items
- [ ]
`, "team"},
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
