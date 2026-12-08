import { IssueTypeIcon, PRIORITY_DOT } from '../../components/IssueTypeIcon'
import { dueLabel } from '../../lib/format'
import type { Board } from '../../lib/types'

export function ListView({ board, onOpen }: { board: Board; onOpen: (id: number) => void }) {
  const colName = new Map(board.columns.map((c) => [c.id, c.name]))
  const sprintName = new Map(board.sprints.map((s) => [s.id, s.name]))
  const rows = [...board.issues].sort((a, b) =>
    Number(!!a.completed_at) - Number(!!b.completed_at) || (a.due_date ?? '9999').localeCompare(b.due_date ?? '9999') || b.id - a.id)
  if (rows.length === 0) return <p className="p-6 text-sm text-zinc-500">No issues match.</p>
  return (
    <div className="overflow-x-auto p-3 md:p-6">
      <table className="card w-full min-w-[640px] overflow-hidden text-sm">
        <thead className="bg-zinc-50 text-left text-xs text-zinc-500 dark:bg-zinc-900">
          <tr>{['Key', 'Title', 'Status', 'Priority', 'Due', 'Estimate', 'Sprint'].map((h) => <th key={h} className="px-3 py-2 font-medium">{h}</th>)}</tr>
        </thead>
        <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
          {rows.map((is) => (
            <tr key={is.id} className="cursor-pointer hover:bg-zinc-50 dark:hover:bg-zinc-900" onClick={() => onOpen(is.id)}>
              <td className="whitespace-nowrap px-3 py-2"><span className="flex items-center gap-1.5 font-mono text-xs text-zinc-500"><IssueTypeIcon type={is.type} />{is.key}</span></td>
              <td className={`px-3 py-2 ${is.completed_at ? 'text-zinc-400 line-through' : ''}`}>
                {is.title}
                {is.subtask_count > 0 && <span className="ml-2 text-xs text-zinc-400">{is.subtasks_done}/{is.subtask_count} subtasks</span>}
              </td>
              <td className="whitespace-nowrap px-3 py-2 text-zinc-600 dark:text-zinc-400">{colName.get(is.column_id)}</td>
              <td className="px-3 py-2"><span className="flex items-center gap-1.5 capitalize"><span className={`h-2 w-2 rounded-full ${PRIORITY_DOT[is.priority]}`} />{is.priority}</span></td>
              <td className="whitespace-nowrap px-3 py-2">{is.due_date && (() => { const d = dueLabel(is.due_date, !!is.completed_at); return <span className={`rounded px-1.5 text-xs ${d.cls}`}>{d.text}</span> })()}</td>
              <td className="px-3 py-2 text-zinc-600 dark:text-zinc-400">{is.estimate_hours != null && `${is.estimate_hours}h`}</td>
              <td className="whitespace-nowrap px-3 py-2 text-xs text-zinc-500">{is.sprint_id ? sprintName.get(is.sprint_id) : '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
