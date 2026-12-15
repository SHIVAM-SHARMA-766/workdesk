import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowUpRight, ChevronDown, ChevronUp, Tag as TagIcon, Ticket as TicketIcon } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { FormError } from '../../auth/AuthLayout'
import { DateInput } from '../../components/DateInput'
import { IssueTypeIcon } from '../../components/IssueTypeIcon'
import { LinkedItems } from '../../components/LinkedItems'
import { SlaBlock } from '../../components/Sla'
import { TimePanel } from '../../components/Timer'
import { useAccess } from '../../lib/access'
import { del, get, patch, put } from '../../lib/api'
import { useAutoGrow } from '../../lib/autogrow'
import { ago, dueLabel, fullTime } from '../../lib/format'
import { optionLabel, personTitle, useTeam } from '../../lib/team'
import type { IssueDetail, Tag, TaskThread, Ticket } from '../../lib/types'
import { ProjectChip, StatusPill } from '../tickets/shared'
import { DueTag, PrioritySelect, PriorityTag, StatusSelect, TypeSelect } from './colors'
import { Attachments, Checklist, Description, EpicIssues, fmtPoints, Subtasks } from './TaskSections'

// The pieces of a task, used by its own page (/tasks/WD-12) and by the
// panels beside a board (TaskDrawers).

export const POINTS = [0, 0.5, 1, 2, 3, 5, 8, 13, 20, 40, 100]

// Query keys that show tasks; every change to a task refreshes them.
function useTaskRefresh(id: number) {
  const qc = useQueryClient()
  return () => {
    for (const k of ['issue', 'board', 'issues-cal', 'issues', 'epics', 'task-history', 'my-tasks', 'ticket-tasks', 'links']) qc.invalidateQueries({ queryKey: [k] })
    qc.invalidateQueries({ queryKey: ['task-thread', id] })
  }
}

// A task by its key (WD-12) or, from older links, its numeric id.
export function useTask(ref: string) {
  const numeric = /^\d+$/.test(ref)
  const byKey = useQuery({
    queryKey: ['issue-key', ref.toUpperCase()],
    queryFn: () => get<{ id: number; project_id: number }>(`/api/issues/by-key/${encodeURIComponent(ref)}`),
    enabled: !!ref && !numeric, retry: false,
  })
  const id = numeric ? Number(ref) : byKey.data?.id
  const d = useQuery({ queryKey: ['issue', id], queryFn: () => get<IssueDetail>(`/api/issues/${id}`), enabled: !!id, retry: false })
  return { id, detail: d.data, error: byKey.error ?? d.error }
}

// Saving a task: every field saves on change and says so for a moment.
export function useTaskEdit(id: number, onDeleted: () => void) {
  const refresh = useTaskRefresh(id)
  const [saved, setSaved] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  const update = useMutation({
    mutationFn: (b: Record<string, unknown>) => patch(`/api/issues/${id}`, b),
    onSuccess: () => {
      refresh()
      setSaved(true)
      clearTimeout(timer.current)
      timer.current = setTimeout(() => setSaved(false), 1800)
    },
  })
  const remove = useMutation({ mutationFn: () => del(`/api/issues/${id}`), onSuccess: () => { onDeleted(); refresh() } })
  return { refresh, update, remove, state: update.isPending ? 'Saving…' : saved ? 'Saved' : '' }
}
export type TaskEdit = ReturnType<typeof useTaskEdit>

export const deleteLabel = (d: IssueDetail) =>
  `Delete ${d.issue.key}${d.subtasks.length ? ` and ${d.subtasks.length} subtask${d.subtasks.length > 1 ? 's' : ''}` : ''}?`

export function useCopyLink(key: string): [boolean, () => void] {
  const [copied, setCopied] = useState(false)
  return [copied, () => {
    navigator.clipboard?.writeText(`${location.origin}/tasks/${key}`).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500) })
  }]
}

