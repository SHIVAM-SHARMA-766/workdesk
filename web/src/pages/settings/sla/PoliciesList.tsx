import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowDown, ArrowUp, Bell, ChevronRight, Clock, Plus, Siren } from 'lucide-react'
import { Link, useNavigate } from 'react-router-dom'
import { FormError } from '../../../auth/AuthLayout'
import { get, patch, post } from '../../../lib/api'
import { useFields } from '../../../lib/fields'
import type { BusinessCalendar, SlaPolicy } from '../../../lib/types'
import { useGroups, useProjectCounts } from '../../tickets/shared'
import { minutesText } from './DurationInput'

export const PRIORITY_ORDER = ['urgent', 'high', 'normal', 'low'] as const
export const PRIORITY_NAME: Record<string, string> = { urgent: 'Urgent', high: 'High', normal: 'Normal', low: 'Low' }

export function usePolicies() {
  return useQuery({ queryKey: ['sla-policies'], queryFn: () => get<{ items: SlaPolicy[] }>('/api/sla-policies').then((r) => r.items) })
}
export function useCalendars() {
  return useQuery({ queryKey: ['business-hours'], queryFn: () => get<{ items: BusinessCalendar[] }>('/api/business-hours').then((r) => r.items) })
}

// Plain-English conditions: "Projects: Acme · Type: Incident".
export function useConditionText() {
  const projects = useProjectCounts()
  const groups = useGroups()
  const typeField = (useFields().data ?? []).find((f) => f.system_key === 'type')
  return (p: SlaPolicy) => {
    if (p.is_default) return 'Every ticket no other policy covers'
    const parts: string[] = []
    if (p.project_ids) parts.push(`Projects: ${p.project_ids.map((id) => projects.data?.items.find((x) => x.project_id === id)?.name ?? '…').join(', ')}`)
    if (p.group_ids) parts.push(`Groups: ${p.group_ids.map((id) => groups.data?.items.find((x) => x.id === id)?.name ?? '…').join(', ')}`)
    if (p.type_ids) parts.push(`Type: ${p.type_ids.map((id) => typeField?.choices.find((c) => c.id === id)?.label ?? id).join(', ')}`)
    return parts.join(' · ')
  }
}

