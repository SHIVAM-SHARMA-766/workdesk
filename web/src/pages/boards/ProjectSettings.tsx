import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowDown, ArrowUp, Plus, Trash2, X } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { FormError } from '../../auth/AuthLayout'
import { del, get, patch, post } from '../../lib/api'
import type { Board, BoardColumn, Sprint } from '../../lib/types'

export function ProjectSettings({ board, onClose }: { board: Board; onClose: () => void }) {
  const qc = useQueryClient()
  const pid = board.project.id
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['board', pid] })
    qc.invalidateQueries({ queryKey: ['sprints', pid] })
    qc.invalidateQueries({ queryKey: ['projects'] })
  }
  const sprints = useQuery({ queryKey: ['sprints', pid], queryFn: () => get<{ items: Sprint[] }>(`/api/projects/${pid}/sprints`) })
  const colUpd = useMutation({ mutationFn: ({ id, ...body }: { id: number } & Partial<Pick<BoardColumn, 'name' | 'category' | 'position' | 'wip_limit'>>) => patch(`/api/columns/${id}`, body), onSuccess: refresh })
  const colDel = useMutation({ mutationFn: (id: number) => del(`/api/columns/${id}`), onSuccess: refresh })
  const colAdd = useMutation({ mutationFn: (name: string) => post(`/api/projects/${pid}/columns`, { name, category: 'doing' }), onSuccess: refresh })
  const spAdd = useMutation({ mutationFn: (b: Record<string, string>) => post(`/api/projects/${pid}/sprints`, b), onSuccess: refresh })
  const spUpd = useMutation({ mutationFn: ({ id, ...body }: { id: number; state: string; move_to?: number }) => patch(`/api/sprints/${id}`, body), onSuccess: refresh })
  const projUpd = useMutation({ mutationFn: (b: Record<string, unknown>) => patch(`/api/projects/${pid}`, b), onSuccess: refresh })
  const [newCol, setNewCol] = useState('')
  const [sp, setSp] = useState({ name: '', starts_on: '', ends_on: '', goal: '' })
  const cols = board.columns

  const swap = (i: number, j: number) => {
    colUpd.mutate({ id: cols[i].id, position: cols[j].position })
    colUpd.mutate({ id: cols[j].id, position: cols[i].position })
  }
  const addSprint = (e: FormEvent) => { e.preventDefault(); spAdd.mutate(sp, { onSuccess: () => setSp({ name: '', starts_on: '', ends_on: '', goal: '' }) }) }
  const planned = sprints.data?.items.filter((s) => s.state === 'planned') ?? []

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/30 p-4" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className="card flex max-h-[90vh] w-full max-w-2xl flex-col shadow-2xl">
        <div className="flex items-center justify-between border-b border-zinc-200 px-5 py-3 dark:border-zinc-800">
          <h2 className="font-semibold">{board.project.key} settings</h2>
          <button className="btn-ghost p-1.5" onClick={onClose} aria-label="Close"><X size={16} /></button>
        </div>
        <div className="space-y-8 overflow-y-auto p-5">
          <section>
            <h3 className="mb-2 text-sm font-semibold">Columns</h3>
            <p className="mb-3 text-xs text-zinc-500">"done" columns mark issues complete. A WIP limit turns the column red when exceeded (moves are never blocked).</p>
            <div className="space-y-2">
              {cols.map((c, i) => (
                <div key={c.id} className="flex items-center gap-2">
                  <div className="flex flex-col">
                    <button className="text-zinc-400 hover:text-zinc-700 disabled:opacity-30" disabled={i === 0} onClick={() => swap(i, i - 1)} aria-label="Move up"><ArrowUp size={12} /></button>
                    <button className="text-zinc-400 hover:text-zinc-700 disabled:opacity-30" disabled={i === cols.length - 1} onClick={() => swap(i, i + 1)} aria-label="Move down"><ArrowDown size={12} /></button>
                  </div>
                  <input className="input py-1" defaultValue={c.name} maxLength={40} onBlur={(e) => e.target.value.trim() && e.target.value !== c.name && colUpd.mutate({ id: c.id, name: e.target.value })} />
                  <select className="input w-28 py-1" value={c.category} onChange={(e) => colUpd.mutate({ id: c.id, category: e.target.value as BoardColumn['category'] })}>
                    <option value="todo">todo</option><option value="doing">doing</option><option value="done">done</option>
                  </select>
                  <input className="input w-24 py-1" type="number" min={0} placeholder="WIP" defaultValue={c.wip_limit ?? ''} title="WIP limit (empty = none)"
                    onBlur={(e) => { const v = e.target.value === '' ? 0 : Number(e.target.value); if (v !== (c.wip_limit ?? 0)) colUpd.mutate({ id: c.id, wip_limit: v }) }} />
                  <button className="btn-ghost p-1.5 text-red-600" aria-label={`Delete ${c.name}`} onClick={() => confirm(`Delete column "${c.name}"?`) && colDel.mutate(c.id)}><Trash2 size={14} /></button>
                </div>
              ))}
            </div>
            <form className="mt-2 flex gap-2" onSubmit={(e) => { e.preventDefault(); if (newCol.trim()) colAdd.mutate(newCol, { onSuccess: () => setNewCol('') }) }}>
              <input className="input py-1" placeholder="New column" value={newCol} onChange={(e) => setNewCol(e.target.value)} />
              <button className="btn-ghost py-1"><Plus size={14} />Add</button>
            </form>
            <FormError error={colUpd.error || colDel.error || colAdd.error} />
          </section>

          <section>
            <h3 className="mb-2 text-sm font-semibold">Sprints</h3>
            <div className="space-y-2">
              {sprints.data?.items.map((s) => (
                <div key={s.id} className="flex flex-wrap items-center gap-2 rounded-lg border border-zinc-200 px-3 py-2 text-sm dark:border-zinc-700">
                  <span className="font-medium">{s.name}</span>
                  <span className={`rounded px-1.5 text-xs ${s.state === 'active' ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200' : 'bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300'}`}>{s.state}</span>
                  <span className="text-xs text-zinc-500">{s.starts_on && s.ends_on ? `${s.starts_on} → ${s.ends_on}` : ''} · {s.done}/{s.total} done</span>
                  <span className="ml-auto flex gap-2">
                    {s.state === 'planned' && <button className="btn-ghost py-0.5 text-xs" onClick={() => spUpd.mutate({ id: s.id, state: 'active' })}>Start</button>}
                    {s.state === 'active' && (
                      <button className="btn-ghost py-0.5 text-xs" onClick={() => {
                        const left = s.total - s.done
                        const target = planned[0]
                        const msg = left === 0 ? `Close ${s.name}?` : target
                          ? `Close ${s.name}? ${left} unfinished issue(s) move to ${target.name}.`
                          : `Close ${s.name}? ${left} unfinished issue(s) go back to the backlog.`
                        if (confirm(msg)) spUpd.mutate({ id: s.id, state: 'closed', move_to: left > 0 ? target?.id : undefined })
                      }}>Close</button>
                    )}
                  </span>
                  {s.goal && <p className="w-full text-xs text-zinc-500">{s.goal}</p>}
                </div>
              ))}
            </div>
            <form onSubmit={addSprint} className="mt-3 grid gap-2 sm:grid-cols-[1fr_9rem_9rem_auto]">
              <input className="input py-1" placeholder="Sprint name" required value={sp.name} onChange={(e) => setSp({ ...sp, name: e.target.value })} />
              <input className="input py-1" type="date" value={sp.starts_on} onChange={(e) => setSp({ ...sp, starts_on: e.target.value })} aria-label="Start" />
              <input className="input py-1" type="date" value={sp.ends_on} onChange={(e) => setSp({ ...sp, ends_on: e.target.value })} aria-label="End" />
              <button className="btn-primary py-1"><Plus size={14} />Add</button>
              <input className="input py-1 sm:col-span-4" placeholder="Goal (optional)" value={sp.goal} onChange={(e) => setSp({ ...sp, goal: e.target.value })} />
            </form>
            <FormError error={spAdd.error || spUpd.error} />
          </section>

          <section>
            <h3 className="mb-2 text-sm font-semibold">Project</h3>
            <div className="grid gap-2">
              <input className="input py-1" defaultValue={board.project.name} onBlur={(e) => e.target.value.trim() && e.target.value !== board.project.name && projUpd.mutate({ name: e.target.value })} aria-label="Name" />
              <textarea className="input min-h-16" defaultValue={board.project.description} placeholder="Description"
                onBlur={(e) => e.target.value !== board.project.description && projUpd.mutate({ description: e.target.value })} />
              <label className="flex items-center gap-2 text-sm">
                <input type="color" defaultValue={board.project.color} onChange={(e) => projUpd.mutate({ color: e.target.value })} /> Color
              </label>
              <button className="btn-ghost w-fit text-red-600" onClick={() => confirm(`Archive ${board.project.name}? It disappears from Boards; issues are kept.`) && projUpd.mutate({ archived: true }, { onSuccess: () => { window.location.href = '/boards' } })}>
                Archive project
              </button>
            </div>
            <FormError error={projUpd.error} />
          </section>
        </div>
      </div>
    </div>
  )
}
