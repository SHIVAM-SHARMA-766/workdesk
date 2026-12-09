import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, KanbanSquare, Plus } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { FormError } from '../../auth/AuthLayout'
import { get, post } from '../../lib/api'
import type { LinkItem, Project } from '../../lib/types'
import { Popover } from './shared'

// "Board tasks" in the ticket's fields: the tasks made from (or linked to)
// this ticket, and a picker to make another one without leaving the ticket.
export function TicketTasks({ ticketId, leave, onNavigate }: { ticketId: number; leave: (run: () => void) => void; onNavigate: (to: string) => void }) {
  const qc = useQueryClient()
  const boards = useQuery({ queryKey: ['projects'], queryFn: () => get<{ items: Project[] }>('/api/projects') })
  const links = useQuery({ queryKey: ['links', 'ticket', ticketId], queryFn: () => get<{ items: LinkItem[] }>(`/api/links?type=ticket&id=${ticketId}`) })
  const [made, setMade] = useState<number | null>(null)
  const create = useMutation({
    mutationFn: (projectId: number) => post<{ id: number; project_id: number }>(`/api/tickets/${ticketId}/issue`, { project_id: projectId }),
    onSuccess: (is) => { setMade(is.id); qc.invalidateQueries({ queryKey: ['links'] }); setTimeout(() => setMade(null), 4000) },
  })
  const tasks = (links.data?.items ?? []).filter((l) => l.type === 'issue')
  const open = (boards.data?.items ?? []).filter((p) => !p.archived)

  return (
    <div>
      <div className="mb-1 flex items-center justify-between">
        <span className="label mb-0">Board tasks</span>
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
              <p className="border-t border-zinc-100 px-2 pt-1.5 pb-1 text-[11px] text-zinc-500">Takes the subject, first message and priority.</p>
            </div>
          )}
        </Popover>
      </div>
      {links.data && tasks.length === 0 && <p className="rounded-md border border-dashed border-zinc-300 px-2.5 py-2 text-xs text-zinc-500">No task yet. Make one when this needs work on a board.</p>}
      <ul className="space-y-1">
        {tasks.map((l) => {
          const [key, ...rest] = l.label.split(' ')
          return (
            <li key={l.id}>
              <button className={`flex w-full items-start gap-2 rounded-md border px-2.5 py-1.5 text-left text-sm hover:border-brand-300 hover:bg-brand-50/40 ${made && l.entity_id === made ? 'border-emerald-300 bg-emerald-50' : 'border-zinc-200'}`}
                onClick={() => leave(() => onNavigate(l.href))} title="Open the task">
                <KanbanSquare size={14} className="mt-0.5 shrink-0 text-zinc-400" />
                <span className="min-w-0 flex-1">
                  <span className="font-mono text-[11px] text-zinc-500">{key}</span>
                  <span className="line-clamp-2 leading-snug text-zinc-800">{rest.join(' ')}</span>
                </span>
                {made && l.entity_id === made && <Check size={13} className="mt-0.5 shrink-0 text-emerald-600" aria-label="Just created" />}
              </button>
            </li>
          )
        })}
      </ul>
      <FormError error={create.error} />
    </div>
  )
}
