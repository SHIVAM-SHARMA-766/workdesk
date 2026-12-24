import { Search, SquareCheckBig } from 'lucide-react'
import { Link } from 'react-router-dom'
import { ClearButton, Empty } from '../../components/Empty'
import { IssueTypeIcon } from '../../components/IssueTypeIcon'
import type { Board } from '../../lib/types'
import { DueTag, PriorityTag, TaskStatus } from '../tasks/colors'
import { Avatar, fmtPoints } from '../tasks/TaskSections'

// Open tasks first, by due date, then the newest.
export const listOrder = (board: Board) => [...board.issues].sort((a, b) =>
  Number(!!a.completed_at) - Number(!!b.completed_at) || (a.due_date ?? '9999').localeCompare(b.due_date ?? '9999') || b.id - a.id)

export function ListView({ board, selected, filtered, onClear, onAll }: {
  board: Board; selected?: string; filtered: boolean
  onClear: () => void
  onAll: () => void // every sprint and the backlog
}) {
  const sprintName = new Map(board.sprints.map((s) => [s.id, s.name]))
  const rows = listOrder(board)
  if (rows.length === 0) {
    const oneSprint = /^\d+$/.test(board.sprint)
    return (
      <div className="p-3 md:p-6">
        {filtered ? <Empty icon={Search} title="No tasks match these filters" action={<ClearButton onClick={onClear}>Clear filters</ClearButton>} />
          : oneSprint || board.sprint === 'backlog'
            ? <Empty icon={SquareCheckBig} title={oneSprint ? `No tasks in ${sprintName.get(Number(board.sprint)) ?? 'this sprint'} yet` : 'The backlog is empty'}
                action={<ClearButton onClick={onAll}>Show all tasks</ClearButton>}>{oneSprint ? 'Tasks join a sprint from their own page, or when you add them here.' : 'Tasks outside every sprint show here.'}</Empty>
            : <Empty icon={SquareCheckBig} title="No tasks yet">What you add to this board shows here, the ones due first on top.</Empty>}
      </div>
    )
  }
  const points = rows.reduce((n, r) => n + (r.story_points ?? 0), 0)
  const open = rows.filter((r) => !r.completed_at).reduce((n, r) => n + (r.story_points ?? 0), 0)
  return (
    <div className="p-3 md:p-6">
      {/* Phones: one stacked row per task instead of a sideways-scrolling table. */}
      <ul className="card divide-y divide-zinc-100 overflow-hidden md:hidden" aria-label="Tasks">
        {rows.map((is) => (
          <li key={is.id} aria-current={selected === is.key || undefined} className={selected === is.key ? 'bg-brand-50' : ''}>
            <Link to={`/tasks/${is.key}`} className="block px-3 py-2.5 active:bg-zinc-50">
              <span className={`line-clamp-2 break-words text-sm ${is.completed_at ? 'text-zinc-400 line-through' : 'text-zinc-900'}`}>{is.title}</span>
              <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-zinc-500">
                <span className="flex items-center gap-1 font-mono"><IssueTypeIcon type={is.type} />{is.key}</span>
                <TaskStatus is={is} />
                <PriorityTag p={is.priority} />
                {is.due_date && <DueTag due={is.due_date} done={!!is.completed_at} />}
                {is.assignee_id && <span className="ml-auto flex items-center gap-1"><Avatar name={is.assignee_name} /></span>}
              </span>
            </Link>
          </li>
        ))}
      </ul>
      <div className="hidden overflow-x-auto md:block">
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
              <td className="max-w-md px-3 py-2">
                {/* Two lines at most; the full title shows on hover and on the task page. */}
                <Link to={`/tasks/${is.key}`} title={is.title} className={`line-clamp-2 break-words hover:underline ${is.completed_at ? 'text-zinc-400 line-through' : ''}`}>{is.title}</Link>
                {is.subtask_count > 0 && <span className="ml-2 text-xs text-zinc-400">{is.subtasks_done}/{is.subtask_count} subtasks</span>}
              </td>
              <td className="whitespace-nowrap px-3 py-2 text-zinc-600"><TaskStatus is={is} /></td>
              <td className="px-3 py-2"><PriorityTag p={is.priority} /></td>
              <td className="px-3 py-2">{is.assignee_id ? <span className="flex items-center gap-1.5"><Avatar name={is.assignee_name} /><span className="truncate text-zinc-600">{is.assignee_name}</span></span> : <span className="text-zinc-400">—</span>}</td>
              <td className="px-3 py-2 text-zinc-600">{is.story_points != null ? fmtPoints(is.story_points) : <span className="text-zinc-400">—</span>}</td>
              <td className="max-w-40 px-3 py-2">
                {is.epic_key ? <Link to={`/tasks/${is.epic_key}`} className="block truncate text-xs text-violet-700 hover:underline" title={`${is.epic_key} ${is.epic_title}`}>{is.epic_title}</Link> : <span className="text-zinc-400">—</span>}
              </td>
              <td className="whitespace-nowrap px-3 py-2">{is.due_date && <DueTag due={is.due_date} done={!!is.completed_at} />}</td>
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
    </div>
  )
}
