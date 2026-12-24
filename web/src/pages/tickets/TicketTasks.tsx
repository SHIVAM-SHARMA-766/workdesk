import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, CheckSquare, ListTree, Maximize2, Plus, Search } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { FormError } from '../../auth/AuthLayout'
import { SectionHead } from '../../components/HelpTip'
import { IssueTypeIcon } from '../../components/IssueTypeIcon'
import { get, post } from '../../lib/api'
import { useAccess } from '../../lib/access'
import type { Issue, Project } from '../../lib/types'
import { DueTag, PriorityTag, TaskStatus, taskTone } from '../tasks/colors'
import { Avatar } from '../tasks/TaskSections'
import { Popover } from './shared'

// The tasks made from (or linked to) a ticket, open ones first.
export function useTicketTasks(ticketId: number) {
  const { can } = useAccess()
  return useQuery({ queryKey: ['ticket-tasks', ticketId], queryFn: () => get<{ items: Issue[] }>(`/api/issues?ticket=${ticketId}`), enabled: ticketId > 0 && can('boards') })
}

// "Board tasks" in the ticket's fields: its tasks, and a picker to make
// another one. A task opens beside the ticket (TicketPage catches the link);
// the corner button opens its own page.
export function TicketTasks({ ticketId }: { ticketId: number }) {
  const qc = useQueryClient()
  const { readOnly } = useAccess()
  const boards = useQuery({ queryKey: ['projects'], queryFn: () => get<{ items: Project[] }>('/api/projects') })
  const tasks = useTicketTasks(ticketId)
  const [made, setMade] = useState<number | null>(null)
  const create = useMutation({
    mutationFn: (projectId: number) => post<{ id: number; project_id: number }>(`/api/tickets/${ticketId}/issue`, { project_id: projectId }),
    onSuccess: (is) => {
      setMade(is.id)
      for (const k of ['links', 'ticket-tasks']) qc.invalidateQueries({ queryKey: [k] })
      setTimeout(() => setMade(null), 4000)
    },
  })
  const items = tasks.data?.items ?? []
  const open = (boards.data?.items ?? []).filter((p) => !p.archived)

  const done = items.filter((t) => t.completed_at).length
  const [q, setQ] = useState('')
  const many = open.length > 5
  const shown = q ? open.filter((p) => `${p.key} ${p.name}`.toLowerCase().includes(q.trim().toLowerCase())) : open

  return (
    <div className="relative" aria-label="Board tasks">
      <SectionHead title="Board tasks" count={items.length ? `${done}/${items.length}` : undefined}
        help="Work this ticket needs on a board. A new task takes the subject and the first message, and links back here. Click a task to open it beside the ticket."
        action={!readOnly && (
          <Popover align="right" width="w-64" button={(o, toggle) => (
            <button className={`flex items-center gap-1 rounded px-1.5 py-0.5 text-xs font-medium text-brand-600 hover:bg-brand-50 ${o ? 'bg-brand-50' : ''}`} onClick={toggle}
              aria-haspopup="menu" aria-expanded={o} disabled={create.isPending}>
              <Plus size={12} />{create.isPending ? 'Creating…' : 'Create task'}
            </button>
          )}>
            {(close) => (
              <div role="menu" className="text-sm">
                <p className="px-2 pb-1 pt-1.5 text-[11px] font-medium uppercase tracking-wide text-zinc-400">Create a task on</p>
                {many && (
                  <div className="relative px-1 pb-1">
                    <Search size={13} className="pointer-events-none absolute left-3.5 top-[calc(50%-2px)] -translate-y-1/2 text-zinc-400" />
                    <input className="input py-1 pl-7 text-sm" placeholder="Find a board" aria-label="Find a board" value={q} onChange={(e) => setQ(e.target.value)}
                      onKeyDown={(e) => { if (e.key !== 'Escape') e.stopPropagation() }} />
                  </div>
                )}
                <div className={many ? 'max-h-52 overflow-y-auto' : ''}>
                  {shown.map((p) => (
                    <button key={p.id} role="menuitem" className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-zinc-100" onClick={() => { close(); setQ(''); create.mutate(p.id) }}>
                      <span className="shrink-0 rounded px-1 font-mono text-[10px] text-white" style={{ background: p.color }}>{p.key}</span>
                      <span className="truncate">{p.name}</span>
                    </button>
                  ))}
                  {many && shown.length === 0 && <p className="px-2 py-1.5 text-xs text-zinc-500">Nothing matches</p>}
                </div>
                {boards.data && open.length === 0 && <Link to="/boards" className="block px-2 py-1.5 text-xs text-brand-600">Create a board first</Link>}
              </div>
            )}
          </Popover>
        )} />
      {items.length > 1 && (
        <div className="mb-2 h-1 overflow-hidden rounded-full bg-zinc-100" role="progressbar" aria-label="Tasks done" aria-valuemin={0} aria-valuemax={items.length} aria-valuenow={done}>
          <div className="h-full rounded-full bg-emerald-500 transition-all" style={{ width: `${(done / items.length) * 100}%` }} />
        </div>
      )}
      {tasks.data && items.length === 0 && <p className="text-sm text-zinc-400">None</p>}
      {items.length > 0 && (
        <ul className="divide-y divide-zinc-100 overflow-hidden rounded-lg border border-zinc-200 bg-white">
          {items.map((is) => <TaskRow key={is.id} is={is} fresh={made === is.id} />)}
        </ul>
      )}
      <FormError error={tasks.error ?? create.error} />
    </div>
  )
}

