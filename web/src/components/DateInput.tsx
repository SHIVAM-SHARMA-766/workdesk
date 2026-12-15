// One date picker for the whole app: a field that shows the date in the
// workspace's format and opens a month calendar under it (a dropdown, not a
// dialog). Values are plain local YYYY-MM-DD strings, like <input type="date">.
import { CalendarDays, ChevronLeft, ChevronRight, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { fmtDate, fmtTime, getLocale, toDate, ymd } from '../lib/format'
import { Popover } from '../pages/tickets/shared'

const SUNDAY_FIRST = /^(en-US|en-CA|ja|pt-BR|he|ko|zh)/

function weekStartsSunday(): boolean {
  return SUNDAY_FIRST.test(getLocale() || navigator.language || '')
}

function addMonths(d: Date, n: number): Date { return new Date(d.getFullYear(), d.getMonth() + n, 1) }

function Calendar({ value, min, max, onPick }: { value: string; min?: string; max?: string; onPick: (v: string) => void }) {
  const today = ymd()
  const [month, setMonth] = useState(() => { const d = value ? toDate(value) : new Date(); return new Date(d.getFullYear(), d.getMonth(), 1) })
  const [focus, setFocus] = useState(value || today)
  const grid = useRef<HTMLDivElement>(null)
  const sunday = weekStartsSunday()
  const days = useMemo(() => {
    const first = new Date(month.getFullYear(), month.getMonth(), 1)
    const offset = (first.getDay() - (sunday ? 0 : 1) + 7) % 7
    return Array.from({ length: 42 }, (_, i) => new Date(month.getFullYear(), month.getMonth(), 1 - offset + i))
  }, [month, sunday])
  const names = useMemo(() => Array.from({ length: 7 }, (_, i) => fmtDate(days[i], { weekday: 'narrow' })), [days])
  const allowed = (v: string) => (!min || v >= min) && (!max || v <= max)
  useEffect(() => { grid.current?.querySelector<HTMLButtonElement>(`[data-day="${focus}"]`)?.focus() }, [focus, month])

  const move = (n: number) => {
    const d = toDate(focus)
    const next = new Date(d.getFullYear(), d.getMonth(), d.getDate() + n)
    setFocus(ymd(next))
    if (next.getMonth() !== month.getMonth() || next.getFullYear() !== month.getFullYear()) setMonth(new Date(next.getFullYear(), next.getMonth(), 1))
  }
  const onKey = (e: React.KeyboardEvent) => {
    const step: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }
    if (step[e.key] !== undefined) { e.preventDefault(); move(step[e.key]) }
    else if (e.key === 'PageUp' || e.key === 'PageDown') {
      e.preventDefault()
      const d = toDate(focus); const m = addMonths(d, e.key === 'PageUp' ? -1 : 1)
      const day = Math.min(d.getDate(), new Date(m.getFullYear(), m.getMonth() + 1, 0).getDate())
      setMonth(m); setFocus(ymd(new Date(m.getFullYear(), m.getMonth(), day)))
    }
  }
  return (
    <div className="w-64 p-1.5 text-left font-normal normal-case tracking-normal text-zinc-900" onKeyDown={onKey}>
      <div className="mb-1 flex items-center justify-between">
        <button type="button" className="btn-ghost p-1" aria-label="Previous month" onClick={() => setMonth(addMonths(month, -1))}><ChevronLeft size={16} /></button>
        <span className="text-sm font-medium" aria-live="polite">{fmtDate(month, { month: 'long', year: 'numeric' })}</span>
        <button type="button" className="btn-ghost p-1" aria-label="Next month" onClick={() => setMonth(addMonths(month, 1))}><ChevronRight size={16} /></button>
      </div>
      <div className="grid grid-cols-7 text-center text-[11px] text-zinc-400" aria-hidden>{names.map((n, i) => <span key={i} className="py-1">{n}</span>)}</div>
      <div ref={grid} className="grid grid-cols-7" role="grid" aria-label={fmtDate(month, { month: 'long', year: 'numeric' })}>
        {days.map((d) => {
          const v = ymd(d)
          const out = d.getMonth() !== month.getMonth()
          const ok = allowed(v)
          return (
            <button key={v} type="button" data-day={v} tabIndex={v === focus ? 0 : -1} disabled={!ok}
              aria-label={fmtDate(d, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })} aria-pressed={v === value}
              onClick={() => onPick(v)}
              className={`m-0.5 h-8 rounded-md text-sm tabular-nums focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-400 disabled:cursor-not-allowed disabled:text-zinc-300
                ${v === value ? 'bg-brand-600 font-semibold text-white' : v === today ? 'font-semibold text-brand-700 ring-1 ring-brand-300 hover:bg-brand-50' : out ? 'text-zinc-400 hover:bg-zinc-100' : 'text-zinc-800 hover:bg-zinc-100'}`}>
              {d.getDate()}
            </button>
          )
        })}
      </div>
      <div className="mt-1 flex items-center justify-between border-t border-zinc-100 pt-1.5">
        <button type="button" className="btn-ghost px-2 py-1 text-xs" disabled={!allowed(today)} onClick={() => onPick(today)}>Today</button>
      </div>
    </div>
  )
}

