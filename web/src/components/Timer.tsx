import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Clock, Play, Plus, Square, Trash2 } from 'lucide-react'
import { useEffect, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { FormError } from '../auth/AuthLayout'
import { del, get, post } from '../lib/api'
import { minutes, ymd } from '../lib/format'
import type { TimeEntry } from '../lib/types'

function useRunning() {
  return useQuery({
    queryKey: ['timer'],
    queryFn: () => get<{ entry: TimeEntry | null }>('/api/time/running'),
    refetchInterval: 60_000,
  })
}

function elapsed(since: string, now: number): string {
  const s = Math.max(0, Math.floor((now - new Date(since).getTime()) / 1000))
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60
  const p = (n: number) => String(n).padStart(2, '0')
  return h ? `${h}:${p(m)}:${p(sec)}` : `${m}:${p(sec)}`
}

function useTick(on: boolean) {
  const [now, setNow] = useState(Date.now())
  useEffect(() => {
    if (!on) return
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [on])
  return now
}

function useInvalidateTime() {
  const qc = useQueryClient()
  return () => {
    qc.invalidateQueries({ queryKey: ['timer'] })
    qc.invalidateQueries({ queryKey: ['time'] })
  }
}

// Sidebar badge for the one running timer.
export function RunningTimer({ compact, mini }: { compact?: boolean; mini?: boolean }) {
  const run = useRunning()
  const e = run.data?.entry
  const now = useTick(!!e)
  const inv = useInvalidateTime()
  const stop = useMutation({ mutationFn: () => post('/api/time/stop'), onSuccess: inv })
  if (!e) return null
  if (mini) {
    return (
      <Link to={e.link ?? '#'} title={`${e.label} · ${elapsed(e.started_at, now)}`}
        className="mx-auto mb-2 flex w-11 flex-col items-center gap-0.5 rounded-md bg-emerald-50 py-1.5 text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-200">
        <span className="h-2 w-2 animate-pulse rounded-full bg-emerald-500" />
        <span className="font-mono text-[9px] tabular-nums">{elapsed(e.started_at, now)}</span>
      </Link>
    )
  }
  if (compact) {
    return (
      <div className="flex items-center gap-1.5 rounded-full bg-emerald-50 py-1 pl-2 pr-1 text-xs text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-200">
        <span className="h-2 w-2 shrink-0 animate-pulse rounded-full bg-emerald-500" />
        <Link to={e.link ?? '#'} className="font-mono tabular-nums" title={e.label}>{elapsed(e.started_at, now)}</Link>
        <button className="rounded-full p-1 hover:bg-emerald-200/60 dark:hover:bg-emerald-900" aria-label="Stop timer" onClick={() => stop.mutate()}><Square size={11} /></button>
      </div>
    )
  }
  return (
    <div className="mx-3 mb-2 flex items-center gap-2 rounded-md bg-emerald-50 px-2 py-1.5 text-xs text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-200">
      <span className="h-2 w-2 shrink-0 animate-pulse rounded-full bg-emerald-500" />
      <Link to={e.link ?? '#'} className="min-w-0 flex-1 truncate hover:underline" title={e.label}>{e.label}</Link>
      <span className="font-mono tabular-nums">{elapsed(e.started_at, now)}</span>
      <button className="rounded p-0.5 hover:bg-emerald-200/60 dark:hover:bg-emerald-900" aria-label="Stop timer" onClick={() => stop.mutate()}>
        <Square size={12} />
      </button>
    </div>
  )
}

// Time panel for a ticket or issue: start/stop, manual entry, history.
export function TimePanel({ type, id }: { type: 'ticket' | 'issue'; id: number }) {
  const run = useRunning()
  const list = useQuery({
    queryKey: ['time', type, id],
    queryFn: () => get<{ items: TimeEntry[]; total_minutes: number }>(`/api/time?entity_type=${type}&entity_id=${id}`),
  })
  const inv = useInvalidateTime()
  const mine = run.data?.entry && run.data.entry.entity_type === type && run.data.entry.entity_id === id
  const now = useTick(!!mine)
  const start = useMutation({ mutationFn: () => post('/api/time/start', { entity_type: type, entity_id: id }), onSuccess: inv })
  const stop = useMutation({ mutationFn: () => post('/api/time/stop'), onSuccess: inv })
  const remove = useMutation({ mutationFn: (eid: number) => del(`/api/time/${eid}`), onSuccess: inv })
  const [adding, setAdding] = useState(false)
  const [mins, setMins] = useState('30')
  const [on, setOn] = useState(ymd())
  const [note, setNote] = useState('')
  const add = useMutation({
    mutationFn: () => post('/api/time', { entity_type: type, entity_id: id, minutes: parseDuration(mins), on, note }),
    onSuccess: () => { setAdding(false); setNote(''); inv() },
  })
  const submit = (e: FormEvent) => { e.preventDefault(); add.mutate() }

  return (
    <div>
      <div className="flex flex-wrap items-center gap-2">
        {mine ? (
          <button className="btn py-1 bg-emerald-600 text-white hover:bg-emerald-700" onClick={() => stop.mutate()}>
            <Square size={13} />Stop {elapsed(run.data!.entry!.started_at, now)}
          </button>
        ) : (
          <button className="btn-ghost whitespace-nowrap py-1" onClick={() => start.mutate()}><Play size={13} />Start timer</button>
        )}
        <button className="btn-ghost whitespace-nowrap py-1" onClick={() => setAdding((v) => !v)}><Plus size={13} />Log time</button>
        <span className="ml-auto flex items-center gap-1 whitespace-nowrap text-xs text-zinc-500"><Clock size={12} />{minutes(list.data?.total_minutes ?? 0)} total</span>
      </div>
      {adding && (
        <form onSubmit={submit} className="mt-2 flex flex-wrap items-center gap-2">
          <input className="input w-24 py-1" placeholder="1h 30m" value={mins} onChange={(e) => setMins(e.target.value)} aria-label="Duration" />
          <input className="input w-36 py-1" type="date" max={ymd()} value={on} onChange={(e) => setOn(e.target.value)} aria-label="Date" />
          <input className="input flex-1 py-1" placeholder="Note (optional)" value={note} onChange={(e) => setNote(e.target.value)} />
          <button className="btn-primary py-1" disabled={add.isPending || !parseDuration(mins)}>Add</button>
        </form>
      )}
      <FormError error={add.error || start.error} />
      {(list.data?.items.length ?? 0) > 0 && (
        <ul className="mt-2 space-y-1 text-xs text-zinc-600 dark:text-zinc-400">
          {list.data!.items.slice(0, 8).map((e) => (
            <li key={e.id} className="group flex items-center gap-2">
              <span className="w-14 font-mono tabular-nums">{e.ended_at ? minutes(e.minutes) : 'running'}</span>
              <span>{new Date(e.started_at).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}</span>
              <span className="truncate text-zinc-400">{e.note}</span>
              {e.ended_at && (
                <button className="ml-auto hidden text-zinc-400 hover:text-red-600 group-hover:block" aria-label="Delete entry" onClick={() => remove.mutate(e.id)}>
                  <Trash2 size={12} />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

// "90", "1h", "1h 30m", "1.5h", "45m" -> minutes
export function parseDuration(s: string): number {
  const t = s.trim().toLowerCase()
  if (/^\d+$/.test(t)) return Number(t)
  let total = 0
  const h = t.match(/(\d+(?:\.\d+)?)\s*h/)
  const m = t.match(/(\d+)\s*m/)
  if (h) total += Math.round(Number(h[1]) * 60)
  if (m) total += Number(m[1])
  return total
}
