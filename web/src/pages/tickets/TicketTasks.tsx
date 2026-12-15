import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, CheckSquare, ListTree, Maximize2, Plus } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { FormError } from '../../auth/AuthLayout'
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

  return (
    <div>
      <div className="mb-1.5 flex items-center justify-between">
        <span className="label mb-0">Board tasks{items.length > 1 && <span className="ml-1 font-normal text-zinc-500">{items.filter((t) => t.completed_at).length}/{items.length} done</span>}</span>
        {!readOnly && (
          <Popover align="right" width="w-64" button={(o, toggle) => (
            <button className={`flex items-center gap-1 rounded px-1.5 py-0.5 text-xs font-medium text-brand-600 hover:bg-brand-50 ${o ? 'bg-brand-50' : ''}`} onClick={toggle}
              aria-haspopup="menu" aria-expanded={o} disabled={create.isPending}>
              <Plus size={12} />{create.isPending ? 'Creating…' : 'Create task'}
            </button>
          )}>
            {(close) => (
              <div role="menu" className="text-sm">
                <p className="px-2 pb-1 pt-1.5 text-[11px] font-medium uppercase tracking-wide text-zinc-400">Create a task on</p>
                {open.map((p) => (
                  <button key={p.id} role="menuitem" className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-zinc-100" onClick={() => { close(); create.mutate(p.id) }}>
                    <span className="rounded px-1 font-mono text-[10px] text-white" style={{ background: p.color }}>{p.key}</span>
                    <span className="truncate">{p.name}</span>
                  </button>
                ))}
                {boards.data && open.length === 0 && <Link to="/boards" className="block px-2 py-1.5 text-xs text-brand-600">Create a board first</Link>}
                <p className="border-t border-zinc-100 px-2 pt-1.5 pb-1 text-[11px] text-zinc-500">Takes the subject and first message.</p>
              </div>
            )}
          </Popover>
        )}
      </div>
      {tasks.data && items.length === 0 && <p className="rounded-md border border-dashed border-zinc-300 px-2.5 py-2 text-xs text-zinc-500">No task yet.{!readOnly && ' Make one when this needs work on a board.'}</p>}
      <ul className="space-y-2">
        {items.map((is) => <TaskRow key={is.id} is={is} fresh={made === is.id} />)}
      </ul>
      <FormError error={tasks.error ?? create.error} />
    </div>
  )
}

function TaskRow({ is, fresh }: { is: Issue; fresh: boolean }) {
  const done = !!is.completed_at
  return (
    <li className={`relative overflow-hidden rounded-lg border bg-white shadow-sm transition-colors hover:border-brand-400 ${fresh ? 'border-emerald-400 ring-2 ring-emerald-500/20' : 'border-zinc-200'}`} data-ticket-task={is.key}>
      <span className={`absolute inset-y-0 left-0 w-1 ${taskTone(is).dot}`} aria-hidden />
      <Link to={`/tasks/${is.key}`} className="block py-2 pl-3.5 pr-2.5 text-sm outline-none focus-visible:bg-brand-50" title="Open beside this ticket">
        <span className="flex items-center gap-1.5 pr-7">
          <IssueTypeIcon type={is.type} /><span className="font-mono text-[11px] text-zinc-500">{is.key}</span>
          {fresh && <Check size={13} className="text-emerald-600" aria-label="Just created" />}
        </span>
        <span className={`mt-0.5 line-clamp-2 leading-snug ${done ? 'text-zinc-500 line-through' : 'text-zinc-900'}`}>{is.title}</span>
        <span className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs text-zinc-500">
          <TaskStatus is={is} />
          {!done && (is.priority === 'urgent' || is.priority === 'high') && <PriorityTag p={is.priority} />}
          {is.due_date && <DueTag due={is.due_date} done={done} />}
          {is.subtask_count > 0 && <span className="flex items-center gap-0.5" title="Subtasks done"><ListTree size={12} />{is.subtasks_done}/{is.subtask_count}</span>}
          {is.checklist_total > 0 && <span className="flex items-center gap-0.5" title="Checklist items done"><CheckSquare size={12} />{is.checklist_done}/{is.checklist_total}</span>}
          {is.assignee_id && <span className="ml-auto"><Avatar name={is.assignee_name} /></span>}
        </span>
      </Link>
      <Link to={`/tasks/${is.key}`} data-full-page className="absolute right-1.5 top-1.5 rounded p-1 text-zinc-400 hover:bg-zinc-100 hover:text-brand-700" aria-label={`Open ${is.key} as a full page`} title="Open as a full page"><Maximize2 size={13} /></Link>
    </li>
  )
}