export function TaskTitle({ d, edit, small }: { d: IssueDetail; edit: TaskEdit; small?: boolean }) {
  const { readOnly } = useAccess()
  const is = d.issue
  const [title, setTitle] = useState(is.title)
  const ref = useAutoGrow<HTMLTextAreaElement>(title)
  useEffect(() => setTitle(is.title), [is.title])
  const save = () => {
    const t = title.trim()
    if (!t) setTitle(is.title)
    else if (t !== is.title) edit.update.mutate({ title: t })
  }
  return (
    <>
      <div className="flex items-start gap-2">
        {!small && <span className="mt-2"><IssueTypeIcon type={is.type} size={18} /></span>}
        <textarea className={`w-full resize-none overflow-hidden rounded-md border border-transparent bg-transparent px-1 py-0.5 font-semibold leading-snug outline-none hover:border-zinc-200 focus:border-brand-500 disabled:hover:border-transparent ${small ? 'text-lg' : 'text-2xl'}`}
          ref={ref} rows={1} value={title} disabled={readOnly} aria-label="Title" maxLength={300}
          onChange={(e) => setTitle(e.target.value.replace(/\n/g, ' '))} onBlur={save}
          onKeyDown={(e) => {
            if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur() }
            if (e.key === 'Escape') { e.preventDefault(); setTitle(is.title); e.currentTarget.blur() }
          }} />
      </div>
      {is.completed_at && <p className={`mt-1 text-xs text-emerald-700 ${small ? 'ml-1' : 'ml-8'}`}>Done {ago(is.completed_at)}</p>}
    </>
  )
}

