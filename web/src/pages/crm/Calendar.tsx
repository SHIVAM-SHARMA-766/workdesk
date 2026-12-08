import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronLeft, ChevronRight, Copy, Rss } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { FormError } from '../../auth/AuthLayout'
import { del, get, post } from '../../lib/api'
import { relTime, ymd } from '../../lib/format'
import type { CalEvent } from '../../lib/types'

const KIND = {
  interview: 'bg-violet-100 text-violet-800 dark:bg-violet-950 dark:text-violet-200',
  follow_up: 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-200',
  due: 'bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-200',
  offer_deadline: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200',
}

export function Calendar() {
  const [month, setMonth] = useState(() => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), 1) })
  const start = new Date(month); start.setDate(1 - ((month.getDay() + 6) % 7))
  const days = Array.from({ length: 42 }, (_, i) => { const d = new Date(start); d.setDate(start.getDate() + i); return d })
  const end = new Date(days[41]); end.setDate(end.getDate() + 1)
  const events = useQuery({
    queryKey: ['cal-events', start.toISOString()],
    queryFn: () => get<{ items: CalEvent[] }>(`/api/calendar/events?from=${encodeURIComponent(start.toISOString())}&to=${encodeURIComponent(end.toISOString())}`),
  })
  const byDay = new Map<string, CalEvent[]>()
  for (const e of events.data?.items ?? []) {
    const k = e.all_day ? e.start.slice(0, 10) : ymd(new Date(e.start))
    byDay.set(k, [...(byDay.get(k) ?? []), e])
  }
  const today = ymd()
  return (
    <div className="grid gap-4 px-3 py-3 md:px-6 lg:grid-cols-[1fr_18rem]">
      <div>
        <div className="mb-3 flex items-center gap-2">
          <button className="btn-ghost p-1.5" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))} aria-label="Previous month"><ChevronLeft size={16} /></button>
          <h2 className="w-40 text-center font-semibold">{month.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}</h2>
          <button className="btn-ghost p-1.5" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))} aria-label="Next month"><ChevronRight size={16} /></button>
          <div className="ml-auto hidden gap-2 text-[11px] sm:flex">{Object.entries({ interview: 'Interview', follow_up: 'Follow-up', due: 'Issue due', offer_deadline: 'Offer deadline' }).map(([k, l]) => <span key={k} className={`rounded px-1.5 ${KIND[k as keyof typeof KIND]}`}>{l}</span>)}</div>
        </div>
        {/* Phones: agenda */}
        <div className="space-y-1 md:hidden">
          {[...byDay.entries()].filter(([k]) => k.slice(0, 7) === ymd(month).slice(0, 7)).sort(([a], [b]) => a.localeCompare(b)).map(([k, evs]) => (
            <div key={k} className="card p-2">
              <p className={`mb-1 text-xs font-medium ${k === today ? 'text-brand-600' : 'text-zinc-500'}`}>{new Date(k + 'T00:00:00').toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })}</p>
              {evs.map((e) => (
                <Link key={e.uid} to={e.href} className={`mb-1 block rounded px-2 py-1.5 text-sm ${KIND[e.kind]}`}>
                  {!e.all_day && <b>{new Date(e.start).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })} </b>}{e.title}
                </Link>
              ))}
            </div>
          ))}
          {events.isSuccess && ![...byDay.keys()].some((k) => k.slice(0, 7) === ymd(month).slice(0, 7)) && <p className="py-6 text-center text-sm text-zinc-500">Nothing scheduled this month.</p>}
        </div>
        <div className="card hidden grid-cols-7 overflow-hidden text-xs md:grid">
          {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => <div key={d} className="border-b border-zinc-200 bg-zinc-50 px-2 py-1.5 font-medium text-zinc-500 dark:border-zinc-800 dark:bg-zinc-900">{d}</div>)}
          {days.map((d) => {
            const k = ymd(d)
            return (
              <div key={k} className={`min-h-24 border-b border-r border-zinc-100 p-1 dark:border-zinc-800 ${d.getMonth() === month.getMonth() ? '' : 'bg-zinc-50/60 dark:bg-zinc-900/40'}`}>
                <div className={`mb-1 text-right ${k === today ? 'font-bold text-brand-600' : 'text-zinc-500'}`}>{d.getDate()}</div>
                {(byDay.get(k) ?? []).map((e) => (
                  <Link key={e.uid} to={e.href} title={e.title} className={`mb-0.5 block truncate rounded px-1 py-0.5 ${KIND[e.kind]}`}>
                    {!e.all_day && <b>{new Date(e.start).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })} </b>}{e.title}
                  </Link>
                ))}
              </div>
            )
          })}
        </div>
      </div>
      <FeedPanel />
    </div>
  )
}

export function FeedPanel() {
  const qc = useQueryClient()
  const status = useQuery({ queryKey: ['cal-feed'], queryFn: () => get<{ active: boolean; created_at: string | null; last_used_at: string | null }>('/api/calendar/feed') })
  const [url, setUrl] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const rotate = useMutation({ mutationFn: () => post<{ url: string }>('/api/calendar/feed'), onSuccess: (r) => { setUrl(r.url); qc.invalidateQueries({ queryKey: ['cal-feed'] }) } })
  const revoke = useMutation({ mutationFn: () => del('/api/calendar/feed'), onSuccess: () => { setUrl(null); qc.invalidateQueries({ queryKey: ['cal-feed'] }) } })
  const s = status.data
  return (
    <aside className="card h-fit p-4 text-sm">
      <h3 className="flex items-center gap-2 font-semibold"><Rss size={15} />Calendar feed</h3>
      <p className="mt-1 text-xs text-zinc-500">Subscribe in Google Calendar (Other calendars → From URL). Interviews get a 30-minute reminder. Google refreshes every few hours.</p>
      {s?.active && !url && <p className="mt-3 text-xs">Active since {new Date(s.created_at!).toLocaleDateString()}{s.last_used_at ? `, last fetched ${relTime(s.last_used_at)} ago` : ', not fetched yet'}.</p>}
      {url && (
        <div className="mt-3 rounded-lg bg-emerald-50 p-2 dark:bg-emerald-950/40">
          <p className="mb-1 text-xs text-emerald-800 dark:text-emerald-200">Copy it now; it won't be shown again. Anyone with it can read your schedule.</p>
          <input className="input font-mono text-[11px]" readOnly value={url} onFocus={(e) => e.target.select()} />
          <button className="btn-ghost mt-1 py-1 text-xs" onClick={() => { navigator.clipboard.writeText(url); setCopied(true) }}><Copy size={12} />{copied ? 'Copied' : 'Copy'}</button>
        </div>
      )}
      <div className="mt-3 flex gap-2">
        <button className="btn-primary py-1.5" onClick={() => (!s?.active || confirm('Create a new link? The old one stops working.')) && rotate.mutate()}>{s?.active ? 'New link' : 'Create link'}</button>
        {s?.active && <button className="btn-ghost py-1.5 text-red-600" onClick={() => confirm('Turn off the feed?') && revoke.mutate()}>Turn off</button>}
      </div>
      <FormError error={rotate.error || revoke.error} />
    </aside>
  )
}
