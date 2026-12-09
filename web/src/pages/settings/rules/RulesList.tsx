import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowDown, ArrowUp, Copy, Pencil, Play, Plus, Trash2, Zap } from 'lucide-react'
import { useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { FormError } from '../../../auth/AuthLayout'
import { ConfirmButton } from '../../../components/ConfirmButton'
import { del, get, patch, post } from '../../../lib/api'
import { ago } from '../../../lib/format'
import type { Mailbox, Rule, RuleTrigger } from '../../../lib/types'
import { describeAction, describeCondition, describeEvent, PERFORMERS, TEMPLATES, TRIGGERS } from './ruleMeta'
import { useRuleNames } from './RuleParts'

// The rules list: order, summary, on/off, stats and row actions. Creating
// and editing happen on their own page (/settings/rules/new, /:id).
export function RulesList() {
  const qc = useQueryClient()
  const rules = useQuery({ queryKey: ['rules'], queryFn: () => get<{ items: Rule[] }>('/api/automation-rules') })
  const mbs = useQuery({ queryKey: ['mailboxes'], queryFn: () => get<{ items: Mailbox[] }>('/api/mailboxes') })
  const { names } = useRuleNames()
  const [params, setParams] = useSearchParams()
  const tp = params.get('trigger')
  const trigger: RuleTrigger = tp === 'update' || tp === 'time' ? tp : 'email'
  const refresh = () => qc.invalidateQueries({ queryKey: ['rules'] })
  const [notes, setNotes] = useState<Record<number, string>>({})
  const note = (id: number, text: string) => setNotes((m) => ({ ...m, [id]: text }))

  const toggle = useMutation({ mutationFn: (r: Rule) => patch(`/api/automation-rules/${r.id}`, { ...r, enabled: !r.enabled }), onSuccess: refresh })
  const remove = useMutation({ mutationFn: (id: number) => del(`/api/automation-rules/${id}`), onSuccess: refresh })
  const duplicate = useMutation({
    mutationFn: (r: Rule) => post<Rule>('/api/automation-rules', { name: `${r.name} (copy)`.slice(0, 100), enabled: false, position: r.position + 1, mailbox_id: r.mailbox_id, match_any: r.match_any, conditions: r.conditions, actions: r.actions, stop: r.stop, trigger: r.trigger, events: r.events, performer: r.performer }),
    onSuccess: (c) => { refresh(); note(c.id, 'Copy created, switched off. Edit it, then turn it on.') },
  })
  const run = useMutation({
    mutationFn: (r: Rule) => post<{ matched: number }>(`/api/automation-rules/${r.id}/run`, { open_only: false }).then((x) => ({ r, n: x.matched })),
    onSuccess: ({ r, n }) => {
      note(r.id, n === 0 ? 'Ran on existing tickets: none matched.' : `Ran on existing tickets: ${n} changed.`)
      refresh(); ['tickets', 'project-counts', 'ticket-groups'].forEach((k) => qc.invalidateQueries({ queryKey: [k] }))
    },
  })
  // Order matters (top to bottom), so moving a rule renumbers the list.
  const move = useMutation({
    mutationFn: async ({ from, to }: { from: number; to: number }) => {
      const list = [...items]
      const [r] = list.splice(from, 1)
      list.splice(to, 0, r)
      for (const [i, x] of list.entries()) if (x.position !== i) await patch(`/api/automation-rules/${x.id}`, { ...x, position: i })
    },
    onSuccess: refresh,
  })

  const all = rules.data?.items ?? []
  const items = all.filter((r) => (r.trigger ?? 'email') === trigger)
  const meta = TRIGGERS.find((t) => t.key === trigger)!
  const templates = TEMPLATES.map((t, i) => ({ ...t, i })).filter((t) => (t.rule.trigger ?? 'email') === trigger)
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-1 border-b border-zinc-200" role="tablist" aria-label="Rule triggers">
        {TRIGGERS.map((t) => {
          const n = all.filter((r) => (r.trigger ?? 'email') === t.key).length
          return (
            <button key={t.key} role="tab" aria-selected={t.key === trigger} onClick={() => setParams(t.key === 'email' ? {} : { trigger: t.key }, { replace: true })}
              className={`-mb-px flex items-center gap-1.5 border-b-2 px-3 py-2 text-sm ${t.key === trigger ? 'border-brand-600 font-medium text-brand-700' : 'border-transparent text-zinc-500 hover:text-zinc-800'}`}>
              {t.label}{n > 0 && <span className="rounded-full bg-zinc-100 px-1.5 text-[11px] text-zinc-600">{n}</span>}
            </button>
          )
        })}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-zinc-500">{meta.about} Top to bottom; “Stops later rules” skips the rest.</p>
        <Link to={`/settings/rules/new?trigger=${trigger}`} className="btn-primary"><Plus size={14} />New rule</Link>
      </div>
      <FormError error={toggle.error || remove.error || duplicate.error || run.error || move.error} />

      {rules.data && items.length === 0 && (
        <div className="card p-8 text-center">
          <Zap size={28} className="mx-auto text-amber-500" />
          <p className="mt-3 font-medium">No rules yet</p>
          <p className="mt-1 text-sm text-zinc-500">{trigger === 'email' ? 'Rules sort and prioritise mail as it arrives.' : trigger === 'update' ? 'Rules react when a ticket changes.' : 'Rules that keep tickets moving on their own.'} Start from a template:</p>
          <div className="mx-auto mt-5 grid max-w-xl gap-2 sm:grid-cols-2">
            {templates.map((t) => (
              <Link key={t.name} to={`/settings/rules/new?template=${t.i}`} className="rounded-lg border border-zinc-200 p-3 text-left hover:border-brand-400">
                <span className="block text-sm font-medium">{t.name}</span><span className="block text-xs text-zinc-500">{t.about}</span>
              </Link>
            ))}
          </div>
        </div>
      )}

      <ol className="space-y-2" aria-label="Automation rules">
        {items.map((r, i) => {
          const mailbox = mbs.data?.items.find((m) => m.id === r.mailbox_id)
          return (
            <li key={r.id} className={`card flex gap-3 p-4 ${r.enabled ? '' : 'bg-zinc-50/70'}`}>
              <div className="flex shrink-0 flex-col items-center gap-0.5">
                <button className="rounded p-0.5 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 disabled:opacity-20" disabled={i === 0 || move.isPending}
                  onClick={() => move.mutate({ from: i, to: i - 1 })} aria-label={`Move ${r.name} up`} title="Run earlier"><ArrowUp size={13} /></button>
                <span className="flex h-6 w-6 items-center justify-center rounded-full bg-zinc-100 text-[11px] font-semibold text-zinc-600">{i + 1}</span>
                <button className="rounded p-0.5 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 disabled:opacity-20" disabled={i === items.length - 1 || move.isPending}
                  onClick={() => move.mutate({ from: i, to: i + 1 })} aria-label={`Move ${r.name} down`} title="Run later"><ArrowDown size={13} /></button>
              </div>
              <div className={`min-w-0 flex-1 ${r.enabled ? '' : 'opacity-60'}`}>
                <div className="flex flex-wrap items-center gap-2">
                  <Link to={`/settings/rules/${r.id}`} className="font-medium hover:underline">{r.name}</Link>
                  <span className="rounded bg-zinc-100 px-1.5 py-0.5 text-[11px] text-zinc-600">{mailbox ? mailbox.email : 'All mailboxes'}</span>
                  {r.stop && <span className="rounded bg-amber-50 px-1.5 py-0.5 text-[11px] text-amber-800" title="Later rules are skipped when this one matches">Stops later rules</span>}
                  {!r.enabled && <span className="rounded bg-zinc-200 px-1.5 py-0.5 text-[11px] text-zinc-600">Off</span>}
                </div>
                {r.trigger === 'update' && (
                  <p className="mt-1.5 text-sm text-zinc-600"><span className="font-medium text-zinc-500">When</span> {r.events.map((e) => describeEvent(e, names)).join(' or ')}{r.performer !== 'any' ? `, by ${PERFORMERS.find((p) => p[0] === r.performer)?.[1].toLowerCase()}` : ''}</p>
                )}
                {r.trigger === 'time' && <p className="mt-1.5 text-sm text-zinc-600"><span className="font-medium text-zinc-500">Every 5 minutes</span>, for open tickets</p>}
                {r.conditions.length > 0 && (
                  <p className={`${r.trigger === 'email' ? 'mt-1.5' : ''} text-sm text-zinc-600`}>
                    <span className="font-medium text-zinc-500">{r.trigger === 'email' ? 'When' : r.trigger === 'update' ? 'If' : 'where'}</span> {r.conditions.map((c) => describeCondition(c, names)).join(r.match_any ? ' or ' : ' and ')}
                  </p>
                )}
                <p className="text-sm text-zinc-600"><span className="font-medium text-zinc-500">Then</span> {r.actions.map((a) => describeAction(a, names)).join(', ')}</p>
                <p className="mt-1.5 text-xs text-zinc-400">{r.hits} {r.trigger === 'email' ? 'match' : 'run'}{r.hits === 1 ? '' : r.trigger === 'email' ? 'es' : 's'}{r.last_hit_at ? ` · last ${ago(r.last_hit_at)}` : ' · never matched yet'}</p>
                {notes[r.id] && <p className="mt-1.5 text-xs font-medium text-emerald-700" role="status">{notes[r.id]}</p>}
              </div>
              <div className="flex shrink-0 flex-col items-end gap-1.5 sm:flex-row sm:items-start">
                <label className="flex cursor-pointer items-center gap-2 text-xs text-zinc-500" title={r.enabled ? 'Turn off' : 'Turn on'}>
                  <input type="checkbox" className="peer sr-only" checked={r.enabled} onChange={() => toggle.mutate(r)} aria-label={`${r.name} on`} />
                  <span className="relative h-5 w-9 rounded-full bg-zinc-300 transition-colors after:absolute after:left-0.5 after:top-0.5 after:h-4 after:w-4 after:rounded-full after:bg-white after:transition-transform peer-checked:bg-emerald-500 peer-checked:after:translate-x-4 peer-focus-visible:ring-2 peer-focus-visible:ring-brand-400" />
                </label>
                <div className="flex items-center">
                  <Link to={`/settings/rules/${r.id}`} className="btn-ghost p-1.5" aria-label={`Edit ${r.name}`} title="Edit"><Pencil size={14} /></Link>
                  <button className="btn-ghost p-1.5" onClick={() => duplicate.mutate(r)} aria-label={`Duplicate ${r.name}`} title="Duplicate"><Copy size={14} /></button>
                  {r.trigger === 'email' && <ConfirmButton className="btn-ghost p-1.5" onConfirm={() => run.mutate(r)} confirmLabel="Run now?" title="Apply to tickets already here" ariaLabel={`Run ${r.name} on existing tickets`}><Play size={14} /></ConfirmButton>}
                  <ConfirmButton className="btn-ghost p-1.5 text-red-600" onConfirm={() => remove.mutate(r.id)} confirmLabel="Delete?" title="Delete" ariaLabel={`Delete ${r.name}`}><Trash2 size={14} /></ConfirmButton>
                </div>
              </div>
            </li>
          )
        })}
      </ol>
    </div>
  )
}