export function PoliciesList() {
  const qc = useQueryClient()
  const nav = useNavigate()
  const policies = usePolicies()
  const calendars = useCalendars()
  const conditions = useConditionText()
  const refresh = () => { qc.invalidateQueries({ queryKey: ['sla-policies'] }); qc.invalidateQueries({ queryKey: ['tickets'] }) }
  const move = useMutation({ mutationFn: ({ id, dir }: { id: number; dir: -1 | 1 }) => post(`/api/sla-policies/${id}/move`, { dir }), onSuccess: refresh })
  const toggle = useMutation({ mutationFn: ({ id, active }: { id: number; active: boolean }) => patch(`/api/sla-policies/${id}`, { active }), onSuccess: refresh })
  const list = policies.data ?? []
  const ordered = list.filter((p) => !p.is_default)

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-zinc-600">A ticket gets the <b>first</b> active policy that matches it, top to bottom; the default catches the rest.</p>
        <Link to="/settings/sla-policies/new" className="btn-primary"><Plus size={15} />New policy</Link>
      </div>
      {policies.isPending && <p className="text-sm text-zinc-500">Loading…</p>}
      <ol className="space-y-3">
        {list.map((p) => {
          const idx = ordered.findIndex((x) => x.id === p.id)
          const cal = calendars.data?.find((c) => c.id === p.calendar_id)
          return (
            <li key={p.id} className={`card overflow-hidden ${p.active ? '' : 'opacity-60'}`} data-policy={p.id}>
              <div className="flex items-start gap-3 p-4">
                {!p.is_default ? (
                  <span className="flex flex-col">
                    <button className="rounded p-0.5 text-zinc-400 hover:bg-zinc-100 disabled:opacity-30" disabled={idx === 0 || move.isPending}
                      onClick={() => move.mutate({ id: p.id, dir: -1 })} aria-label={`Move ${p.name} up`}><ArrowUp size={14} /></button>
                    <button className="rounded p-0.5 text-zinc-400 hover:bg-zinc-100 disabled:opacity-30" disabled={idx === ordered.length - 1 || move.isPending}
                      onClick={() => move.mutate({ id: p.id, dir: 1 })} aria-label={`Move ${p.name} down`}><ArrowDown size={14} /></button>
                  </span>
                ) : <span className="w-[22px]" />}
                <button className="min-w-0 flex-1 text-left" onClick={() => nav(`/settings/sla-policies/${p.id}`)}>
                  <span className="flex flex-wrap items-center gap-2 text-sm font-semibold text-zinc-900">
                    {p.name}
                    {p.is_default && <span className="rounded bg-zinc-100 px-1.5 text-[10px] font-medium text-zinc-500">Default</span>}
                    {!p.active && <span className="rounded bg-zinc-200 px-1.5 text-[10px] font-medium text-zinc-600">Off</span>}
                  </span>
                  <span className="mt-0.5 block text-xs text-zinc-600">{conditions(p)}</span>
                  <span className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-zinc-500">
                    <span className="flex items-center gap-1"><Clock size={11} />{cal ? (cal.all_day ? 'Around the clock' : cal.name) : '…'}</span>
                    {p.remind_before > 0 && <span className="flex items-center gap-1"><Bell size={11} />Reminder {minutesText(p.remind_before)} before</span>}
                    {(p.escalations.response.length + p.escalations.resolution.length) > 0 && <span className="flex items-center gap-1"><Siren size={11} />{p.escalations.response.length + p.escalations.resolution.length} escalation level{p.escalations.response.length + p.escalations.resolution.length === 1 ? '' : 's'}</span>}
                    <span>{p.open_tickets} open ticket{p.open_tickets === 1 ? '' : 's'}</span>
                  </span>
                </button>
                {!p.is_default && (
                  <label className="flex shrink-0 cursor-pointer items-center gap-2 text-xs text-zinc-500" title={p.active ? 'Turn off' : 'Turn on'}>
                    <input type="checkbox" role="switch" className="peer sr-only" checked={p.active} onChange={(e) => toggle.mutate({ id: p.id, active: e.target.checked })} aria-label={`${p.name} on`} />
                    <span className="relative h-5 w-9 rounded-full bg-zinc-300 transition-colors after:absolute after:left-0.5 after:top-0.5 after:h-4 after:w-4 after:rounded-full after:bg-white after:shadow after:transition-transform peer-checked:bg-brand-600 peer-checked:after:translate-x-4" />
                  </label>
                )}
                <Link to={`/settings/sla-policies/${p.id}`} className="text-zinc-300 hover:text-zinc-600" aria-label={`Edit ${p.name}`}><ChevronRight size={16} /></Link>
              </div>
              <table className="w-full border-t border-zinc-100 text-xs">
                <thead className="bg-zinc-50 text-[10px] uppercase tracking-wide text-zinc-500">
                  <tr><th className="px-4 py-1.5 text-left font-semibold">Priority</th><th className="px-2 text-left font-semibold">First response</th><th className="hidden px-2 text-left font-semibold sm:table-cell">Next response</th><th className="px-2 text-left font-semibold">Resolution</th><th className="hidden px-2 text-left font-semibold sm:table-cell">Hours</th></tr>
                </thead>
                <tbody>
                  {PRIORITY_ORDER.map((k) => {
                    const tg = p.targets[k]
                    return (
                      <tr key={k} className="border-t border-zinc-50">
                        <td className="px-4 py-1.5 font-medium text-zinc-700">{PRIORITY_NAME[k]}</td>
                        <td className="px-2 text-zinc-700">{minutesText(tg.first)}</td>
                        <td className="hidden px-2 text-zinc-700 sm:table-cell">{minutesText(tg.next)}</td>
                        <td className="px-2 text-zinc-700">{minutesText(tg.resolve)}</td>
                        <td className="hidden px-2 text-zinc-500 sm:table-cell" title={tg.business && cal?.all_day ? 'This schedule is open 24×7, so business hours count every hour' : undefined}>{tg.business ? (cal?.all_day ? 'Business (24×7)' : 'Business') : 'Calendar'}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </li>
          )
        })}
      </ol>
      <FormError error={move.error ?? toggle.error} />
    </div>
  )
}
