import { useQuery } from '@tanstack/react-query'
import { CalendarDays, ShieldAlert } from 'lucide-react'
import { Link } from 'react-router-dom'
import { useMe } from '../auth/useMe'
import { useAccess } from '../lib/access'
import { get } from '../lib/api'
import { ymd } from '../lib/format'
import type { ActivityEvent, CalEvent, Issue, Ticket } from '../lib/types'
import { Page } from './Page'

function greeting() {
  const h = new Date().getHours()
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'
}

export function Home() {
  const { data: me } = useMe()
  const { can, readOnly } = useAccess()
  const activity = useQuery({
    queryKey: ['activity', 'recent'],
    queryFn: () => get<{ items: ActivityEvent[] }>('/api/activity?limit=15'),
  })
  const due = useQuery({
    queryKey: ['issues-due'],
    queryFn: () => get<{ items: Issue[] }>(`/api/issues?open=1&due_to=${ymd()}&limit=50`),
    enabled: can('boards'),
  })
  const upcoming = useQuery({ queryKey: ['crm-upcoming'], queryFn: () => get<{ items: CalEvent[] }>('/api/crm/upcoming'), enabled: can('contacts') })
  const nextInterview = upcoming.data?.items.find((e) => e.kind === 'interview')
  const myTickets = useQuery({ queryKey: ['tickets', 'mine-home'], queryFn: () => get<{ items: Ticket[]; total: number }>('/api/tickets?view=mine&limit=6'), enabled: can('tickets') })
  const myTasks = useQuery({ queryKey: ['issues-mine'], queryFn: () => get<{ items: Issue[] }>('/api/issues?assignee=me&open=1&limit=50'), enabled: can('boards') })
  const counts = useQuery({ queryKey: ['ticket-counts'], queryFn: () => get<Record<string, number>>('/api/tickets/counts'), enabled: can('tickets') })
  const lowCodes = (me?.recovery_codes_remaining ?? 10) <= 3

  return (
    <Page title={greeting()} actions={can('journal') && !readOnly && <Link to="/kb" onClick={async (e) => { e.preventDefault(); const p = await get<{ id: number }>('/api/kb/daily'); window.history.pushState({}, '', `/kb/${p.id}`); window.dispatchEvent(new PopStateEvent('popstate')) }} className="btn-ghost"><CalendarDays size={15} />Today's log</Link>}>
      {lowCodes && (
        <Link to="/settings/security" className="mb-6 flex items-center gap-3 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          <ShieldAlert size={18} />
          Only {me?.recovery_codes_remaining} recovery codes left. Generate a new set in Settings.
        </Link>
      )}
      <div className="grid gap-4 md:grid-cols-3">
        <Link to="/tickets" className="card p-4 hover:border-brand-500">
          <p className="text-xs font-medium uppercase tracking-wide text-zinc-500">Open conversations</p>
          <p className="mt-2 text-2xl font-semibold">{counts.data?.inbox ?? '—'}</p>
          <p className="mt-1 text-xs text-zinc-500">{counts.data ? `${counts.data.pending} waiting on them · ${counts.data.snoozed} snoozed` : 'Loading…'}</p>
        </Link>
        <Link to="/boards" className="card p-4 hover:border-brand-500">
          <p className="text-xs font-medium uppercase tracking-wide text-zinc-500">Due today or overdue</p>
          <p className="mt-2 text-2xl font-semibold">{due.data?.items.length ?? '—'}</p>
          <p className="mt-1 truncate text-xs text-zinc-500">{due.data?.items.slice(0, 2).map((i) => i.key).join(', ') || 'Nothing due'}</p>
        </Link>
        <Link to="/contacts/calendar" className="card p-4 hover:border-brand-500">
          <p className="text-xs font-medium uppercase tracking-wide text-zinc-500">Upcoming interviews</p>
          <p className="mt-2 text-2xl font-semibold">{upcoming.data ? upcoming.data.items.filter((e) => e.kind === 'interview').length : '—'}</p>
          <p className="mt-1 truncate text-xs text-zinc-500">{nextInterview ? `Next: ${new Date(nextInterview.start).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' })}` : 'Next 14 days'}</p>
        </Link>
      </div>
      {(can('tickets') || can('boards')) && (
        <section aria-label="Assigned to me">
          <h2 className="mb-3 mt-8 flex items-center gap-2 text-sm font-semibold">Assigned to me</h2>
          <div className="grid gap-4 md:grid-cols-2">
            {can('tickets') && (
              <div className="card overflow-hidden">
                <div className="flex items-center justify-between border-b border-zinc-100 px-4 py-2.5">
                  <span className="text-xs font-medium uppercase tracking-wide text-zinc-500">Tickets · {myTickets.data?.total ?? '…'}</span>
                  <Link to="/tickets?view=mine" className="text-xs text-brand-600 hover:underline">Open the view</Link>
                </div>
                {myTickets.data?.items.length === 0 && <p className="px-4 py-4 text-sm text-zinc-500">No tickets on you. <Link to="/tickets?view=unassigned" className="text-brand-600 hover:underline">Pick one up</Link></p>}
                {myTickets.data?.items.map((t) => (
                  <Link key={t.id} to={`/tickets/${t.id}`} className="flex items-center gap-2 border-b border-zinc-50 px-4 py-2 text-sm last:border-0 hover:bg-zinc-50">
                    <span className="truncate">{t.subject || '(no subject)'}</span>
                    <span className="ml-auto shrink-0 font-mono text-[11px] text-zinc-400">#{t.id}</span>
                  </Link>
                ))}
              </div>
            )}
            {can('boards') && (
              <div className="card overflow-hidden">
                <div className="flex items-center justify-between border-b border-zinc-100 px-4 py-2.5">
                  <span className="text-xs font-medium uppercase tracking-wide text-zinc-500">Open tasks · {myTasks.data?.items.length ?? '…'}</span>
                  <Link to="/boards" className="text-xs text-brand-600 hover:underline">Boards</Link>
                </div>
                {myTasks.data?.items.length === 0 && <p className="px-4 py-4 text-sm text-zinc-500">No open tasks on you.</p>}
                {myTasks.data?.items.slice(0, 6).map((i) => (
                  <Link key={i.id} to={`/tasks/${i.key}`} className="flex items-center gap-2 border-b border-zinc-50 px-4 py-2 text-sm last:border-0 hover:bg-zinc-50">
                    <span className="shrink-0 font-mono text-[11px] text-zinc-400">{i.key}</span>
                    <span className="truncate">{i.title}</span>
                    {i.due_date && <span className="ml-auto shrink-0 text-[11px] text-zinc-500">due {i.due_date}</span>}
                  </Link>
                ))}
              </div>
            )}
          </div>
        </section>
      )}
      {(upcoming.data?.items.length ?? 0) > 0 && (
        <>
          <h2 className="mb-3 mt-8 text-sm font-semibold">Coming up</h2>
          <div className="card divide-y divide-zinc-100">
            {upcoming.data!.items.slice(0, 8).map((e) => (
              <Link key={e.uid} to={e.href} className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm hover:bg-zinc-50">
                <span className={`truncate ${e.title.includes('overdue') ? 'text-amber-700' : ''}`}>{e.title}</span>
                <time className="shrink-0 text-xs text-zinc-500" dateTime={e.start}>{new Date(e.start).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}</time>
              </Link>
            ))}
          </div>
        </>
      )}
      <h2 className="mb-3 mt-8 text-sm font-semibold">Recent activity</h2>
      <div className="card divide-y divide-zinc-100">
        {activity.data?.items.length === 0 && <p className="p-4 text-sm text-zinc-500">Nothing yet.</p>}
        {activity.data?.items.map((e) => (
          <div key={e.id} className="flex items-center justify-between px-4 py-2.5 text-sm">
            <span><span className="text-zinc-500">{e.entity_type}</span> · {e.action.replaceAll('_', ' ')}{e.actor_name && <span className="text-zinc-500"> · {e.actor_name}</span>}</span>
            <time className="text-xs text-zinc-500" dateTime={e.at}>{new Date(e.at).toLocaleString()}</time>
          </div>
        ))}
      </div>
    </Page>
  )
}
