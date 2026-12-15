import { useMutation, useQuery } from '@tanstack/react-query'
import { CheckSquare, Download, FileText, Layers, ListTree, Paperclip, Pencil, Plus, Search, X } from 'lucide-react'
import { useState, type DragEvent, type FormEvent, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { FormError } from '../../auth/AuthLayout'
import { ConfirmButton } from '../../components/ConfirmButton'
import { IssueTypeIcon } from '../../components/IssueTypeIcon'
import { MarkdownView } from '../../components/MarkdownView'
import { del, get, patch, post, upload } from '../../lib/api'
import { ago, bytes, fullTime, initials } from '../../lib/format'
import { useDraft } from '../../lib/draft'
import { toggleTask } from '../../lib/markdown'
import type { BoardColumn, ChecklistItem, Issue, IssueAttachment } from '../../lib/types'
import { MarkdownField } from './MarkdownField'

export function Section({ title, icon: Icon, count, actions, children, id }: {
  title: string; icon?: typeof CheckSquare; count?: string; actions?: ReactNode; children: ReactNode; id?: string
}) {
  return (
    <section className="mt-8" aria-labelledby={id}>
      <div className="mb-2 flex items-center gap-2">
        <h2 id={id} className="flex items-center gap-1.5 text-sm font-semibold text-zinc-800">{Icon && <Icon size={15} className="text-zinc-400" />}{title}</h2>
        {count && <span className="text-xs text-zinc-500">{count}</span>}
        <div className="ml-auto flex items-center gap-1">{actions}</div>
      </div>
      {children}
    </section>
  )
}

// ---- Description: rendered Markdown; Edit swaps in the editor ----

export function Description({ issue, readOnly, onSave, onAttached }: {
  issue: Issue; readOnly: boolean; onSave: (description: string) => Promise<unknown>; onAttached: () => void
}) {
  const [draft, setDraft] = useDraft(`description:${issue.id}`)
  const [err, setErr] = useState<unknown>(null)
  const [busy, setBusy] = useState(false)
  const save = async () => {
    if (draft == null) return
    if (draft === issue.description) { setDraft(null); return }
    setBusy(true)
    try { await onSave(draft); setDraft(null); setErr(null) } catch (x) { setErr(x) } finally { setBusy(false) }
  }
  const editing = draft != null
  return (
    <Section title="Description" id="sec-description" actions={!readOnly && !editing && issue.description && (
      <button className="btn-ghost px-2 py-1 text-xs" onClick={() => setDraft(issue.description)}><Pencil size={12} />Edit</button>
    )}>
      {editing ? (
        <div>
          <MarkdownField label="Description" value={draft} onChange={setDraft} issueId={issue.id} onAttached={onAttached} autoFocus minRows={10}
            placeholder="What needs doing, why, and how we know it’s done. Paste or drop images and files. Type @ to mention someone."
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); save() }
              if (e.key === 'Escape') { e.preventDefault(); setDraft(null) }
            }} />
          <div className="mt-2 flex items-center gap-2">
            <button className="btn-primary py-1" onClick={save} disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
            <button className="btn-ghost py-1" onClick={() => { setDraft(null); setErr(null) }}>Cancel</button>
            <span className="text-[11px] text-zinc-400">Ctrl+Enter saves · Esc cancels</span>
          </div>
          <FormError error={err} />
        </div>
      ) : issue.description ? (
        <div className="rounded-lg px-1">
          <MarkdownView source={issue.description} onToggleTask={readOnly ? undefined : (i) => onSave(toggleTask(issue.description, i)).catch(setErr)} />
          <FormError error={err} />
        </div>
      ) : readOnly ? (
        <p className="text-sm text-zinc-400">No description.</p>
      ) : (
        <button className="w-full rounded-lg border border-dashed border-zinc-300 px-3 py-4 text-left text-sm text-zinc-500 hover:border-brand-400 hover:bg-brand-50/30"
          onClick={() => setDraft('')}>Add a description…</button>
      )}
    </Section>
  )
}

