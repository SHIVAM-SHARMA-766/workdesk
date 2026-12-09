import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { CheckSquare, ListTree, MessageSquare, Tag as TagIcon, Trash2, X } from 'lucide-react'
import { useEffect, useState, type FormEvent } from 'react'
import { FormError } from '../../auth/AuthLayout'
import { ISSUE_TYPES, IssueTypeIcon, PRIORITY_DOT } from '../../components/IssueTypeIcon'
import { LinkedItems } from '../../components/LinkedItems'
import { TimePanel } from '../../components/Timer'
import { del, get, patch, post, put } from '../../lib/api'
import { fullTime } from '../../lib/format'
import { personName, useTeam } from '../../lib/team'
import { useAccess } from '../../lib/access'
import type { IssueDetail, Tag } from '../../lib/types'

const PRIORITIES = ['low', 'normal', 'high', 'urgent']

export function IssueDrawer({ id, onClose, onOpen }: { id: number; onClose: () => void; onOpen: (id: number) => void }) {
  const { people } = useTeam()
  const { user: me } = useAccess()
  const qc = useQueryClient()
  const key = ['issue', id]
  const d = useQuery({ queryKey: key, queryFn: () => get<IssueDetail>(`/api/issues/${id}`) })
  const tags = useQuery({ queryKey: ['tags'], queryFn: () => get<{ items: Tag[] }>('/api/tags') })
  const refresh = () => {
    qc.invalidateQueries({ queryKey: key })
    qc.invalidateQueries({ queryKey: ['board'] })
    qc.invalidateQueries({ queryKey: ['issues-cal'] })
  }
  const update = useMutation({ mutationFn: (b: Record<string, unknown>) => patch(`/api/issues/${id}`, b), onSuccess: refresh })
  const remove = useMutation({ mutationFn: () => del(`/api/issues/${id}`), onSuccess: () => { refresh(); onClose() } })
  const toggleTag = useMutation({
    mutationFn: ({ tag, on }: { tag: number; on: boolean }) => (on ? put(`/api/issues/${id}/tags/${tag}`) : del(`/api/issues/${id}/tags/${tag}`)),
    onSuccess: refresh,
  })
  const [title, setTitle] = useState('')
  const [desc, setDesc] = useState('')
  const [showTags, setShowTags] = useState(false)
  useEffect(() => {
    if (d.data) { setTitle(d.data.issue.title); setDesc(d.data.issue.description) }
  }, [d.data?.issue.title, d.data?.issue.description]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !(e.target as HTMLElement).closest('input, textarea')) onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  if (!d.data) {
    return <Shell onClose={onClose}>{d.isError ? <FormError error={d.error} /> : <p className="text-sm text-zinc-500">Loading…</p>}</Shell>
  }
  const { issue: is, parent, subtasks, checklist, comments, columns, sprints } = d.data
  const tagIds = new Set(is.tags.map((t) => t.id))

  return (
    <Shell onClose={onClose} header={
      <div className="flex items-center gap-2 text-sm text-zinc-500">
        <IssueTypeIcon type={is.type} /><span className="font-mono">{is.key}</span>
        {parent && <>· subtask of <button className="text-brand-600 hover:underline" onClick={() => onOpen(parent.id)}>{parent.key}</button></>}
      </div>
    }>
      <textarea className="w-full resize-none bg-transparent text-xl font-semibold outline-none" rows={Math.min(4, Math.ceil(title.length / 45) || 1)}
        value={title} onChange={(e) => setTitle(e.target.value)} aria-label="Title"
        onBlur={() => { if (title.trim() && title !== is.title) update.mutate({ title }) }}
        onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); (e.target as HTMLTextAreaElement).blur() } }} />
      <FormError error={update.error} />

      <div className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
        <Field label="Status">
          <select className="input py-1" value={is.column_id} onChange={(e) => update.mutate({ column_id: Number(e.target.value) })}>
            {columns.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </Field>
        <Field label="Type">
          <select className="input py-1 capitalize" value={is.type} onChange={(e) => update.mutate({ type: e.target.value })}>
            {ISSUE_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
          </select>
        </Field>
        <Field label="Priority">
          <div className="flex items-center gap-2">
            <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${PRIORITY_DOT[is.priority]}`} />
            <select className="input py-1 capitalize" value={is.priority} onChange={(e) => update.mutate({ priority: e.target.value })}>
              {PRIORITIES.map((p) => <option key={p}>{p}</option>)}
            </select>
          </div>
        </Field>
        <Field label="Assignee">
          <select className="input py-1" value={is.assignee_id ?? 0} onChange={(e) => update.mutate({ assignee_id: Number(e.target.value) })} aria-label="Assignee">
            <option value={0}>Unassigned</option>
            {is.assignee_id && !people.some((x) => x.id === is.assignee_id) && <option value={is.assignee_id}>{is.assignee_name}</option>}
            {people.map((x) => <option key={x.id} value={x.id}>{personName(x)}{x.id === me?.id ? ' (me)' : ''}</option>)}
          </select>
        </Field>
        <Field label="Due">
          <input className="input py-1" type="date" value={is.due_date ?? ''} onChange={(e) => update.mutate({ due_date: e.target.value })} />
        </Field>
        <Field label="Estimate (h)">
          <input className="input py-1" type="number" min={0} step={0.5} defaultValue={is.estimate_hours ?? ''} key={is.estimate_hours ?? 'none'}
            onBlur={(e) => { const v = e.target.value === '' ? -1 : Number(e.target.value); if (v !== (is.estimate_hours ?? -1)) update.mutate({ estimate_hours: v }) }} />
        </Field>
        <Field label="Sprint">
          <select className="input py-1" value={is.sprint_id ?? 0} onChange={(e) => update.mutate({ sprint_id: Number(e.target.value) })}>
            <option value={0}>Backlog</option>
            {sprints.filter((s) => s.state !== 'closed' || s.id === is.sprint_id).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </Field>
      </div>

      <div className="relative mt-3 flex flex-wrap items-center gap-1.5">
        {is.tags.map((t) => <span key={t.id} className="rounded px-1.5 py-0.5 text-xs text-white" style={{ background: t.color }}>{t.name}</span>)}
        <button className="btn-ghost px-1.5 py-0.5 text-xs" onClick={() => setShowTags((v) => !v)}><TagIcon size={12} />Tags</button>
        {showTags && (
          <div className="card absolute left-0 top-8 z-10 max-h-60 w-52 overflow-y-auto p-1 shadow-lg">
            {tags.data?.items.length === 0 && <p className="p-2 text-xs text-zinc-500">Create tags in Settings.</p>}
            {tags.data?.items.map((g) => (
              <label key={g.id} className="flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-sm hover:bg-zinc-100">
                <input type="checkbox" checked={tagIds.has(g.id)} onChange={(e) => toggleTag.mutate({ tag: g.id, on: e.target.checked })} />
                <span className="h-2.5 w-2.5 rounded-full" style={{ background: g.color }} />{g.name}
              </label>
            ))}
          </div>
        )}
      </div>

      <Section title="Description">
        <textarea className="input min-h-28 font-mono text-sm" placeholder="Markdown supported. Notes, acceptance criteria, links…" value={desc}
          onChange={(e) => setDesc(e.target.value)} onBlur={() => { if (desc !== is.description) update.mutate({ description: desc }) }} />
      </Section>

      <Section title={`Checklist ${checklist.length ? `${checklist.filter((c) => c.done).length}/${checklist.length}` : ''}`} icon={CheckSquare}>
        <Checklist issueId={id} items={checklist} onChange={refresh} />
      </Section>

      {!is.parent_id && (
        <Section title={`Subtasks ${subtasks.length ? `${subtasks.filter((s) => s.completed_at).length}/${subtasks.length}` : ''}`} icon={ListTree}>
          {subtasks.map((s) => (
            <button key={s.id} onClick={() => onOpen(s.id)} className="flex w-full items-center gap-2 rounded px-1 py-1 text-left text-sm hover:bg-zinc-100">
              <IssueTypeIcon type={s.type} /><span className="font-mono text-xs text-zinc-500">{s.key}</span>
              <span className={s.completed_at ? 'text-zinc-400 line-through' : ''}>{s.title}</span>
            </button>
          ))}
          <AddLine placeholder="Add subtask" onAdd={(t) => post(`/api/projects/${is.project_id}/issues`, { title: t, parent_id: id }).then(refresh)} />
        </Section>
      )}

      <Section title="Time">
        <TimePanel type="issue" id={id} />
      </Section>

      <Section title="Linked">
        <LinkedItems type="issue" id={id} />
      </Section>

      <Section title="Comments" icon={MessageSquare}>
        {comments.map((c) => (
          <div key={c.id} className="mb-2 rounded-lg bg-zinc-50 px-3 py-2 text-sm">
            <p className="whitespace-pre-wrap">{c.body}</p>
            <p className="mt-1 text-[11px] text-zinc-400">{fullTime(c.created_at)}</p>
          </div>
        ))}
        <AddLine placeholder="Write a comment" multiline onAdd={(t) => post(`/api/issues/${id}/comments`, { body: t }).then(refresh)} />
      </Section>

      <div className="mt-8 flex items-center justify-between border-t border-zinc-200 pt-3 text-xs text-zinc-400">
        <span>Created {fullTime(is.created_at)}{is.completed_at && ` · done ${fullTime(is.completed_at)}`}</span>
        <button className="flex items-center gap-1 text-red-600 hover:underline" onClick={() => confirm(`Delete ${is.key}${subtasks.length ? ` and its ${subtasks.length} subtasks` : ''}?`) && remove.mutate()}>
          <Trash2 size={12} />Delete
        </button>
      </div>
    </Shell>
  )
}

function Shell({ children, header, onClose }: { children: React.ReactNode; header?: React.ReactNode; onClose: () => void }) {
  return (
    <div className="fixed inset-0 z-40 flex justify-end bg-black/20" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <aside className="flex h-full w-full max-w-xl flex-col bg-white shadow-2xl">
        <div className="flex items-center justify-between border-b border-zinc-200 px-5 py-3">
          {header ?? <span />}
          <button className="btn-ghost p-1.5" onClick={onClose} aria-label="Close"><X size={16} /></button>
        </div>
        <div className="flex-1 overflow-y-auto px-5 py-4">{children}</div>
      </aside>
    </div>
  )
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return <label className="block"><span className="label">{label}</span>{children}</label>
}

function Section({ title, icon: Icon, children }: { title: string; icon?: typeof CheckSquare; children: React.ReactNode }) {
  return (
    <section className="mt-6">
      <h3 className="mb-2 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-zinc-500">{Icon && <Icon size={13} />}{title}</h3>
      {children}
    </section>
  )
}

function Checklist({ issueId, items, onChange }: { issueId: number; items: IssueDetail['checklist']; onChange: () => void }) {
  const toggle = useMutation({ mutationFn: (v: { id: number; done: boolean }) => patch(`/api/checklist/${v.id}`, { done: v.done }), onSuccess: onChange })
  const remove = useMutation({ mutationFn: (cid: number) => del(`/api/checklist/${cid}`), onSuccess: onChange })
  return (
    <div>
      {items.map((c) => (
        <div key={c.id} className="group flex items-center gap-2 py-0.5 text-sm">
          <input type="checkbox" checked={c.done} onChange={(e) => toggle.mutate({ id: c.id, done: e.target.checked })} />
          <span className={c.done ? 'text-zinc-400 line-through' : ''}>{c.text}</span>
          <button className="ml-auto hidden text-zinc-400 hover:text-red-600 group-hover:block" aria-label="Remove item" onClick={() => remove.mutate(c.id)}><X size={12} /></button>
        </div>
      ))}
      <AddLine placeholder="Add item" onAdd={(t) => post(`/api/issues/${issueId}/checklist`, { text: t }).then(onChange)} />
    </div>
  )
}

function AddLine({ placeholder, onAdd, multiline }: { placeholder: string; onAdd: (text: string) => Promise<unknown>; multiline?: boolean }) {
  const [v, setV] = useState('')
  const [err, setErr] = useState<unknown>(null)
  const [busy, setBusy] = useState(false)
  const submit = async (e?: FormEvent) => {
    e?.preventDefault()
    if (!v.trim()) return
    setBusy(true)
    try { await onAdd(v.trim()); setV(''); setErr(null) } catch (x) { setErr(x) } finally { setBusy(false) }
  }
  return (
    <form onSubmit={submit} className="mt-1">
      {multiline ? (
        <textarea className="input min-h-16 text-sm" placeholder={`${placeholder}  (Ctrl+Enter)`} value={v} disabled={busy}
          onChange={(e) => setV(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) submit() }} />
      ) : (
        <input className="input py-1 text-sm" placeholder={`+ ${placeholder}`} value={v} disabled={busy} onChange={(e) => setV(e.target.value)} />
      )}
      <FormError error={err} />
    </form>
  )
}
