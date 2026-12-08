import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowDown, ArrowUp, Eye, Pencil, Play, Plus, Trash2, X } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { FormError } from '../../auth/AuthLayout'
import { del, get, patch, post } from '../../lib/api'
import { relTime } from '../../lib/format'
import type { Mailbox, ProjectCount, Rule, RuleAction, RuleCondition, Tag, TicketGroup } from '../../lib/types'
import { useGroups, useProjectCounts } from '../tickets/shared'

const FIELDS: [RuleCondition['field'], string][] = [['from', 'From'], ['to', 'To / Cc'], ['subject', 'Subject'], ['body', 'Body'], ['mailbox', 'Mailbox address']]
const OPS: [RuleCondition['op'], string][] = [['contains', 'contains'], ['contains_any', 'contains any of'], ['not_contains', "doesn't contain"], ['equals', 'is'], ['starts_with', 'starts with'], ['ends_with', 'ends with']]
const ACTIONS: [RuleAction['type'], string][] = [['set_group', 'Move to group'], ['set_project', 'Move to project'], ['add_tag', 'Add tag'], ['set_priority', 'Set priority'], ['set_status', 'Set status'], ['mark_read', 'Mark as read']]
const PRIORITIES = ['low', 'normal', 'high', 'urgent']
const STATUSES = ['open', 'pending', 'resolved', 'closed', 'spam']

const blank = (): Partial<Rule> => ({
  name: '', enabled: true, stop: false, mailbox_id: null, match_any: false,
  conditions: [{ field: 'from', op: 'contains_any', value: '' }],
  actions: [{ type: 'set_group', value: '' }],
})

