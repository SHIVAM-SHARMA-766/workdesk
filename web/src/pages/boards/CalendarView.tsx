import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronLeft, ChevronRight, Plus } from 'lucide-react'
import { useEffect, useState, type MouseEvent } from 'react'
import { Link } from 'react-router-dom'
import { FormError } from '../../auth/AuthLayout'
import { IssueTypeIcon } from '../../components/IssueTypeIcon'
import { get, patch } from '../../lib/api'
import { useAccess } from '../../lib/access'
import { fmtDate, shortDate, ymd } from '../../lib/format'
import type { Issue } from '../../lib/types'
import { PriorityTag, TaskStatus, taskTone } from '../tasks/colors'
import { useWidth } from '../tasks/TaskDrawers'
import { Avatar } from '../tasks/TaskSections'
import { PRIORITY_DOT } from '../tickets/shared'

const SHOWN = 3 // tasks in a day before "+N more"
const tasks = (n: number) => `${n} task${n === 1 ? '' : 's'}`
type Click = { ctrlKey: boolean; metaKey: boolean }
type Filters = { q: string; assignee: string; epic: string }

// Tasks by due date, a month at a time (weeks start on Monday). With room,
// each day lists its tasks: drag one to another day to move its due date.
// In a narrow space (a phone, or beside an open task) days show dots and the
// chosen day's tasks are listed below.
export function CalendarView({ projectId, filters, month: asked, selected, newHref, onMonth, onOpen, onOrder }: {
  projectId: number; filters: Filters; month: string; selected?: string
  newHref: (due: string) => string; onMonth: (m: string | null) => void
  onOpen: (is: Issue, e?: Click) => void; onOrder: (keys: string[]) => void
}) {
  const qc = useQueryClient()
  const { readOnly } = useAccess()
  const [root, width] = useWidth()
  const today = ymd()
  const thisMonth = today.slice(0, 7)
  const shownMonth = /^\d{4}-(0[1-9]|1[0-2])$/.test(asked) ? asked : thisMonth
  const [y, m] = shownMonth.split('-').map(Number)
  const lead = (new Date(y, m - 1, 1).getDay() + 6) % 7
  const cells = Math.ceil((lead + new Date(y, m, 0).getDate()) / 7) * 7
  const days = Array.from({ length: cells }, (_, i) => new Date(y, m - 1, 1 - lead + i))
  const from = ymd(days[0]), to = ymd(days[cells - 1])

  const key = ['issues-cal', projectId, from, to, filters.q, filters.assignee, filters.epic]
  const issues = useQuery({
    queryKey: key,
    queryFn: () => get<{ items: Issue[] }>(`/api/issues?${new URLSearchParams({ project: String(projectId), due_from: from, due_to: to, ...filters })}`),
  })
  const byDay = new Map<string, Issue[]>()
  for (const is of issues.data?.items ?? []) if (is.due_date) byDay.set(is.due_date, [...(byDay.get(is.due_date) ?? []), is])
  const inMonth = (issues.data?.items ?? []).filter((i) => i.due_date?.startsWith(shownMonth))
  const overdue = inMonth.filter((i) => !i.completed_at && i.due_date! < today).length

  // Next and previous in the task panel follow the calendar.
  const order = days.flatMap((d) => (byDay.get(ymd(d)) ?? []).map((i) => i.key)).join(' ')
  useEffect(() => onOrder(order ? order.split(' ') : []), [order]) // eslint-disable-line react-hooks/exhaustive-deps

  const move = useMutation({
    mutationFn: ({ is, due }: { is: Issue; due: string }) => patch(`/api/issues/${is.id}`, { due_date: due }),
    // The task jumps to its new day at once, and back if saving fails.
    onMutate: async ({ is, due }) => {
      await qc.cancelQueries({ queryKey: key })
      const before = qc.getQueryData<{ items: Issue[] }>(key)
      qc.setQueryData<{ items: Issue[] }>(key, (d) => d && { items: d.items.map((x) => (x.id === is.id ? { ...x, due_date: due } : x)) })
      return { before }
    },
    onError: (_e, _v, c) => qc.setQueryData(key, c?.before),
    onSettled: () => { for (const k of ['issues-cal', 'issue', 'board', 'issues', 'epics', 'task-history', 'my-tasks', 'ticket-tasks']) qc.invalidateQueries({ queryKey: [k] }) },
  })
  const [drag, setDrag] = useState<Issue | null>(null)
  const [over, setOver] = useState('')
  const [open, setOpen] = useState('') // the day showing all its tasks
  const [picked, setPicked] = useState('')
  // Opening a task, or stepping to the next, goes to its day.
  const openDue = (issues.data?.items ?? []).find((i) => i.key === selected)?.due_date
  useEffect(() => { if (openDue) setPicked(openDue) }, [openDue, selected])
  const day = picked >= from && picked <= to ? picked : shownMonth === thisMonth ? today : `${shownMonth}-01`

  const shift = (n: number) => { const v = ymd(new Date(y, m - 1 + n, 1)).slice(0, 7); setOpen(''); onMonth(v === thisMonth ? null : v) }
  const compact = width < 700
  const filtered = !!(filters.q || filters.assignee || filters.epic)
  const dayTasks = byDay.get(day) ?? []

  return (
    <div ref={root} className="p-3 md:p-6">
      <div className="mb-3 flex flex-wrap items-center gap-x-1 gap-y-2">
        <button className="btn-ghost p-2" onClick={() => shift(-1)} aria-label="Previous month"><ChevronLeft size={16} /></button>
        <h2 className="min-w-36 text-center font-semibold" aria-live="polite">{fmtDate(new Date(y, m - 1, 1), { month: 'long', year: 'numeric' })}</h2>
        <button className="btn-ghost p-2" onClick={() => shift(1)} aria-label="Next month"><ChevronRight size={16} /></button>
        <button className="btn-ghost border border-zinc-200 py-1" disabled={shownMonth === thisMonth && day === today} onClick={() => { setOpen(''); setPicked(today); onMonth(null) }}>Today</button>
        {issues.data && (
          <p className="ml-auto text-xs text-zinc-500" data-summary>
            {inMonth.length ? `${tasks(inMonth.length)} due` : filtered ? 'No matching tasks due' : 'Nothing due'} this month
            {overdue > 0 && <span className="ml-1.5 rounded bg-red-100 px-1.5 py-0.5 font-medium text-red-700">{overdue} overdue</span>}
          </p>
        )}
      </div>
      <FormError error={issues.error ?? move.error} />

      {width > 0 && (
        <div className="card overflow-hidden text-xs" data-calendar={compact ? 'compact' : 'full'}>
          <div className="grid grid-cols-7 border-b border-zinc-200 bg-zinc-50 font-medium text-zinc-500">
            {days.slice(0, 7).map((d) => <div key={d.getDay()} className={`py-1.5 ${compact ? 'text-center' : 'px-2'}`}>{fmtDate(d, { weekday: 'short' })}</div>)}
          </div>
          <div className="-mb-px -mr-px grid grid-cols-7">
            {days.map((d) => {
              const k = ymd(d)
              const list = byDay.get(k) ?? []
              const here = k.startsWith(shownMonth)
              const label = `${shortDate(d)}, ${tasks(list.length)}`
              const number = <span className={`flex h-6 min-w-6 items-center justify-center rounded-full px-1 tabular-nums ${k === today ? 'bg-brand-600 font-semibold text-white' : here ? 'text-zinc-700' : 'text-zinc-400'}`}>{d.getDate()}</span>
              if (compact) {
                return (
                  <button key={k} data-day={k} onClick={() => setPicked(k)} aria-pressed={k === day} aria-label={label} aria-current={k === today ? 'date' : undefined}
                    className={`flex h-14 flex-col items-center gap-1 border-b border-r border-zinc-100 pt-1 ${k === day ? 'bg-brand-50 ring-2 ring-inset ring-brand-500' : here ? '' : 'bg-zinc-50'}`}>
                    {number}
                    <span className="flex h-2 items-center gap-0.5">
                      {list.slice(0, SHOWN).map((is) => <span key={is.id} className={`h-1.5 w-1.5 rounded-full ${late(is, today) ? 'bg-red-500' : taskTone(is).dot}`} />)}
                      {list.length > SHOWN && <span className="text-[10px] leading-none text-zinc-500">+{list.length - SHOWN}</span>}
                    </span>
                  </button>
                )
              }
              const all = open === k
              // One over the limit fits where "+1 more" would go.
              const fits = all || list.length <= SHOWN + 1 ? list : list.slice(0, SHOWN)
              return (
                <div key={k} data-day={k} role="group" aria-label={label} aria-current={k === today ? 'date' : undefined}
                  onDragOver={(e) => { if (drag) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; if (over !== k) setOver(k) } }}
                  onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver('') }}
                  onDrop={(e) => { e.preventDefault(); if (drag && drag.due_date !== k) move.mutate({ is: drag, due: k }); setDrag(null); setOver('') }}
                  className={`group/day min-h-32 min-w-0 border-b border-r border-zinc-100 p-1 ${over === k ? 'bg-brand-50 ring-2 ring-inset ring-brand-400' : here ? '' : 'bg-zinc-50'}`}>
                  <div className="mb-1 flex items-center justify-between">
                    {number}
                    {!readOnly && (
                      <Link to={newHref(k)} aria-label={`New task due ${shortDate(d)}`} title={`New task due ${shortDate(d)}`}
                        className="rounded p-1 text-zinc-500 opacity-0 hover:bg-zinc-200/60 hover:text-brand-700 focus-visible:opacity-100 group-hover/day:opacity-100"><Plus size={13} /></Link>
                    )}
                  </div>
                  <div className={`space-y-1 ${all ? 'max-h-72 overflow-y-auto' : ''}`}>
                    {fits.map((is) => (
                      <Chip key={is.id} is={is} today={today} selected={selected === is.key} drag={!readOnly} dragging={drag?.id === is.id} onOpen={(e) => onOpen(is, e)}
                        onDrag={(on) => { setDrag(on ? is : null); if (!on) setOver('') }} />
                    ))}
                  </div>
                  {(fits.length < list.length || (all && list.length > SHOWN + 1)) && (
                    <button className="mt-1 w-full rounded px-1.5 py-0.5 text-left font-medium text-brand-700 hover:bg-brand-50" aria-expanded={all} aria-label={all ? `Show fewer tasks on ${shortDate(d)}` : `Show all ${tasks(list.length)} on ${shortDate(d)}`} onClick={() => setOpen(all ? '' : k)}>
                      {all ? 'Show less' : `+${list.length - fits.length} more`}
                    </button>
                  )}
                </div>
              )
            })}
          </div>
        </div>
      )}

      {width > 0 && compact && (
        <section className="mt-4" aria-label="Tasks on the chosen day" data-day-list={day}>
          <div className="mb-2 flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold">{day === today ? 'Today' : fmtDate(new Date(`${day}T00:00:00`), { weekday: 'long', day: 'numeric', month: 'long' })}</h3>
            {!readOnly && <Link to={newHref(day)} className="btn-ghost border border-zinc-200 px-2.5 py-1 text-xs"><Plus size={13} />Add task</Link>}
          </div>
          {issues.data && dayTasks.length === 0 && <p className="rounded-lg border border-dashed border-zinc-300 px-3 py-4 text-sm text-zinc-500">{filtered ? 'No matching tasks due on this day.' : 'Nothing due on this day.'}</p>}
          <ul className="space-y-2">
            {dayTasks.map((is) => (
              <li key={is.id}>
                <Link to={`/tasks/${is.key}`} data-card data-task={is.key} aria-current={selected === is.key || undefined}
                  className={`relative block overflow-hidden rounded-lg border bg-white py-2 pl-4 pr-3 text-sm ${selected === is.key ? 'border-brand-500 ring-2 ring-brand-500/25' : 'border-zinc-200 hover:border-brand-400'}`}>
                  <span className={`absolute inset-y-0 left-0 w-1 ${taskTone(is).dot}`} aria-hidden />
                  <span className={`line-clamp-2 leading-snug ${is.completed_at ? 'text-zinc-500 line-through' : ''}`}>{is.title}</span>
                  <span className="mt-1.5 flex flex-wrap items-center gap-1.5">
                    <IssueTypeIcon type={is.type} /><span className="font-mono text-[11px] text-zinc-500">{is.key}</span>
                    <TaskStatus is={is} />
                    {!is.completed_at && (is.priority === 'high' || is.priority === 'urgent') && <PriorityTag p={is.priority} />}
                    {late(is, today) && <span className="rounded bg-red-100 px-1.5 text-xs text-red-700">Overdue</span>}
                    {is.assignee_id && <span className="ml-auto"><Avatar name={is.assignee_name} /></span>}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  )
}

const late = (is: Issue, today: string) => !is.completed_at && !!is.due_date && is.due_date < today

function Chip({ is, today, selected, drag, dragging, onOpen, onDrag }: {
  is: Issue; today: string; selected: boolean; drag: boolean; dragging: boolean; onOpen: (e: MouseEvent) => void; onDrag: (on: boolean) => void
}) {
  const done = !!is.completed_at
  const red = late(is, today)
  return (
    <button data-card data-task={is.key} aria-current={selected || undefined} draggable={drag} onClick={onOpen}
      onDragStart={(e) => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', is.key); onDrag(true) }} onDragEnd={() => onDrag(false)}
      title={`${is.key} ${is.title}\n${is.column_name} · ${is.priority} priority${red ? ' · overdue' : ''}${is.assignee_name ? ` · ${is.assignee_name}` : ''}`}
      aria-label={`${is.key} ${is.title}, ${is.column_name}${red ? ', overdue' : ''}`}
      className={`flex w-full items-center gap-1.5 rounded px-1.5 py-1 text-left hover:brightness-95 ${red ? 'bg-red-100 text-red-800' : taskTone(is).chip} ${selected ? 'ring-2 ring-brand-500' : ''} ${dragging ? 'opacity-40' : ''}`}>
      <IssueTypeIcon type={is.type} size={11} />
      <span className={`min-w-0 flex-1 truncate ${done ? 'line-through' : ''}`}>{is.title}</span>
      {!done && (is.priority === 'high' || is.priority === 'urgent') && <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${PRIORITY_DOT[is.priority]}`} />}
    </button>
  )
}
