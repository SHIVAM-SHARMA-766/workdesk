import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, ChevronRight, Link2, Tag as TagIcon, Trash2 } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useAutoGrow } from '../../lib/autogrow'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { FormError } from '../../auth/AuthLayout'
import { ConfirmButton } from '../../components/ConfirmButton'
import { ISSUE_TYPES, IssueTypeIcon, PRIORITY_DOT } from '../../components/IssueTypeIcon'
import { LinkedItems } from '../../components/LinkedItems'
import { TimePanel } from '../../components/Timer'
import { useAccess } from '../../lib/access'
import { useMedia } from '../../lib/media'
import { del, get, patch, put } from '../../lib/api'
import { ago, fullTime } from '../../lib/format'
import { optionLabel, useTeam } from '../../lib/team'
import type { IssueDetail, Tag } from '../../lib/types'
import { TaskActivity } from './TaskActivity'
import { Attachments, Checklist, Description, EpicIssues, fmtPoints, Subtasks } from './TaskSections'
import { DateInput } from '../../components/DateInput'

export const PRIORITIES = ['low', 'normal', 'high', 'urgent'] as const
export const POINTS = [0, 0.5, 1, 2, 3, 5, 8, 13, 20, 40, 100]

// Query keys that show tasks; every change on this page refreshes them.
export function useTaskRefresh(id?: number) {
  const qc = useQueryClient()
  return () => {
    for (const k of ['issue', 'board', 'issues-cal', 'issues', 'epics', 'task-history', 'my-tasks']) qc.invalidateQueries({ queryKey: [k] })
    if (id) qc.invalidateQueries({ queryKey: ['task-thread', id] })
  }
}

// /tasks/:ref — a task on its own page. ref is its key (WD-12) or, from
// older links, its numeric id (replaced by the key once loaded).
export function TaskPage() {
  const { ref = '' } = useParams()
  const nav = useNavigate()
  const numeric = /^\d+$/.test(ref)
  const byKey = useQuery({
    queryKey: ['issue-key', ref.toUpperCase()],
    queryFn: () => get<{ id: number; project_id: number }>(`/api/issues/by-key/${encodeURIComponent(ref)}`),
    enabled: !numeric, retry: false,
  })
  const id = numeric ? Number(ref) : byKey.data?.id
  const d = useQuery({ queryKey: ['issue', id], queryFn: () => get<IssueDetail>(`/api/issues/${id}`), enabled: !!id, retry: false })
  useEffect(() => {
    if (d.data && ref !== d.data.issue.key) nav(`/tasks/${d.data.issue.key}`, { replace: true })
  }, [d.data, ref, nav])
  useEffect(() => {
    if (d.data) document.title = `${d.data.issue.key} ${d.data.issue.title} · workdesk`
    return () => { document.title = 'workdesk' }
  }, [d.data])

  const err = byKey.error ?? d.error
  if (err) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-10 md:px-8">
        <h1 className="text-lg font-semibold">Task {ref.toUpperCase()} not found</h1>
        <p className="mt-2 text-sm text-zinc-600">It may have been deleted, or it is on a board you don’t have access to.</p>
        <Link to="/boards" className="btn-ghost mt-4">Back to boards</Link>
      </div>
    )
  }
  if (!d.data || !id) return <p className="p-8 text-sm text-zinc-500">Loading…</p>
  return <Task key={id} id={id} d={d.data} />
}

