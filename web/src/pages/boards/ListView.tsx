import { Link } from 'react-router-dom'
import { IssueTypeIcon, PRIORITY_DOT } from '../../components/IssueTypeIcon'
import { dueLabel } from '../../lib/format'
import type { Board } from '../../lib/types'
import { Avatar, fmtPoints } from '../tasks/TaskSections'

// Open tasks first, by due date, then the newest.
export const listOrder = (board: Board) => [...board.issues].sort((a, b) =>
  Number(!!a.completed_at) - Number(!!b.completed_at) || (a.due_date ?? '9999').localeCompare(b.due_date ?? '9999') || b.id - a.id)

export function ListView({ board, selected }: { board: Board; selected?: string }) {
  const colName = new Map(board.columns.map((c) => [c.id, c.name]))
  const sprintName = new Map(board.sprints.map((s) => [s.id, s.name]))
  const rows = listOrder(board)
  if (rows.length === 0) return <p className="p-6 text-sm text-zinc-500">No tasks match.</p>
  const points = rows.reduce((n, r) => n + (r.story_points ?? 0), 0)
  const open = rows.filter((r) => !r.completed_at).reduce((n, r) => n + (r.story_points ?? 0), 0)
  return (
    <div className="overflow-x-auto p-3 md:p-6">
      <table className="card w-full min-w-[820px] overflow-hidden text-sm">
        <thead className="bg-zinc-50 text-left text-xs text-zinc-500">
          <tr>{['Key', 'Title', 'Status', 'Priority', 'Assignee', 'Points', 'Epic', 'Due', 'Sprint'].map((h) => <th key={h} scope="col" className="px-3 py-2 font-medium">{h}</th>)}</tr>
        </thead>
        <tbody className="divide-y divide-zinc-100">
          {rows.map((is) => (
            <tr key={is.id} aria-current={selected === is.key || undefined} className={selected === is.key ? 'bg-brand-50' : 'hover:bg-zinc-50'}>
              <td className="whitespace-nowrap px-3 py-2">
                <Link to={`/tasks/${is.key}`} className="flex items-center gap-1.5 font-mono text-xs text-zinc-500 hover:underline"><IssueTypeIcon type={is.type} />{is.key}</Link>
              </td>
              <td className="px-3 py-2">
                <Link to={`/tasks/${is.key}`} className={`hover:underline ${is.completed_at ? 'text-zinc-400 line-through' : ''}`}>{is.title}</Link>
                {is.subtask_count > 0 && <span className="ml-2 text-xs text-zinc-400">{is.subtasks_done}/{is.subtask_count} subtasks</span>}
              </td>
              <td className="whitespace-nowrap px-3 py-2 text-zinc-600">{colName.get(is.column_id)}</td>
              <td className="px-3 py-2"><span className="flex items-center gap-1.5 capitalize"><span className={`h-2 w-2 rounded-full ${PRIORITY_DOT[is.priority]}`} />{is.priority}</span></td>
              <td className="px-3 py-2">{is.assignee_id ? <span className="flex items-center gap-1.5"><Avatar name={is.assignee_name} /><span className="truncate text-zinc-600">{is.assignee_name}</span></span> : <span className="text-zinc-400">—</span>}</td>
              <td className="px-3 py-2 text-zinc-600">{is.story_points != null ? fmtPoints(is.story_points) : <span className="text-zinc-400">—</span>}</td>
              <td className="max-w-40 px-3 py-2">
                {is.epic_key ? <Link to={`/tasks/${is.epic_key}`} className="block truncate text-xs text-violet-700 hover:underline" title={`${is.epic_key} ${is.epic_title}`}>{is.epic_title}</Link> : <span className="text-zinc-400">—</span>}
              </td>
              <td className="whitespace-nowrap px-3 py-2">{is.due_date && (() => { const d = dueLabel(is.due_date, !!is.completed_at); return <span className={`rounded px-1.5 text-xs ${d.cls}`}>{d.text}</span> })()}</td>
              <td className="whitespace-nowrap px-3 py-2 text-xs text-zinc-500">{is.sprint_id ? sprintName.get(is.sprint_id) : '—'}</td>
            </tr>
          ))}
        </tbody>
        {points > 0 && (
          <tfoot className="bg-zinc-50 text-xs text-zinc-500">
            <tr><td className="px-3 py-2" colSpan={9}>{rows.length} task{rows.length === 1 ? '' : 's'} · {fmtPoints(points)} points ({fmtPoints(open)} still open)</td></tr>
          </tfoot>
        )}
      </table>
    </div>
  )
}