// Every property of a task. `rows` puts each label beside its value and
// keeps the boxes quiet until pointed at (the side panel). `brief` (phones)
// starts with status and assignee, so the description is on the first screen;
// the rest opens in place.
export function TaskProps({ d, edit, rows, brief }: { d: IssueDetail; edit: TaskEdit; rows?: boolean; brief?: boolean }) {
  const { people } = useTeam()
  const { user: me, readOnly: ro } = useAccess()
  const { issue: is, columns, sprints, epics } = d
  const { update, refresh } = edit
  const isEpic = is.type === 'epic'
  const due = is.due_date && !is.completed_at ? dueLabel(is.due_date, false) : null
  const set = (b: Record<string, unknown>) => update.mutate(b)
  const [all, setAll] = useState(false)
  const status = (
    <Prop label="Status" htmlFor="f-status">
      <StatusSelect id="f-status" value={is.column_id} columns={columns} disabled={ro} onChange={(c) => set({ column_id: c })} />
    </Prop>
  )
  const assignee = (
    <Prop label="Assignee" htmlFor="f-assignee">
      <select id="f-assignee" title={personTitle(people, is.assignee_id)} className="input py-1" value={is.assignee_id ?? 0} disabled={ro} onChange={(e) => set({ assignee_id: Number(e.target.value) })}>
        <option value={0}>Unassigned</option>
        {is.assignee_id && !people.some((x) => x.id === is.assignee_id) && <option value={is.assignee_id}>{is.assignee_name}</option>}
        {people.map((x) => <option key={x.id} value={x.id}>{optionLabel(x, me?.id)}</option>)}
      </select>
      {!ro && me && is.assignee_id !== me.id && <button className="mt-1 text-xs text-brand-600 hover:underline group-data-[rows]/props:mb-1 group-data-[rows]/props:mt-0 group-data-[rows]/props:ml-2" onClick={() => set({ assignee_id: me.id })}>Assign to me</button>}
    </Prop>
  )
  if (brief && !all) {
    return (
      <div className="space-y-3">
        <FormError error={update.error} />
        <div className="grid grid-cols-2 gap-3">{status}{assignee}</div>
        <button type="button" className="-mx-1 flex min-h-9 w-[calc(100%+0.5rem)] flex-wrap items-center gap-1.5 rounded-md px-1 text-left text-xs text-zinc-600 hover:bg-zinc-50" aria-expanded={false} onClick={() => setAll(true)}>
          <PriorityTag p={is.priority} />
          {is.due_date && <DueTag due={is.due_date} done={!!is.completed_at} />}
          {!isEpic && is.story_points != null && <span>{fmtPoints(is.story_points)} pts</span>}
          <span className="ml-auto flex items-center gap-1 font-medium text-brand-600">All details <ChevronDown size={14} /></span>
        </button>
      </div>
    )
  }
  return (
    <div data-rows={rows ? '' : undefined} className={`group/props flex flex-col ${rows
      ? 'gap-1 [&_.input]:border-transparent [&_.input]:bg-transparent [&_.input]:pl-2 [&_.input:enabled:hover]:border-zinc-300 [&_.input:focus]:border-brand-500' : 'gap-3'}`}>
      <FormError error={update.error} />
      {status}
      {assignee}
      <Prop label="Reporter" htmlFor="f-reporter">
        <select id="f-reporter" title={personTitle(people, is.reporter_id)} className="input py-1" value={is.reporter_id ?? 0} disabled={ro} onChange={(e) => set({ reporter_id: Number(e.target.value) })}>
          <option value={0}>Nobody</option>
          {is.reporter_id && !people.some((x) => x.id === is.reporter_id) && <option value={is.reporter_id}>{is.reporter_name}</option>}
          {people.map((x) => <option key={x.id} value={x.id}>{optionLabel(x, me?.id)}</option>)}
        </select>
      </Prop>
      <div className="grid grid-cols-2 gap-3 group-data-[rows]/props:contents">
        <Prop label="Priority" htmlFor="f-priority">
          <PrioritySelect id="f-priority" value={is.priority} disabled={ro} onChange={(priority) => set({ priority })} />
        </Prop>
        <Prop label="Type" htmlFor="f-type">
          <TypeSelect id="f-type" value={is.type} subtask={!!is.parent_id} disabled={ro} onChange={(type) => set({ type })} />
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
        {due && <p className={`mt-1 w-fit rounded px-1.5 text-xs group-data-[rows]/props:ml-2 ${due.cls}`}>{due.hint}</p>}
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
      <TagsProp issueId={is.id} tags={is.tags} readOnly={ro} onChange={refresh} />
      {brief && <button type="button" className="flex min-h-9 items-center justify-center gap-1 text-xs font-medium text-brand-600" aria-expanded onClick={() => setAll(false)}>Fewer details <ChevronUp size={14} /></button>}
    </div>
  )
}

// The helpdesk ticket(s) behind a task: status, group, people and SLA
// clocks, with a link to the ticket. Nothing shows without a linked ticket
// the person may open. `except` is the ticket already on the screen.
export function TaskTickets({ id, except }: { id: number; except?: number }) {
  const thread = useTaskThread(id)
  const tickets = (thread.data?.tickets ?? []).filter((t) => t.id !== except)
  if (!tickets.length) return null
  return <div className="space-y-3">{tickets.map((t) => <TicketCard key={t.id} t={t} />)}</div>
}

export function useTaskThread(id: number) {
  return useQuery({ queryKey: ['task-thread', id], queryFn: () => get<TaskThread>(`/api/thread/issue/${id}`), refetchInterval: 60_000 })
}