export function RulesSection() {
  const qc = useQueryClient()
  const rules = useQuery({ queryKey: ['rules'], queryFn: () => get<{ items: Rule[] }>('/api/automation-rules') })
  const tags = useQuery({ queryKey: ['tags'], queryFn: () => get<{ items: Tag[] }>('/api/tags') })
  const mbs = useQuery({ queryKey: ['mailboxes'], queryFn: () => get<{ items: Mailbox[] }>('/api/mailboxes') })
  const [edit, setEdit] = useState<Partial<Rule> | null>(null)
  const refresh = () => qc.invalidateQueries({ queryKey: ['rules'] })
  const save = useMutation({
    mutationFn: (r: Partial<Rule>) => (r.id ? patch(`/api/automation-rules/${r.id}`, r) : post('/api/automation-rules', r)),
    onSuccess: () => { setEdit(null); refresh() },
  })
  const toggle = useMutation({ mutationFn: (r: Rule) => patch(`/api/automation-rules/${r.id}`, { ...r, enabled: !r.enabled }), onSuccess: refresh })
  const remove = useMutation({ mutationFn: (id: number) => del(`/api/automation-rules/${id}`), onSuccess: refresh })
  const [ran, setRan] = useState<Record<number, string>>({})
  const run = useMutation({
    mutationFn: (r: Rule) => post<{ matched: number }>(`/api/automation-rules/${r.id}/run`, { open_only: false }).then((x) => ({ r, n: x.matched })),
    onSuccess: ({ r, n }) => {
      setRan((m) => ({ ...m, [r.id]: n === 0 ? 'No existing tickets match.' : `Applied to ${n} ticket${n === 1 ? '' : 's'}.` }))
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
  const projects = useProjectCounts()
  const groups = useGroups()
  const tagName = (id: string) => tags.data?.items.find((t) => String(t.id) === id)?.name ?? `#${id}`
  const groupName = (id: string) => { const g = groups.data?.items.find((x) => String(x.id) === id); const p = projects.data?.items.find((x) => x.project_id === g?.project_id); return g ? `${p?.name ?? ''} › ${g.name}` : `group #${id}` }
  const projectName = (id: string) => projects.data?.items.find((x) => String(x.project_id) === id)?.name ?? `project #${id}`

  const describe = (r: Rule) =>
    `If ${r.conditions.map((c) => `${FIELDS.find((f) => f[0] === c.field)?.[1].toLowerCase()} ${OPS.find((o) => o[0] === c.op)?.[1]} "${c.value}"`).join(r.match_any ? ' or ' : ' and ')} → ` +
    r.actions.map((a) => (a.type === 'add_tag' ? `tag ${tagName(a.value)}` : a.type === 'set_group' ? `move to ${groupName(a.value)}` : a.type === 'set_project' ? `move to ${projectName(a.value)}`
      : a.type === 'mark_read' ? 'mark read' : `${a.type.replace('set_', '')} ${a.value}`)).join(', ')

  return (
    <section className="card p-6">
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm text-zinc-500">Rules run top to bottom on incoming email. “Move to” acts when a mail opens a new ticket, so replies never undo a manual move.</p>
        {!edit && <button className="btn-primary shrink-0" onClick={() => setEdit(blank())}><Plus size={14} />New rule</button>}
      </div>
      {edit && (
        <RuleForm rule={edit} setRule={setEdit} tags={tags.data?.items ?? []} mailboxes={mbs.data?.items ?? []} projects={projects.data?.items ?? []} groups={groups.data?.items ?? []}
          onSubmit={() => save.mutate(edit)} onCancel={() => setEdit(null)} pending={save.isPending} error={save.error} />
      )}
      <div className="mt-4 divide-y divide-zinc-100 dark:divide-zinc-800">
        {rules.data?.items.map((r, i, all) => (
          <div key={r.id} className="flex items-start gap-3 py-3">
            <div className="flex flex-col items-center gap-0.5">
              <button className="rounded p-0.5 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 disabled:opacity-20 dark:hover:bg-zinc-800" disabled={i === 0 || move.isPending}
                onClick={() => move.mutate({ from: i, to: i - 1 })} aria-label={`Move ${r.name} up`}><ArrowUp size={12} /></button>
              <span className="flex h-5 w-5 items-center justify-center rounded-full bg-zinc-100 text-[10px] font-semibold text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">{i + 1}</span>
              <button className="rounded p-0.5 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 disabled:opacity-20 dark:hover:bg-zinc-800" disabled={i === all.length - 1 || move.isPending}
                onClick={() => move.mutate({ from: i, to: i + 1 })} aria-label={`Move ${r.name} down`}><ArrowDown size={12} /></button>
            </div>
            <input type="checkbox" className="mt-1" checked={r.enabled} onChange={() => toggle.mutate(r)} aria-label={`Enable ${r.name}`} />
            <div className={`min-w-0 flex-1 ${r.enabled ? '' : 'opacity-50'}`}>
              <p className="text-sm font-medium">{r.name}{r.stop && <span className="ml-2 text-xs font-normal text-zinc-500">· stops later rules</span>}</p>
              <p className="text-xs text-zinc-500">{describe(r)}</p>
              <p className="text-[11px] text-zinc-400">{r.hits} matches{r.last_hit_at && ` · last ${relTime(r.last_hit_at)} ago`}</p>
              {ran[r.id] && <p className="mt-1 text-xs text-emerald-700 dark:text-emerald-400">{ran[r.id]}</p>}
            </div>
            <button className="btn-ghost px-2 py-1 text-xs" title="Apply this rule to tickets that already exist" disabled={run.isPending}
              onClick={() => confirm(`Run "${r.name}" on existing tickets? Matching tickets are changed now (including moves).`) && run.mutate(r)}>
              <Play size={13} />Run on existing
            </button>
            <button className="btn-ghost p-1.5" aria-label={`Edit ${r.name}`} onClick={() => setEdit(r)}><Pencil size={14} /></button>
            <button className="btn-ghost p-1.5 text-red-600" aria-label={`Delete ${r.name}`} onClick={() => confirm(`Delete rule "${r.name}"?`) && remove.mutate(r.id)}>
              <Trash2 size={14} />
            </button>
          </div>
        ))}
        {rules.data?.items.length === 0 && !edit && <p className="py-3 text-sm text-zinc-500">No rules yet. Example: from contains any of “github.com, gitlab.com” → move to group “GitHub”.</p>}
      </div>
    </section>
  )
}

interface FormProps {
  rule: Partial<Rule>
  setRule: (r: Partial<Rule>) => void
  tags: Tag[]
  mailboxes: Mailbox[]
  projects: ProjectCount[]
  groups: TicketGroup[]
  onSubmit: () => void
  onCancel: () => void
  pending: boolean
  error: unknown
}

function RuleForm({ rule, setRule, tags, mailboxes, projects, groups, onSubmit, onCancel, pending, error }: FormProps) {
  const preview = useMutation({
    mutationFn: () => post<{ matched: number; sample: { id: number; subject: string; requester: string }[] }>('/api/automation-rules/preview',
      { name: rule.name || 'preview', mailbox_id: rule.mailbox_id ?? null, match_any: !!rule.match_any, conditions: rule.conditions, actions: (rule.actions ?? []).filter((a) => a.type === 'mark_read' || a.value) }),
  })
  const conds = rule.conditions ?? []
  const acts = rule.actions ?? []
  const setCond = (i: number, c: Partial<RuleCondition>) => setRule({ ...rule, conditions: conds.map((x, j) => (j === i ? { ...x, ...c } : x)) })
  const setAct = (i: number, a: Partial<RuleAction>) => setRule({ ...rule, actions: acts.map((x, j) => (j === i ? { ...x, ...a } : x)) })
  const submit = (e: FormEvent) => { e.preventDefault(); onSubmit() }

  return (
    <form onSubmit={submit} className="mt-4 space-y-4 rounded-lg border border-zinc-200 p-4 dark:border-zinc-700">
      <div className="grid gap-3 sm:grid-cols-2">
        <input className="input" placeholder="Rule name" required maxLength={100} value={rule.name ?? ''} onChange={(e) => setRule({ ...rule, name: e.target.value })} />
        <select className="input" value={rule.mailbox_id ?? ''} onChange={(e) => setRule({ ...rule, mailbox_id: e.target.value ? Number(e.target.value) : null })}>
          <option value="">All mailboxes</option>
          {mailboxes.map((m) => <option key={m.id} value={m.id}>{m.email}</option>)}
        </select>
      </div>
      <div>
        <p className="label flex flex-wrap items-center gap-1.5">When an email arrives and
          <select className="input w-auto py-0.5 text-xs" value={rule.match_any ? 'any' : 'all'} onChange={(e) => setRule({ ...rule, match_any: e.target.value === 'any' })} aria-label="Match">
            <option value="all">all</option><option value="any">any</option>
          </select>
          of these match…</p>
        {conds.map((c, i) => (
          <div key={i} className="mb-2 flex gap-2">
            <select className="input w-40" value={c.field} onChange={(e) => setCond(i, { field: e.target.value as RuleCondition['field'] })}>
              {FIELDS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
            <select className="input w-40" value={c.op} onChange={(e) => setCond(i, { op: e.target.value as RuleCondition['op'] })}>
              {OPS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
            <input className="input" required placeholder={c.op === 'contains_any' ? 'github.com, gitlab.com' : '@linkedin.com'} value={c.value} onChange={(e) => setCond(i, { value: e.target.value })} />
            {conds.length > 1 && <button type="button" className="btn-ghost p-2" aria-label="Remove condition" onClick={() => setRule({ ...rule, conditions: conds.filter((_, j) => j !== i) })}><X size={14} /></button>}
          </div>
        ))}
        <button type="button" className="text-xs text-brand-600 hover:underline" onClick={() => setRule({ ...rule, conditions: [...conds, { field: 'subject', op: 'contains', value: '' }] })}>+ condition</button>
      </div>
      <div>
        <p className="label">Then</p>
        {acts.map((a, i) => (
          <div key={i} className="mb-2 flex gap-2">
            <select className="input w-44" value={a.type} onChange={(e) => setAct(i, { type: e.target.value as RuleAction['type'], value: '' })}>
              {ACTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
            {a.type === 'set_group' && (
              <select className="input" required value={a.value} onChange={(e) => setAct(i, { value: e.target.value })}>
                <option value="">Choose group…</option>
                {projects.map((p) => (
                  <optgroup key={p.project_id} label={p.name}>
                    {groups.filter((g) => g.project_id === p.project_id).map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
                  </optgroup>
                ))}
              </select>
            )}
            {a.type === 'set_project' && (
              <select className="input" required value={a.value} onChange={(e) => setAct(i, { value: e.target.value })}>
                <option value="">Choose project…</option>
                {projects.map((p) => <option key={p.project_id} value={p.project_id}>{p.name}</option>)}
              </select>
            )}
            {a.type === 'add_tag' && (
              <select className="input" required value={a.value} onChange={(e) => setAct(i, { value: e.target.value })}>
                <option value="">Choose tag…</option>
                {tags.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
              </select>
            )}
            {a.type === 'set_priority' && (
              <select className="input" required value={a.value} onChange={(e) => setAct(i, { value: e.target.value })}>
                <option value="">Choose…</option>{PRIORITIES.map((p) => <option key={p}>{p}</option>)}
              </select>
            )}
            {a.type === 'set_status' && (
              <select className="input" required value={a.value} onChange={(e) => setAct(i, { value: e.target.value })}>
                <option value="">Choose…</option>{STATUSES.map((p) => <option key={p}>{p}</option>)}
              </select>
            )}
            {acts.length > 1 && <button type="button" className="btn-ghost p-2" aria-label="Remove action" onClick={() => setRule({ ...rule, actions: acts.filter((_, j) => j !== i) })}><X size={14} /></button>}
          </div>
        ))}
        <button type="button" className="text-xs text-brand-600 hover:underline" onClick={() => setRule({ ...rule, actions: [...acts, { type: 'mark_read', value: '' }] })}>+ action</button>
        {groups.length === 0 && <p className="mt-1 text-xs text-zinc-500">Create groups in Settings → Projects &amp; groups to use “Move to group”.</p>}
      </div>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={rule.stop ?? false} onChange={(e) => setRule({ ...rule, stop: e.target.checked })} />
        Stop processing later rules when this one matches
      </label>
      {preview.data && (
        <div className="rounded-lg bg-zinc-50 p-3 text-sm dark:bg-zinc-900">
          <p className="font-medium">{preview.data.matched === 0 ? 'No existing tickets match.' : `Matches ${preview.data.matched} existing ticket${preview.data.matched === 1 ? '' : 's'}`}</p>
          {preview.data.sample.length > 0 && (
            <ul className="mt-1.5 space-y-0.5 text-xs text-zinc-600 dark:text-zinc-400">
              {preview.data.sample.map((t) => <li key={t.id} className="truncate"><span className="font-mono text-zinc-400">#{t.id}</span> {t.subject || '(no subject)'} <span className="text-zinc-400">· {t.requester}</span></li>)}
            </ul>
          )}
          <p className="mt-1.5 text-xs text-zinc-500">Saving only affects new mail. Use “Run on existing” after saving to apply it to these.</p>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <button className="btn-primary" disabled={pending}>Save rule</button>
        <button type="button" className="btn-ghost" onClick={() => preview.mutate()} disabled={preview.isPending || !(rule.conditions ?? []).every((c) => c.value.trim())}><Eye size={14} />{preview.isPending ? 'Checking…' : 'Preview'}</button>
        <button type="button" className="btn-ghost" onClick={onCancel}>Cancel</button>
        <FormError error={error || preview.error} />
      </div>
    </form>
  )
}
