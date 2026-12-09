import { useTeams } from '../../../lib/team'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowDown, ArrowUp, Copy, Pencil, Play, Plus, Trash2, Zap } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { FormError } from '../../../auth/AuthLayout'
import { ConfirmButton } from '../../../components/ConfirmButton'
import { del, get, patch, post } from '../../../lib/api'
import { ago } from '../../../lib/format'
import type { Mailbox, Rule, Tag } from '../../../lib/types'
import { useGroups, useProjectCounts } from '../../tickets/shared'
import { useFields } from '../../../lib/fields'
import { describeAction, describeCondition, TEMPLATES } from './ruleMeta'

// The rules list: order, summary, on/off, stats and row actions. Creating
// and editing happen on their own page (/settings/rules/new, /:id).
export function RulesList() {
  const qc = useQueryClient()
  const rules = useQuery({ queryKey: ['rules'], queryFn: () => get<{ items: Rule[] }>('/api/automation-rules') })
  const tags = useQuery({ queryKey: ['tags'], queryFn: () => get<{ items: Tag[] }>('/api/tags') })
  const mbs = useQuery({ queryKey: ['mailboxes'], queryFn: () => get<{ items: Mailbox[] }>('/api/mailboxes') })
  const projects = useProjectCounts()
  const groups = useGroups()
  const fieldsQ = useFields()
  const allPeople = useQuery({ queryKey: ['agents'], queryFn: () => get<{ items: { id: number; name: string; email: string }[] }>('/api/agents') })
  const teamsQ = useTeams()
  const names = { tags: tags.data?.items ?? [], groups: groups.data?.items ?? [], projects: projects.data?.items ?? [], people: allPeople.data?.items ?? [], fields: fieldsQ.data ?? [], teams: teamsQ.data ?? [] }
  const refresh = () => qc.invalidateQueries({ queryKey: ['rules'] })
  const [notes, setNotes] = useState<Record<number, string>>({})
  const note = (id: number, text: string) => setNotes((m) => ({ ...m, [id]: text }))

  const toggle = useMutation({ mutationFn: (r: Rule) => patch(`/api/automation-rules/${r.id}`, { ...r, enabled: !r.enabled }), onSuccess: refresh })
  const remove = useMutation({ mutationFn: (id: number) => del(`/api/automation-rules/${id}`), onSuccess: refresh })
  const duplicate = useMutation({
    mutationFn: (r: Rule) => post<Rule>('/api/automation-rules', { name: `${r.name} (copy)`.slice(0, 100), enabled: false, position: r.position + 1, mailbox_id: r.mailbox_id, match_any: r.match_any, conditions: r.conditions, actions: r.actions, stop: r.stop }),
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
      const list = [...(rules.data?.items ?? [])]
      const [r] = list.splice(from, 1)
      list.splice(to, 0, r)
      for (const [i, x] of list.entries()) if (x.position !== i) await patch(`/api/automation-rules/${x.id}`, { ...x, position: i })
    },
    onSuccess: refresh,
  })

  const items = rules.data?.items ?? []
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-zinc-500">Top to bottom, first match wins when “Stops later rules” is set.</p>
        <Link to="/settings/rules/new" className="btn-primary"><Plus size={14} />New rule</Link>
      </div>
      <FormError error={toggle.error || remove.error || duplicate.error || run.error || move.error} />

      {rules.data && items.length === 0 && (
        <div className="card p-8 text-center">
          <Zap size={28} className="mx-auto text-amber-500" />
          <p className="mt-3 font-medium">No rules yet</p>
          <p className="mt-1 text-sm text-zinc-500">Rules sort and prioritise mail as it arrives. Start from a template:</p>
          <div className="mx-auto mt-5 grid max-w-xl gap-2 sm:grid-cols-2">
            {TEMPLATES.map((t, i) => (
              <Link key={t.name} to={`/settings/rules/new?template=${i}`} className="rounded-lg border border-zinc-200 p-3 text-left hover:border-brand-400">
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
                <p className="mt-1.5 text-sm text-zinc-600">
                  <span className="font-medium text-zinc-500">When</span> {r.conditions.map(describeCondition).join(r.match_any ? ' or ' : ' and ')}
                </p>
                <p className="text-sm text-zinc-600"><span className="font-medium text-zinc-500">Then</span> {r.actions.map((a) => describeAction(a, names)).join(', ')}</p>
                <p className="mt-1.5 text-xs text-zinc-400">{r.hits} match{r.hits === 1 ? '' : 'es'}{r.last_hit_at ? ` · last ${ago(r.last_hit_at)}` : ' · never matched yet'}</p>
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
                  <ConfirmButton className="btn-ghost p-1.5" onConfirm={() => run.mutate(r)} confirmLabel="Run now?" title="Apply to tickets already here" ariaLabel={`Run ${r.name} on existing tickets`}><Play size={14} /></ConfirmButton>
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
