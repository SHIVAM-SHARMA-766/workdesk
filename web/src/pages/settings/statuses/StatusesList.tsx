import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ArrowDown, ArrowUp, ChevronRight, Lock, Pause, Play, Plus } from 'lucide-react'
import { Link, useNavigate } from 'react-router-dom'
import { FormError } from '../../../auth/AuthLayout'
import { post } from '../../../lib/api'
import type { CustomStatus } from '../../../lib/types'
import { STATUS_LABEL, STATUS_STYLE, useCustomStatuses } from '../../tickets/shared'

export const SLA_TEXT: Record<CustomStatus['sla'], string> = { base: 'SLA as its type', pause: 'SLA paused', run: 'SLA keeps running' }

// The workflow every ticket follows, with the admin's own statuses placed
// under the built-in status each one behaves like.
export function StatusesList() {
  const qc = useQueryClient()
  const nav = useNavigate()
  const all = useCustomStatuses()
  const move = useMutation({
    mutationFn: ({ id, dir }: { id: number; dir: -1 | 1 }) => post(`/api/ticket-statuses/${id}/move`, { dir }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['ticket-statuses'] }),
  })
  const items = all.data?.items ?? []

  const builtin = (s: keyof typeof STATUS_LABEL, note: string) => (
    <li className="flex items-center gap-3 px-4 py-2.5">
      <span className={`inline-flex w-36 shrink-0 justify-center rounded-full px-2 py-0.5 text-[11px] font-medium ${STATUS_STYLE[s]}`}>{STATUS_LABEL[s]}</span>
      <span className="min-w-0 flex-1 text-xs text-zinc-500">{note}</span>
      <Lock size={12} className="shrink-0 text-zinc-300" aria-label="Built in" />
    </li>
  )
  const custom = (base: 'open' | 'pending') => {
    const list = items.filter((s) => s.base === base)
    return (
      <li className="bg-zinc-50/60 px-4 py-2" aria-label={`Statuses like ${STATUS_LABEL[base]}`}>
        {list.length === 0 && <p className="py-1 pl-[9.75rem] text-xs text-zinc-400">No statuses of yours behave like {STATUS_LABEL[base]} yet.</p>}
        <ul className="space-y-1">
          {list.map((s, i) => (
            <li key={s.id} className="flex items-center gap-3 rounded-lg bg-white px-2 py-1.5 shadow-sm ring-1 ring-zinc-200" data-status={s.id}>
              <span className="flex w-[8.5rem] shrink-0 items-center gap-0.5">
                <button className="rounded p-1 text-zinc-400 hover:bg-zinc-200 hover:text-zinc-800 disabled:opacity-30" disabled={i === 0 || move.isPending}
                  onClick={() => move.mutate({ id: s.id, dir: -1 })} aria-label={`Move ${s.name} up`}><ArrowUp size={13} /></button>
                <button className="rounded p-1 text-zinc-400 hover:bg-zinc-200 hover:text-zinc-800 disabled:opacity-30" disabled={i === list.length - 1 || move.isPending}
                  onClick={() => move.mutate({ id: s.id, dir: 1 })} aria-label={`Move ${s.name} down`}><ArrowDown size={13} /></button>
                <span className="ml-1 text-[11px] text-zinc-400">↳ {STATUS_LABEL[base]}</span>
              </span>
              <button className="flex min-w-0 flex-1 items-center gap-2 text-left" onClick={() => nav(`/settings/ticket-statuses/${s.id}`)}>
                <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: s.color }} />
                <span className="truncate text-sm font-medium text-zinc-900">{s.name}</span>
              </button>
              <span className={`hidden shrink-0 items-center gap-1 text-xs sm:flex ${s.sla === 'base' ? 'text-zinc-500' : s.sla === 'pause' ? 'text-violet-700' : 'text-amber-700'}`}>
                {s.sla === 'pause' ? <Pause size={11} /> : s.sla === 'run' ? <Play size={11} /> : null}{SLA_TEXT[s.sla]}
              </span>
              <span className="hidden w-20 shrink-0 text-right text-xs text-zinc-500 md:block">{s.tickets} ticket{s.tickets === 1 ? '' : 's'}</span>
              <Link to={`/settings/ticket-statuses/${s.id}`} aria-label={`Edit ${s.name}`} className="text-zinc-300 hover:text-zinc-600"><ChevronRight size={15} /></Link>
            </li>
          ))}
        </ul>
      </li>
    )
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-sm font-semibold">Ticket workflow <span className="font-normal text-zinc-500">· {items.length} of yours</span></h3>
        <Link to="/settings/ticket-statuses/new" className="btn-primary"><Plus size={15} />New status</Link>
      </div>
      {all.isPending && <p className="text-sm text-zinc-500">Loading…</p>}
      <ol className="card divide-y divide-zinc-100" aria-label="Ticket statuses">
        {builtin('new', 'A ticket nobody has touched yet.')}
        {builtin('open', 'Being worked on. SLA clocks run.')}
        {custom('open')}
        {builtin('pending', 'Waiting for the customer. SLA pauses if the policy says so; their reply reopens it.')}
        {custom('pending')}
        {builtin('snoozed', 'Out of the way until a set time.')}
        {builtin('resolved', 'Done. The customer can still reply to reopen it.')}
        {builtin('closed', 'Done for good.')}
      </ol>
      <p className="text-xs text-zinc-500">
        Your statuses show on tickets, in the list, filters, rules and scenarios. Each one counts as its type for views, reports and
        customer emails; a customer reply or any move to another built-in status leaves it.
      </p>
      <FormError error={move.error} />
    </div>
  )
}
