package helpdesk

import "time"

// First-response targets per priority. The clock starts when an inbound
// message arrives with no response pending and stops when we reply (from
// workdesk or from Gmail) or the ticket is resolved, closed or marked spam.
// Automated mail (newsletters, bounces) never gets an SLA.
var slaTargets = map[string]time.Duration{
	"urgent": 1 * time.Hour,
	"high":   4 * time.Hour,
	"normal": 24 * time.Hour,
	"low":    72 * time.Hour,
}

func slaTarget(priority string) time.Duration {
	if d, ok := slaTargets[priority]; ok {
		return d
	}
	return slaTargets["normal"]
}

// slaIntervalSQL renders the targets as a SQL CASE over a priority column, so
// recalculation happens in one UPDATE.
const slaIntervalSQL = `CASE %s WHEN 'urgent' THEN interval '1 hour' WHEN 'high' THEN interval '4 hours'
	WHEN 'low' THEN interval '72 hours' ELSE interval '24 hours' END`