// ---- Issues in an epic ----

export function EpicIssues({ epic, items, columns, readOnly, onChange }: {
  epic: Issue; items: Issue[]; columns: BoardColumn[]; readOnly: boolean; onChange: () => void
}) {
  const colName = new Map(columns.map((c) => [c.id, c.name]))
  const [adding, setAdding] = useState<'new' | 'existing' | null>(null)
  const removeFrom = useMutation({ mutationFn: (iid: number) => patch(`/api/issues/${iid}`, { epic_id: 0 }), onSuccess: onChange })
  const pct = epic.epic_total ? Math.round((epic.epic_done / epic.epic_total) * 100) : 0
  return (
    <Section title="Issues in this epic" icon={Layers} id="sec-epic" count={epic.epic_total ? `${epic.epic_done} of ${epic.epic_total} done` : undefined}
      actions={!readOnly && (
        <>
          <button className="btn-ghost px-2 py-1 text-xs" onClick={() => setAdding(adding === 'new' ? null : 'new')} aria-expanded={adding === 'new'}><Plus size={12} />New task</button>
          <button className="btn-ghost px-2 py-1 text-xs" onClick={() => setAdding(adding === 'existing' ? null : 'existing')} aria-expanded={adding === 'existing'}><Search size={12} />Add existing</button>
        </>
      )}>
      {epic.epic_total > 0 && (
        <div className="mb-3">
          <div className="h-2 overflow-hidden rounded-full bg-zinc-100" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Epic progress">
            <div className="h-full rounded-full bg-emerald-500" style={{ width: `${pct}%` }} />
          </div>
          <p className="mt-1 text-xs text-zinc-500">
            {pct}% of issues done{epic.epic_points > 0 && <> · {fmtPoints(epic.epic_points_done)} of {fmtPoints(epic.epic_points)} points</>}
          </p>
        </div>
      )}
      {adding === 'new' && <AddLine placeholder="Title of the new issue" autoFocus onAdd={(t) => post(`/api/projects/${epic.project_id}/issues`, { title: t, epic_id: epic.id }).then(onChange)} />}
      {adding === 'existing' && <AddExisting epic={epic} onAdded={onChange} />}
      {items.length === 0 ? (
        <p className="rounded-lg border border-dashed border-zinc-300 px-3 py-3 text-sm text-zinc-500">No tasks yet. Add new ones here, or pick an epic on any task.</p>
      ) : (
        <ul className="divide-y divide-zinc-100 rounded-lg border border-zinc-200">
          {items.map((s) => (
            <li key={s.id} className="group flex items-center gap-2 px-3 py-2 text-sm">
              <IssueTypeIcon type={s.type} />
              <Link to={`/tasks/${s.key}`} className="font-mono text-xs text-zinc-500 hover:underline">{s.key}</Link>
              <Link to={`/tasks/${s.key}`} className={`min-w-0 flex-1 truncate hover:underline ${s.completed_at ? 'text-zinc-400 line-through' : ''}`}>{s.title}</Link>
              {s.story_points != null && <PointsBadge points={s.story_points} />}
              <span className="hidden shrink-0 rounded bg-zinc-100 px-1.5 py-0.5 text-[11px] text-zinc-600 sm:inline">{colName.get(s.column_id)}</span>
              {s.assignee_id ? <Avatar name={s.assignee_name} /> : <span className="w-5" />}
              {!readOnly && (
                <button className="rounded p-0.5 text-zinc-400 opacity-0 hover:text-red-600 focus:opacity-100 group-hover:opacity-100" aria-label={`Take ${s.key} out of this epic`}
                  title="Take out of this epic" onClick={() => removeFrom.mutate(s.id)}><X size={13} /></button>
              )}
            </li>
          ))}
        </ul>
      )}
      <FormError error={removeFrom.error} />
    </Section>
  )
}

