import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronRight, FileText, X } from 'lucide-react'
import { useEffect, useState, type FormEvent } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { FormError } from '../../auth/AuthLayout'
import { ISSUE_TYPES, IssueTypeIcon } from '../../components/IssueTypeIcon'
import { useAccess } from '../../lib/access'
import { get, post, upload } from '../../lib/api'
import { bytes } from '../../lib/format'
import { optionLabel, useTeam } from '../../lib/team'
import type { BoardColumn, EpicRef, Issue, IssueType, Project, Sprint } from '../../lib/types'
import { MarkdownField } from './MarkdownField'
import { PRIORITIES, POINTS } from './TaskPage'

interface Meta { project: Project; columns: BoardColumn[]; sprints: Sprint[]; epics: EpicRef[] }

// /boards/:id/new?type=&epic=&parent=&column=&sprint= — a new task on its
// own page. The board's quick add stays for one-line tasks.
export function NewTask() {
  const projectId = Number(useParams().id)
  const [params] = useSearchParams()
  const nav = useNavigate()
  const qc = useQueryClient()
  const { people } = useTeam()
  const { user: me } = useAccess()
  const meta = useQuery({ queryKey: ['project-meta', projectId], queryFn: () => get<Meta>(`/api/projects/${projectId}/meta`) })
  const parentId = Number(params.get('parent')) || 0
  const parent = useQuery({ queryKey: ['issue', parentId], queryFn: () => get<{ issue: Issue }>(`/api/issues/${parentId}`), enabled: parentId > 0 })

  const initialType = (ISSUE_TYPES as string[]).includes(params.get('type') ?? '') ? (params.get('type') as IssueType) : 'task'
  const [f, setF] = useState({
    title: '', type: initialType, description: '', column_id: Number(params.get('column')) || 0, priority: 'normal',
    assignee_id: 0, reporter_id: -1, story_points: '', estimate_hours: '', due_date: '',
    sprint_id: Number(params.get('sprint')) || 0, epic_id: Number(params.get('epic')) || 0,
  })
  const [files, setFiles] = useState<File[]>([])
  const [err, setErr] = useState<unknown>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [made, setMade] = useState<Issue | null>(null)
  const set = (patch: Partial<typeof f>) => setF((x) => ({ ...x, ...patch }))
  // Default column: the first "to do" column that isn't Backlog, like quick add.
  useEffect(() => {
    if (meta.data && !f.column_id) {
      const cols = meta.data.columns
      const pick = cols.find((c) => c.category === 'todo' && c.name.toLowerCase() !== 'backlog') ?? cols[0]
      if (pick) set({ column_id: pick.id })
    }
  }, [meta.data]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (me && f.reporter_id === -1) set({ reporter_id: me.id }) }, [me]) // eslint-disable-line react-hooks/exhaustive-deps

  const isEpic = f.type === 'epic'
  const submit = async (e: FormEvent, another = false) => {
    e.preventDefault()
    if (!f.title.trim()) return
    setErr(null)
    setBusy('Creating…')
    try {
      const num = (v: string) => (v.trim() === '' ? undefined : Number(v))
      const is = await post<Issue>(`/api/projects/${projectId}/issues`, {
        title: f.title, type: f.type, description: f.description, column_id: f.column_id || undefined, priority: f.priority,
        assignee_id: f.assignee_id || undefined, reporter_id: f.reporter_id < 0 ? undefined : f.reporter_id,
        story_points: isEpic ? undefined : num(f.story_points), estimate_hours: num(f.estimate_hours), due_date: f.due_date || undefined,
        sprint_id: f.sprint_id || undefined, epic_id: !isEpic && !parentId ? f.epic_id || undefined : undefined,
        parent_id: parentId || undefined,
      })
      for (const file of files) {
        setBusy(`Uploading ${file.name}…`)
        try { await upload(`/api/issues/${is.id}/attachments`, file) } catch (x) { setErr(x) }
      }
      for (const k of ['board', 'issues', 'issues-cal', 'issue', 'epics', 'project-meta']) qc.invalidateQueries({ queryKey: [k] })
      if (another) {
        setMade(is)
        setF((x) => ({ ...x, title: '', description: '', story_points: '', estimate_hours: '', due_date: '' }))
        setFiles([])
        document.getElementById('nt-title')?.focus()
      } else {
        nav(`/tasks/${is.key}`)
      }
    } catch (x) {
      setErr(x)
    } finally {
      setBusy(null)
    }
  }

  if (meta.isError) return <div className="p-8"><FormError error={meta.error} /></div>
  if (!meta.data) return <p className="p-8 text-sm text-zinc-500">Loading…</p>
  const { project, columns, sprints, epics } = meta.data
  const what = isEpic ? 'epic' : parentId ? 'subtask' : 'task'

  return (
    <div className="h-full overflow-y-auto">
      <form className="mx-auto max-w-4xl px-4 py-4 md:px-8 md:py-6" onSubmit={(e) => submit(e)}>
        <nav aria-label="Breadcrumb" className="mb-3 flex flex-wrap items-center gap-1.5 text-sm text-zinc-500">
          <Link to="/boards" className="hover:underline">Boards</Link>
          <ChevronRight size={13} className="text-zinc-300" />
          <Link to={`/boards/${project.id}`} className="flex items-center gap-1.5 hover:underline">
            <span className="rounded px-1.5 py-0.5 font-mono text-[11px] font-semibold text-white" style={{ background: project.color }}>{project.key}</span>{project.name}
          </Link>
          <ChevronRight size={13} className="text-zinc-300" />
          <span className="text-zinc-700" aria-current="page">New {what}</span>
        </nav>
        <h1 className="mb-1 text-xl font-semibold tracking-tight">New {what}</h1>
        {parent.data && <p className="mb-4 text-sm text-zinc-500">Subtask of <Link className="text-brand-600 hover:underline" to={`/tasks/${parent.data.issue.key}`}>{parent.data.issue.key} {parent.data.issue.title}</Link></p>}
        {made && (
          <p className="mb-4 rounded-md bg-emerald-50 px-3 py-2 text-sm text-emerald-900" role="status">
            Created <Link className="font-medium underline" to={`/tasks/${made.key}`}>{made.key} {made.title}</Link>. Add the next one below.
          </p>
        )}

        <div className="grid grid-cols-1 gap-6 md:grid-cols-[minmax(0,1fr)_16rem]">
          <div className="min-w-0 space-y-4">
            <div>
              <label htmlFor="nt-title" className="label">Title</label>
              <input id="nt-title" className="input text-base" required maxLength={300} autoFocus value={f.title} onChange={(e) => set({ title: e.target.value })}
                placeholder={isEpic ? 'e.g. Customer accounts' : 'e.g. Let customers reset their password'} />
            </div>
            <div>
              <span className="label">Description</span>
              <MarkdownField label="Description" value={f.description} onChange={(v) => set({ description: v })} minRows={10}
                placeholder={isEpic ? 'The goal of this epic and what is in and out of it.' : 'What needs doing, why, and how we know it’s done. Type @ to mention someone.'} />
            </div>
            <div>
              <span className="label">Attachments</span>
              <label className="flex cursor-pointer items-center justify-center rounded-lg border border-dashed border-zinc-300 px-3 py-4 text-sm text-zinc-500 hover:border-brand-400 hover:bg-brand-50/30"
                onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); const picked = [...e.dataTransfer.files]; setFiles((x) => [...x, ...picked]) }}>
                Drop files here or click to choose (up to 20 MB each)
                <input type="file" multiple className="sr-only" onChange={(e) => { const picked = [...(e.target.files ?? [])]; setFiles((x) => [...x, ...picked]); e.target.value = '' }} />
              </label>
              {files.length > 0 && (
                <ul className="mt-2 divide-y divide-zinc-100 rounded-lg border border-zinc-200">
                  {files.map((file, i) => (
                    <li key={i} className="flex items-center gap-2 px-3 py-1.5 text-sm">
                      <FileText size={14} className="shrink-0 text-zinc-400" />
                      <span className="min-w-0 flex-1 truncate">{file.name}</span>
                      <span className="text-xs text-zinc-500">{bytes(file.size)}</span>
                      <button type="button" className="rounded p-0.5 text-zinc-400 hover:text-red-600" aria-label={`Remove ${file.name}`} onClick={() => setFiles((x) => x.filter((_, j) => j !== i))}><X size={13} /></button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>

          <div className="space-y-3">
            <div>
              <label htmlFor="nt-type" className="label">Type</label>
              <div className="flex items-center gap-2">
                <IssueTypeIcon type={f.type} />
                <select id="nt-type" className="input py-1 capitalize" value={f.type} onChange={(e) => set({ type: e.target.value as IssueType })}>
                  {ISSUE_TYPES.filter((t) => t !== 'epic' || !parentId).map((t) => <option key={t} value={t}>{t}</option>)}
                </select>
              </div>
            </div>
            <div>
              <label htmlFor="nt-status" className="label">Status</label>
              <select id="nt-status" className="input py-1" value={f.column_id} onChange={(e) => set({ column_id: Number(e.target.value) })}>
                {columns.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </div>
            <div>
              <label htmlFor="nt-priority" className="label">Priority</label>
              <select id="nt-priority" className="input py-1 capitalize" value={f.priority} onChange={(e) => set({ priority: e.target.value })}>
                {PRIORITIES.map((p) => <option key={p} value={p}>{p}</option>)}
              </select>
            </div>
            <div>
              <label htmlFor="nt-assignee" className="label">Assignee</label>
              <select id="nt-assignee" className="input py-1" value={f.assignee_id} onChange={(e) => set({ assignee_id: Number(e.target.value) })}>
                <option value={0}>Unassigned</option>
                {people.map((x) => <option key={x.id} value={x.id}>{optionLabel(x, me?.id)}</option>)}
              </select>
            </div>
            <div>
              <label htmlFor="nt-reporter" className="label">Reporter</label>
              <select id="nt-reporter" className="input py-1" value={Math.max(0, f.reporter_id)} onChange={(e) => set({ reporter_id: Number(e.target.value) })}>
                <option value={0}>Nobody</option>
                {people.map((x) => <option key={x.id} value={x.id}>{optionLabel(x, me?.id)}</option>)}
              </select>
            </div>
            <div className="grid grid-cols-2 gap-3">
              {!isEpic && <div>
                <label htmlFor="nt-points" className="label">Story points</label>
                <input id="nt-points" className="input py-1" type="number" inputMode="decimal" min={0} max={999} step={0.5} list="nt-points-list" value={f.story_points}
                  onChange={(e) => set({ story_points: e.target.value })} placeholder="—" />
                <datalist id="nt-points-list">{POINTS.map((p) => <option key={p} value={p} />)}</datalist>
              </div>}
              <div>
                <label htmlFor="nt-estimate" className="label">Estimate (h)</label>
                <input id="nt-estimate" className="input py-1" type="number" inputMode="decimal" min={0} max={9999} step={0.5} value={f.estimate_hours}
                  onChange={(e) => set({ estimate_hours: e.target.value })} placeholder="—" />
              </div>
            </div>
            <div>
              <label htmlFor="nt-due" className="label">Due</label>
              <input id="nt-due" className="input py-1" type="date" value={f.due_date} onChange={(e) => set({ due_date: e.target.value })} />
            </div>
            <div>
              <label htmlFor="nt-sprint" className="label">Sprint</label>
              <select id="nt-sprint" className="input py-1" value={f.sprint_id} onChange={(e) => set({ sprint_id: Number(e.target.value) })}>
                <option value={0}>Backlog (no sprint)</option>
                {sprints.filter((s) => s.state !== 'closed').map((s) => <option key={s.id} value={s.id}>{s.name}{s.state === 'active' ? ' (active)' : ''}</option>)}
              </select>
            </div>
            {!isEpic && !parentId && (
              <div>
                <label htmlFor="nt-epic" className="label">Epic</label>
                <select id="nt-epic" className="input py-1" value={f.epic_id} onChange={(e) => set({ epic_id: Number(e.target.value) })}>
                  <option value={0}>No epic</option>
                  {epics.filter((ep) => !ep.done || ep.id === f.epic_id).map((ep) => <option key={ep.id} value={ep.id}>{ep.key} {ep.title}</option>)}
                </select>
              </div>
            )}
          </div>
        </div>

        <div className="mt-6 flex flex-wrap items-center gap-2 border-t border-zinc-200 pt-4">
          <button className="btn-primary" disabled={!!busy || !f.title.trim()}>{busy ?? `Create ${what}`}</button>
          <button type="button" className="btn-ghost" disabled={!!busy || !f.title.trim()} onClick={(e) => submit(e, true)}>Create and add another</button>
          <Link to={parent.data ? `/tasks/${parent.data.issue.key}` : `/boards/${projectId}`} className="btn-ghost">Cancel</Link>
          <FormError error={err} />
        </div>
      </form>
    </div>
  )
}