export function DateInput({ value, onChange, min, max, id, ariaLabel, placeholder = 'Pick a date', disabled, clearable = true, className = '' }: {
  value: string
  onChange: (v: string) => void
  min?: string
  max?: string
  id?: string
  ariaLabel?: string
  placeholder?: string
  disabled?: boolean
  clearable?: boolean
  className?: string
}) {
  return (
    <Popover width="w-auto" button={(open, toggle) => (
      <span className={`relative flex ${className.replace(/\bpy-\S+/, '')}`}>
        <button type="button" id={id} disabled={disabled} onClick={toggle} aria-haspopup="dialog" aria-expanded={open} aria-label={ariaLabel ? `${ariaLabel}: ${value ? fmtDate(value) : 'not set'}` : undefined}
          data-value={value}
          className={`input flex items-center gap-2 text-left font-normal normal-case tracking-normal text-zinc-900 disabled:bg-zinc-50 disabled:text-zinc-500 ${clearable && value ? 'pr-8' : ''} ${className.match(/\bpy-\S+/)?.[0] ?? ''}`}>
          <CalendarDays size={14} className="shrink-0 text-zinc-400" />
          <span className={`truncate ${value ? '' : 'text-zinc-400'}`}>{value ? fmtDate(value) : placeholder}</span>
        </button>
        {clearable && value && !disabled && (
          <button type="button" className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-0.5 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700" aria-label={`Clear ${ariaLabel ?? 'date'}`} onClick={() => onChange('')}><X size={13} /></button>
        )}
      </span>
    )}>
      {(close) => <Calendar value={value} min={min} max={max} onPick={(v) => { onChange(v); close() }} />}
    </Popover>
  )
}

// Times of day in 15-minute steps, shown in the workspace's format. Value is
// minutes after midnight; `endOfDay` adds "End of day" (1440).
export function TimeSelect({ value, onChange, ariaLabel, endOfDay, className = '' }: {
  value: number; onChange: (m: number) => void; ariaLabel: string; endOfDay?: boolean; className?: string
}) {
  const opts = useMemo(() => {
    const list = Array.from({ length: 96 }, (_, i) => i * 15)
    if (value % 15 !== 0 && value < 1440) list.push(value)
    list.sort((a, b) => a - b)
    return list
  }, [value])
  const label = (m: number) => fmtTime(new Date(2000, 0, 1, Math.floor(m / 60), m % 60))
  return (
    <select className={`input ${className}`} aria-label={ariaLabel} value={value} onChange={(e) => onChange(Number(e.target.value))}>
      {opts.map((m) => <option key={m} value={m}>{label(m)}</option>)}
      {endOfDay && <option value={1440}>End of day</option>}
    </select>
  )
}

// A date and a time; value is a local "YYYY-MM-DDTHH:MM" string (like datetime-local).
export function DateTimeInput({ value, onChange, id, ariaLabel, min }: {
  value: string; onChange: (v: string) => void; id?: string; ariaLabel: string; min?: string
}) {
  const [d, t] = value ? value.split('T') : ['', '']
  const mins = t ? Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5)) : 9 * 60
  const join = (day: string, m: number) => (day ? `${day}T${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}` : '')
  return (
    <div className="flex min-w-0 gap-1.5">
      <DateInput id={id} value={d} min={min} ariaLabel={`${ariaLabel} date`} className="min-w-0 flex-1" clearable={false} onChange={(day) => onChange(join(day, mins))} />
      <TimeSelect value={mins} ariaLabel={`${ariaLabel} time`} className="w-28 shrink-0" onChange={(m) => onChange(join(d || ymd(), m))} />
    </div>
  )
}

