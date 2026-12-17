import { useQuery } from '@tanstack/react-query'
import { Check, ChevronDown, Filter, RotateCcw, Search, X } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { shortcut } from '../../lib/keys'
import { get } from '../../lib/api'
import type { Mailbox, Tag, TicketField } from '../../lib/types'
import { useFields } from '../../lib/fields'
import { personName, useTeam, useTeams } from '../../lib/team'
import { useAccess } from '../../lib/access'
import { Popover, PRIORITIES, PRIORITY_DOT, PRIORITY_LABEL, SOURCE_LABEL, SOURCES, STATUS_LABEL, STATUSES, statusChoices, useCompanies, useCustomStatuses, useGroups, useProjectCounts, useSingleProject } from './shared'
import { DateInput } from '../../components/DateInput'

// URL params that make up a filter (and a saved view).
export const FILTER_KEYS = ['view', 'projects', 'groups', 'status', 'priority', 'category', 'mailbox', 'tag', 'q', 'from', 'to', 'due', 'unread', 'auto', 'sort', 'assignee', 'team', 'company',
  'active_from', 'active_to', 'resolved_from', 'resolved_to', 'due_from', 'due_to', 'source', 'match'] as const
// Filter values by URL key; ticket-field filters use keys like "f12".
export type Filters = Partial<Record<string, string>>
export const isFieldKey = (k: string) => /^f\d+$/.test(k)
// Ticket fields that can be filtered on (dropdowns, multi-selects, checkboxes).
export const filterable = (fs: TicketField[]) => fs.filter((f) => f.in_filters && (f.kind === 'dropdown' || f.kind === 'multi' || f.kind === 'checkbox'))
export const BASE_PANEL_KEYS = ['q', 'assignee', 'team', 'company', 'projects', 'groups', 'status', 'priority', 'category', 'mailbox', 'tag', 'from', 'to', 'due', 'unread', 'auto',
  'active_from', 'active_to', 'resolved_from', 'resolved_to', 'due_from', 'due_to', 'source', 'match'] as const
// How many filters are on: "match" is not a filter, and a date range counts once.
export const countFilters = (f: Filters, keys: readonly string[]) =>
  keys.filter((k) => k !== 'match' && f[k] && !DATE_FILTERS.some((df) => k === df.to && f[df.from])).length

export const CATEGORIES = [['primary', 'Primary'], ['updates', 'Updates'], ['promotions', 'Promotions'], ['social', 'Social'], ['forums', 'Forums']] as const
export const AUTO_OPTS: Option[] = [{ value: '', label: 'Show' }, { value: 'hide', label: 'Hide' }, { value: 'only', label: 'Only automated' }]
export const DUE_LABEL: Record<string, string> = {
  overdue: 'Overdue (any target or due date)', response_overdue: 'Response overdue', resolution_overdue: 'Resolution overdue', date_overdue: 'Due date passed',
  today: 'Due today', breached: 'Missed a target', none: 'No target or due date',
}

