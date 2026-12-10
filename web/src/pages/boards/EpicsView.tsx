import { useQuery } from '@tanstack/react-query'
import { Layers } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { FormError } from '../../auth/AuthLayout'
import { get } from '../../lib/api'
import { dueLabel } from '../../lib/format'
import type { Board, Issue } from '../../lib/types'
import { Avatar, fmtPoints } from '../tasks/TaskSections'

// Epics of a board with their progress. Opening one shows its issues; "Show
// on board" filters the board to it.
export function EpicsView({ board, onFilter }: { board: Board; onFilter: (id: number) => void }) {
  const [showDone, setShowDone] = useState(false)
  const q = useQuery({
    queryKey: ['epics', board.project.id],
    queryFn: () => get<{ items: Issue[] }>(`/api/issues?${new URLSearchParams({ project: String(board.project.id), type: 'epic' })}`),
  })
  const colName = new Map(board.columns.map((c) => [c.id, c.name]))
  if (q.isError) return <div className="p-6"><FormError error={q.error} /></div>
  if (!q.data) return <p className="p-6 text-sm text-zinc-500">Loading…</p>
  const all = [...q.data.items].sort((a, b) => Number(!!a.completed_at) - Number(!!b.completed_at) || a.number - b.number)
  const doneCount = all.filter((e) => e.completed_at).length
  const items = showDone ? all : all.filter((e) => !e.completed_at)

  if (all.length === 0) {
    return (
      <div className="mx-auto max-w-lg p-10 text-center">
        <Layers size={28} className="mx-auto text-violet-500" />
        <h2 className="mt-3 font-semibold">No epics yet</h2>
        <p className="mt-1 text-sm text-zinc-600">An epic groups the issues of one bigger goal (a feature, a launch) and shows how far along it is.</p>
        <Link to={`/boards/${board.project.id}/new?type=epic`} className="btn-primary mt-4">New epic</Link>
      </div>
    )
  }
  return (
    <div className="p-3 md:p-6">
      <div className="mb-3 flex items-center gap-3 text-sm">
        <span className="text-zinc-600">{all.length - doneCount} open{doneCount > 0 && `, ${doneCount} done`}</span>
        {doneCount > 0 && (
          <label className="flex items-center gap-1.5 text-zinc-600"><input type="checkbox" checked={showDone} onChange={(e) => setShowDone(e.target.checked)} />Show done epics</label>
        )}
      </div>
      {items.length === 0 && <p className="text-sm text-zinc-500">Every epic is done.</p>}
      <ul className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
        {items.map((e) => {
          const pct = e.epic_total ? Math.round((e.epic_done / e.epic_total) * 100) : 0
          const due = e.due_date ? dueLabel(e.due_date, !!e.completed_at) : null
          return (
            <li key={e.id} className="card flex flex-col p-4">
              <div className="flex items-start gap-2">
                <Layers size={16} className="mt-0.5 shrink-0 text-violet-600" />
                <div className="min-w-0 flex-1">
                  <Link to={`/tasks/${e.key}`} className={`font-medium leading-snug hover:underline ${e.completed_at ? 'text-zinc-400 line-through' : ''}`}>{e.title}</Link>
                  <p className="mt-0.5 flex flex-wrap items-center gap-x-2 text-xs text-zinc-500">
                    <span className="font-mono">{e.key}</span><span>{colName.get(e.column_id)}</span>
                    {due && <span className={`rounded px-1.5 ${due.cls}`}>{due.text}</span>}
                  </p>
                </div>
                {e.assignee_id && <Avatar name={e.assignee_name} />}
              </div>
              <div className="mt-4">
                <div className="h-2 overflow-hidden rounded-full bg-zinc-100" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label={`${e.title}: progress`}>
                  <div className="h-full rounded-full bg-emerald-500" style={{ width: `${pct}%` }} />
                </div>
                <p className="mt-1.5 flex justify-between text-xs text-zinc-500">
                  <span>{e.epic_total ? `${e.epic_done} of ${e.epic_total} issues done` : 'No issues yet'}</span>
                  {e.epic_points > 0 && <span>{fmtPoints(e.epic_points_done)} / {fmtPoints(e.epic_points)} pts</span>}
                </p>
              </div>
              {e.epic_total > 0 && (
                <button className="mt-3 self-start text-xs text-brand-600 hover:underline" onClick={() => onFilter(e.id)}>Show on board</button>
              )}
            </li>
          )
        })}
      </ul>
    </div>
  )
}