function Task({ id, d }: { id: number; d: IssueDetail }) {
  const nav = useNavigate()
  const { people } = useTeam()
  const { user: me, readOnly } = useAccess()
  const refresh = useTaskRefresh(id)
  const [saved, setSaved] = useState(false)
  const savedTimer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const update = useMutation({
    mutationFn: (b: Record<string, unknown>) => patch(`/api/issues/${id}`, b),
    onSuccess: () => {
      refresh()
      setSaved(true)
      clearTimeout(savedTimer.current)
      savedTimer.current = setTimeout(() => setSaved(false), 1800)
    },
  })
  const remove = useMutation({ mutationFn: () => del(`/api/issues/${id}`), onSuccess: () => { refresh(); nav(`/boards/${d.issue.project_id}`) } })
  const { issue: is, project, parent, columns, sprints, epics } = d
  const isEpic = is.type === 'epic'
  const set = (b: Record<string, unknown>) => update.mutate(b)
  const ro = readOnly

  const [title, setTitle] = useState(is.title)
  const titleRef = useAutoGrow<HTMLTextAreaElement>(title)
  useEffect(() => setTitle(is.title), [is.title])
  const saveTitle = () => {
    const t = title.trim()
    if (!t) setTitle(is.title)
    else if (t !== is.title) set({ title: t })
  }

  // Time, links and dates: beside the details on a wide screen, after the
  // work on a phone (so the description isn't pushed down).
  const wide = useMedia('(min-width: 1024px)')
  const extras = (
    <>
      <div className="card p-4">
        <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-zinc-500">Time</h2>
        <TimePanel type="issue" id={id} />
      </div>
      <div className="card p-4">
        <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-zinc-500">Linked</h2>
        <LinkedItems type="issue" id={id} />
      </div>
      <dl className="space-y-1 px-1 text-xs text-zinc-500">
        <div className="flex justify-between gap-2"><dt>Created</dt><dd title={fullTime(is.created_at)}>{fullTime(is.created_at)}</dd></div>
        <div className="flex justify-between gap-2"><dt>Updated</dt><dd title={fullTime(is.updated_at)}>{ago(is.updated_at)}</dd></div>
        {is.completed_at && <div className="flex justify-between gap-2"><dt>Done</dt><dd>{fullTime(is.completed_at)}</dd></div>}
      </dl>
    </>
  )

  const [copied, setCopied] = useState(false)
  const copyLink = () => {
    navigator.clipboard?.writeText(`${location.origin}/tasks/${is.key}`).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500) })
  }

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-6xl px-4 py-4 md:px-8 md:py-6">
        <nav aria-label="Breadcrumb" className="mb-3 flex flex-wrap items-center gap-1.5 text-sm text-zinc-500">
          <Link to="/boards" className="hover:underline">Boards</Link>
          <ChevronRight size={13} className="text-zinc-300" />
          <Link to={`/boards/${project.id}`} className="flex items-center gap-1.5 hover:underline">
            <span className="rounded px-1.5 py-0.5 font-mono text-[11px] font-semibold text-white" style={{ background: project.color }}>{project.key}</span>
            {project.name}
          </Link>
          {is.epic_key && !isEpic && (
            <>
              <ChevronRight size={13} className="text-zinc-300" />
              <Link to={`/tasks/${is.epic_key}`} className="flex max-w-[16rem] items-center gap-1 hover:underline" title={`Epic ${is.epic_key} ${is.epic_title}`}>
                <IssueTypeIcon type="epic" size={13} /><span className="truncate">{is.epic_title}</span>
              </Link>
            </>
          )}
          {parent && (
            <>
              <ChevronRight size={13} className="text-zinc-300" />
              <Link to={`/tasks/${parent.key}`} className="flex max-w-[16rem] items-center gap-1 hover:underline" title={`${parent.key} ${parent.title}`}>
                <IssueTypeIcon type={parent.type} size={13} /><span className="font-mono text-xs">{parent.key}</span>
              </Link>
            </>
          )}
          <ChevronRight size={13} className="text-zinc-300" />
          <span className="font-mono text-xs text-zinc-700" aria-current="page">{is.key}</span>
          <span className="ml-auto flex items-center gap-1">
            <button className="btn-ghost px-2 py-1 text-xs" onClick={copyLink} aria-label="Copy link to this task">
              {copied ? <Check size={13} /> : <Link2 size={13} />}{copied ? 'Copied' : 'Copy link'}
            </button>
            {!ro && (
              <ConfirmButton className="btn-ghost px-2 py-1 text-xs text-red-600" onConfirm={() => remove.mutate()}
                confirmLabel={`Delete ${is.key}${d.subtasks.length ? ` and ${d.subtasks.length} subtask${d.subtasks.length > 1 ? 's' : ''}` : ''}?`}>
                <Trash2 size={13} />Delete
              </ConfirmButton>
            )}
          </span>
        </nav>
        <FormError error={remove.error} />

        {/* Title, then details, then the work: on a phone the details come
            right after the title; on a wide screen they sit on the right. */}
        <div className="grid gap-x-8 gap-y-2 lg:grid-cols-[minmax(0,1fr)_18rem] lg:grid-rows-[auto_1fr]">
          <div className="order-1 min-w-0 lg:col-start-1 lg:row-start-1">
            <div className="flex items-start gap-2">
              <span className="mt-2"><IssueTypeIcon type={is.type} size={18} /></span>
              <textarea className="w-full resize-none overflow-hidden rounded-md border border-transparent bg-transparent px-1 py-0.5 text-2xl font-semibold leading-snug outline-none hover:border-zinc-200 focus:border-brand-500 disabled:hover:border-transparent"
                ref={titleRef} rows={1} value={title} disabled={ro} aria-label="Title" maxLength={300}
                onChange={(e) => setTitle(e.target.value.replace(/\n/g, ' '))} onBlur={saveTitle}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') { e.preventDefault(); (e.target as HTMLTextAreaElement).blur() }
                  if (e.key === 'Escape') { setTitle(is.title); (e.target as HTMLTextAreaElement).blur() }
                }} />
            </div>
            {is.completed_at && <p className="ml-8 mt-1 text-xs text-emerald-700">Done {ago(is.completed_at)}</p>}
          </div>

          <main className="order-3 min-w-0 lg:col-start-1 lg:row-start-2">
            <Description issue={is} readOnly={ro} onSave={(description) => update.mutateAsync({ description })} onAttached={refresh} />
            {isEpic && <EpicIssues epic={is} items={d.epic_issues} columns={columns} readOnly={ro} onChange={refresh} />}
            {!isEpic && !is.parent_id && <Subtasks issue={is} items={d.subtasks} readOnly={ro} onChange={refresh} />}
            <Checklist issueId={id} items={d.checklist} readOnly={ro} onChange={refresh} />
            <Attachments issueId={id} items={d.attachments} readOnly={ro} me={me?.id} onChange={refresh} />
            <TaskActivity id={id} comments={d.comments} readOnly={ro} onChange={refresh} />
            {!wide && <div className="mt-8 space-y-4">{extras}</div>}
          </main>

          <aside className="order-2 mt-4 space-y-4 lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:mt-0 lg:sticky lg:top-4 lg:self-start" aria-label="Details">
            <div className="card space-y-3 p-4">
              <div className="flex h-4 items-center justify-between">
                <h2 className="text-xs font-semibold uppercase tracking-wide text-zinc-500">Details</h2>
                <span className="text-[11px] text-emerald-700" role="status">{update.isPending ? 'Saving…' : saved ? 'Saved' : ''}</span>
              </div>
              <FormError error={update.error} />
              <Prop label="Status" htmlFor="f-status">
                <select id="f-status" className="input py-1" value={is.column_id} disabled={ro} onChange={(e) => set({ column_id: Number(e.target.value) })}>
                  {columns.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              </Prop>
              <Prop label="Assignee" htmlFor="f-assignee">
                <select id="f-assignee" className="input py-1" value={is.assignee_id ?? 0} disabled={ro} onChange={(e) => set({ assignee_id: Number(e.target.value) })}>
                  <option value={0}>Unassigned</option>
                  {is.assignee_id && !people.some((x) => x.id === is.assignee_id) && <option value={is.assignee_id}>{is.assignee_name}</option>}
                  {people.map((x) => <option key={x.id} value={x.id}>{optionLabel(x, me?.id)}</option>)}
                </select>
                {!ro && me && is.assignee_id !== me.id && <button className="mt-1 text-xs text-brand-600 hover:underline" onClick={() => set({ assignee_id: me.id })}>Assign to me</button>}
              </Prop>
              <Prop label="Reporter" htmlFor="f-reporter">
                <select id="f-reporter" className="input py-1" value={is.reporter_id ?? 0} disabled={ro} onChange={(e) => set({ reporter_id: Number(e.target.value) })}>
                  <option value={0}>Nobody</option>
                  {is.reporter_id && !people.some((x) => x.id === is.reporter_id) && <option value={is.reporter_id}>{is.reporter_name}</option>}
                  {people.map((x) => <option key={x.id} value={x.id}>{optionLabel(x, me?.id)}</option>)}
                </select>
              </Prop>
              <div className="grid grid-cols-2 gap-3">
                <Prop label="Priority" htmlFor="f-priority">
                  <div className="flex items-center gap-1.5">
                    <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${PRIORITY_DOT[is.priority]}`} />
                    <select id="f-priority" className="input py-1 capitalize" value={is.priority} disabled={ro} onChange={(e) => set({ priority: e.target.value })}>
                      {PRIORITIES.map((p) => <option key={p} value={p}>{p}</option>)}
                    </select>
                  </div>
                </Prop>
                <Prop label="Type" htmlFor="f-type">
                  <select id="f-type" className="input py-1 capitalize" value={is.type} disabled={ro} onChange={(e) => set({ type: e.target.value })}>
                    {ISSUE_TYPES.filter((t) => t !== 'epic' || !is.parent_id).map((t) => <option key={t} value={t}>{t}</option>)}
                  </select>
                </Prop>
                {isEpic ? (
                  <Prop label="Story points">
                    <p className="py-1 text-sm text-zinc-700" title="An epic's points are the sum of its tasks' points">
                      {fmtPoints(is.epic_points)} <span className="text-xs text-zinc-500">from its tasks</span>
                    </p>
                  </Prop>
                ) : (
                  <Prop label="Story points" htmlFor="f-points">
                    <NumberField id="f-points" value={is.story_points} step={0.5} max={999} list="points-list" disabled={ro} onSave={(v) => set({ story_points: v ?? -1 })} />
                    <datalist id="points-list">{POINTS.map((p) => <option key={p} value={p} />)}</datalist>
                  </Prop>
                )}
                <Prop label="Estimate (h)" htmlFor="f-estimate">
                  <NumberField id="f-estimate" value={is.estimate_hours} step={0.5} max={9999} disabled={ro} onSave={(v) => set({ estimate_hours: v ?? -1 })} />
                </Prop>
              </div>
              <Prop label="Due" htmlFor="f-due">
                <DateInput id="f-due" className="py-1" value={is.due_date ?? ''} disabled={ro} onChange={(v) => set({ due_date: v })} placeholder="No due date" />
              </Prop>
              <Prop label="Sprint" htmlFor="f-sprint">
                <select id="f-sprint" className="input py-1" value={is.sprint_id ?? 0} disabled={ro} onChange={(e) => set({ sprint_id: Number(e.target.value) })}>
                  <option value={0}>Backlog (no sprint)</option>
                  {sprints.filter((s) => s.state !== 'closed' || s.id === is.sprint_id).map((s) => <option key={s.id} value={s.id}>{s.name}{s.state === 'active' ? ' (active)' : ''}</option>)}
                </select>
              </Prop>
              {!isEpic && (
                <Prop label="Epic" htmlFor="f-epic">
                  {is.parent_id ? (
                    <p className="text-sm text-zinc-600">{is.epic_key ? <Link to={`/tasks/${is.epic_key}`} className="text-brand-600 hover:underline">{is.epic_key} {is.epic_title}</Link> : 'None'}
                      <span className="block text-[11px] text-zinc-500">Subtasks follow their parent’s epic.</span></p>
                  ) : (
                    <select id="f-epic" className="input py-1" value={is.epic_id ?? 0} disabled={ro} onChange={(e) => set({ epic_id: Number(e.target.value) })}>
                      <option value={0}>No epic</option>
                      {epics.filter((e) => !e.done || e.id === is.epic_id).map((e) => <option key={e.id} value={e.id}>{e.key} {e.title}{e.done ? ' (done)' : ''}</option>)}
                    </select>
                  )}
                </Prop>
              )}
              <TagsProp issueId={id} tags={is.tags} readOnly={ro} onChange={refresh} />
            </div>

            {wide && extras}
          </aside>
        </div>
      </div>
    </div>
  )
}

function Prop({ label, htmlFor, children }: { label: string; htmlFor?: string; children: ReactNode }) {
  return (
    <div>
      <label htmlFor={htmlFor} className="label">{label}</label>
      {children}
    </div>
  )
}

// A number saved on blur or Enter; empty clears (onSave(null)).
export function NumberField({ id, value, step, max, list, disabled, onSave }: {
  id: string; value: number | null; step: number; max: number; list?: string; disabled?: boolean; onSave: (v: number | null) => void
}) {
  const [v, setV] = useState(value == null ? '' : String(value))
  useEffect(() => setV(value == null ? '' : String(value)), [value])
  const commit = () => {
    const next = v.trim() === '' ? null : Number(v)
    if (next != null && (Number.isNaN(next) || next < 0)) { setV(value == null ? '' : String(value)); return }
    if (next !== value) onSave(next)
  }
  return (
    <input id={id} className="input py-1" type="number" inputMode="decimal" min={0} max={max} step={step} list={list} value={v} disabled={disabled} placeholder="—"
      onChange={(e) => setV(e.target.value)} onBlur={commit} onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }} />
  )
}

function TagsProp({ issueId, tags, readOnly, onChange }: { issueId: number; tags: IssueDetail['issue']['tags']; readOnly: boolean; onChange: () => void }) {
  const all = useQuery({ queryKey: ['tags'], queryFn: () => get<{ items: Tag[] }>('/api/tags') })
  const [open, setOpen] = useState(false)
  const toggle = useMutation({
    mutationFn: ({ tag, on }: { tag: number; on: boolean }) => (on ? put(`/api/issues/${issueId}/tags/${tag}`) : del(`/api/issues/${issueId}/tags/${tag}`)),
    onSuccess: onChange,
  })
  const ids = new Set(tags.map((t) => t.id))
  return (
    <div>
      <div className="flex items-center justify-between">
        <span className="label mb-0">Tags</span>
        {!readOnly && (
          <button className="flex items-center gap-1 text-xs text-brand-600 hover:underline" onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-controls="task-tags">
            <TagIcon size={11} />{open ? 'Done' : 'Edit'}
          </button>
        )}
      </div>
      <div className="mt-1 flex flex-wrap gap-1">
        {tags.length === 0 && !open && <span className="text-sm text-zinc-400">None</span>}
        {tags.map((t) => <span key={t.id} className="rounded px-1.5 py-0.5 text-xs text-white" style={{ background: t.color }}>{t.name}</span>)}
      </div>
      {open && (
        <div id="task-tags" className="mt-2 max-h-48 overflow-y-auto rounded-md border border-zinc-200 p-1">
          {all.data?.items.length === 0 && <p className="p-2 text-xs text-zinc-500">No tags yet. Admins create them in Settings → Tags.</p>}
          {all.data?.items.map((g) => (
            <label key={g.id} className="flex cursor-pointer items-center gap-2 rounded px-2 py-1 text-sm hover:bg-zinc-50">
              <input type="checkbox" checked={ids.has(g.id)} onChange={(e) => toggle.mutate({ tag: g.id, on: e.target.checked })} />
              <span className="h-2.5 w-2.5 rounded-full" style={{ background: g.color }} />{g.name}
            </label>
          ))}
        </div>
      )}
    </div>
  )
}