// Date filters. A day is "2026-12-17" or relative to today ("today",
// "-6d", "+1d"), so a saved "Last 7 days" view keeps rolling.
type DatePreset = { key: string; label: string; from: string; to: string }
const PAST: DatePreset[] = [
  { key: 'today', label: 'Today', from: 'today', to: '' }, { key: 'yesterday', label: 'Yesterday', from: '-1d', to: '-1d' },
  { key: '7', label: 'Last 7 days', from: '-6d', to: '' }, { key: '30', label: 'Last 30 days', from: '-29d', to: '' }, { key: '90', label: 'Last 90 days', from: '-89d', to: '' },
]
const NEXT: DatePreset[] = [
  { key: 'today', label: 'Today', from: 'today', to: 'today' }, { key: 'tomorrow', label: 'Tomorrow', from: '+1d', to: '+1d' },
  { key: '7', label: 'Next 7 days', from: 'today', to: '+6d' }, { key: '30', label: 'Next 30 days', from: 'today', to: '+29d' },
  { key: 'later', label: 'More than 30 days away', from: '+30d', to: '' },
]
export type DateFilter = { id: string; label: string; from: string; to: string; presets: DatePreset[]; hint?: string }
export const DATE_FILTERS: DateFilter[] = [
  { id: 'created', label: 'Created', from: 'from', to: 'to', presets: PAST },
  { id: 'active', label: 'Last activity', from: 'active_from', to: 'active_to', presets: PAST, hint: 'When the last email or note came in or went out' },
  { id: 'resolved', label: 'Resolved', from: 'resolved_from', to: 'resolved_to', presets: PAST, hint: 'Resolved or closed tickets, by when they were resolved' },
  { id: 'due', label: 'Due date', from: 'due_from', to: 'due_to', presets: NEXT, hint: 'The due date set on a ticket, not SLA targets' },
]
const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
// The calendar day a filter value stands for ('' stays '').
export const dayOf = (v?: string) => {
  const m = /^([+-])(\d+)d$/.exec(v ?? '')
  if (v === 'today' || m) { const d = new Date(); d.setDate(d.getDate() + (m ? (m[1] === '-' ? -1 : 1) * Number(m[2]) : 0)); return ymd(d) }
  return v ?? ''
}
export const presetOf = (df: DateFilter, from?: string, to?: string) =>
  !from && !to ? '' : df.presets.find((p) => p.from === (from ?? '') && p.to === (to ?? ''))?.key ?? 'custom'
const shortDay = (v: string) => new Date(dayOf(v) + 'T00:00').toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: dayOf(v).slice(0, 4) === String(new Date().getFullYear()) ? undefined : 'numeric' })
// "Created: Last 7 days", "Due date: 3 Jan → 9 Jan".
export const dateChip = (df: DateFilter, from?: string, to?: string) => {
  const p = df.presets.find((x) => x.from === (from ?? '') && x.to === (to ?? ''))
  if (p) return `${df.label}: ${p.label}`
  if (from && to) return `${df.label}: ${from === to ? shortDay(from) : `${shortDay(from)} → ${shortDay(to)}`}`
  return `${df.label}: ${from ? `from ${shortDay(from)}` : `until ${shortDay(to!)}`}`
}

export type Option = { value: string; label: string; color?: string; square?: boolean; dotClass?: string; count?: number; section?: string; italic?: boolean }

