import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Pencil, Plus, Trash2, X } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { FormError } from '../auth/AuthLayout'
import { del, get, patch, post } from '../lib/api'
import { relTime } from '../lib/format'
import type { Mailbox, Rule, RuleAction, RuleCondition, Tag } from '../lib/types'

const FIELDS: [RuleCondition['field'], string][] = [['from', 'From'], ['to', 'To / Cc'], ['subject', 'Subject'], ['body', 'Body'], ['mailbox', 'Mailbox address']]
const OPS: [RuleCondition['op'], string][] = [['contains', 'contains'], ['not_contains', "doesn't contain"], ['equals', 'is'], ['starts_with', 'starts with'], ['ends_with', 'ends with']]
const ACTIONS: [RuleAction['type'], string][] = [['add_tag', 'Add tag'], ['set_priority', 'Set priority'], ['set_status', 'Set status'], ['mark_read', 'Mark as read']]
const PRIORITIES = ['low', 'normal', 'high', 'urgent']
const STATUSES = ['open', 'pending', 'resolved', 'closed', 'spam']

const blank = (): Partial<Rule> => ({
  name: '', enabled: true, stop: false, mailbox_id: null,
  conditions: [{ field: 'from', op: 'ends_with', value: '' }],
  actions: [{ type: 'add_tag', value: '' }],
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
  const tagName = (id: string) => tags.data?.items.find((t) => String(t.id) === id)?.name ?? `#${id}`

  const describe = (r: Rule) =>
    `If ${r.conditions.map((c) => `${FIELDS.find((f) => f[0] === c.field)?.[1].toLowerCase()} ${OPS.find((o) => o[0] === c.op)?.[1]} "${c.value}"`).join(' and ')} → ` +
    r.actions.map((a) => (a.type === 'add_tag' ? `tag ${tagName(a.value)}` : a.type === 'mark_read' ? 'mark read' : `${a.type.replace('set_', '')} ${a.value}`)).join(', ')

  return (
    <section className="card p-6">
      <div className="flex items-start justify-between">
        <div>
          <h2 className="font-semibold">Automation rules</h2>
          <p className="mt-1 text-sm text-zinc-500">Run on every incoming email, top to bottom. All conditions must match.</p>
        </div>
        {!edit && <button className="btn-primary shrink-0" onClick={() => setEdit(blank())}><Plus size={14} />New rule</button>}
      </div>
      {edit && (
        <RuleForm rule={edit} setRule={setEdit} tags={tags.data?.items ?? []} mailboxes={mbs.data?.items ?? []}
          onSubmit={() => save.mutate(edit)} onCancel={() => setEdit(null)} pending={save.isPending} error={save.error} />
      )}
      <div className="mt-4 divide-y divide-zinc-100 dark:divide-zinc-800">
        {rules.data?.items.map((r) => (
          <div key={r.id} className="flex items-start gap-3 py-3">
            <input type="checkbox" className="mt-1" checked={r.enabled} onChange={() => toggle.mutate(r)} aria-label={`Enable ${r.name}`} />
            <div className={`min-w-0 flex-1 ${r.enabled ? '' : 'opacity-50'}`}>
              <p className="text-sm font-medium">{r.name}{r.stop && <span className="ml-2 text-xs font-normal text-zinc-500">· stops later rules</span>}</p>
              <p className="text-xs text-zinc-500">{describe(r)}</p>
              <p className="text-[11px] text-zinc-400">{r.hits} matches{r.last_hit_at && ` · last ${relTime(r.last_hit_at)} ago`}</p>
            </div>
            <button className="btn-ghost p-1.5" aria-label={`Edit ${r.name}`} onClick={() => setEdit(r)}><Pencil size={14} /></button>
            <button className="btn-ghost p-1.5 text-red-600" aria-label={`Delete ${r.name}`} onClick={() => confirm(`Delete rule "${r.name}"?`) && remove.mutate(r.id)}>
              <Trash2 size={14} />
            </button>
          </div>
        ))}
        {rules.data?.items.length === 0 && !edit && <p className="py-3 text-sm text-zinc-500">No rules yet. Example: from ends with @linkedin.com → tag "jobs".</p>}
      </div>
    </section>
  )
}

interface FormProps {
  rule: Partial<Rule>
  setRule: (r: Partial<Rule>) => void
  tags: Tag[]
  mailboxes: Mailbox[]
  onSubmit: () => void
  onCancel: () => void
  pending: boolean
  error: unknown
}

function RuleForm({ rule, setRule, tags, mailboxes, onSubmit, onCancel, pending, error }: FormProps) {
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
        <p className="label">When an email arrives and…</p>
        {conds.map((c, i) => (
          <div key={i} className="mb-2 flex gap-2">
            <select className="input w-40" value={c.field} onChange={(e) => setCond(i, { field: e.target.value as RuleCondition['field'] })}>
              {FIELDS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
            <select className="input w-40" value={c.op} onChange={(e) => setCond(i, { op: e.target.value as RuleCondition['op'] })}>
              {OPS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
            <input className="input" required placeholder="@linkedin.com" value={c.value} onChange={(e) => setCond(i, { value: e.target.value })} />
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
        {tags.length === 0 && <p className="mt-1 text-xs text-zinc-500">Create tags below to use "Add tag".</p>}
      </div>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={rule.stop ?? false} onChange={(e) => setRule({ ...rule, stop: e.target.checked })} />
        Stop processing later rules when this one matches
      </label>
      <div className="flex items-center gap-2">
        <button className="btn-primary" disabled={pending}>Save rule</button>
        <button type="button" className="btn-ghost" onClick={onCancel}>Cancel</button>
        <FormError error={error} />
      </div>
    </form>
  )
}
