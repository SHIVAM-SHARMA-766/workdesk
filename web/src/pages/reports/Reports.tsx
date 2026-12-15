import { useQuery } from '@tanstack/react-query'
import { BarChart3, Download, Filter, Loader2, X } from 'lucide-react'
import { createContext, useContext, useMemo, useState, type ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { get } from '../../lib/api'
import { useFields } from '../../lib/fields'
import { personName, useTeam, useTeams } from '../../lib/team'
import { useAccess } from '../../lib/access'
import type { Mailbox, Tag } from '../../lib/types'
import { FormError } from '../../auth/AuthLayout'
import { Field, type Option } from '../tickets/TicketFilters'
import { PRIORITIES, PRIORITY_DOT, PRIORITY_LABEL, useGroups, useProjectCounts } from '../tickets/shared'
import { rangeLabel } from './format'
import { dayZone, workspaceZoneSet } from '../../lib/format'
import type { RangeInfo } from './types'
import { OverviewTab } from './OverviewTab'
import { VolumeTab } from './VolumeTab'
import { TimesTab } from './TimesTab'
import { SlaTab } from './SlaTab'
import { AgentsTab } from './AgentsTab'
import { BacklogTab } from './BacklogTab'
import { DateInput } from '../../components/DateInput'

export const TABS = [
  { key: 'overview', label: 'Overview' },
  { key: 'volume', label: 'Volume' },
  { key: 'times', label: 'Response & resolution' },
  { key: 'sla', label: 'SLA' },
  { key: 'agents', label: 'Agents & groups' },
  { key: 'backlog', label: 'Backlog' },
] as const
type TabKey = (typeof TABS)[number]['key']

const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const addDays = (d: Date, n: number) => { const x = new Date(d); x.setDate(x.getDate() + n); return x }

// Period presets, in this browser's calendar.
export const PERIODS: { key: string; label: string; range?: () => [Date, Date] }[] = [
  { key: 'today', label: 'Today', range: () => [new Date(), new Date()] },
  { key: 'yesterday', label: 'Yesterday', range: () => [addDays(new Date(), -1), addDays(new Date(), -1)] },
  { key: '7', label: 'Last 7 days', range: () => [addDays(new Date(), -6), new Date()] },
  { key: '30', label: 'Last 30 days', range: () => [addDays(new Date(), -29), new Date()] },
  { key: '90', label: 'Last 90 days', range: () => [addDays(new Date(), -89), new Date()] },
  { key: 'month', label: 'This month', range: () => { const n = new Date(); return [new Date(n.getFullYear(), n.getMonth(), 1), n] } },
  { key: 'lastmonth', label: 'Last month', range: () => { const n = new Date(); return [new Date(n.getFullYear(), n.getMonth() - 1, 1), new Date(n.getFullYear(), n.getMonth(), 0)] } },
  { key: 'quarter', label: 'This quarter', range: () => { const n = new Date(); return [new Date(n.getFullYear(), Math.floor(n.getMonth() / 3) * 3, 1), n] } },
  { key: 'year', label: 'This year', range: () => { const n = new Date(); return [new Date(n.getFullYear(), 0, 1), n] } },
  { key: 'custom', label: 'Custom range' },
]

// Filter keys shared with the ticket list (so drill-downs match exactly).
const LIST_KEYS = ['assignee', 'team', 'projects', 'groups', 'priority', 'mailbox', 'tag'] as const

type Ctx = {
  range?: RangeInfo
  prevLabel: string
  // Ticket list link with the report's filters plus extra params.
  tickets: (extra?: Record<string, string>, opts?: { created?: boolean }) => string
  // The report's own query string (for CSV file names and the like).
  fileStem: string
}
const ReportCtx = createContext<Ctx>({ prevLabel: '', tickets: () => '/tickets', fileStem: 'report' })
export const useReport = () => useContext(ReportCtx)

export function Reports() {
  const [params, setParams] = useSearchParams()
  const tab = (TABS.find((t) => t.key === params.get('tab'))?.key ?? 'overview') as TabKey
  const period = PERIODS.find((p) => p.key === params.get('period'))?.key ?? (params.get('from') ? 'custom' : '30')
  const fields = (useFields().data ?? []).filter((f) => f.kind === 'dropdown' && !f.archived && f.in_filters)
  const fieldKeys = fields.map((f) => `f${f.id}`)
  const set = (patch: Record<string, string>) => {
    const next = new URLSearchParams(params)
    for (const [k, v] of Object.entries(patch)) v ? next.set(k, v) : next.delete(k)
    setParams(next, { replace: true })
  }

  // The dates the API gets: a preset's range today, or the custom dates.
  const [from, to] = useMemo(() => {
    const p = PERIODS.find((x) => x.key === period)
    if (p?.range) { const [a, b] = p.range(); return [ymd(a), ymd(b)] }
    const t = ymd(new Date())
    return [params.get('from') || ymd(addDays(new Date(), -29)), params.get('to') || t]
  }, [period, params])
  const filterKeys = [...LIST_KEYS, ...fieldKeys]
  const activeKeys = filterKeys.filter((k) => params.get(k))
  const automated = params.get('automated') === '1'

  const qs = useMemo(() => {
    const sp = new URLSearchParams({ from, to, tz: dayZone() })
    for (const k of filterKeys) { const v = params.get(k); if (v) sp.set(k, v) }
    if (automated) sp.set('automated', '1')
    return sp.toString()
  }, [from, to, params]) // eslint-disable-line react-hooks/exhaustive-deps

  const q = useQuery({
    queryKey: ['report', tab, qs],
    queryFn: () => get<{ range: RangeInfo; previous?: { created?: number }; prev_created?: number }>(`/api/reports/${tab}?${qs}`),
    placeholderData: (prev, prevQuery) => (prevQuery?.queryKey[1] === tab ? prev : undefined),
    staleTime: 30_000,
  })

  const range = q.data?.range
  // Nothing happened in the period before: say it once here, not on every tile.
  const noPrev = (q.data?.previous?.created ?? q.data?.prev_created) === 0
  const ctx: Ctx = {
    range,
    prevLabel: range ? rangeLabel(range.prev_from, range.prev_to) : 'previous period',
    tickets: (extra = {}, opts = {}) => {
      const sp = new URLSearchParams({ view: 'all' })
      for (const k of filterKeys) { const v = params.get(k); if (v) sp.set(k, v) }
      if (!automated) sp.set('auto', 'hide')
      if (opts.created) { sp.set('from', from); sp.set('to', to) }
      for (const [k, v] of Object.entries(extra)) v ? sp.set(k, v) : sp.delete(k)
      return `/tickets?${sp}`
    },
    fileStem: `${tab}-${from}-to-${to}`,
  }
  const [showFilters, setShowFilters] = useState(activeKeys.length > 0)

  const exportQs = (() => {
    const sp = new URLSearchParams({ view: 'all', from, to, tz: dayZone() })
    for (const k of filterKeys) { const v = params.get(k); if (v) sp.set(k, v) }
    if (!automated) sp.set('auto', 'hide')
    return sp.toString()
  })()

  return (
    <ReportCtx.Provider value={ctx}>
      <div className="mx-auto max-w-7xl px-4 py-5 md:px-8 md:py-7">
        <div className="mb-4 flex flex-wrap items-center gap-3">
          <h1 className="flex flex-1 items-center gap-2 text-xl font-semibold tracking-tight"><BarChart3 size={20} className="text-brand-600" />Reports</h1>
          {q.isFetching && <span className="inline-flex items-center gap-1.5 text-xs text-zinc-500" role="status"><Loader2 size={13} className="animate-spin" />Updating…</span>}
          <a className="btn-ghost border border-zinc-200 py-1.5" href={`/api/tickets/export?${exportQs}`} download title="Every ticket created in this period that matches the filters">
            <Download size={15} />Export tickets
          </a>
        </div>

        <div className="card mb-4 p-3">
          <div className="flex flex-wrap items-end gap-3">
            <div className="order-1 min-w-0 flex-1 sm:w-44 sm:flex-none"><Field label="Period" options={PERIODS.map((p) => ({ value: p.key, label: p.label }))} value={period} single
              onChange={(v) => v === 'custom' ? set({ period: 'custom', from, to }) : set({ period: v === '30' ? '' : v, from: '', to: '' })} /></div>
            {period === 'custom' && (
              <div className="order-3 flex w-full items-end gap-2 sm:order-2 sm:w-auto">
                <label className="text-[11px] font-semibold uppercase tracking-wide text-zinc-500">From
                  <DateInput className="mt-1 py-1 text-sm normal-case" ariaLabel="From date" clearable={false} value={from} max={to} onChange={(v) => v && set({ from: v })} />
                </label>
                <label className="text-[11px] font-semibold uppercase tracking-wide text-zinc-500">To
                  <DateInput className="mt-1 py-1 text-sm normal-case" ariaLabel="To date" clearable={false} value={to} min={from} max={ymd(new Date())} onChange={(v) => v && set({ to: v })} />
                </label>
              </div>
            )}
            <p className="order-4 w-full text-xs text-zinc-500 sm:order-3 sm:w-auto sm:pb-2">
              {range ? <>{rangeLabel(range.from, range.to)}{tab !== 'agents' && tab !== 'backlog' && <> · {noPrev ? 'no tickets to compare with in' : 'compared with'} {rangeLabel(range.prev_from, range.prev_to)}</>}</> : rangeLabel(from, to)}
            </p>
              <label className="order-5 flex cursor-pointer items-center gap-2 text-sm text-zinc-700 sm:order-4 sm:ml-auto sm:pb-2" title="Newsletters, alerts and other mail sent by machines">
                <input type="checkbox" className="h-4 w-4 rounded border-zinc-300 text-brand-600" checked={automated} onChange={(e) => set({ automated: e.target.checked ? '1' : '' })} />
                Include automated mail
              </label>
              <button className={`btn-ghost order-2 mb-0.5 border border-zinc-200 py-1.5 sm:order-5 ${showFilters ? 'bg-zinc-100' : ''}`} onClick={() => setShowFilters((v) => !v)} aria-expanded={showFilters} aria-controls="report-filters">
                <Filter size={15} />Filters{activeKeys.length > 0 && <span className="text-brand-600">({activeKeys.length})</span>}
              </button>
          </div>
          {showFilters && <ReportFilters id="report-filters" params={params} set={set} fieldKeys={fieldKeys} />}
          {!showFilters && activeKeys.length > 0 && <Chips params={params} set={set} keys={activeKeys} />}
        </div>

        {/* Phones pick the report from a list: six tabs do not fit, and the chosen one would sit off screen. */}
        <label className="mb-4 block md:hidden">
          <span className="mb-1 block text-[11px] font-semibold uppercase tracking-wide text-zinc-500">Report</span>
          <select className="input py-2 font-medium" value={tab} onChange={(e) => set({ tab: e.target.value === 'overview' ? '' : e.target.value })}>
            {TABS.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}
          </select>
        </label>
        <nav className="mb-4 hidden gap-1 border-b border-zinc-200 md:flex" aria-label="Reports">
          {TABS.map((t) => (
            <button key={t.key} onClick={() => set({ tab: t.key === 'overview' ? '' : t.key })} aria-current={t.key === tab ? 'page' : undefined}
              className={`-mb-px whitespace-nowrap border-b-2 px-3 py-2 text-sm font-medium transition-colors ${t.key === tab ? 'border-brand-600 text-brand-700' : 'border-transparent text-zinc-500 hover:text-zinc-800'}`}>
              {t.label}
            </button>
          ))}
        </nav>

        <FormError error={q.error} />
        {q.isPending && <Skeleton />}
        {q.data && (
          <div className={q.isFetching ? 'opacity-70 transition-opacity' : 'transition-opacity'}>
            {tab === 'overview' && <OverviewTab data={q.data as never} />}
            {tab === 'volume' && <VolumeTab data={q.data as never} />}
            {tab === 'times' && <TimesTab data={q.data as never} />}
            {tab === 'sla' && <SlaTab data={q.data as never} />}
            {tab === 'agents' && <AgentsTab data={q.data as never} />}
            {tab === 'backlog' && <BacklogTab data={q.data as never} />}
          </div>
        )}
        <p className="mt-6 text-xs text-zinc-400">
          Times are clock time (not business hours) in {dayZone().replace(/_/g, ' ')}{workspaceZoneSet() ? ' (the workspace time zone)' : ' (your browser’s time zone; set one for everyone in Settings › Organisation)'}. Spam is never counted{automated ? '' : '; automated mail is left out'}.
        </p>
      </div>
    </ReportCtx.Provider>
  )
}

function Skeleton() {
  return (
    <div className="animate-pulse space-y-4" aria-hidden>
      <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">{[0, 1, 2, 3].map((i) => <div key={i} className="card h-24" />)}</div>
      <div className="card h-72" />
    </div>
  )
}

// Option lists for the report filters (the same as the ticket list's).
function useFilterOptions() {
  const projects = useProjectCounts()
  const groups = useGroups()
  const { people } = useTeam()
  const teams = useTeams()
  const { user: me } = useAccess()
  const mailboxes = useQuery({ queryKey: ['mailboxes'], queryFn: () => get<{ items: Mailbox[] }>('/api/mailboxes') })
  const tags = useQuery({ queryKey: ['tags'], queryFn: () => get<{ items: Tag[] }>('/api/tags') })
  const fields = (useFields().data ?? []).filter((f) => f.kind === 'dropdown' && !f.archived && f.in_filters)
  const opts: Record<string, Option[]> = {
    assignee: [{ value: 'me', label: 'Me' }, { value: 'none', label: 'Unassigned', italic: true },
      ...people.filter((p) => p.id !== me?.id).map((p) => ({ value: String(p.id), label: personName(p) }))],
    team: [{ value: 'mine', label: 'My teams' }, ...(teams.data ?? []).map((t) => ({ value: String(t.id), label: t.name, color: t.color }))],
    projects: (projects.data?.items ?? []).map((p) => ({ value: String(p.project_id), label: p.name, color: p.color, square: true })),
    groups: [{ value: 'none', label: 'Ungrouped', italic: true }, ...(projects.data?.items ?? []).flatMap((p) =>
      (groups.data?.items ?? []).filter((g) => g.project_id === p.project_id).map((g) => ({ value: String(g.id), label: g.name, color: g.color, section: p.name })))],
    priority: PRIORITIES.map((p) => ({ value: p, label: PRIORITY_LABEL[p], dotClass: PRIORITY_DOT[p] })),
    mailbox: (mailboxes.data?.items ?? []).map((m) => ({ value: String(m.id), label: m.display_name || m.email, color: m.color })),
    tag: (tags.data?.items ?? []).map((t) => ({ value: String(t.id), label: t.name, color: t.color })),
  }
  for (const f of fields) opts[`f${f.id}`] = [...f.choices.map((c) => ({ value: c.id, label: c.label })), { value: 'none', label: 'Not set', italic: true }]
  const labels: Record<string, string> = { assignee: 'Agent', team: 'Team', projects: 'Projects', groups: 'Groups', priority: 'Priority', mailbox: 'Received in', tag: 'Tags' }
  for (const f of fields) labels[`f${f.id}`] = f.label
  return { opts, labels, hasTeams: (teams.data?.length ?? 0) > 0 }
}

function ReportFilters({ id, params, set, fieldKeys }: { id: string; params: URLSearchParams; set: (p: Record<string, string>) => void; fieldKeys: string[] }) {
  const { opts, labels, hasTeams } = useFilterOptions()
  const keys = [...LIST_KEYS.filter((k) => k !== 'team' || hasTeams), ...fieldKeys]
  const any = keys.some((k) => params.get(k))
  return (
    <div id={id} className="mt-3 border-t border-zinc-100 pt-3">
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {keys.map((k) => (
          <Field key={k} label={labels[k] ?? k} options={opts[k] ?? []} value={params.get(k) ?? ''} onChange={(v) => set({ [k]: v })}
            placeholder={k === 'assignee' ? 'Anyone' : `Any ${(labels[k] ?? k).toLowerCase()}`} empty="Nothing to pick" />
        ))}
      </div>
      <div className="mt-2 flex justify-end">
        <button className="btn-ghost py-1 text-xs" disabled={!any} onClick={() => set(Object.fromEntries(keys.map((k) => [k, ''])))}>Clear filters</button>
      </div>
    </div>
  )
}

function Chips({ params, set, keys }: { params: URLSearchParams; set: (p: Record<string, string>) => void; keys: string[] }) {
  const { opts, labels } = useFilterOptions()
  return (
    <div className="mt-2 flex flex-wrap gap-1.5">
      {keys.map((k) => {
        const vals = (params.get(k) ?? '').split(',').filter(Boolean).map((v) => opts[k]?.find((o) => o.value === v)?.label ?? v)
        return (
          <span key={k} className="inline-flex items-center gap-1 rounded-full bg-brand-50 py-0.5 pl-2.5 pr-1 text-xs text-brand-700">
            {labels[k] ?? k}: {vals.join(', ')}
            <button className="rounded-full p-0.5 hover:bg-brand-100" onClick={() => set({ [k]: '' })} aria-label={`Remove ${labels[k] ?? k} filter`}><X size={11} /></button>
          </span>
        )
      })}
    </div>
  )
}

// Small shared bits for the tabs.
export function Grid({ children, cols = 'lg:grid-cols-2' }: { children: ReactNode; cols?: string }) {
  return <div className={`grid gap-4 ${cols}`}>{children}</div>
}
export function TicketLink({ id, children }: { id: number; children: ReactNode }) {
  return <Link to={`/tickets/${id}`} className="text-zinc-800 hover:text-brand-700 hover:underline">{children}</Link>
}