// Filters panel, Freshdesk style: every field is a compact dropdown with
// search; changes are staged and applied together. The Apply button shows
// how many tickets the staged filters match before you commit to them.
export function FilterPanel({ f, set, onClose, mailboxes, tags, fieldKeys = [] }: { f: Filters; set: (p: Filters) => void; onClose: () => void; mailboxes: Mailbox[]; tags: Tag[]; fieldKeys?: string[] }) {
  const PANEL_KEYS = [...BASE_PANEL_KEYS, ...fieldKeys]
  const fieldDefs = filterable(useFields().data ?? [])
  const projects = useProjectCounts()
  const singleProject = useSingleProject()
  const groups = useGroups()
  const { people } = useTeam()
  const teams = useTeams()
  const { user: me, can } = useAccess()
  const companies = useCompanies(can('contacts'))
  const fromUrl = () => Object.fromEntries(PANEL_KEYS.map((k) => [k, f[k] ?? ''])) as Filters
  const [d, setD] = useState<Filters>(fromUrl)
  const urlKey = PANEL_KEYS.map((k) => f[k] ?? '').join('|')
  const customOf = (x: Filters) => Object.fromEntries(DATE_FILTERS.map((df) => [df.id, presetOf(df, x[df.from], x[df.to]) === 'custom']))
  useEffect(() => { setD(fromUrl()); setCustom(customOf(f)) }, [urlKey]) // eslint-disable-line react-hooks/exhaustive-deps
  const dirty = PANEL_KEYS.some((k) => (d[k] ?? '') !== (f[k] ?? ''))
  const [custom, setCustom] = useState<Record<string, boolean>>(() => customOf(f))
  const put = (k: string) => (v: string) => setD((x) => ({ ...x, [k]: v }))
  const apply = () => { if (dirty) set({ ...d, match: joinable >= 2 ? d.match : '' }) }
  const empty = Object.fromEntries(PANEL_KEYS.map((k) => [k, ''])) as Filters
  const active = countFilters(d, PANEL_KEYS)
  // Keywords always narrow the list, so "any" needs two other filters.
  const joinable = active - (d.q ? 1 : 0)

  // How many tickets the staged filters match (debounced, only while editing).
  const previewQs = (() => {
    const sp = new URLSearchParams({ view: f.view || 'inbox', limit: '1' })
    for (const k of PANEL_KEYS) if (d[k]) sp.set(k, d[k]!)
    return sp.toString()
  })()
  const [debounced, setDebounced] = useState(previewQs)
  useEffect(() => { const t = setTimeout(() => setDebounced(previewQs), 300); return () => clearTimeout(t) }, [previewQs])
  const preview = useQuery({
    queryKey: ['tickets', 'preview', debounced],
    queryFn: () => get<{ total: number; next_cursor?: string }>(`/api/tickets?${debounced}`),
    enabled: dirty,
    staleTime: 15_000,
  })
  const settled = debounced === previewQs && preview.data && !preview.isFetching

  // Ctrl/Cmd+Enter applies from anywhere in the panel.
  const onKeyDown = (e: React.KeyboardEvent) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); apply() } }

  const selProjects = new Set((d.projects ?? '').split(',').filter(Boolean))
  const projectOpts: Option[] = (projects.data?.items ?? []).map((p) => ({ value: String(p.project_id), label: p.name, color: p.color, square: true, count: p.open }))
  const groupOpts: Option[] = [{ value: 'none', label: 'Ungrouped', italic: true }]
  for (const p of projects.data?.items ?? []) {
    if (selProjects.size && !selProjects.has(String(p.project_id))) continue
    for (const g of groups.data?.items ?? []) if (g.project_id === p.project_id) groupOpts.push({ value: String(g.id), label: g.name, color: g.color, count: g.open, section: singleProject ? undefined : p.name })
  }
  const agentOpts: Option[] = [
    { value: 'me', label: 'Me' }, { value: 'none', label: 'Unassigned', italic: true },
    ...people.filter((p) => p.id !== me?.id).map((p) => ({ value: String(p.id), label: personName(p) })),
  ]
  const teamOpts: Option[] = [
    { value: 'mine', label: 'My teams' },
    ...(teams.data ?? []).map((t) => ({ value: String(t.id), label: t.name, color: t.color, count: t.open_tickets })),
  ]
  const companyOpts: Option[] = [{ value: 'none', label: 'No company', italic: true },
    ...(companies.data?.items ?? []).map((c) => ({ value: String(c.id), label: c.domains.length ? `${c.name} (${c.domains[0]}${c.domains.length > 1 ? ' +' + (c.domains.length - 1) : ''})` : c.name }))]
  const customStatuses = useCustomStatuses()
  const statusOpts: Option[] = statusChoices(customStatuses.data?.items, STATUSES).map(([value, label]) => {
    const c = customStatuses.data?.items.find((x) => `s${x.id}` === value)
    return { value, label: c ? `${label} (${STATUS_LABEL[c.base]})` : label, color: c?.color }
  })
  const priorityOpts: Option[] = PRIORITIES.map((p) => ({ value: p, label: PRIORITY_LABEL[p], dotClass: PRIORITY_DOT[p] }))
  const sourceOpts: Option[] = SOURCES.map((v) => ({ value: v, label: SOURCE_LABEL[v] }))
  const dueOpts: Option[] = [{ value: '', label: 'Any' }, ...Object.entries(DUE_LABEL).map(([value, label]) => ({ value, label }))]
  const tagOpts: Option[] = tags.map((t) => ({ value: String(t.id), label: t.name, color: t.color }))
  const mailboxOpts: Option[] = mailboxes.map((m) => ({ value: String(m.id), label: m.display_name || m.email, color: m.color }))
  const categoryOpts: Option[] = CATEGORIES.map(([value, label]) => ({ value, label }))

  return (
    <aside onKeyDown={onKeyDown} className="fixed inset-y-0 right-0 z-40 flex w-80 max-w-[90vw] flex-col border-l border-zinc-200 bg-white shadow-2xl xl:static xl:z-auto xl:w-80 xl:shadow-none" aria-label="Filters">
      <div className="flex items-center gap-2 border-b border-zinc-200 px-4 py-3">
        <h2 className="flex flex-1 items-center gap-2 text-sm font-semibold">
          <Filter size={14} />Filters
          {active > 0 && <span className="rounded-full bg-brand-50 px-1.5 text-[11px] font-medium text-brand-700">{active} on</span>}
        </h2>
        <button className="btn-ghost p-1" onClick={onClose} aria-label="Close filters" title="Close filters"><X size={15} /></button>
      </div>

      <div className="flex-1 space-y-4 overflow-y-auto px-4 py-4">
        {joinable >= 2 && (
          <div data-testid="filter-match">
            <div role="radiogroup" aria-label="Show tickets that match" className="grid grid-cols-2 rounded-lg bg-zinc-100 p-0.5 text-xs font-medium">
              {([['', 'All filters'], ['any', 'Any filter']] as const).map(([v, label]) => (
                <button key={v} type="button" role="radio" aria-checked={(d.match ?? '') === v} onClick={() => put('match')(v)}
                  className={`rounded-md px-2 py-1.5 transition-colors ${(d.match ?? '') === v ? 'bg-white text-zinc-900 shadow-sm' : 'text-zinc-500 hover:text-zinc-800'}`}>{label}</button>
              ))}
            </div>
            <p className="mt-1 text-[11px] text-zinc-400">{d.match === 'any'
              ? `Tickets that match at least one of the filters below${d.q ? '. Keywords and the view still apply' : '. The view still applies'}.`
              : 'Tickets that match every filter below.'}</p>
          </div>
        )}
        <FieldBlock label="Keywords" htmlFor="flt-q" onClear={d.q ? () => put('q')('') : undefined}>
          <div className="relative">
            <Search size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-zinc-400" />
            <input id="flt-q" className="input py-1.5 pl-8 text-sm" placeholder="Subject, sender or text" value={d.q ?? ''}
              onChange={(e) => put('q')(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); apply() } }} />
          </div>
        </FieldBlock>
        <Field label="Agent" options={agentOpts} value={d.assignee ?? ''} onChange={put('assignee')} placeholder="Anyone" />
        {(teams.data?.length ?? 0) > 0 && <Field label="Team" options={teamOpts} value={d.team ?? ''} onChange={put('team')} placeholder="Any team" hint="Tickets in the clients and groups a team covers" />}
        {can('contacts') && <Field label="Company" options={companyOpts} value={d.company ?? ''} onChange={put('company')} placeholder="Any company"
          hint="The requester's company: their contact's, or the one that owns their email domain" />}
        {!singleProject && <Field label="Clients" options={projectOpts} value={d.projects ?? ''} onChange={put('projects')} placeholder="Any client" />}
        <Field label="Groups" options={groupOpts} value={d.groups ?? ''} onChange={put('groups')} placeholder="Any group"
          hint={selProjects.size ? 'Showing groups of the picked clients' : undefined} />
        <Field label="Status" options={statusOpts} value={d.status ?? ''} onChange={put('status')} placeholder="Follows the view"
          hint={d.status ? 'Picked statuses replace the view’s own rule' : undefined} />
        <Field label="Priority" options={priorityOpts} value={d.priority ?? ''} onChange={put('priority')} placeholder="Any priority" />
        <Field label="Source" options={sourceOpts} value={d.source ?? ''} onChange={put('source')} placeholder="Any source" />
        <Field label="SLA" options={dueOpts} value={d.due ?? ''} onChange={put('due')} single />
        {DATE_FILTERS.map((df) => {
          const from = d[df.from] ?? '', to = d[df.to] ?? ''
          const opts: Option[] = [{ value: '', label: 'Any time' }, ...df.presets.map((p) => ({ value: p.key, label: p.label })), { value: 'custom', label: 'Custom range' }]
          return (
            <div key={df.id} data-date-filter={df.id}>
              <Field label={df.label} options={opts} value={custom[df.id] ? 'custom' : presetOf(df, from, to)} single hint={df.hint}
                onChange={(v) => {
                  if (v === 'custom') { setCustom((c) => ({ ...c, [df.id]: true })); setD((x) => ({ ...x, [df.from]: dayOf(x[df.from]), [df.to]: dayOf(x[df.to]) })); return }
                  setCustom((c) => ({ ...c, [df.id]: false }))
                  const p = df.presets.find((x) => x.key === v)
                  setD((x) => ({ ...x, [df.from]: p?.from ?? '', [df.to]: p?.to ?? '' }))
                }} />
              {custom[df.id] && (
                <div className="mt-2 grid grid-cols-[2.5rem_1fr] items-center gap-x-2 gap-y-1.5 text-[11px] text-zinc-500">
                  <span>From</span><DateInput className="py-1 text-sm" ariaLabel={`${df.label} from`} placeholder="Any" value={dayOf(from)} max={dayOf(to) || undefined} onChange={(v) => put(df.from)(v)} />
                  <span>To</span><DateInput className="py-1 text-sm" ariaLabel={`${df.label} to`} placeholder="Any" value={dayOf(to)} min={dayOf(from) || undefined} onChange={(v) => put(df.to)(v)} />
                </div>
              )}
            </div>
          )
        })}
        {fieldDefs.map((fd) => fd.kind === 'checkbox'
          ? <Field key={fd.id} label={fd.label} options={[{ value: '', label: 'Any' }, { value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }]} value={d[`f${fd.id}`] ?? ''} onChange={put(`f${fd.id}`)} single />
          : <Field key={fd.id} label={fd.label} options={[...fd.choices.map((c) => ({ value: c.id, label: c.label })), { value: 'none', label: 'Not set', italic: true }]}
              value={d[`f${fd.id}`] ?? ''} onChange={put(`f${fd.id}`)} placeholder={`Any ${fd.label.toLowerCase()}`} />)}
        <Field label="Tags" options={tagOpts} value={d.tag ?? ''} onChange={put('tag')} placeholder="Any tag" empty="No tags yet" />
        <Field label="Received in" options={mailboxOpts} value={d.mailbox ?? ''} onChange={put('mailbox')} placeholder="Any mailbox" />
        <Field label="Automated mail" options={AUTO_OPTS} value={d.auto ?? ''} onChange={put('auto')} single hint="Newsletters, alerts and other mail sent by machines" />
        <Field label="Gmail tab" options={categoryOpts} value={d.category ?? ''} onChange={put('category')} placeholder="Any tab" />
        <label className="flex cursor-pointer items-center justify-between gap-3 rounded-lg border border-zinc-200 px-3 py-2 text-sm">
          <span>Unread only</span>
          <input type="checkbox" role="switch" className="peer sr-only" checked={d.unread === '1'} onChange={(e) => put('unread')(e.target.checked ? '1' : '')} aria-label="Unread only" />
          <span className="relative h-5 w-9 shrink-0 rounded-full bg-zinc-300 transition-colors after:absolute after:left-0.5 after:top-0.5 after:h-4 after:w-4 after:rounded-full after:bg-white after:shadow after:transition-transform peer-checked:bg-brand-600 peer-checked:after:translate-x-4 peer-focus-visible:ring-2 peer-focus-visible:ring-brand-500/40" />
        </label>
      </div>

      {/* Apply only shows while there are changes to apply. */}
      <div className="border-t border-zinc-200 px-4 py-3">
        {dirty ? (
          <div className="space-y-2">
            <p className="h-4 text-xs text-zinc-500" aria-live="polite">{settled ? <>{preview.data!.total} ticket{preview.data!.total === 1 ? '' : 's'} match</> : 'Counting…'}</p>
            <div className="flex items-center gap-2">
              <button className="btn-primary flex-1" onClick={apply} title={shortcut('Ctrl+Enter')}><Check size={14} />Apply</button>
              <button className="btn-ghost" onClick={() => { setD(fromUrl()); setCustom(customOf(f)) }} title="Undo changes not applied yet"><RotateCcw size={14} />Reset</button>
            </div>
          </div>
        ) : (
          <div className="flex h-9 items-center justify-between gap-2 text-xs text-zinc-500" aria-live="polite">
            <span>{active ? `${active} filter${active === 1 ? '' : 's'} on` : 'Pick filters, then apply'}</span>
            {active > 0 && <button className="btn-ghost py-1 text-xs" onClick={() => { setD(empty); setCustom({}); set(empty) }}>Clear all</button>}
          </div>
        )}
      </div>
    </aside>
  )
}