function TicketCard({ t }: { t: Ticket }) {
  const row = (label: string, value: ReactNode) => (
    <div className="grid grid-cols-[6rem_minmax(0,1fr)] items-center gap-2"><dt className="text-zinc-500">{label}</dt><dd className="min-w-0 truncate text-zinc-800">{value}</dd></div>
  )
  return (
    <section className="card overflow-hidden" aria-label={`Ticket ${t.id}`} data-ticket={t.id}>
      <Link to={`/tickets/${t.id}`} className="group flex items-start gap-2 border-b border-zinc-100 bg-zinc-50 px-3 py-2 text-sm hover:bg-brand-50/60">
        <TicketIcon size={14} className="mt-0.5 shrink-0 text-zinc-400" />
        <span className="min-w-0 flex-1">
          <span className="block text-[11px] text-zinc-500">Ticket <span className="font-mono">#{t.id}</span></span>
          <span className="line-clamp-2 font-medium group-hover:underline">{t.subject || '(no subject)'}</span>
        </span>
        <ArrowUpRight size={14} className="mt-0.5 shrink-0 text-zinc-400 group-hover:text-brand-600" />
      </Link>
      <div className="space-y-2.5 p-3">
        <dl className="space-y-1.5 text-xs">
          {row('Status', <StatusPill s={t.status} name={t.status_name} color={t.status_color} />)}
          {row('Group', <ProjectChip name={t.project_name} color={t.project_color} keyText={t.project_key} group={t.group_name} groupColor={t.group_color} />)}
          {row('Priority', <PriorityTag p={t.priority} />)}
          {row('Assignee', t.assignee_name || <span className="text-zinc-500">Unassigned</span>)}
          {row('Requester', <span title={t.requester_email}>{t.requester_name || t.requester_email}</span>)}
        </dl>
        <SlaBlock t={t} />
      </div>
    </section>
  )
}

// Description, subtasks (or an epic's tasks), checklist and files.
export function TaskWork({ d, edit }: { d: IssueDetail; edit: TaskEdit }) {
  const { user: me, readOnly: ro } = useAccess()
  const { issue: is } = d
  const { refresh } = edit
  return (
    <>
      <Description issue={is} readOnly={ro} onSave={(description) => edit.update.mutateAsync({ description })} onAttached={refresh} />
      {is.type === 'epic' && <EpicIssues epic={is} items={d.epic_issues} readOnly={ro} onChange={refresh} />}
      {is.type !== 'epic' && !is.parent_id && <Subtasks issue={is} items={d.subtasks} readOnly={ro} onChange={refresh} />}
      <Checklist issueId={is.id} items={d.checklist} readOnly={ro} onChange={refresh} />
      <Attachments issueId={is.id} items={d.attachments} readOnly={ro} me={me?.id} onChange={refresh} />
    </>
  )
}

// Time, links and dates.
export function TaskExtras({ d }: { d: IssueDetail }) {
  const is = d.issue
  return (
    <>
      <div className="card p-4">
        <h2 className="mb-2 text-xs font-semibold uppercase tracking-wide text-zinc-500">Time</h2>
        <TimePanel type="issue" id={is.id} />
      </div>
      <LinkedItems type="issue" id={is.id} title />
      <dl className="space-y-1 px-1 text-xs text-zinc-500">
        <div className="flex justify-between gap-2"><dt>Created</dt><dd title={fullTime(is.created_at)}>{fullTime(is.created_at)}</dd></div>
        <div className="flex justify-between gap-2"><dt>Updated</dt><dd title={fullTime(is.updated_at)}>{ago(is.updated_at)}</dd></div>
        {is.completed_at && <div className="flex justify-between gap-2"><dt>Done</dt><dd>{fullTime(is.completed_at)}</dd></div>}
      </dl>
    </>
  )
}

function Prop({ label, htmlFor, children }: { label: string; htmlFor?: string; children: ReactNode }) {
  return (
    <div className="group-data-[rows]/props:grid group-data-[rows]/props:grid-cols-[6rem_minmax(0,1fr)] group-data-[rows]/props:items-start">
      <label htmlFor={htmlFor} className="label group-data-[rows]/props:mb-0 group-data-[rows]/props:pt-2">{label}</label>
      <div className="min-w-0">{children}</div>
    </div>
  )
}

// A number saved on blur or Enter; empty clears (onSave(null)).
function NumberField({ id, value, step, max, list, disabled, onSave }: {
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
