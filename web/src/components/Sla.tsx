import { AlarmClock, CircleAlert, PauseCircle } from 'lucide-react'
import { useEffect, useState } from 'react'
import { fullTime } from '../lib/format'
import type { Ticket } from '../lib/types'

// Re-render every 30 s so countdowns stay true.
export function useNow(every = 30_000) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), every); return () => clearInterval(t) }, [every])
  return now
}

// "45 min", "3 h 10 min", "2 d 4 h".
export function span(ms: number): string {
  const m = Math.max(1, Math.round(Math.abs(ms) / 60_000))
  if (m < 60) return `${m} min`
  if (m < 1440) return m % 60 && m < 600 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${Math.round(m / 60)} h`
  const d = Math.floor(m / 1440), h = Math.round((m % 1440) / 60)
  return h ? `${d} d ${h} h` : `${d} d`
}

export type DueLevel = 'overdue' | 'soon' | 'ok'
export function dueState(iso: string, now: number): { level: DueLevel; text: string } {
  const ms = new Date(iso).getTime() - now
  if (ms <= 0) return { level: 'overdue', text: `overdue by ${span(ms)}` }
  return { level: ms < 2 * 3600_000 ? 'soon' : 'ok', text: `due in ${span(ms)}` }
}

const tone: Record<DueLevel, string> = {
  overdue: 'border-red-200 bg-red-50 text-red-800',
  soon: 'border-amber-200 bg-amber-50 text-amber-900',
  ok: 'border-zinc-200 bg-white text-zinc-700',
}

function Row({ label, iso, now }: { label: string; iso: string; now: number }) {
  const s = dueState(iso, now)
  return (
    <div className={`flex items-start gap-2 rounded-md border px-2.5 py-1.5 ${tone[s.level]}`} data-sla-row={label}>
      <AlarmClock size={13} className="mt-0.5 shrink-0" />
      <span className="min-w-0">
        <span className="block font-medium">{label} {s.text}</span>
        <span className="block text-[11px] opacity-75">{fullTime(iso)}</span>
      </span>
    </div>
  )
}

// The SLA block at the top of a ticket's fields: response and resolution
// due times with live countdowns, paused state, missed targets, policy.
export function SlaBlock({ t }: { t: Ticket }) {
  const now = useNow()
  const open = t.status === 'new' || t.status === 'open'
  const waiting = t.status === 'pending' || t.status === 'snoozed'
  return (
    <div className="space-y-1.5 text-xs" aria-label="SLA">
      {t.sla_due_at && <Row label={t.first_response ? 'First response' : 'Next response'} iso={t.sla_due_at} now={now} />}
      {t.resolution_due && <Row label="Resolution" iso={t.resolution_due} now={now} />}
      {t.sla_paused && waiting && (
        <p className="flex items-center gap-1.5 rounded-md border border-violet-200 bg-violet-50 px-2.5 py-1.5 text-violet-800"><PauseCircle size={13} />SLA paused while waiting on them</p>
      )}
      {(t.response_breached || t.resolution_breached) && (
        <p className="flex flex-wrap items-center gap-1.5 text-red-700">
          <CircleAlert size={13} />
          {[t.response_breached && 'Response target missed', t.resolution_breached && 'Resolution target missed'].filter(Boolean).join(' · ')}
        </p>
      )}
      {open && !t.sla_due_at && !t.resolution_due && (
        <p className="text-zinc-500" title="SLA clocks run for people's mail that arrived after the mailbox was connected">
          {t.automated ? 'No SLA clock: automated mail is not timed' : t.sla_policy_id ? 'No SLA clock: mail from before the mailbox was connected' : 'No SLA policy matches this ticket'}
        </p>
      )}
      {t.sla_policy_name && <p className="text-[11px] text-zinc-400">SLA policy: {t.sla_policy_name}</p>}
    </div>
  )
}

// The nearest running due time of a ticket (for cards and the list pane).
export function nearestDue(t: Ticket): { iso: string; what: string } | null {
  if (t.status !== 'new' && t.status !== 'open') return null
  const items = [t.sla_due_at && { iso: t.sla_due_at, what: t.first_response ? 'First response' : 'Response' }, t.resolution_due && { iso: t.resolution_due, what: 'Resolution' }]
    .filter(Boolean) as { iso: string; what: string }[]
  items.sort((a, b) => a.iso.localeCompare(b.iso))
  return items[0] ?? null
}