function FieldBlock({ label, htmlFor, onClear, hint, children }: { label: string; htmlFor?: string; onClear?: () => void; hint?: string; children: ReactNode }) {
  return (
    <div>
      <div className="mb-1 flex items-center justify-between">
        <label htmlFor={htmlFor} className="text-[11px] font-semibold uppercase tracking-wide text-zinc-500">{label}</label>
        {onClear && <button className="text-[11px] text-brand-600 hover:underline" onClick={onClear} aria-label={`Clear ${label}`}>Clear</button>}
      </div>
      {children}
      {hint && <p className="mt-1 text-[11px] text-zinc-400">{hint}</p>}
    </div>
  )
}

function Dot({ o }: { o: Option }) {
  if (o.dotClass) return <span className={`h-2 w-2 shrink-0 rounded-full ${o.dotClass}`} />
  if (o.color) return <span className={`h-2.5 w-2.5 shrink-0 ${o.square ? 'rounded-sm' : 'rounded-full'}`} style={{ background: o.color }} />
  return null
}

// A dropdown field: picked values show as chips; the menu has a search box
// once the list is long. `value` is a comma list (or one value when single).
export function Field({ label, options, value, onChange, single, placeholder = 'Any', hint, empty = 'Nothing to pick' }: {
  label: string; options: Option[]; value: string; onChange: (v: string) => void; single?: boolean; placeholder?: string; hint?: string; empty?: string
}) {
  const picked = single ? (value ? [value] : []) : value.split(',').filter(Boolean)
  const set = new Set(picked)
  const byValue = new Map(options.map((o) => [o.value, o]))
  const toggle = (v: string) => { const s = new Set(set); if (s.has(v)) s.delete(v); else s.add(v); onChange([...s].join(',')) }
  const [q, setQ] = useState('')
  const searchRef = useRef<HTMLInputElement>(null)
  const needle = q.trim().toLowerCase()
  const shown = options.filter((o) => !needle || o.label.toLowerCase().includes(needle) || o.section?.toLowerCase().includes(needle))
  const searchable = options.length > 7
  const singleLabel = single ? (byValue.get(value)?.label ?? options[0]?.label) : ''
  const chipsMax = 3

  return (
    <FieldBlock label={label} hint={hint} onClear={!single && picked.length ? () => onChange('') : undefined}>
      <Popover fit button={(open, toggleOpen) => (
        <button type="button" onClick={() => { setQ(''); toggleOpen() }} aria-haspopup="listbox" aria-expanded={open} aria-label={label}
          className={`flex min-h-[34px] w-full items-center gap-1.5 rounded-md border bg-white px-2 py-1 text-left text-sm transition-colors ${open ? 'border-brand-500 ring-2 ring-brand-500/20' : 'border-zinc-300 hover:border-zinc-400'}`}>
          <span className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
            {single
              ? <span className={value ? '' : 'text-zinc-500'}>{singleLabel}</span>
              : picked.length === 0
                ? <span className="px-0.5 text-zinc-400">{placeholder}</span>
                : <>
                  {picked.slice(0, chipsMax).map((v) => {
                    const o = byValue.get(v)
                    return (
                      <span key={v} className="inline-flex max-w-full items-center gap-1 rounded bg-zinc-100 py-0.5 pl-1.5 pr-0.5 text-xs text-zinc-700">
                        {o && <Dot o={o} />}<span className={`truncate ${o?.italic ? 'italic' : ''}`}>{o?.label ?? v}</span>
                        <span role="button" tabIndex={-1} className="rounded p-0.5 text-zinc-400 hover:bg-zinc-200 hover:text-zinc-700" aria-label={`Remove ${o?.label ?? v}`}
                          onClick={(e) => { e.stopPropagation(); toggle(v) }}><X size={10} /></span>
                      </span>
                    )
                  })}
                  {picked.length > chipsMax && <span className="text-xs text-zinc-500">+{picked.length - chipsMax} more</span>}
                </>}
          </span>
          <ChevronDown size={14} className={`shrink-0 text-zinc-400 transition-transform ${open ? 'rotate-180' : ''}`} />
        </button>
      )}>
        {(close) => (
          <div role="listbox" aria-label={label} aria-multiselectable={!single}>
            {searchable && (
              <div className="sticky top-0 z-10 -m-1 mb-1 border-b border-zinc-100 bg-white p-1.5">
                <input ref={searchRef} autoFocus className="input py-1 text-sm" placeholder={`Search ${label.toLowerCase()}`} value={q} aria-label={`Search ${label.toLowerCase()}`}
                  onChange={(e) => setQ(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter' && shown[0]) { e.preventDefault(); if (single) { onChange(shown[0].value); close() } else toggle(shown[0].value) } }} />
              </div>
            )}
            {options.length === 0 && <p className="px-2 py-2 text-xs text-zinc-500">{empty}</p>}
            {options.length > 0 && shown.length === 0 && <p className="px-2 py-2 text-xs text-zinc-500">No match for “{q}”</p>}
            {shown.map((o, i) => {
              const on = set.has(o.value) || (!!single && !value && o.value === '')
              const head = o.section && o.section !== shown[i - 1]?.section
              return (
                <div key={o.value}>
                  {head && <p className="px-2 pb-0.5 pt-2 text-[10px] font-semibold uppercase tracking-wide text-zinc-400">{o.section}</p>}
                  <button type="button" role="option" aria-selected={on}
                    onClick={() => { if (single) { onChange(o.value); close() } else toggle(o.value) }}
                    className={`flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm ${on ? 'bg-brand-50/70 text-brand-700' : 'hover:bg-zinc-100'}`}>
                    {single
                      ? <Check size={13} className={on ? 'text-brand-600' : 'invisible'} />
                      : <span className={`flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded border ${on ? 'border-brand-600 bg-brand-600 text-white' : 'border-zinc-300 bg-white'}`}>{on && <Check size={10} strokeWidth={3} />}</span>}
                    <Dot o={o} />
                    <span className={`min-w-0 flex-1 truncate ${o.italic ? 'italic' : ''}`}>{o.label}</span>
                    {!!o.count && <span className="text-xs text-zinc-400">{o.count}</span>}
                  </button>
                </div>
              )
            })}
            {!single && picked.length > 0 && (
              <div className="sticky bottom-0 -m-1 mt-1 flex justify-between border-t border-zinc-100 bg-white px-2.5 py-1.5 text-xs">
                <span className="text-zinc-500">{picked.length} picked</span>
                <button className="text-brand-600 hover:underline" onClick={() => onChange('')}>Clear</button>
              </div>
            )}
          </div>
        )}
      </Popover>
    </FieldBlock>
  )
}