function AddExisting({ epic, onAdded }: { epic: Issue; onAdded: () => void }) {
  const [q, setQ] = useState('')
  const hits = useQuery({
    queryKey: ['epic-candidates', epic.project_id, q],
    queryFn: () => get<{ items: Issue[] }>(`/api/issues?${new URLSearchParams({ project: String(epic.project_id), q, limit: '30' })}`),
    enabled: q.trim().length > 0,
  })
  const add = useMutation({ mutationFn: (iid: number) => patch(`/api/issues/${iid}`, { epic_id: epic.id }), onSuccess: () => { onAdded(); setQ('') } })
  const items = (hits.data?.items ?? []).filter((i) => i.type !== 'epic' && !i.parent_id && i.epic_id !== epic.id).slice(0, 8)
  return (
    <div className="mb-3 rounded-lg border border-zinc-200 p-2">
      <input className="input py-1 text-sm" autoFocus placeholder="Search this board by title or key" value={q} onChange={(e) => setQ(e.target.value)}
        aria-label="Find a task to add to this epic" />
      {q.trim() && hits.data && items.length === 0 && <p className="px-1 pt-2 text-xs text-zinc-500">No matching task outside this epic.</p>}
      <ul className="mt-1">
        {items.map((i) => (
          <li key={i.id}>
            <button className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm hover:bg-zinc-50" onClick={() => add.mutate(i.id)} disabled={add.isPending}>
              <IssueTypeIcon type={i.type} /><span className="font-mono text-xs text-zinc-500">{i.key}</span>
              <span className="min-w-0 flex-1 truncate">{i.title}</span>
              {i.epic_key && <span className="shrink-0 text-[11px] text-zinc-400">moves from {i.epic_key}</span>}
              <Plus size={13} className="shrink-0 text-brand-600" />
            </button>
          </li>
        ))}
      </ul>
      <FormError error={add.error} />
    </div>
  )
}

// ---- Subtasks ----

export function Subtasks({ issue, items, readOnly, onChange }: { issue: Issue; items: Issue[]; readOnly: boolean; onChange: () => void }) {
  const done = items.filter((s) => s.completed_at).length
  return (
    <Section title="Subtasks" icon={ListTree} id="sec-subtasks" count={items.length ? `${done}/${items.length}` : undefined}>
      {items.length > 0 && (
        <ul className="mb-1 divide-y divide-zinc-100 rounded-lg border border-zinc-200">
          {items.map((s) => (
            <li key={s.id} className="flex items-center gap-2 px-3 py-2 text-sm">
              <IssueTypeIcon type={s.type} />
              <Link to={`/tasks/${s.key}`} className="font-mono text-xs text-zinc-500 hover:underline">{s.key}</Link>
              <Link to={`/tasks/${s.key}`} className={`min-w-0 flex-1 truncate hover:underline ${s.completed_at ? 'text-zinc-400 line-through' : ''}`}>{s.title}</Link>
              {s.story_points != null && <PointsBadge points={s.story_points} />}
              {s.assignee_id && <Avatar name={s.assignee_name} />}
            </li>
          ))}
        </ul>
      )}
      {!readOnly && <AddLine placeholder="Add a subtask" onAdd={(t) => post(`/api/projects/${issue.project_id}/issues`, { title: t, parent_id: issue.id }).then(onChange)} />}
      {readOnly && items.length === 0 && <p className="text-sm text-zinc-400">None.</p>}
    </Section>
  )
}

// ---- Checklist ----

