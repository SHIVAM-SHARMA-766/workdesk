import { useMutation, useQueryClient } from '@tanstack/react-query'
import { CalendarDays, Check, ChevronLeft, ChevronRight, Clock, Copy, Plus, Trash2, X } from 'lucide-react'
import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { FormError } from '../../../auth/AuthLayout'
import { ConfirmButton } from '../../../components/ConfirmButton'
import { del, patch, post } from '../../../lib/api'
import type { BusinessCalendar, DaySpan } from '../../../lib/types'
import { useCalendars } from './PoliciesList'

const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const ORDER = [1, 2, 3, 4, 5, 6, 0] // show Monday first
const hhmm = (m: number) => `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
const toMin = (s: string) => { const [h, m] = s.split(':').map(Number); return h * 60 + m }

// "Mon–Fri 09:00–18:00", "Mon–Sat …", or a list.
export function weekText(c: BusinessCalendar) {
  if (c.all_day) return 'Around the clock'
  const open = ORDER.filter((d) => c.week[d]?.open)
  if (!open.length) return 'Closed'
  const same = open.every((d) => c.week[d].start === c.week[open[0]].start && c.week[d].end === c.week[open[0]].end)
  const run = open.every((d, i) => i === 0 || ORDER.indexOf(d) === ORDER.indexOf(open[i - 1]) + 1)
  const days = run && open.length > 2 ? `${DAYS[open[0]].slice(0, 3)}–${DAYS[open[open.length - 1]].slice(0, 3)}` : open.map((d) => DAYS[d].slice(0, 3)).join(', ')
  return same ? `${days} ${hhmm(c.week[open[0]].start)}–${c.week[open[0]].end === 1440 ? '24:00' : hhmm(c.week[open[0]].end)}` : `${days} (varied hours)`
}

export function BusinessHoursList() {
  const nav = useNavigate()
  const calendars = useCalendars()
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-zinc-600">SLA clocks set to business hours run only inside these hours, skipping holidays.</p>
        <Link to="/settings/business-hours/new" className="btn-primary"><Plus size={15} />New business hours</Link>
      </div>
      <ul className="card divide-y divide-zinc-100">
        {calendars.isPending && <li className="p-4 text-sm text-zinc-500">Loading…</li>}
        {calendars.data?.map((c) => (
          <li key={c.id}>
            <button className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-zinc-50" onClick={() => nav(`/settings/business-hours/${c.id}`)} data-calendar={c.id}>
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-zinc-100 text-zinc-500"><Clock size={16} /></span>
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-2 text-sm font-medium">{c.name}{c.is_default && <span className="rounded bg-zinc-100 px-1.5 text-[10px] font-medium text-zinc-500">Default</span>}</span>
                <span className="block text-xs text-zinc-500">{weekText(c)} · {c.time_zone}{!c.all_day && c.holidays.length ? ` · ${c.holidays.length} holiday${c.holidays.length === 1 ? '' : 's'}` : ''}</span>
              </span>
              <span className="hidden text-xs text-zinc-500 sm:block">{c.policies} polic{c.policies === 1 ? 'y' : 'ies'}</span>
              <ChevronRight size={15} className="text-zinc-300" />
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}

// Browsers list canonical zone names (some still say Asia/Calcutta), so the
// names people look for are always added.
const zones = (() => {
  let list: string[] = []
  try { list = (Intl as unknown as { supportedValuesOf: (k: string) => string[] }).supportedValuesOf('timeZone') } catch { /* old browser */ }
  return [...new Set([...list, 'UTC', 'Asia/Kolkata', 'Europe/London', 'America/New_York'])].sort()
})()

const defaultWeek = (): DaySpan[] => DAYS.map((_, i) => ({ open: i >= 1 && i <= 5, start: 540, end: 1080 }))

// Create or change business hours on their own page.
export function BusinessHoursEditor() {
  const { calendarId } = useParams()
  const isNew = !calendarId || calendarId === 'new'
  const nav = useNavigate()
  const qc = useQueryClient()
  const calendars = useCalendars()
  const existing = isNew ? undefined : calendars.data?.find((c) => String(c.id) === calendarId)
  const [name, setName] = useState('')
  const [tz, setTz] = useState(() => Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Kolkata')
  const [allDay, setAllDay] = useState(false)
  const [week, setWeek] = useState<DaySpan[]>(defaultWeek)
  const [holidays, setHolidays] = useState<{ date: string; name: string }[]>([])
  const [newDate, setNewDate] = useState('')
  const [newName, setNewName] = useState('')
  const [saved, setSaved] = useState(false)
  useEffect(() => {
    if (!existing) return
    setName(existing.name); setTz(existing.time_zone); setAllDay(existing.all_day)
    setWeek(existing.week.length === 7 ? existing.week : defaultWeek()); setHolidays(existing.holidays)
  }, [existing?.id]) // eslint-disable-line react-hooks/exhaustive-deps

  const setDay = (i: number, p: Partial<DaySpan>) => setWeek((w) => w.map((d, j) => (j === i ? { ...d, ...p } : d)))
  const copyToWeekdays = (i: number) => setWeek((w) => w.map((d, j) => (j >= 1 && j <= 5 ? { ...w[i] } : d)))
  const sortedHolidays = useMemo(() => [...holidays].sort((a, b) => a.date.localeCompare(b.date)), [holidays])
  const problems: string[] = []
  if (!name.trim()) problems.push('Give the business hours a name.')
  if (!allDay && !week.some((d) => d.open)) problems.push('Open at least one day.')
  week.forEach((d, i) => { if (!allDay && d.open && d.end <= d.start) problems.push(`${DAYS[i]}: the end must be after the start.`) })

  const refresh = () => { qc.invalidateQueries({ queryKey: ['business-hours'] }); qc.invalidateQueries({ queryKey: ['tickets'] }) }
  const body = () => ({ name: name.trim(), time_zone: tz, all_day: allDay, week, holidays: sortedHolidays })
  const save = useMutation({
    mutationFn: () => isNew ? post<BusinessCalendar>('/api/business-hours', body()) : patch<BusinessCalendar>(`/api/business-hours/${calendarId}`, body()),
    onSuccess: (c) => { refresh(); if (isNew) nav(`/settings/business-hours/${c.id}`, { replace: true }); setSaved(true); setTimeout(() => setSaved(false), 2500) },
  })
  const remove = useMutation({ mutationFn: () => del(`/api/business-hours/${calendarId}`), onSuccess: () => { refresh(); nav('/settings/business-hours') } })
  const addHoliday = () => {
    if (!newDate || holidays.some((h) => h.date === newDate)) return
    setHolidays([...holidays, { date: newDate, name: newName.trim() }]); setNewDate(''); setNewName('')
  }
  const submit = (e: FormEvent) => { e.preventDefault(); if (!problems.length) save.mutate() }

  if (!isNew && calendars.data && !existing) return <div className="p-8 text-sm">These hours no longer exist. <Link to="/settings/business-hours" className="text-brand-600">Back</Link></div>

  return (
    <div className="mx-auto max-w-4xl px-4 py-5 md:px-8 md:py-8">
      <nav className="mb-4 flex items-center gap-1 text-sm text-zinc-500" aria-label="Breadcrumb">
        <Link to="/settings" className="hover:text-zinc-900">Settings</Link><ChevronRight size={14} className="text-zinc-300" />
        <Link to="/settings/business-hours" className="flex items-center gap-0.5 hover:text-zinc-900"><ChevronLeft size={14} className="sm:hidden" />Business hours</Link>
        <ChevronRight size={14} className="hidden text-zinc-300 sm:block" /><span className="hidden truncate text-zinc-700 sm:inline">{isNew ? 'New' : existing?.name}</span>
      </nav>
      <header className="mb-6 flex items-start gap-4">
        <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-brand-50 text-brand-600"><Clock size={22} /></span>
        <div>
          <h1 className="flex items-center gap-2 text-xl font-semibold tracking-tight">{isNew ? 'New business hours' : existing?.name ?? '…'}{existing?.is_default && <span className="rounded bg-zinc-100 px-1.5 py-0.5 text-[11px] font-medium text-zinc-500">Default</span>}</h1>
          <p className="mt-1 text-sm text-zinc-500">{existing ? `${existing.policies} SLA polic${existing.policies === 1 ? 'y uses' : 'ies use'} these hours.` : 'Pick them in an SLA policy afterwards.'}</p>
        </div>
      </header>
      <form onSubmit={submit} className="card space-y-7 p-5 md:p-6" aria-label="Business hours">
        <div className="grid gap-4 sm:grid-cols-2">
          <div><label className="label" htmlFor="bh-name">Name</label><input id="bh-name" className="input" maxLength={60} value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. India office" autoFocus={isNew} /></div>
          <div>
            <label className="label" htmlFor="bh-tz">Time zone</label>
            <select id="bh-tz" className="input" value={tz} onChange={(e) => setTz(e.target.value)}>
              {(zones.includes(tz) ? zones : [tz, ...zones]).map((z) => <option key={z} value={z}>{z.replace(/_/g, ' ')}</option>)}
            </select>
          </div>
        </div>

        <div>
          <p className="label">Hours</p>
          <div className="flex flex-wrap gap-x-5 gap-y-1 text-sm" role="radiogroup" aria-label="Hours">
            <label className="flex cursor-pointer items-center gap-1.5"><input type="radio" name="bh-mode" checked={allDay} onChange={() => setAllDay(true)} />Around the clock (24×7)</label>
            <label className="flex cursor-pointer items-center gap-1.5"><input type="radio" name="bh-mode" checked={!allDay} onChange={() => setAllDay(false)} />Set working hours</label>
          </div>
          {!allDay && (
            <div className="mt-3 overflow-hidden rounded-lg border border-zinc-200">
              {ORDER.map((i) => {
                const dd = week[i]
                const bad = dd.open && dd.end <= dd.start
                return (
                  <div key={i} className={`flex flex-wrap items-center gap-3 border-b border-zinc-100 px-3 py-2 last:border-0 ${dd.open ? '' : 'bg-zinc-50'}`} data-day={DAYS[i]}>
                    <label className="flex w-32 cursor-pointer items-center gap-2 text-sm"><input type="checkbox" checked={dd.open} onChange={(e) => setDay(i, { open: e.target.checked })} aria-label={`${DAYS[i]} open`} />{DAYS[i]}</label>
                    {dd.open ? (
                      <>
                        <input type="time" className={`input w-28 py-1 text-sm ${bad ? 'border-red-400' : ''}`} value={hhmm(dd.start)} onChange={(e) => setDay(i, { start: toMin(e.target.value) })} aria-label={`${DAYS[i]} from`} />
                        <span className="text-sm text-zinc-400">to</span>
                        <input type="time" className={`input w-28 py-1 text-sm ${bad ? 'border-red-400' : ''}`} value={dd.end === 1440 ? '23:59' : hhmm(dd.end)}
                          onChange={(e) => { const m = toMin(e.target.value); setDay(i, { end: m === 1439 ? 1440 : m }) }} aria-label={`${DAYS[i]} to`} />
                        <button type="button" className="ml-auto flex items-center gap-1 text-xs text-zinc-500 hover:text-brand-600" onClick={() => copyToWeekdays(i)} title="Use these hours Monday to Friday"><Copy size={12} />Copy to weekdays</button>
                      </>
                    ) : <span className="text-sm text-zinc-400">Closed</span>}
                  </div>
                )
              })}
            </div>
          )}
        </div>

        {!allDay && (
          <div>
            <p className="label">Holidays</p>
            <p className="mb-2 text-xs text-zinc-500">Clocks stop on these dates (in this time zone).</p>
            <div className="flex flex-wrap items-end gap-2">
              <input type="date" className="input w-44 py-1.5 text-sm" value={newDate} onChange={(e) => setNewDate(e.target.value)} aria-label="Holiday date" />
              <input className="input w-56 py-1.5 text-sm" maxLength={80} value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="Name (optional)" aria-label="Holiday name"
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addHoliday() } }} />
              <button type="button" className="btn-ghost border border-zinc-200 py-1.5" onClick={addHoliday} disabled={!newDate || holidays.some((h) => h.date === newDate)}><Plus size={14} />Add holiday</button>
            </div>
            {newDate && holidays.some((h) => h.date === newDate) && <p className="mt-1 text-xs text-red-600">That date is already a holiday.</p>}
            {sortedHolidays.length > 0 && (
              <ul className="mt-3 divide-y divide-zinc-100 rounded-lg border border-zinc-200">
                {sortedHolidays.map((h) => (
                  <li key={h.date} className="flex items-center gap-3 px-3 py-1.5 text-sm" data-holiday={h.date}>
                    <CalendarDays size={14} className="text-zinc-400" />
                    <span className="w-40 tabular-nums">{new Date(`${h.date}T00:00:00`).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })}</span>
                    <span className="min-w-0 flex-1 truncate text-zinc-600">{h.name || <span className="text-zinc-400">—</span>}</span>
                    <button type="button" className="rounded p-1 text-zinc-400 hover:bg-red-50 hover:text-red-600" onClick={() => setHolidays(holidays.filter((x) => x.date !== h.date))} aria-label={`Remove holiday ${h.date}`}><X size={14} /></button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        {problems.length > 0 && (save.isError || name) && <ul className="space-y-0.5 text-xs text-red-600">{problems.map((p) => <li key={p}>{p}</li>)}</ul>}
        <FormError error={save.error ?? remove.error} />
        <div className="flex flex-wrap items-center gap-3 border-t border-zinc-100 pt-4">
          <button className="btn-primary" disabled={problems.length > 0 || save.isPending}>{save.isPending ? 'Saving…' : isNew ? 'Create' : 'Save changes'}</button>
          <Link to="/settings/business-hours" className="btn-ghost">Cancel</Link>
          {saved && <span className="flex items-center gap-1 text-sm text-emerald-700" role="status"><Check size={14} />Saved{existing?.policies ? ' — open tickets re-timed' : ''}</span>}
          {existing && !existing.is_default && (
            <span className="ml-auto">
              {existing.policies > 0
                ? <span className="text-xs text-zinc-500">In use by {existing.policies} polic{existing.policies === 1 ? 'y' : 'ies'}: move them first to delete.</span>
                : <ConfirmButton className="btn-ghost text-red-600" onConfirm={() => remove.mutate()} confirmLabel="Click again to delete"><Trash2 size={14} />Delete</ConfirmButton>}
            </span>
          )}
        </div>
      </form>
    </div>
  )
}
