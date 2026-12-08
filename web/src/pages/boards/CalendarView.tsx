import { useQuery } from '@tanstack/react-query'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { useState } from 'react'
import { IssueTypeIcon } from '../../components/IssueTypeIcon'
import { get } from '../../lib/api'
import { ymd } from '../../lib/format'
import type { Issue } from '../../lib/types'

// Month grid of issues by due date (subtasks included). Weeks start on Monday.
export function CalendarView({ projectId, onOpen }: { projectId?: number; onOpen: (id: number) => void }) {
  const [month, setMonth] = useState(() => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), 1) })
  const first = new Date(month)
  const start = new Date(first); start.setDate(1 - ((first.getDay() + 6) % 7))
  const days = Array.from({ length: 42 }, (_, i) => { const d = new Date(start); d.setDate(start.getDate() + i); return d })
  const from = ymd(days[0]), to = ymd(days[41])
  const issues = useQuery({
    queryKey: ['issues-cal', projectId, from, to],
    queryFn: () => get<{ items: Issue[] }>(`/api/issues?${new URLSearchParams({ ...(projectId ? { project: String(projectId) } : {}), due_from: from, due_to: to })}`),
  })
  const byDay = new Map<string, Issue[]>()
  for (const is of issues.data?.items ?? []) if (is.due_date) byDay.set(is.due_date, [...(byDay.get(is.due_date) ?? []), is])
  const today = ymd()
  const shift = (n: number) => setMonth(new Date(month.getFullYear(), month.getMonth() + n, 1))

  return (
    <div className="overflow-x-auto p-3 md:p-6">
      <div className="mb-3 flex items-center gap-2">
        <button className="btn-ghost p-1.5" onClick={() => shift(-1)} aria-label="Previous month"><ChevronLeft size={16} /></button>
        <h2 className="w-40 text-center font-semibold">{month.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}</h2>
        <button className="btn-ghost p-1.5" onClick={() => shift(1)} aria-label="Next month"><ChevronRight size={16} /></button>
        <button className="btn-ghost py-1 text-sm" onClick={() => { const d = new Date(); setMonth(new Date(d.getFullYear(), d.getMonth(), 1)) }}>Today</button>
      </div>
      <div className="card grid min-w-[640px] grid-cols-7 overflow-hidden text-xs">
        {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => (
          <div key={d} className="border-b border-zinc-200 bg-zinc-50 px-2 py-1.5 font-medium text-zinc-500 dark:border-zinc-800 dark:bg-zinc-900">{d}</div>
        ))}
        {days.map((d) => {
          const key = ymd(d)
          const inMonth = d.getMonth() === month.getMonth()
          return (
            <div key={key} className={`min-h-24 border-b border-r border-zinc-100 p-1 dark:border-zinc-800 ${inMonth ? '' : 'bg-zinc-50/60 dark:bg-zinc-900/40'}`}>
              <div className={`mb-1 text-right ${key === today ? 'font-bold text-brand-600' : inMonth ? 'text-zinc-500' : 'text-zinc-300 dark:text-zinc-600'}`}>{d.getDate()}</div>
              {(byDay.get(key) ?? []).map((is) => (
                <button key={is.id} onClick={() => onOpen(is.id)} title={`${is.key} ${is.title}`}
                  className={`mb-0.5 flex w-full items-center gap-1 truncate rounded px-1 py-0.5 text-left hover:bg-zinc-100 dark:hover:bg-zinc-800 ${is.completed_at ? 'text-zinc-400 line-through' : key < today ? 'text-red-600' : ''}`}>
                  <IssueTypeIcon type={is.type} size={11} /><span className="truncate">{is.title}</span>
                </button>
              ))}
            </div>
          )
        })}
      </div>
    </div>
  )
}
