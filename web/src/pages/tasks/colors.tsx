import { ISSUE_TYPES, IssueTypeIcon } from '../../components/IssueTypeIcon'
import { dueLabel } from '../../lib/format'
import type { BoardColumn, ColumnCategory, Issue, IssueType, Priority } from '../../lib/types'
import { PRIORITIES, PRIORITY_DOT, PRIORITY_LABEL, PRIORITY_STYLE } from '../tickets/shared'

// One colour scale for tasks, used by the board, the list, the panels, the
// task page and a ticket's tasks. A status is coloured by how far along its
// column is: grey and blue before work starts, indigo, violet and pink while
// it is being done, green when done. Every colour comes with its name.
export interface Tone { dot: string; chip: string; field: string; edge: string }
const GREY: Tone = { dot: 'bg-zinc-400', chip: 'bg-zinc-100 text-zinc-700', field: 'border-zinc-200 bg-zinc-100 text-zinc-800', edge: 'border-t-zinc-300' }
const BLUE: Tone = { dot: 'bg-sky-500', chip: 'bg-sky-100 text-sky-800', field: 'border-sky-200 bg-sky-50 text-sky-900', edge: 'border-t-sky-400' }
const INDIGO: Tone = { dot: 'bg-brand-500', chip: 'bg-brand-100 text-brand-800', field: 'border-brand-200 bg-brand-50 text-brand-800', edge: 'border-t-brand-500' }
const VIOLET: Tone = { dot: 'bg-violet-500', chip: 'bg-violet-100 text-violet-800', field: 'border-violet-200 bg-violet-50 text-violet-900', edge: 'border-t-violet-500' }
const PINK: Tone = { dot: 'bg-fuchsia-500', chip: 'bg-fuchsia-100 text-fuchsia-800', field: 'border-fuchsia-200 bg-fuchsia-50 text-fuchsia-900', edge: 'border-t-fuchsia-500' }
const GREEN: Tone = { dot: 'bg-emerald-500', chip: 'bg-emerald-100 text-emerald-800', field: 'border-emerald-200 bg-emerald-50 text-emerald-900', edge: 'border-t-emerald-500' }
const SCALE: Record<ColumnCategory, Tone[]> = { todo: [GREY, BLUE], doing: [INDIGO, VIOLET, PINK], done: [GREEN] }

export const statusTone = (category: ColumnCategory, step: number): Tone => {
  const s = SCALE[category] ?? SCALE.todo
  return s[Math.min(step, s.length - 1)]
}
export const taskTone = (is: Issue) => statusTone(is.column_category, is.column_step)
// The same, for the columns of a board (listed in their order).
export const columnTones = (columns: BoardColumn[]) =>
  new Map(columns.map((c, i) => [c.id, statusTone(c.category, columns.slice(0, i).filter((x) => x.category === c.category).length)]))

const chip = 'inline-flex max-w-full items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium'

export function TaskStatus({ is, className = '' }: { is: Issue; className?: string }) {
  const t = taskTone(is)
  return <span className={`${chip} ${t.chip} ${className}`} data-status={is.column_name}><span className={`h-1.5 w-1.5 shrink-0 rounded-full ${t.dot}`} /><span className="truncate">{is.column_name}</span></span>
}

export function PriorityTag({ p }: { p: Priority }) {
  return <span className={`${chip} ${PRIORITY_STYLE[p]}`} title={`${p} priority`}><span className={`h-1.5 w-1.5 rounded-full ${PRIORITY_DOT[p]}`} />{PRIORITY_LABEL[p]}</span>
}

// Overdue red, today amber, the next two days yellow, later grey.
export function DueTag({ due, done, className = '' }: { due: string; done: boolean; className?: string }) {
  const d = dueLabel(due, done)
  return <span className={`shrink-0 whitespace-nowrap rounded px-1.5 text-xs ${d.cls} ${className}`} title={d.hint}>{d.text}</span>
}

// A select wearing the colour of its value.
const toned = 'select-bare w-full min-w-0 rounded-md border bg-[position:right_0.625rem_center] bg-[length:14px] py-1 pl-3 pr-8 text-sm group-data-[rows]/props:pl-2 font-medium outline-none focus:ring-2 focus:ring-brand-500/30 disabled:opacity-100 [&>option]:bg-white [&>option]:font-normal [&>option]:text-zinc-900'

export function StatusSelect({ id, value, columns, disabled, onChange }: { id: string; value: number; columns: BoardColumn[]; disabled?: boolean; onChange: (column: number) => void }) {
  return (
    <select id={id} className={`${toned} ${(columnTones(columns).get(value) ?? GREY).field}`} value={value} disabled={disabled} onChange={(e) => onChange(Number(e.target.value))}>
      {columns.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
    </select>
  )
}

const PRIORITY_FIELD: Record<Priority, string> = {
  urgent: 'border-red-200 bg-red-50 text-red-800', high: 'border-amber-200 bg-amber-50 text-amber-900', normal: 'border-zinc-200 bg-white text-zinc-800', low: 'border-zinc-200 bg-zinc-100 text-zinc-600',
}
export function PrioritySelect({ id, value, disabled, onChange }: { id: string; value: Priority; disabled?: boolean; onChange: (p: Priority) => void }) {
  return (
    <select id={id} className={`${toned} ${PRIORITY_FIELD[value]}`} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value as Priority)}>
      {PRIORITIES.map((p) => <option key={p} value={p}>{PRIORITY_LABEL[p]}</option>)}
    </select>
  )
}

export function TypeSelect({ id, value, subtask, disabled, onChange }: { id: string; value: IssueType; subtask: boolean; disabled?: boolean; onChange: (t: IssueType) => void }) {
  return (
    <div className="relative">
      <span className="pointer-events-none absolute inset-y-0 left-3 flex group-data-[rows]/props:left-2 items-center"><IssueTypeIcon type={value} /></span>
      <select id={id} className="input py-1 pl-8! capitalize group-data-[rows]/props:pl-7!" value={value} disabled={disabled} onChange={(e) => onChange(e.target.value as IssueType)}>
        {ISSUE_TYPES.filter((t) => t !== 'epic' || !subtask).map((t) => <option key={t} value={t}>{t}</option>)}
      </select>
    </div>
  )
}
