import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ConfirmButton } from '../../components/ConfirmButton'
import { ArrowDown, ArrowUp, Plus, Settings2, Trash2 } from 'lucide-react'
import { useState, type FormEvent, type ReactNode } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { FormError } from '../../auth/AuthLayout'
import { del, get, patch, post } from '../../lib/api'
import type { Board, BoardColumn, Sprint } from '../../lib/types'
import { DateInput } from '../../components/DateInput'
import { EditorHeader } from '../../components/EditorPage'
import { useAccess } from '../../lib/access'
import { shortDate } from '../../lib/format'

const KINDS: { value: BoardColumn['category']; label: string }[] = [
  { value: 'todo', label: 'To do' }, { value: 'doing', label: 'In progress' }, { value: 'done', label: 'Done' },
]

function Section({ title, hint, children }: { title: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <section className="card p-5 md:p-6" aria-label={title}>
      <h2 className="font-semibold">{title}</h2>
      {hint && <p className="mt-1 text-sm text-zinc-500">{hint}</p>}
      <div className="mt-4">{children}</div>
    </section>
  )
}

// A board's own settings page (it used to be a popup over the board):
// name and colour, columns with what they count as and WIP limits, sprints,
// and archiving. Each change saves as you make it.
export function BoardSettingsPage() {
  const { id } = useParams()
  const pid = Number(id)
  const qc = useQueryClient()
  const nav = useNavigate()
  const { readOnly, allows } = useAccess()
  const locked = !allows('manage_boards') // agents still plan sprints
  const board = useQuery({ queryKey: ['board', pid, 'settings'], queryFn: () => get<Board>(`/api/projects/${pid}/board`) })
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['board', pid] })
    qc.invalidateQueries({ queryKey: ['sprints', pid] })
    qc.invalidateQueries({ queryKey: ['projects'] })
  }
  const [saved, setSaved] = useState('')
  const ok = (what: string) => () => { refresh(); setSaved(what) }
  const sprints = useQuery({ queryKey: ['sprints', pid], queryFn: () => get<{ items: Sprint[] }>(`/api/projects/${pid}/sprints`) })
  const colUpd = useMutation({ mutationFn: ({ id, ...body }: { id: number } & Partial<Pick<BoardColumn, 'name' | 'category' | 'position' | 'wip_limit'>>) => patch(`/api/columns/${id}`, body), onSuccess: ok('Column saved') })
  const colDel = useMutation({ mutationFn: (id: number) => del(`/api/columns/${id}`), onSuccess: ok('Column deleted') })
  const colAdd = useMutation({ mutationFn: (name: string) => post(`/api/projects/${pid}/columns`, { name, category: 'doing' }), onSuccess: ok('Column added') })
  const spAdd = useMutation({ mutationFn: (b: Record<string, string>) => post(`/api/projects/${pid}/sprints`, b), onSuccess: ok('Sprint added') })
  const spUpd = useMutation({ mutationFn: ({ id, ...body }: { id: number; state: string; move_to?: number }) => patch(`/api/sprints/${id}`, body), onSuccess: ok('Sprint saved') })
  const projUpd = useMutation({ mutationFn: (b: Record<string, unknown>) => patch(`/api/projects/${pid}`, b), onSuccess: ok('Saved') })
  const [newCol, setNewCol] = useState('')
  const [sp, setSp] = useState({ name: '', starts_on: '', ends_on: '', goal: '' })

  if (board.isError) return <div className="mx-auto max-w-3xl px-4 py-10"><FormError error={board.error} /><Link to="/boards" className="text-sm text-brand-600 hover:underline">Back to boards</Link></div>
  if (!board.data) return <div className="mx-auto max-w-3xl px-4 py-10 text-sm text-zinc-500">Loading…</div>
  const p = board.data.project
  const cols = board.data.columns
  const planned = sprints.data?.items.filter((s) => s.state === 'planned') ?? []
  const swap = (i: number, j: number) => {
    colUpd.mutate({ id: cols[i].id, position: cols[j].position })
    colUpd.mutate({ id: cols[j].id, position: cols[i].position })
  }
  const addSprint = (e: FormEvent) => { e.preventDefault(); spAdd.mutate(sp, { onSuccess: () => setSp({ name: '', starts_on: '', ends_on: '', goal: '' }) }) }
  const range = (s: Sprint) => s.starts_on && s.ends_on ? `${shortDate(s.starts_on)} – ${shortDate(s.ends_on)}` : 'No dates'

  return (
    <div className="h-full overflow-y-auto">
      <div className="mx-auto max-w-4xl px-4 pb-16 pt-4 md:px-8 md:pt-6">
        <EditorHeader crumbs={[{ label: 'Boards', to: '/boards' }, { label: p.name, to: `/boards/${pid}` }]} current="Settings"
          icon={<Settings2 size={22} />} title={`${p.name} settings`}
          subtitle={<>Changes save as you make them.{saved && <span className="ml-2 text-emerald-700" role="status">{saved}</span>}</>} />
        {locked && <p className="mb-4 rounded-md bg-zinc-100 px-3 py-2 text-sm text-zinc-600">{readOnly ? 'You can look but not change board settings.' : 'You can plan sprints here. The board itself and its columns are for admins, or a role that includes boards.'}</p>}
        <div className="space-y-6">
          <fieldset disabled={locked} className="space-y-6">
          <Section title="Board">
            <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_auto]">
              <label className="block text-sm">
                <span className="mb-1 block font-medium">Name</span>
                <input className="input" defaultValue={p.name} maxLength={80} required
                  onBlur={(e) => e.target.value.trim() && e.target.value !== p.name && projUpd.mutate({ name: e.target.value.trim() })} />
              </label>
              <label className="block text-sm">
                <span className="mb-1 block font-medium">Colour</span>
                <span className="flex items-center gap-2">
                  <input type="color" className="h-9 w-12 cursor-pointer rounded border border-zinc-300 bg-white p-0.5" defaultValue={p.color} aria-label="Colour"
                    onChange={(e) => projUpd.mutate({ color: e.target.value })} />
                  <span className="rounded px-1.5 py-0.5 font-mono text-xs font-semibold text-white" style={{ background: p.color }}>{p.key}</span>
                </span>
              </label>
              <label className="block text-sm sm:col-span-2">
                <span className="mb-1 block font-medium">Description <span className="font-normal text-zinc-400">(optional)</span></span>
                <textarea className="input min-h-20" defaultValue={p.description} placeholder="What this board is for"
                  onBlur={(e) => e.target.value !== p.description && projUpd.mutate({ description: e.target.value })} />
              </label>
            </div>
            <FormError error={projUpd.error} />
          </Section>

          <Section title="Columns" hint={<>Tasks move left to right. <b className="font-medium text-zinc-700">Counts as</b> decides what a column means: tasks in a Done column are complete. A <b className="font-medium text-zinc-700">WIP limit</b> is the most tasks a column should hold; the board shows “3 / 4” and turns the count red when it is over (moves are never blocked).</>}>
            <div className="hidden grid-cols-[1.5rem_minmax(0,1fr)_9rem_6rem_2rem] gap-2 px-1 pb-1 text-xs font-medium text-zinc-500 sm:grid">
              <span /><span>Name</span><span>Counts as</span><span>WIP limit</span><span />
            </div>
            <ol className="space-y-2">
              {cols.map((c, i) => (
                <li key={c.id} className="grid grid-cols-[1.5rem_minmax(0,1fr)_2rem] items-center gap-2 rounded-lg border border-zinc-200 p-2 sm:grid-cols-[1.5rem_minmax(0,1fr)_9rem_6rem_2rem] sm:border-0 sm:p-0" data-column={c.name}>
                  <span className="flex flex-col items-center">
                    <button type="button" className="rounded text-zinc-400 hover:text-zinc-700 disabled:opacity-30" disabled={i === 0} onClick={() => swap(i, i - 1)} aria-label={`Move ${c.name} earlier`} title="Earlier on the board"><ArrowUp size={14} /></button>
                    <button type="button" className="rounded text-zinc-400 hover:text-zinc-700 disabled:opacity-30" disabled={i === cols.length - 1} onClick={() => swap(i, i + 1)} aria-label={`Move ${c.name} later`} title="Later on the board"><ArrowDown size={14} /></button>
                  </span>
                  <input className="input" defaultValue={c.name} maxLength={40} aria-label="Column name"
                    onBlur={(e) => e.target.value.trim() && e.target.value !== c.name && colUpd.mutate({ id: c.id, name: e.target.value.trim() })} />
                  <ConfirmButton className="btn-ghost justify-center p-1.5 text-red-600 sm:order-last" ariaLabel={`Delete ${c.name}`} onConfirm={() => colDel.mutate(c.id)} confirmLabel="Delete column?"><Trash2 size={15} /></ConfirmButton>
                  <select className="input col-span-2 col-start-2 sm:col-span-1 sm:col-start-auto" value={c.category} aria-label={`${c.name} counts as`}
                    onChange={(e) => colUpd.mutate({ id: c.id, category: e.target.value as BoardColumn['category'] })}>
                    {KINDS.map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}
                  </select>
                  <input className="input col-span-2 col-start-2 sm:col-span-1 sm:col-start-auto" type="number" min={0} placeholder="No limit" defaultValue={c.wip_limit || ''} aria-label={`${c.name} WIP limit`}
                    onBlur={(e) => { const v = e.target.value === '' ? 0 : Number(e.target.value); if (v !== (c.wip_limit ?? 0)) colUpd.mutate({ id: c.id, wip_limit: v }) }} />
                </li>
              ))}
            </ol>
            <form className="mt-3 flex gap-2 sm:pl-8" onSubmit={(e) => { e.preventDefault(); if (newCol.trim()) colAdd.mutate(newCol.trim(), { onSuccess: () => setNewCol('') }) }}>
              <input className="input" placeholder="New column name" aria-label="New column name" maxLength={40} value={newCol} onChange={(e) => setNewCol(e.target.value)} />
              <button className="btn-ghost shrink-0 border border-zinc-300" disabled={!newCol.trim()}><Plus size={14} />Add column</button>
            </form>
            <FormError error={colUpd.error || colDel.error || colAdd.error} />
          </Section>

          </fieldset>
          <fieldset disabled={readOnly}>
          <Section title="Sprints" hint="A sprint is a time box of tasks. Start one to make it the board's default view; closing it moves unfinished tasks to the next planned sprint, or to the backlog.">
            {sprints.data && sprints.data.items.length === 0 && <p className="mb-3 text-sm text-zinc-500">No sprints yet. The board shows every task until you add one.</p>}
            <ul className="space-y-2">
              {sprints.data?.items.map((s) => (
                <li key={s.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border border-zinc-200 px-3 py-2.5 text-sm" data-sprint={s.name}>
                  <span className="font-medium">{s.name}</span>
                  <span className={`rounded px-1.5 text-xs ${s.state === 'active' ? 'bg-emerald-100 text-emerald-800' : s.state === 'planned' ? 'bg-sky-50 text-sky-800' : 'bg-zinc-100 text-zinc-600'}`}>{s.state === 'active' ? 'Running' : s.state === 'planned' ? 'Planned' : 'Closed'}</span>
                  <span className="text-xs text-zinc-500">{range(s)} · {s.done} of {s.total} done</span>
                  <span className="ml-auto">
                    {s.state === 'planned' && <button type="button" className="btn-ghost border border-zinc-300 py-1 text-xs" onClick={() => spUpd.mutate({ id: s.id, state: 'active' })}>Start sprint</button>}
                    {s.state === 'active' && (
                      <ConfirmButton className="btn-ghost border border-zinc-300 py-1 text-xs"
                        onConfirm={() => spUpd.mutate({ id: s.id, state: 'closed', move_to: s.total - s.done > 0 ? planned[0]?.id : undefined })}
                        confirmLabel={s.total - s.done === 0 ? 'Close sprint?' : planned[0] ? `Close? ${s.total - s.done} unfinished move to ${planned[0].name}` : `Close? ${s.total - s.done} unfinished go to the backlog`}>Close sprint</ConfirmButton>
                    )}
                  </span>
                  {s.goal && <p className="w-full text-xs text-zinc-500">{s.goal}</p>}
                </li>
              ))}
            </ul>
            <form onSubmit={addSprint} className="mt-4 rounded-lg bg-zinc-50 p-3">
              <p className="mb-2 text-sm font-medium">New sprint</p>
              <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_10rem_10rem]">
                <input className="input" placeholder="Name, e.g. Sprint 4" aria-label="Sprint name" required value={sp.name} onChange={(e) => setSp({ ...sp, name: e.target.value })} />
                <DateInput value={sp.starts_on} onChange={(v) => setSp({ ...sp, starts_on: v })} ariaLabel="Starts" />
                <DateInput value={sp.ends_on} min={sp.starts_on || undefined} onChange={(v) => setSp({ ...sp, ends_on: v })} ariaLabel="Ends" />
                <input className="input sm:col-span-2" placeholder="Goal (optional)" aria-label="Sprint goal" value={sp.goal} onChange={(e) => setSp({ ...sp, goal: e.target.value })} />
                <button className="btn-primary justify-center"><Plus size={14} />Add sprint</button>
              </div>
            </form>
            <FormError error={spAdd.error || spUpd.error} />
          </Section>

          </fieldset>
          <fieldset disabled={locked}>
          <Section title="Archive" hint="Archiving takes the board off Boards. Its tasks are kept.">
            <ConfirmButton className="btn-ghost border border-red-200 text-red-700 hover:bg-red-50" confirmLabel="Archive this board? Tasks are kept"
              onConfirm={() => projUpd.mutate({ archived: true }, { onSuccess: () => { qc.invalidateQueries({ queryKey: ['projects'] }); nav('/boards') } })}>
              Archive board
            </ConfirmButton>
          </Section>
          </fieldset>
        </div>
      </div>
    </div>
  )
}