export function Checklist({ issueId, items, readOnly, onChange }: { issueId: number; items: ChecklistItem[]; readOnly: boolean; onChange: () => void }) {
  const toggle = useMutation({ mutationFn: (v: { id: number; done: boolean }) => patch(`/api/checklist/${v.id}`, { done: v.done }), onSuccess: onChange })
  const remove = useMutation({ mutationFn: (cid: number) => del(`/api/checklist/${cid}`), onSuccess: onChange })
  const done = items.filter((c) => c.done).length
  return (
    <Section title="Checklist" icon={CheckSquare} id="sec-checklist" count={items.length ? `${done}/${items.length}` : undefined}>
      {items.length > 0 && (
        <div className="mb-2 h-1.5 overflow-hidden rounded-full bg-zinc-100" aria-hidden>
          <div className="h-full bg-emerald-500" style={{ width: `${(done / items.length) * 100}%` }} />
        </div>
      )}
      {items.map((c) => (
        <div key={c.id} className="group flex items-center gap-2 rounded px-1 py-1 text-sm hover:bg-zinc-50">
          <input type="checkbox" checked={c.done} disabled={readOnly} aria-label={c.text} onChange={(e) => toggle.mutate({ id: c.id, done: e.target.checked })} />
          <span className={`flex-1 ${c.done ? 'text-zinc-400 line-through' : ''}`}>{c.text}</span>
          {!readOnly && (
            <button className="rounded p-0.5 text-zinc-400 opacity-0 hover:text-red-600 focus:opacity-100 group-hover:opacity-100" aria-label={`Remove “${c.text}”`}
              onClick={() => remove.mutate(c.id)}><X size={13} /></button>
          )}
        </div>
      ))}
      {!readOnly && <AddLine placeholder="Add an item" onAdd={(t) => post(`/api/issues/${issueId}/checklist`, { text: t }).then(onChange)} />}
      {readOnly && items.length === 0 && <p className="text-sm text-zinc-400">None.</p>}
      <FormError error={toggle.error ?? remove.error} />
    </Section>
  )
}

// ---- Attachments ----

export function Attachments({ issueId, items, readOnly, me, onChange }: { issueId: number; items: IssueAttachment[]; readOnly: boolean; me?: number; onChange: () => void }) {
  const [busy, setBusy] = useState<string[]>([])
  const [err, setErr] = useState<unknown>(null)
  const [over, setOver] = useState(false)
  const remove = useMutation({ mutationFn: (aid: number) => del(`/api/issue-attachments/${aid}`), onSuccess: onChange })
  const send = async (files: File[]) => {
    setErr(null)
    for (const f of files) {
      setBusy((b) => [...b, f.name])
      try { await upload(`/api/issues/${issueId}/attachments`, f); onChange() } catch (x) { setErr(x) } finally { setBusy((b) => { const i = b.indexOf(f.name); return b.filter((_, j) => j !== i) }) }
    }
  }
  const onDrop = (e: DragEvent) => { e.preventDefault(); setOver(false); if (!readOnly) send([...e.dataTransfer.files]) }
  const images = items.filter((a) => a.content_type.startsWith('image/'))
  const others = items.filter((a) => !a.content_type.startsWith('image/'))
  return (
    <Section title="Attachments" icon={Paperclip} id="sec-attachments" count={items.length ? String(items.length) : undefined}
      actions={!readOnly && (
        <label className="btn-ghost cursor-pointer px-2 py-1 text-xs">
          <Plus size={12} />Add files
          <input type="file" multiple className="sr-only" onChange={(e) => { send([...(e.target.files ?? [])]); e.target.value = '' }} />
        </label>
      )}>
      <div onDragOver={(e) => { if (!readOnly && e.dataTransfer.types.includes('Files')) { e.preventDefault(); setOver(true) } }}
        onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(false) }} onDrop={onDrop}
        className={`rounded-lg ${over ? 'ring-2 ring-brand-400 ring-offset-2' : ''}`}>
        {items.length === 0 && busy.length === 0 && (
          <p className="rounded-lg border border-dashed border-zinc-300 px-3 py-4 text-center text-sm text-zinc-500">
            {readOnly ? 'No files.' : 'Drop files here, or use Add files. Up to 20 MB each.'}
          </p>
        )}
        {images.length > 0 && (
          <ul className="mb-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
            {images.map((a) => (
              <li key={a.id} className="group relative overflow-hidden rounded-lg border border-zinc-200 bg-zinc-50">
                <a href={a.url} target="_blank" rel="noopener noreferrer" className="block aspect-video">
                  <img src={a.url} alt={a.filename} loading="lazy" className="h-full w-full object-cover" />
                </a>
                <div className="flex items-center gap-1 px-2 py-1 text-[11px] text-zinc-600">
                  <span className="min-w-0 flex-1 truncate" title={a.filename}>{a.filename}</span>
                  <AttachmentActions a={a} readOnly={readOnly} onRemove={() => remove.mutate(a.id)} />
                </div>
              </li>
            ))}
          </ul>
        )}
        {others.length > 0 && (
          <ul className="divide-y divide-zinc-100 rounded-lg border border-zinc-200">
            {others.map((a) => (
              <li key={a.id} className="flex items-center gap-2 px-3 py-2 text-sm">
                <FileText size={15} className="shrink-0 text-zinc-400" />
                <a href={a.url} target="_blank" rel="noopener noreferrer" className="min-w-0 flex-1 truncate hover:underline" title={a.filename}>{a.filename}</a>
                <span className="hidden shrink-0 text-xs text-zinc-500 sm:inline" title={fullTime(a.created_at)}>
                  {bytes(a.size)} · {a.uploaded_by === me ? 'you' : a.uploader_name || 'someone'} · {ago(a.created_at)}
                </span>
                <AttachmentActions a={a} readOnly={readOnly} onRemove={() => remove.mutate(a.id)} />
              </li>
            ))}
          </ul>
        )}
        {busy.length > 0 && <p className="mt-2 text-xs text-zinc-500" role="status">Uploading {busy.join(', ')}…</p>}
      </div>
      <FormError error={err ?? remove.error} />
    </Section>
  )
}