// One task: a status dot, the title (two lines at most), then key, status,
// due date and owner. The corner button (on hover or focus) opens its page.
function TaskRow({ is, fresh }: { is: Issue; fresh: boolean }) {
  const done = !!is.completed_at
  return (
    <li className={`group relative transition-colors ${fresh ? 'bg-emerald-50' : 'hover:bg-zinc-50'}`} data-ticket-task={is.key}>
      <Link to={`/tasks/${is.key}`} className="flex gap-2 py-2 pl-2.5 pr-8 text-sm outline-none focus-visible:bg-brand-50" title="Open beside this ticket">
        <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${taskTone(is).dot}`} aria-hidden />
        <span className="min-w-0 flex-1">
          <span className={`line-clamp-2 text-[13px] leading-snug ${done ? 'text-zinc-400 line-through' : 'text-zinc-900'}`}>{is.title}</span>
          <span className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[11px] text-zinc-500">
            <span className="flex items-center gap-1 font-mono"><IssueTypeIcon type={is.type} />{is.key}</span>
            {fresh && <Check size={12} className="text-emerald-600" aria-label="Just created" />}
            <TaskStatus is={is} />
            {!done && (is.priority === 'urgent' || is.priority === 'high') && <PriorityTag p={is.priority} />}
            {is.due_date && <DueTag due={is.due_date} done={done} />}
            {is.subtask_count > 0 && <span className="flex items-center gap-0.5" title="Subtasks done"><ListTree size={11} />{is.subtasks_done}/{is.subtask_count}</span>}
            {is.checklist_total > 0 && <span className="flex items-center gap-0.5" title="Checklist items done"><CheckSquare size={11} />{is.checklist_done}/{is.checklist_total}</span>}
            {is.assignee_id && <span className="ml-auto"><Avatar name={is.assignee_name} /></span>}
          </span>
        </span>
      </Link>
      <Link to={`/tasks/${is.key}`} data-full-page className="absolute right-1.5 top-1.5 rounded p-1 text-zinc-400 opacity-0 hover:bg-zinc-100 hover:text-brand-700 focus-visible:opacity-100 group-hover:opacity-100 max-lg:opacity-100" aria-label={`Open ${is.key} as a full page`} title="Open as a full page"><Maximize2 size={13} /></Link>
    </li>
  )
}
