import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Copy, Pencil, Plus, Trash2, Wand2 } from 'lucide-react'
import { Link } from 'react-router-dom'
import { FormError } from '../../../auth/AuthLayout'
import { ConfirmButton } from '../../../components/ConfirmButton'
import { useAccess } from '../../../lib/access'
import { del, get, post } from '../../../lib/api'
import { ago } from '../../../lib/format'
import type { RuleAction, Scenario } from '../../../lib/types'
import { describeAction } from '../rules/ruleMeta'
import { useRuleNames } from '../rules/RuleParts'

export function useScenarios() {
  return useQuery({ queryKey: ['scenarios'], queryFn: () => get<{ items: Scenario[] }>('/api/scenarios').then((r) => r.items), staleTime: 30_000 })
}

// Starting points; values the team must choose are left empty.
export const SCENARIO_TEMPLATES: { name: string; description: string; actions: RuleAction[] }[] = [
  { name: 'Take it', description: 'Assign to me and mark open', actions: [{ type: 'assign', value: 'me' }, { type: 'set_status', value: 'open' }] },
  { name: 'Waiting on the customer', description: 'Set waiting, leave a note', actions: [{ type: 'set_status', value: 'pending' }, { type: 'add_note', value: '', text: 'Asked {{requester.first_name}} for details; waiting.' }] },
  { name: 'Escalate', description: 'Urgent, to a team, the team hears about it', actions: [{ type: 'set_priority', value: 'urgent' }, { type: 'unassign', value: '' }, { type: 'assign_team', value: '' }, { type: 'notify', value: 'team', text: '#{{ticket.id}} was escalated.' }] },
  { name: 'Close as duplicate', description: 'Tag and close', actions: [{ type: 'add_tag', value: '' }, { type: 'set_status', value: 'closed' }] },
]

export const describeScenario = (s: { actions: RuleAction[] }, names: Parameters<typeof describeAction>[1]) => s.actions.map((a) => describeAction(a, names)).join(', ')

// Scenarios: shared ones (admins) and your own, each on its own edit page.
export function ScenariosList() {
  const qc = useQueryClient()
  const list = useScenarios()
  const { names } = useRuleNames()
  const { readOnly } = useAccess()
  const refresh = () => qc.invalidateQueries({ queryKey: ['scenarios'] })
  const remove = useMutation({ mutationFn: (id: number) => del(`/api/scenarios/${id}`), onSuccess: refresh })
  const copy = useMutation({
    mutationFn: (s: Scenario) => post<Scenario>('/api/scenarios', { name: `${s.name} (copy)`.slice(0, 80), description: s.description, actions: s.actions, shared: false }),
    onSuccess: refresh,
  })
  const items = list.data ?? []
  const shared = items.filter((s) => s.shared)
  const mine = items.filter((s) => s.mine)

  const section = (title: string, hint: string, rows: Scenario[]) => (
    <section aria-label={title}>
      <h2 className="text-sm font-semibold">{title} <span className="font-normal text-zinc-400">· {rows.length}</span></h2>
      <p className="mb-2 text-xs text-zinc-500">{hint}</p>
      {rows.length === 0 ? <p className="rounded-lg border border-dashed border-zinc-300 px-3 py-3 text-sm text-zinc-500">None yet.</p> : (
        <ul className="space-y-2">
          {rows.map((s) => (
            <li key={s.id} className="card flex gap-3 p-4">
              <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-violet-50 text-violet-600"><Wand2 size={15} /></span>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  {s.can_edit ? <Link to={`/settings/scenarios/${s.id}`} className="font-medium hover:underline">{s.name}</Link> : <span className="font-medium">{s.name}</span>}
                  {s.description && <span className="text-sm text-zinc-500">{s.description}</span>}
                </div>
                <p className="mt-1 text-sm text-zinc-600">{describeScenario(s, names)}</p>
                <p className="mt-1 text-xs text-zinc-400">{s.uses ? `Used ${s.uses} time${s.uses === 1 ? '' : 's'}${s.last_used_at ? ` · last ${ago(s.last_used_at)}` : ''}` : 'Not used yet'}</p>
              </div>
              <div className="flex shrink-0 items-start">
                {s.can_edit && <Link to={`/settings/scenarios/${s.id}`} className="btn-ghost p-1.5" aria-label={`Edit ${s.name}`} title="Edit"><Pencil size={14} /></Link>}
                {!readOnly && <button className="btn-ghost p-1.5" onClick={() => copy.mutate(s)} aria-label={`Copy ${s.name} to my scenarios`} title="Copy to my scenarios"><Copy size={14} /></button>}
                {s.can_edit && <ConfirmButton className="btn-ghost p-1.5 text-red-600" onConfirm={() => remove.mutate(s.id)} confirmLabel="Delete?" title="Delete" ariaLabel={`Delete ${s.name}`}><Trash2 size={14} /></ConfirmButton>}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  )

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-zinc-500">Run one from the Scenarios button on a ticket, or on many tickets from the list.</p>
        {!readOnly && <Link to="/settings/scenarios/new" className="btn-primary"><Plus size={14} />New scenario</Link>}
      </div>
      <FormError error={remove.error || copy.error} />
      {list.data && items.length === 0 && (
        <div className="card p-8 text-center">
          <Wand2 size={28} className="mx-auto text-violet-500" />
          <p className="mt-3 font-medium">No scenarios yet</p>
          <p className="mt-1 text-sm text-zinc-500">Bundle the clicks you repeat into one. Start from one of these:</p>
          <div className="mx-auto mt-5 grid max-w-xl gap-2 sm:grid-cols-2">
            {SCENARIO_TEMPLATES.map((t, i) => (
              <Link key={t.name} to={`/settings/scenarios/new?template=${i}`} className="rounded-lg border border-zinc-200 p-3 text-left hover:border-brand-400">
                <span className="block text-sm font-medium">{t.name}</span><span className="block text-xs text-zinc-500">{t.description}</span>
              </Link>
            ))}
          </div>
        </div>
      )}
      {items.length > 0 && (
        <>
          {section('Shared', 'Everyone can run these; admins change them.', shared)}
          {section('Mine', 'Only you see these.', mine)}
        </>
      )}
    </div>
  )
}