function AttachmentActions({ a, readOnly, onRemove }: { a: IssueAttachment; readOnly: boolean; onRemove: () => void }) {
  return (
    <span className="flex shrink-0 items-center gap-0.5">
      <a href={`${a.url}?download=1`} className="rounded p-1 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-800" aria-label={`Download ${a.filename}`} title="Download"><Download size={13} /></a>
      {!readOnly && (
        <ConfirmButton className="rounded p-1 text-zinc-500 hover:bg-zinc-100 hover:text-red-600" ariaLabel={`Remove ${a.filename}`} title="Remove" confirmLabel="Remove?" onConfirm={onRemove}>
          <X size={13} />
        </ConfirmButton>
      )}
    </span>
  )
}

// ---- small parts ----

export function PointsBadge({ points }: { points: number }) {
  return <span className="shrink-0 rounded-full bg-zinc-100 px-1.5 text-[11px] font-medium text-zinc-600" title={`${points} story points`} aria-label={`${points} story points`}>{fmtPoints(points)}</span>
}

export const fmtPoints = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1))

export function Avatar({ name }: { name: string }) {
  return (
    <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-brand-100 text-[9px] font-semibold text-brand-700" title={name} aria-label={`Assigned to ${name}`}>
      {initials(name, '')}
    </span>
  )
}

export function AddLine({ placeholder, onAdd, autoFocus }: { placeholder: string; onAdd: (text: string) => Promise<unknown>; autoFocus?: boolean }) {
  const [v, setV] = useState('')
  const [err, setErr] = useState<unknown>(null)
  const [busy, setBusy] = useState(false)
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (!v.trim()) return
    setBusy(true)
    try { await onAdd(v.trim()); setV(''); setErr(null) } catch (x) { setErr(x) } finally { setBusy(false) }
  }
  return (
    <form onSubmit={submit} className="mt-1 mb-2">
      <input className="input py-1 text-sm" placeholder={`+ ${placeholder} (Enter)`} aria-label={placeholder} value={v} disabled={busy} autoFocus={autoFocus} onChange={(e) => setV(e.target.value)} />
      <FormError error={err} />
    </form>
  )
}
