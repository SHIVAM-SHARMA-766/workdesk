import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ChevronLeft, ChevronRight, Plus, Trash2, Wand2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { FormError } from '../../../auth/AuthLayout'
import { ConfirmButton } from '../../../components/ConfirmButton'
import { useAccess } from '../../../lib/access'
import { del, patch, post } from '../../../lib/api'
import type { RuleAction, Scenario } from '../../../lib/types'
import { actionProblems } from '../rules/ruleMeta'
import { ActionRow, useRuleNames } from '../rules/RuleParts'
import { describeScenario, SCENARIO_TEMPLATES, useScenarios } from './ScenariosList'

interface Draft { name: string; description: string; shared: boolean; actions: RuleAction[] }

const SINGLE = ['set_status', 'set_priority', 'set_group', 'set_project']
const ASSIGN = ['assign', 'unassign', 'assign_team']

// Create or edit one scenario on its own page.
export function ScenarioEditor() {
  const { scenarioId } = useParams()
  const isNew = !scenarioId || scenarioId === 'new'
  const [params] = useSearchParams()
  const nav = useNavigate()
  const qc = useQueryClient()
  const { isAdmin } = useAccess()
  const list = useScenarios()
  const { names, people } = useRuleNames()
  const existing = isNew ? undefined : list.data?.find((s) => String(s.id) === scenarioId)
  const [d, setD] = useState<Draft | null>(null)
  const [original, setOriginal] = useState('')
  const [showErrors, setShowErrors] = useState(false)
  useEffect(() => {
    if (d) return
    let next: Draft | null = null
    if (isNew) {
      const t = params.get('template')
      const tpl = t !== null && /^\d+$/.test(t) ? SCENARIO_TEMPLATES[Number(t)] : undefined
      next = tpl ? { name: tpl.name, description: tpl.description, shared: isAdmin, actions: structuredClone(tpl.actions) }
        : { name: '', description: '', shared: isAdmin, actions: [{ type: 'set_status', value: '' }] }
    } else if (existing) {
      next = { name: existing.name, description: existing.description, shared: existing.shared, actions: structuredClone(existing.actions) }
    }
    if (next) { setD(next); setOriginal(JSON.stringify(next)) }
  }, [d, isNew, existing, params, isAdmin])

  const save = useMutation({
    mutationFn: () => isNew ? post<Scenario>('/api/scenarios', d) : patch<Scenario>(`/api/scenarios/${scenarioId}`, d),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['scenarios'] }); nav('/settings/scenarios') },
  })
  const remove = useMutation({ mutationFn: () => del(`/api/scenarios/${scenarioId}`), onSuccess: () => { qc.invalidateQueries({ queryKey: ['scenarios'] }); nav('/settings/scenarios') } })

  if (!isNew && list.isSuccess && (!existing || !existing.can_edit)) {
    return <div className="mx-auto max-w-3xl px-4 py-10 text-center"><p className="font-medium">{existing ? 'Only admins can change shared scenarios.' : 'This scenario no longer exists.'}</p><Link to="/settings/scenarios" className="mt-3 inline-block text-sm text-brand-600 hover:underline">Back to scenarios</Link></div>
  }
  if (!d) return <p className="p-8 text-sm text-zinc-500">Loading…</p>

  const set = (p: Partial<Draft>) => setD({ ...d, ...p })
  const acts = d.actions
  const problems = [
    !d.name.trim() && 'Give the scenario a name.',
    ...actionProblems(acts),
    SINGLE.some((t) => acts.filter((a) => a.type === t).length > 1) && 'Each property can be set once.',
    acts.filter((a) => ASSIGN.includes(a.type)).length > 1 && 'Pick one way to assign.',
  ].filter(Boolean) as string[]
  const dirty = JSON.stringify(d) !== original
  const trySave = () => { setShowErrors(true); if (!problems.length) save.mutate() }

  return (
    <div className="mx-auto max-w-5xl px-4 pt-5 md:px-8 md:pt-8">
      <nav className="mb-4 flex items-center gap-1 text-sm text-zinc-500" aria-label="Breadcrumb">
        <Link to="/settings" className="hover:text-zinc-900">Settings</Link><ChevronRight size={14} className="text-zinc-300" />
        <Link to="/settings/scenarios" className="flex items-center gap-0.5 hover:text-zinc-900"><ChevronLeft size={14} className="sm:hidden" />Scenarios</Link>
        <ChevronRight size={14} className="hidden text-zinc-300 sm:block" /><span className="hidden truncate text-zinc-700 sm:inline">{isNew ? 'New scenario' : existing?.name}</span>
      </nav>
      <header className="mb-6 flex items-start gap-4">
        <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-violet-50 text-violet-600"><Wand2 size={22} /></span>
        <div>
          <h1 className="text-xl font-semibold tracking-tight md:text-2xl">{isNew ? 'New scenario' : 'Edit scenario'}</h1>
          <p className="mt-1 text-sm text-zinc-500">Several changes to a ticket in one click, done as the person who runs it.</p>
        </div>
      </header>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_18rem]">
        <form className="min-w-0 space-y-5" onSubmit={(e) => { e.preventDefault(); trySave() }}>
          <section className="card space-y-4 p-5">
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label className="label" htmlFor="sc-name">Name</label>
                <input id="sc-name" className={`input ${showErrors && !d.name.trim() ? 'border-red-400' : ''}`} maxLength={80} placeholder="e.g. Escalate to L2" value={d.name} onChange={(e) => set({ name: e.target.value })} autoFocus={isNew} />
              </div>
              <div>
                <label className="label" htmlFor="sc-desc">Description <span className="font-normal text-zinc-400">(optional)</span></label>
                <input id="sc-desc" className="input" maxLength={300} placeholder="When to use it" value={d.description} onChange={(e) => set({ description: e.target.value })} />
              </div>
            </div>
            <div>
              <p className="label">Who can run it</p>
              <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Who can run it">
                {[[true, 'Everyone (shared)'], [false, 'Only me']].map(([v, l]) => (
                  <button key={String(v)} type="button" role="radio" aria-checked={d.shared === v} disabled={!isAdmin && v === true} onClick={() => set({ shared: v as boolean })}
                    className={`rounded-full border px-3 py-1 text-sm disabled:opacity-40 ${d.shared === v ? 'border-brand-500 bg-brand-50 font-medium text-brand-800' : 'border-zinc-200 hover:border-zinc-300'}`}>{l as string}</button>
                ))}
              </div>
              {!isAdmin && <p className="mt-1 text-xs text-zinc-500">Only admins make shared scenarios.</p>}
            </div>
          </section>

          <section className="card p-5">
            <h2 className="mb-4 text-sm font-semibold">Actions <span className="font-normal text-zinc-400">(in this order)</span></h2>
            <div className="space-y-3">
              {acts.map((a, i) => (
                <ActionRow key={i} a={a} i={i} where="scenario" names={names} people={people} showErrors={showErrors} canRemove={acts.length > 1}
                  onChange={(x) => set({ actions: acts.map((y, j) => (j === i ? x : y)) })} onRemove={() => set({ actions: acts.filter((_, j) => j !== i) })} />
              ))}
            </div>
            <button type="button" className="btn-ghost mt-3 py-1.5 text-sm text-brand-600" disabled={acts.length >= 15}
              onClick={() => set({ actions: [...acts, { type: 'add_tag', value: '' }] })}><Plus size={14} />Add action</button>
          </section>
        </form>

        <aside className="h-fit space-y-4 lg:sticky lg:top-6">
          <section className="card p-4 text-sm">
            <h2 className="font-semibold">In plain words</h2>
            <p className="mt-2 text-zinc-600"><b className="font-medium text-zinc-800">{d.name || 'This scenario'}</b>: {acts.length ? describeScenario(d, names) : '…'}.</p>
          </section>
          <section className="card p-4 text-sm text-zinc-600">
            <h2 className="font-semibold text-zinc-800">Good to know</h2>
            <ul className="mt-2 list-disc space-y-1 pl-4">
              <li>It runs with your permissions: a field required for resolving must be filled first (or set by the scenario).</li>
              <li>Resolving sends the customer email from Customer notifications, as doing it by hand would.</li>
              <li>Update rules see the changes, like any other change.</li>
              <li>Each run is in the ticket’s history.</li>
            </ul>
          </section>
        </aside>
      </div>

      <div className="sticky bottom-0 z-30 -mx-4 mt-6 border-t border-zinc-200 bg-white/95 backdrop-blur md:-mx-8">
        <div className="flex flex-wrap items-center gap-2 px-4 py-3 md:px-8">
          {showErrors && problems.length > 0 ? <p className="mr-auto text-sm text-red-600" role="alert">{problems[0]}{problems.length > 1 ? ` (+${problems.length - 1} more)` : ''}</p>
            : <p className="mr-auto text-xs text-zinc-500">{dirty ? 'Unsaved changes' : isNew ? '' : 'No changes'}</p>}
          {!isNew && <ConfirmButton className="btn-ghost text-red-600" onConfirm={() => remove.mutate()} confirmLabel="Delete this scenario?"><Trash2 size={14} />Delete</ConfirmButton>}
          {dirty ? <ConfirmButton className="btn-ghost" onConfirm={() => nav('/settings/scenarios')} confirmLabel="Discard changes?">Cancel</ConfirmButton>
            : <Link to="/settings/scenarios" className="btn-ghost">Cancel</Link>}
          <button type="button" className="btn-primary" onClick={trySave} disabled={save.isPending}>{save.isPending ? 'Saving…' : isNew ? 'Create scenario' : 'Save changes'}</button>
        </div>
        <div className="px-4 pb-2 md:px-8"><FormError error={save.error || remove.error} /></div>
      </div>
    </div>
  )
}
