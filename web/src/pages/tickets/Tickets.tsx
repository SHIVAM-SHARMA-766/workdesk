import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  AlertCircle, Archive, ArchiveRestore, ArrowDown, ChevronLeft, ChevronRight, MoreHorizontal, Bookmark, Rows2, Rows4, Building2, BookmarkPlus, Check, CheckCircle2, ChevronDown, Download, Filter, Mail, MailOpen, Merge, PanelLeftOpen, Users, RefreshCw, RotateCcw, ShieldCheck, ShieldOff, Trash2, X, Wand2,
  Inbox, Search,
} from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { ClearButton, Empty } from '../../components/Empty'
import { FormError } from '../../auth/AuthLayout'
import { get, patch, post } from '../../lib/api'
import { ago, dayZone, daysLeft, fullTime, initials } from '../../lib/format'
import { ConfirmButton } from '../../components/ConfirmButton'
import { Meta, MetaItem } from '../../components/Meta'
import { dueState, useNow } from '../../components/Sla'
import type { Mailbox, SavedView, Scenario, Tag, Teammate, Ticket, TicketField, TicketGroup } from '../../lib/types'
import { useScenarios } from '../settings/scenarios/ScenariosList'
import { optionLabel, personName, useTeam, useTeams } from '../../lib/team'
import { useAccess } from '../../lib/access'
import { BASE_PANEL_KEYS, countFilters, DATE_FILTERS, dateChip, DUE_LABEL, FILTER_KEYS as BASE_FILTER_KEYS, FilterPanel, filterable, isFieldKey, type Filters } from './TicketFilters'
import { fieldText, useFields } from '../../lib/fields'
import { ViewsColumn, VIEWS } from './TicketViews'
import {
  MovePicker, Popover, PRIORITIES, PRIORITY_DOT, PRIORITY_LABEL, SOURCE_LABEL, SourceIcon, STATUS_DOT, STATUS_LABEL, STATUSES, statusChoices, statusKeyOf, statusLabelOf, useCompanies, useCustomStatuses, useGroups, useProjectCounts,
} from './shared'
import { PresenceDots } from './Presence'
import { CopyMark, mailboxNames, MailboxSwitcher, MailboxTag } from './Mailboxes'
import { usePhone } from '../../lib/media'


const CATEGORY_LABEL: Record<string, string> = { '': 'Primary', updates: 'Updates', promotions: 'Promotions', social: 'Social', forums: 'Forums' }

const SORTS = [
  { key: '', label: 'Last activity' }, { key: 'created', label: 'Date created' },
  { key: 'due', label: 'Due soonest' }, { key: 'priority', label: 'Priority' },
]

const PAGE_SIZES = [25, 50, 100]
const AVATAR = ['#6366f1', '#0ea5e9', '#10b981', '#f59e0b', '#ef4444', '#8b5cf6', '#ec4899', '#14b8a6']
const avatarColor = (s: string) => AVATAR[[...s].reduce((a, c) => a + c.charCodeAt(0), 0) % AVATAR.length]
const BULK_SELECT = 'input w-auto max-w-40 py-1 text-sm'
const MENU_ITEM = 'flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm hover:bg-zinc-100 disabled:opacity-50'

export function Tickets() {
  const { people } = useTeam()
  const { user: me, readOnly, isAdmin, allows } = useAccess()
  const [params, setParams] = useSearchParams()
  const location = useLocation()
  const nav = useNavigate()
  const qc = useQueryClient()

  // Older links use project/group; fold them into the multi-value params.
  useEffect(() => {
    const p = params.get('project'), g = params.get('group')
    if (!p && !g) return
    const next = new URLSearchParams(params)
    next.delete('project'); next.delete('group')
    if (p) next.set('projects', p)
    if (g) next.set('groups', g)
    setParams(next, { replace: true })
  }, [params, setParams])

  // Ticket-field filters (f<id>) join the fixed keys: those in the URL and
  // every filterable field, so clearing and saving views covers them too.
  const fieldDefs = useFields().data ?? []
  const customStatuses = useCustomStatuses()
  const fieldKeys = [...new Set([...filterable(fieldDefs).map((x) => `f${x.id}`), ...[...params.keys()].filter(isFieldKey)])]
  const FILTER_KEYS = [...BASE_FILTER_KEYS, ...fieldKeys]
  const PANEL_KEYS = [...BASE_PANEL_KEYS, ...fieldKeys]
  const typeField = fieldDefs.find((x) => x.system_key === 'type' && !x.archived)
  const f: Filters = Object.fromEntries(FILTER_KEYS.map((k) => [k, params.get(k) ?? ''])) as Filters
  const view = f.view || 'inbox'
  const set = (patchF: Filters) => {
    const next = new URLSearchParams(params)
    for (const [k, v] of Object.entries(patchF)) v ? next.set(k, v) : next.delete(k)
    next.delete('page') // new filters start again at page 1
    setParams(next, { replace: true })
  }
  // Numbered pages: the page is in the URL (Back returns to it), the size is
  // kept per browser.
  const page = Math.max(1, Math.floor(Number(params.get('page'))) || 1)
  const [pageSize, setPageSizeRaw] = useState(() => { const n = Number(localStorage.getItem('wd.tickets.pageSize')); return PAGE_SIZES.includes(n) ? n : 50 })
  const listTop = useRef<HTMLDivElement>(null)
  const goPage = (n: number) => {
    const next = new URLSearchParams(params)
    if (n > 1) next.set('page', String(n)); else next.delete('page')
    setParams(next)
    listTop.current?.scrollTo({ top: 0 })
  }
  const setPageSize = (n: number) => { localStorage.setItem('wd.tickets.pageSize', String(n)); setPageSizeRaw(n); goPage(1) }
  const phone = usePhone()
  // Row density, kept per browser. Compact is desktop-only; phones always get cards.
  const [density, setDensityRaw] = useState(() => localStorage.getItem('wd.tickets.density') === 'compact' ? 'compact' : 'comfortable')
  const setDensity = (d: string) => { localStorage.setItem('wd.tickets.density', d); setDensityRaw(d) }
  const compactPref = density === 'compact'
  const compact = compactPref && !phone
  const [showFilters, setShowFilters] = useState(() => localStorage.getItem('wd.tickets.filters') === '1' && window.matchMedia('(min-width: 1280px)').matches)
  const toggleFilters = () => setShowFilters((v) => { localStorage.setItem('wd.tickets.filters', v ? '0' : '1'); return !v })
  const [selected, setSelected] = useState<Set<number>>(new Set())

  const projects = useProjectCounts()
  const groups = useGroups()
  const mailboxes = useQuery({ queryKey: ['mailboxes'], queryFn: () => get<{ items: Mailbox[] }>('/api/mailboxes') })
  const tags = useQuery({ queryKey: ['tags'], queryFn: () => get<{ items: Tag[] }>('/api/tags') })
  const counts = useQuery({ queryKey: f.mailbox ? ['ticket-counts', f.mailbox] : ['ticket-counts'], queryFn: () => get<Record<string, number>>(`/api/tickets/counts${f.mailbox ? `?mailbox=${f.mailbox}` : ''}`), refetchInterval: 60_000 })

  const apiQuery = useMemo(() => {
    const sp = new URLSearchParams()
    for (const k of FILTER_KEYS) if (f[k]) sp.set(k, f[k]!)
    if (!sp.get('view')) sp.set('view', 'inbox')
    // Created-date filters are days in the workspace's time zone (else this browser's).
    sp.set('tz', dayZone())
    return sp.toString()
  }, [params]) // eslint-disable-line react-hooks/exhaustive-deps
  const list = useQuery({
    queryKey: ['tickets', apiQuery, page, pageSize],
    // Remembers which rows it holds, so the count matches the rows shown while the next page loads.
    queryFn: async () => ({ ...(await get<{ items: Ticket[]; total: number }>(`/api/tickets?${apiQuery}&limit=${pageSize}${page > 1 ? `&offset=${(page - 1) * pageSize}` : ''}`)), from: (page - 1) * pageSize + 1 }),
    placeholderData: keepPreviousData, // the old page stays until the next one is in
  })
  const tickets = useMemo(() => list.data?.items ?? [], [list.data])
  useEffect(() => setSelected(new Set()), [apiQuery, page, pageSize])
  // Poll the first page quietly; offer a refresh instead of reshuffling rows under the cursor.
  const fresh = useQuery({
    queryKey: ['tickets-fresh', apiQuery],
    queryFn: () => get<{ items: Ticket[] }>(`/api/tickets?${apiQuery}&limit=25`),
    refetchInterval: 30_000,
    enabled: list.isSuccess && page === 1, // later pages shift anyway; the count above says so
  })
  const changed = useMemo(() => {
    const seen = new Map(tickets.map((t) => [t.id, t.last_message_at]))
    return (fresh.data?.items ?? []).filter((t) => seen.get(t.id) !== t.last_message_at).length
  }, [fresh.data, tickets])

  const refreshAll = () => ['tickets', 'tickets-fresh', 'ticket-counts', 'project-counts', 'ticket-groups'].forEach((k) => qc.invalidateQueries({ queryKey: [k] }))
  const quick = useMutation({
    mutationFn: ({ id, body }: { id: number; body: Record<string, unknown> }) => patch(`/api/tickets/${id}`, body),
    onSuccess: refreshAll,
  })
  const [bulkNote, setBulkNote] = useState<string | null>(null)
  const bulk = useMutation({
    mutationFn: (body: { patch?: Record<string, unknown>; add_tag?: number }) => post<{ updated: number; needs_fields: number[] }>('/api/tickets/bulk', { ids: [...selected], patch: body.patch ?? {}, add_tag: body.add_tag ?? 0 }),
    // Tickets that could not be resolved (required fields empty) stay selected.
    onSuccess: (r) => {
      const held = r.needs_fields ?? []
      setSelected(new Set(held)); setUndo(null)
      setBulkNote(held.length ? `${r.updated} updated. ${held.length} ticket${held.length === 1 ? '' : 's'} need${held.length === 1 ? 's' : ''} required fields filled in before resolving; still selected.` : null)
      refreshAll()
    },
  })
  // Trash: deleting is undoable from the note it leaves; deleting for good is admin work.
  const [undo, setUndo] = useState<{ act: 'restore' | 'unarchive'; ids: number[] } | null>(null)
  const plural = (n: number) => `${n} ticket${n === 1 ? '' : 's'}`
  const trashAct = useMutation({
    mutationFn: ({ act, ids }: { act: 'trash' | 'restore' | 'purge' | 'empty-trash'; ids: number[] }) =>
      post<{ changed: number }>(`/api/tickets/${act}`, act === 'empty-trash' ? undefined : { ids }).then((r) => ({ act, ids, n: r.changed })),
    onSuccess: ({ act, ids, n }) => {
      setSelected(new Set())
      setUndo(act === 'trash' && n > 0 ? { act: 'restore', ids } : null)
      setBulkNote(act === 'trash' ? `Moved ${plural(n)} to Trash.` : act === 'restore' ? `Restored ${plural(n)}.` : `Deleted ${plural(n)} for good.`)
      refreshAll()
    },
  })
  // Archive: only resolved and closed tickets go; the note says how many
  // were left out and offers Undo.
  const archAct = useMutation({
    mutationFn: ({ act, ids }: { act: 'archive' | 'unarchive'; ids: number[] }) =>
      post<{ changed: number; skipped: number }>(`/api/tickets/${act}`, { ids }).then((r) => ({ act, ids, ...r })),
    onSuccess: ({ act, ids, changed, skipped }) => {
      setSelected(new Set())
      setUndo(act === 'archive' && changed > 0 ? { act: 'unarchive', ids } : null)
      setBulkNote((act === 'archive' ? `Archived ${plural(changed)}.` : `Unarchived ${plural(changed)}.`) +
        (act === 'archive' && skipped > 0 ? ` ${plural(skipped)} not resolved or closed ${skipped === 1 ? 'was' : 'were'} left as ${skipped === 1 ? 'it was' : 'they were'}.` : ''))
      refreshAll()
    },
  })
  const scenarios = useScenarios()
  const [armedScenario, setArmedScenario] = useState<Scenario | null>(null)
  const bulkScenario = useMutation({
    mutationFn: (sc: Scenario) => post<{ updated: number; needs_fields: number[] }>('/api/tickets/bulk-scenario', { ids: [...selected], scenario_id: sc.id }).then((r) => ({ r, sc })),
    onSuccess: ({ r, sc }) => {
      const held = r.needs_fields ?? []
      setSelected(new Set(held)); setArmedScenario(null); setUndo(null)
      setBulkNote(`Ran “${sc.name}” on ${r.updated} ticket${r.updated === 1 ? '' : 's'}.${held.length ? ` ${held.length} need${held.length === 1 ? 's' : ''} required fields filled in first; still selected.` : ''}`)
      refreshAll(); qc.invalidateQueries({ queryKey: ['scenarios'] })
    },
  })
  const sync = useMutation({
    mutationFn: async () => { for (const m of mailboxes.data?.items ?? []) if (m.enabled) await post(`/api/mailboxes/${m.id}/sync`) },
    onSuccess: () => setTimeout(refreshAll, 2500),
  })

  // Saved views store every filter param. `sv` in the URL remembers which
  // saved view the list came from, so changes to it show as "Unsaved".
  const views = useQuery({ queryKey: ['saved-views'], queryFn: () => get<{ items: SavedView[] }>('/api/saved-views'), refetchInterval: 60_000 })
  const currentParams = Object.fromEntries(FILTER_KEYS.filter((k) => f[k] && !(k === 'view' && f[k] === 'inbox')).map((k) => [k, f[k]!]))
  const sameAs = (p: Record<string, string>) => FILTER_KEYS.every((k) => ((k === 'view' && p[k] === 'inbox' ? '' : p[k]) ?? '') === (currentParams[k] ?? ''))
  const svParam = Number(params.get('sv')) || null
  const activeView = svParam ? views.data?.items.find((v) => v.id === svParam) : views.data?.items.find((v) => sameAs(v.params))
  const unsaved = !!activeView && !sameAs(activeView.params)
  const canSaveView = !!activeView?.can_edit && !readOnly
  const applyParams = (p: Record<string, string>, sv: number | null) => {
    const next = new URLSearchParams()
    for (const k of FILTER_KEYS) if (p[k]) next.set(k, p[k])
    if (sv) next.set('sv', String(sv))
    setParams(next, { replace: true })
  }
  // The mailbox someone works in stays while they move through the default
  // views; a saved view brings its own.
  const pickDefault = (key: string) => applyParams({ ...(key === 'inbox' ? {} : { view: key }), ...(!activeView && f.mailbox ? { mailbox: f.mailbox } : {}) }, null)
  const pickSaved = (v: SavedView) => applyParams(v.params, v.id)
  const updateView = useMutation({
    mutationFn: () => patch(`/api/saved-views/${activeView!.id}`, { params: currentParams }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['saved-views'] }),
  })
  const [showViews, setShowViews] = useState(() => localStorage.getItem('wd.tickets.views') !== '0')
  const toggleViews = () => setShowViews((v) => { localStorage.setItem('wd.tickets.views', v ? '0' : '1'); return !v })
  const [createRequest, setCreateRequest] = useState(0)

  // Keyboard: j/k + Enter open, x select.
  const [cursor, setCursor] = useState(-1)
  useEffect(() => setCursor(-1), [apiQuery])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement
      if (t.closest('input, textarea, select, [contenteditable]') || e.metaKey || e.ctrlKey || e.altKey) return
      if (e.key === 'j' || e.key === 'k') { e.preventDefault(); setCursor((c) => Math.max(0, Math.min(tickets.length - 1, c + (e.key === 'j' ? 1 : -1)))) }
      else if (e.key === 'Enter' && tickets[cursor]) open(tickets[cursor].id)
      else if (e.key === 'x' && tickets[cursor]) toggle(tickets[cursor].id)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })
  useEffect(() => { document.querySelector(`[data-row="${cursor}"]`)?.scrollIntoView({ block: 'nearest' }) }, [cursor])

  const open = (id: number) => nav(`/tickets/${id}`, { state: { back: location.search, ids: tickets.map((t) => t.id) } })
  const toggle = (id: number) => setSelected((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n })
  const allOn = tickets.length > 0 && tickets.every((t) => selected.has(t.id))

  const vdef = VIEWS.find((v) => v.key === view) ?? VIEWS[0]
  const total = list.data?.total ?? 0
  const pages = Math.max(1, Math.ceil(total / pageSize))
  // A page past the end (tickets resolved away meanwhile): go to the last one.
  useEffect(() => { if (list.isSuccess && !list.isPlaceholderData && page > pages) goPage(pages) }) // eslint-disable-line react-hooks/exhaustive-deps
  const activeFilters = countFilters(f, PANEL_KEYS)
  const boxes = mailboxes.data?.items ?? []
  const boxName = useMemo(() => mailboxNames(mailboxes.data?.items ?? []), [mailboxes.data])
  // Rows name their mailbox only while the list mixes several.
  const mixed = boxes.length > 1 && !(f.mailbox && !f.mailbox.includes(',') && f.match !== 'any')
  const failing = mailboxes.data?.items.filter((m) => m.enabled && m.last_error) ?? []
  const groupsByProject = useMemo(() => {
    const m = new Map<number, TicketGroup[]>()
    for (const g of groups.data?.items ?? []) m.set(g.project_id, [...(m.get(g.project_id) ?? []), g])
    return m
  }, [groups.data])

  return (
    <div className="flex h-full min-h-0">
      {showViews && (
        <div className="hidden lg:flex">
          <ViewsColumn view={view} savedId={activeView?.id ?? null} saved={views.data?.items ?? []} counts={counts.data ?? {}} currentParams={currentParams}
            onPickDefault={pickDefault} onPickSaved={pickSaved} onCollapse={toggleViews} createRequest={createRequest} />
        </div>
      )}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Header: view title and state, sort, count, filters */}
        <div className="@container border-b border-zinc-200 bg-white px-3 py-2.5 md:px-5">
          <div className="flex flex-wrap items-center gap-2">
            <div className="mr-auto flex min-w-0 items-center gap-2">
              {!showViews && <button className="btn-ghost hidden p-1.5 lg:flex" onClick={toggleViews} aria-label="Show views" title="Show views"><PanelLeftOpen size={16} /></button>}
              {/* Cards have no column head, so select-all sits here */}
              {!compact && tickets.length > 0 && <input type="checkbox" className="hidden md:block" aria-label="Select all on this page" title="Select all on this page" checked={allOn}
                ref={(el) => { if (el) el.indeterminate = !allOn && selected.size > 0 }} onChange={() => setSelected(allOn ? new Set() : new Set(tickets.map((t) => t.id)))} />}
              {/* Phones (and a hidden column): the views as a menu */}
              <div className={`min-w-0 ${showViews ? 'lg:hidden' : ''}`}>
                <Popover width="w-72" button={(o, t) => (
                  <span className="block min-w-0">
                    <button onClick={t} aria-haspopup="menu" aria-expanded={o} title="Switch view" className="-ml-1.5 flex min-w-0 items-center gap-1 rounded-md px-1.5 py-0.5 hover:bg-zinc-100">
                      <span className="truncate text-lg font-semibold tracking-tight">{unsaved && <span className="text-amber-600">*</span>}{activeView?.name ?? vdef.label}</span>
                      <ChevronDown size={16} className={`shrink-0 text-zinc-400 transition-transform ${o ? 'rotate-180' : ''}`} />
                    </button>
                  </span>
                )}>
                  {(close) => (
                    <div role="menu" className="max-h-[70vh] overflow-y-auto">
                      {([['My views', true], ['Shared views', false]] as const).map(([label, mine]) => {
                        const list = (views.data?.items ?? []).filter((sv) => sv.mine === mine)
                        if (list.length === 0) return null
                        return (
                          <div key={label}>
                            <p className="px-2 pb-1 pt-1.5 text-[11px] font-semibold uppercase tracking-wide text-zinc-400">{label}</p>
                            {list.map((sv) => (
                              <button key={sv.id} role="menuitem" onClick={() => { close(); pickSaved(sv) }}
                                className={`flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm hover:bg-zinc-100 ${activeView?.id === sv.id ? 'font-medium text-brand-700' : ''}`}>
                                {mine ? <Bookmark size={14} className="shrink-0 text-zinc-400" /> : <Users size={14} className="shrink-0 text-zinc-400" />}
                                <span className="flex-1 truncate">{sv.name}</span><span className="text-xs text-zinc-500">{sv.count || ''}</span>
                              </button>
                            ))}
                          </div>
                        )
                      })}
                      <p className="mt-1 px-2 pb-1 pt-1.5 text-[11px] font-semibold uppercase tracking-wide text-zinc-400">Default views</p>
                      {VIEWS.map((v) => (
                        <button key={v.key} role="menuitem" title={v.hint} onClick={() => { close(); pickDefault(v.key) }}
                          className={`flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm hover:bg-zinc-100 ${view === v.key && !activeView ? 'font-medium text-brand-700' : ''}`}>
                          <v.icon size={14} className="text-zinc-400" /><span className="flex-1">{v.label}</span>
                          {!!counts.data?.[v.key] && <span className="text-xs text-zinc-500">{counts.data[v.key]}</span>}
                        </button>
                      ))}
                    </div>
                  )}
                </Popover>
              </div>
              <h1 className={`truncate text-lg font-semibold tracking-tight ${showViews ? 'sr-only lg:not-sr-only' : 'sr-only'}`}>
                {unsaved && <span className="text-amber-600" title="Changed since the view was saved">*</span>}{activeView?.name ?? vdef.label}
              </h1>
              <span className="shrink-0 rounded-full bg-zinc-800 px-2 py-0.5 text-xs font-semibold tabular-nums text-white">{list.isPending ? '…' : total}</span>
              {unsaved && (
                <>
                  <span className="shrink-0 rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-medium text-amber-800">Unsaved</span>
                  {canSaveView && <button className="btn-ghost shrink-0 p-1.5" onClick={() => updateView.mutate()} disabled={updateView.isPending} aria-label="Save changes to this view"
                    title={activeView?.visibility !== 'me' ? 'Save changes to this view (everyone it is shared with sees them)' : 'Save changes to this view'}><Check size={15} /></button>}
                  <button className="btn-ghost shrink-0 p-1.5" onClick={() => activeView && pickSaved(activeView)} aria-label="Revert to the saved view" title="Revert to the saved view"><X size={15} /></button>
                </>
              )}
              {!activeView && activeFilters > 0 && (
                <button className="btn-ghost hidden shrink-0 py-1 text-xs text-brand-600 lg:flex" onClick={() => { if (!showViews) toggleViews(); setCreateRequest((n) => n + 1) }}>
                  <BookmarkPlus size={14} />Save as view
                </button>
              )}
            </div>
            {/* With "any of these filters" a mailbox would add tickets, not narrow: leave it to the panel. */}
            {boxes.length > 1 && f.match !== 'any' && <MailboxSwitcher mailboxes={boxes} value={f.mailbox ?? ''} query={apiQuery} onPick={(v) => set({ mailbox: v })} />}
            <label className="flex items-center gap-1 text-sm text-zinc-500">
              <span className="hidden @2xl:inline">Sort by:</span>
              <select className="select-bare rounded-md border-0 bg-transparent py-1 pl-1 text-sm font-medium text-zinc-800 hover:bg-zinc-100 focus:ring-2 focus:ring-brand-400" value={f.sort ?? ''} onChange={(e) => set({ sort: e.target.value })} aria-label="Sort">
                {SORTS.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
              </select>
            </label>
            <button className="btn-ghost hidden p-2 md:flex" onClick={() => setDensity(compactPref ? 'comfortable' : 'compact')} aria-pressed={compactPref}
              title={compactPref ? 'Show roomier rows' : 'Show compact rows (one line per ticket)'} aria-label="Compact rows">
              {compactPref ? <Rows2 size={15} /> : <Rows4 size={15} />}
            </button>
            {allows('export') && <a className="btn-ghost p-2" href={`/api/tickets/export?${apiQuery}`} download title={`Download ${total > 0 ? `these ${total} tickets` : 'these tickets'} as CSV`} aria-label="Download as CSV">
              <Download size={15} />
            </a>}
            <button className="btn-ghost p-2" onClick={() => sync.mutate()} disabled={sync.isPending} title="Check mail now" aria-label="Check mail now">
              <RefreshCw size={15} className={sync.isPending || list.isFetching ? 'animate-spin' : ''} />
            </button>
            <button className={`btn-ghost border border-zinc-200 py-1.5 ${showFilters ? 'bg-zinc-100' : ''}`} onClick={toggleFilters} aria-pressed={showFilters}>
              <Filter size={15} />Filters{activeFilters > 0 && <span className="text-brand-600">({activeFilters})</span>}
            </button>
          </div>
          <FormError error={updateView.error} />
          {failing.length > 0 && (
            <Link to="/settings/mailboxes" className="mt-2 flex items-center gap-2 rounded-md bg-red-50 px-3 py-1.5 text-xs text-red-700">
              <AlertCircle size={13} />{failing.map((m) => m.email).join(', ')} cannot sync. Check the app password.
            </Link>
          )}
          <ActiveChips f={f} set={set} tags={tags.data?.items ?? []} mailboxes={mailboxes.data?.items ?? []}
            projectName={(id) => projects.data?.items.find((p) => String(p.project_id) === id)?.name ?? id}
            groupName={(id) => id === 'none' ? 'Ungrouped' : groups.data?.items.find((g) => String(g.id) === id)?.name ?? id} />
        </div>

        {view === 'trash' && (
          <div className="flex flex-wrap items-center gap-2 border-b border-zinc-200 bg-zinc-50 px-3 py-2 text-sm text-zinc-600 md:px-5">
            <Trash2 size={14} className="shrink-0 text-zinc-400" />
            <span className="flex-1">Deleted tickets stay here for 30 days, then they are deleted for good with their conversation and attachments.</span>
            {allows('purge_tickets') && total > 0 && (
              <ConfirmButton className="btn-ghost py-1 text-xs text-red-700" onConfirm={() => trashAct.mutate({ act: 'empty-trash', ids: [] })} disabled={trashAct.isPending}
                confirmLabel={`Delete all ${total} for good? This cannot be undone`}>Empty trash</ConfirmButton>
            )}
          </div>
        )}
        {view === 'archive' && (
          <div className="flex flex-wrap items-center gap-2 border-b border-zinc-200 bg-zinc-50 px-3 py-2 text-sm text-zinc-600 md:px-5">
            <Archive size={14} className="shrink-0 text-zinc-400" />
            <span className="flex-1">Resolved and closed tickets put away. They stay in reports, search and contact history; a new email from the customer brings one back.</span>
            {isAdmin && <Link to="/settings/archive" className="text-xs font-medium text-brand-600 hover:underline">Archive settings</Link>}
          </div>
        )}
        {view === 'spam' && <SpamInfo isAdmin={isAdmin} />}
        {/* Result of the last bulk action, once nothing is selected any more */}
        {selected.size === 0 && bulkNote && (
          <div className="flex items-center gap-2 border-b border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-900 md:px-5" role="status">
            <Check size={14} /><span className="flex-1">{bulkNote}</span>
            {undo && <button className="text-xs font-medium underline" disabled={trashAct.isPending || archAct.isPending}
              onClick={() => undo.act === 'restore' ? trashAct.mutate({ act: 'restore', ids: undo.ids }) : archAct.mutate({ act: 'unarchive', ids: undo.ids })}>Undo</button>}
            <button className="p-1" onClick={() => { setBulkNote(null); setUndo(null) }} aria-label="Dismiss"><X size={14} /></button>
          </div>
        )}
        {/* Bulk bar */}
        {selected.size > 0 && view === 'archive' && (
          <div className="flex flex-wrap items-center gap-1.5 border-b border-brand-200 bg-brand-50 px-3 py-2 text-sm md:px-5" role="toolbar" aria-label="Bulk actions">
            <span className="mr-2 font-medium">{selected.size} selected</span>
            {!readOnly && <button className="btn-ghost py-1" disabled={archAct.isPending} onClick={() => archAct.mutate({ act: 'unarchive', ids: [...selected] })}><ArchiveRestore size={14} />Unarchive</button>}
            {allows('delete_tickets') && <button className="btn-ghost py-1 text-red-600" disabled={trashAct.isPending} onClick={() => trashAct.mutate({ act: 'trash', ids: [...selected] })} title="Move to Trash (restore within 30 days)"><Trash2 size={14} />Delete</button>}
            <button className="btn-ghost ml-auto py-1" onClick={() => setSelected(new Set())}><X size={14} />Clear</button>
            <FormError error={archAct.error || trashAct.error} />
          </div>
        )}
        {selected.size > 0 && view === 'trash' && (
          <div className="flex flex-wrap items-center gap-1.5 border-b border-brand-200 bg-brand-50 px-3 py-2 text-sm md:px-5" role="toolbar" aria-label="Bulk actions">
            <span className="mr-2 font-medium">{selected.size} selected</span>
            {!readOnly && <button className="btn-ghost py-1" disabled={trashAct.isPending} onClick={() => trashAct.mutate({ act: 'restore', ids: [...selected] })}><RotateCcw size={14} />Restore</button>}
            {allows('purge_tickets') && (
              <ConfirmButton className="btn-ghost py-1 text-red-600" disabled={trashAct.isPending} onConfirm={() => trashAct.mutate({ act: 'purge', ids: [...selected] })}
                confirmLabel={`Delete ${plural(selected.size)} for good? This cannot be undone`}><Trash2 size={14} />Delete forever</ConfirmButton>
            )}
            <button className="btn-ghost ml-auto py-1" onClick={() => setSelected(new Set())}><X size={14} />Clear</button>
            <FormError error={trashAct.error} />
          </div>
        )}
        {selected.size > 0 && view !== 'trash' && view !== 'archive' && (
          <div className="flex flex-wrap items-center gap-x-2 gap-y-2 border-b border-brand-200 bg-brand-50 px-3 py-2 text-sm sm:gap-x-3 md:px-5" role="toolbar" aria-label="Bulk actions">
            <span className="font-medium tabular-nums">{selected.size} selected</span>
            {/* Phones: the dropdowns become one sideways-scrolling row under the actions, so the bar stays two lines. */}
            <div className="order-last -mx-3 flex w-[calc(100%+1.5rem)] items-center gap-1.5 overflow-x-auto px-3 [scrollbar-width:none] md:order-none md:mx-0 md:w-auto md:flex-wrap md:overflow-visible md:px-0 [&>*]:shrink-0" role="group" aria-label="Change selected tickets">
              <select className={BULK_SELECT} value="" onChange={(e) => e.target.value && bulk.mutate({ patch: { status: e.target.value } })} aria-label="Set status">
                <option value="">Status</option>{statusChoices(customStatuses.data?.items, STATUSES.filter((s) => s !== 'snoozed')).map(([v, l]) => <option key={v} value={v}>{/^s\d+$/.test(v) ? `\u2003${l}` : l}</option>)}
              </select>
              <select className={BULK_SELECT} value="" onChange={(e) => e.target.value && bulk.mutate({ patch: { priority: e.target.value } })} aria-label="Set priority">
                <option value="">Priority</option>{PRIORITIES.map((p) => <option key={p} value={p}>{PRIORITY_LABEL[p]}</option>)}
              </select>
              <select className={BULK_SELECT} value="" onChange={(e) => e.target.value !== '' && bulk.mutate({ patch: { assignee_id: Number(e.target.value) } })} aria-label="Assign to">
                <option value="">Assign</option>
                <option value="0">Unassigned</option>
                {people.map((p) => <option key={p.id} value={p.id}>{optionLabel(p, me?.id)}</option>)}
              </select>
              {typeField && (
                <select className={BULK_SELECT} value="" aria-label="Set type"
                  onChange={(e) => e.target.value !== '' && bulk.mutate({ patch: { fields: { [String(typeField.id)]: e.target.value === '-' ? null : e.target.value } } })}>
                  <option value="">Type</option>
                  {typeField.choices.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
                  <option value="-">Clear type</option>
                </select>
              )}
              <select className={BULK_SELECT} value="" onChange={(e) => e.target.value && bulk.mutate({ add_tag: Number(e.target.value) })} aria-label="Add tag">
                <option value="">Add tag</option>{tags.data?.items.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
              </select>
              <MovePicker compact onPick={(d) => bulk.mutate({ patch: d.group_id ? { group_id: d.group_id } : { project_id: d.project_id, group_id: 0 } })} />
              {(scenarios.data?.length ?? 0) > 0 && !armedScenario && (
                <select className={BULK_SELECT} value="" aria-label="Run scenario"
                  onChange={(e) => setArmedScenario(scenarios.data?.find((x) => String(x.id) === e.target.value) ?? null)}>
                  <option value="">Scenario</option>{scenarios.data?.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
                </select>
              )}
            </div>
            {armedScenario && (
              <span className="flex items-center gap-1.5 rounded-md bg-violet-50 px-2 py-0.5 text-sm text-violet-900" role="group" aria-label="Confirm scenario">
                <Wand2 size={14} />Run “{armedScenario.name}” on {selected.size}?
                <button className="btn-primary py-0.5 text-xs" disabled={bulkScenario.isPending} onClick={() => bulkScenario.mutate(armedScenario)}>{bulkScenario.isPending ? 'Running…' : 'Run'}</button>
                <button className="btn-ghost py-0.5 text-xs" onClick={() => setArmedScenario(null)}>Cancel</button>
              </span>
            )}
            <div className="flex items-center gap-1" role="group" aria-label="Act on selected tickets">
              <button className="btn-ghost py-1" onClick={() => bulk.mutate({ patch: { status: 'resolved' } })}><CheckCircle2 size={14} />Resolve</button>
              {allows('merge') && selected.size >= 2 && selected.size <= 21 && (
                <button className="btn-ghost py-1" title="Merge the selected tickets into one"
                  onClick={() => nav(`/tickets/merge?ids=${[...selected].join(',')}`, { state: { back: `/tickets${location.search}` } })}><Merge size={14} />Merge</button>
              )}
              <Popover width="w-56" button={(o, t) => (
                <button className="btn-ghost py-1" onClick={t} aria-haspopup="menu" aria-expanded={o} title="More actions" aria-label="More actions on the selected tickets"><MoreHorizontal size={14} /><span className="hidden sm:inline">More</span></button>
              )}>
                {(close) => (
                  <div role="menu">
                    <button role="menuitem" className={MENU_ITEM} onClick={() => { close(); bulk.mutate({ patch: { unread: false } }) }}><MailOpen size={14} />Mark as read</button>
                    <button role="menuitem" className={MENU_ITEM} onClick={() => { close(); bulk.mutate({ patch: { unread: true } }) }}><Mail size={14} />Mark as unread</button>
                    {!readOnly && <button role="menuitem" className={MENU_ITEM} disabled={archAct.isPending} title="Archive the resolved and closed ones" onClick={() => { close(); archAct.mutate({ act: 'archive', ids: [...selected] }) }}><Archive size={14} />Archive</button>}
                  </div>
                )}
              </Popover>
            </div>
            <div className="ml-auto flex items-center gap-1">
              {view === 'spam'
                ? <button className="btn-ghost py-1" onClick={() => bulk.mutate({ patch: { status: 'open' } })} title="Back to the inbox as open"><ShieldCheck size={14} />Not spam</button>
                : <button className="btn-ghost py-1 text-red-600" onClick={() => bulk.mutate({ patch: { status: 'spam' } })} aria-label="Spam" title="Mark as spam"><ShieldOff size={14} /><span className="hidden sm:inline">Spam</span></button>}
              {allows('delete_tickets') && <button className="btn-ghost py-1 text-red-600" disabled={trashAct.isPending} onClick={() => trashAct.mutate({ act: 'trash', ids: [...selected] })} aria-label="Delete" title="Move to Trash (restore within 30 days)"><Trash2 size={14} /><span className="hidden sm:inline">Delete</span></button>}
              <button className="btn-ghost p-1.5" onClick={() => { setSelected(new Set()); setArmedScenario(null) }} aria-label="Clear selection" title="Clear selection"><X size={15} /></button>
            </div>
            <FormError error={bulk.error || bulkScenario.error || trashAct.error || archAct.error} />
            {bulkNote && <p className="w-full text-xs text-amber-800" role="status">{bulkNote}</p>}
          </div>
        )}

        <div ref={listTop} className="min-h-0 flex-1 overflow-y-auto bg-zinc-50">
          {list.isError && <div className="p-4"><FormError error={list.error} /></div>}
          {changed > 0 && (
            // Floats over the list (zero height) so rows never shift under the cursor.
            <div className="pointer-events-none sticky top-0 z-20 flex h-0 justify-center overflow-visible">
              <button className="pointer-events-auto mt-2 rounded-full bg-brand-600 px-4 py-1.5 text-xs font-medium text-white shadow-lg hover:bg-brand-700" onClick={() => { list.refetch(); refreshAll() }}>
                {changed} new or updated ticket{changed === 1 ? '' : 's'} · Show
              </button>
            </div>
          )}
          <div className="@container">
            {compact && tickets.length > 0 && (
              <TableHead allOn={allOn} someOn={selected.size > 0} trash={view === 'trash'} sort={f.sort ?? ''} onSort={(k) => set({ sort: k })}
                onAll={() => setSelected(allOn ? new Set() : new Set(tickets.map((t) => t.id)))} />
            )}
            <ul className={compact ? '' : 'space-y-1.5 p-2 md:p-3'} aria-label="Tickets">
              {tickets.map((t, i) => (
                <TicketRow key={t.id} t={t} index={i} active={cursor === i} selected={selected.has(t.id)} compact={compact} phone={phone} onToggle={() => toggle(t.id)} onOpen={() => open(t.id)}
                  groupsByProject={groupsByProject} projects={projects.data?.items ?? []} people={people} meId={me?.id} typeField={typeField} mailbox={mixed ? boxName.get(t.mailbox_id) ?? t.mailbox_email : undefined} onQuick={(body) => quick.mutate({ id: t.id, body })} />
              ))}
            </ul>
          </div>
          {!list.isPending && tickets.length === 0 && <EmptyState view={view} filtered={activeFilters > 0} onClear={() => set(Object.fromEntries(PANEL_KEYS.map((k) => [k, ''])) as Filters)} />}
        </div>
        {total > 0 && <Pager page={page} pages={pages} from={list.data?.from ?? 1} total={total} size={pageSize} shown={tickets.length} busy={list.isPlaceholderData} onPage={goPage} onSize={setPageSize} />}
      </div>
      {showFilters && <FilterPanel f={f} set={set} onClose={toggleFilters} mailboxes={mailboxes.data?.items ?? []} tags={tags.data?.items ?? []} fieldKeys={fieldKeys} />}
    </div>
  )
}

// Under the list: which tickets are shown, how many per page, and the pages
// (first, last and two either side of this one).
function Pager({ page, pages, from, size, total, shown, busy, onPage, onSize }: {
  page: number; pages: number; from: number; size: number; total: number; shown: number; busy: boolean; onPage: (n: number) => void; onSize: (n: number) => void
}) {
  const nums: (number | '…')[] = []
  for (let n = 1; n <= pages; n++) {
    if (n === 1 || n === pages || Math.abs(n - page) <= 2) nums.push(n)
    else if (nums[nums.length - 1] !== '…') nums.push('…')
  }
  const btn = 'flex h-7 min-w-7 items-center justify-center rounded-md px-1.5 text-xs tabular-nums disabled:cursor-default disabled:opacity-40'
  return (
    <nav className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-t border-zinc-200 bg-white px-3 py-2 text-xs text-zinc-600 md:px-5" aria-label="Pages">
      <span className="tabular-nums" data-testid="list-count">{shown ? `${from}–${from + shown - 1} of ${total}` : `0 of ${total}`}</span>
      <label className="hidden items-center gap-1.5 sm:flex">
        Per page
        <select className="input w-auto py-0.5 pl-2 pr-7 text-xs" value={size} onChange={(e) => onSize(Number(e.target.value))} aria-label="Tickets per page">
          {PAGE_SIZES.map((n) => <option key={n} value={n}>{n}</option>)}
        </select>
      </label>
      {pages > 1 && (
        <div className={`ml-auto flex items-center gap-0.5 ${busy ? 'opacity-60' : ''}`}>
          <button className={`${btn} hover:bg-zinc-100`} onClick={() => onPage(page - 1)} disabled={page <= 1} aria-label="Previous page" title="Previous page"><ChevronLeft size={15} /></button>
          {nums.map((n, i) => n === '…'
            ? <span key={`gap${i}`} className="hidden px-1 text-zinc-400 sm:inline">…</span>
            : <button key={n} className={`${btn} hidden sm:flex ${n === page ? 'bg-brand-600 font-semibold text-white' : 'hover:bg-zinc-100'}`} onClick={() => onPage(n)} aria-label={`Page ${n}`} aria-current={n === page ? 'page' : undefined}>{n}</button>)}
          <span className="px-2 tabular-nums sm:hidden">{page} / {pages}</span>
          <button className={`${btn} hover:bg-zinc-100`} onClick={() => onPage(page + 1)} disabled={page >= pages} aria-label="Next page" title="Next page"><ChevronRight size={15} /></button>
        </div>
      )}
    </nav>
  )
}

// The list as a table on wider screens: one grid template for the header and
// every row, with columns that drop out as the list narrows (filters open, a
// small laptop). Order: select, subject, status, priority, agent, client,
// due, updated. Hidden cells leave the grid, so each width lists only the
// columns it shows.
const GRID = 'grid items-center gap-x-3 grid-cols-[1.25rem_minmax(0,1fr)_7.5rem_8rem_3.5rem] @3xl:grid-cols-[1.25rem_minmax(0,1fr)_7.5rem_5.5rem_8.5rem_3.5rem] @6xl:grid-cols-[1.25rem_minmax(0,1fr)_8rem_5.5rem_9rem_10rem_7rem_3.5rem]'
const COL_PRIORITY = 'hidden @3xl:flex'
const COL_WIDE = 'hidden @6xl:flex'
const SHOW_NARROW = '@6xl:hidden' // in the subject's second line while its column is hidden

function TableHead({ allOn, someOn, onAll, sort, onSort, trash }: {
  allOn: boolean; someOn: boolean; onAll: () => void; sort: string; onSort: (s: string) => void; trash: boolean
}) {
  const col = (label: string, key: string | null, cls = '') => key === null
    ? <span className={`truncate ${cls}`}>{label}</span>
    : (
      <button type="button" onClick={() => onSort(key)} aria-label={`Sort by ${label.toLowerCase()}`} title={`Sort by ${label.toLowerCase()}`}
        className={`flex min-w-0 items-center gap-1 rounded text-left uppercase hover:text-zinc-900 ${sort === key ? 'text-zinc-900' : ''} ${cls}`}>
        <span className="truncate">{label}</span>{sort === key && <ArrowDown size={11} className="shrink-0" aria-hidden />}
      </button>
    )
  return (
    <div className={`${GRID} sticky top-0 z-10 border-b border-zinc-200 bg-zinc-50/95 py-2 pl-4 pr-3 text-[11px] font-semibold uppercase tracking-wide text-zinc-500 backdrop-blur`} role="row" data-testid="list-head">
      <input type="checkbox" className="h-4 w-4" aria-label="Select all on this page" title="Select all on this page" checked={allOn}
        ref={(el) => { if (el) el.indeterminate = someOn && !allOn }} onChange={onAll} />
      <span>Subject</span>
      <span className="px-2">Status</span>
      {col('Priority', 'priority', `${COL_PRIORITY} px-2`)}
      <span className="px-2">Agent</span>
      <span className={`${COL_WIDE} px-2`}>Client</span>
      {trash ? <span className={COL_WIDE}>Deleted for good</span> : col('Due', 'due', COL_WIDE)}
      {col('Updated', '', 'justify-end text-right')}
    </div>
  )
}

// One ticket. On a phone, a card; wider, a table row. Comfortable rows give
// the subject a second line (who, company, number, tags); compact ones are a
// single line. Status, priority, agent and client change in place.
function TicketRow({ t, index, active, selected, compact, phone, onToggle, onOpen, groupsByProject, projects, people, meId, typeField, mailbox, onQuick }: {
  t: Ticket; index: number; active: boolean; selected: boolean; compact: boolean; phone: boolean; onToggle: () => void; onOpen: () => void
  groupsByProject: Map<number, TicketGroup[]>; projects: { project_id: number; name: string; key: string; color: string }[]
  people: Teammate[]; meId?: number; typeField?: TicketField; mailbox?: string // named only in a list of several mailboxes
  onQuick: (body: Record<string, unknown>) => void
}) {
  const customStatuses = useCustomStatuses()
  const who = t.requester_name || t.requester_email
  const now = useNow()
  const resp = t.sla_due_at && ['new', 'open'].includes(t.status) ? dueState(t.sla_due_at, now) : null
  const res = t.resolution_due && ['new', 'open'].includes(t.status) ? dueState(t.resolution_due, now) : null
  // The due date someone set: counts while the ticket is still being worked on.
  const own = t.due_at && ['new', 'open', 'pending'].includes(t.status) ? dueState(t.due_at, now) : null
  const overdue = resp?.level === 'overdue' || res?.level === 'overdue' || own?.level === 'overdue'
  const dueTone = (l?: string) => (l === 'overdue' ? 'font-medium text-red-600' : l === 'soon' ? 'font-medium text-amber-600' : '')
  const groupValue = t.group_id ? `g${t.group_id}` : t.project_id ? `p${t.project_id}` : ''
  const stop = (e: React.SyntheticEvent) => e.stopPropagation()
  const subject = t.subject || '(no subject)'
  const typeText = typeField ? fieldText(typeField, t.fields?.[String(typeField.id)]) : ''
  // In Trash: nothing to edit in place; when it goes for good matters instead.
  const trashed = t.deleted_at != null
  const locked = trashed || t.archived_at != null // read only in Trash and the Archive
  const left = t.purge_at ? Math.max(0, Math.ceil((new Date(t.purge_at).getTime() - now) / 86400000)) : 0
  // The deadline that matters most now: anything overdue, else the nearest.
  const next = [resp && { label: t.first_response ? 'First response' : 'Response', ...resp, iso: t.sla_due_at! }, res && { label: 'Resolution', ...res, iso: t.resolution_due! }, own && { label: 'Due date', ...own, iso: t.due_at! }]
    .filter((x): x is { label: string; level: 'overdue' | 'soon' | 'ok'; text: string; iso: string } => !!x)
    .sort((a, b) => new Date(a.iso).getTime() - new Date(b.iso).getTime())[0]
  const dueTitle = [resp && `${t.first_response ? 'First response' : 'Response'} ${resp.text}`, res && `Resolution ${res.text}`, own && own.text.replace(/^./, (c) => c.toUpperCase())].filter(Boolean).join(' · ')

  const statusSel = (
    <RowSelect key="status" disabled={locked} label={`Status of ticket ${t.id}`} value={t.status === 'snoozed' ? '' : statusKeyOf(t)} onChange={(v) => onQuick({ status: v })}
      display={t.status_name
        ? <><span className="h-2 w-2 shrink-0 rounded-full" style={{ background: t.status_color }} /><span className="truncate">{t.status_name}</span></>
        : <><span className={`h-2 w-2 shrink-0 rounded-full ${STATUS_DOT[t.status]}`} /><span className="truncate">{STATUS_LABEL[t.status]}</span></>}>
      {t.status === 'snoozed' && <option value="">Snoozed</option>}
      {statusChoices(customStatuses.data?.items, STATUSES.filter((s) => s !== 'snoozed')).map(([v, l]) => <option key={v} value={v}>{/^s\d+$/.test(v) ? ` ${l}` : l}</option>)}
    </RowSelect>
  )
  const agentSel = (
    <RowSelect key="agent" disabled={locked} label={`Agent of ticket ${t.id}`} value={String(t.assignee_id ?? 0)} onChange={(v) => onQuick({ assignee_id: Number(v) })}
      display={t.assignee_id
        ? <><span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-brand-100 text-[8px] font-semibold text-brand-700">{initials(t.assignee_name, '')}</span><span className="truncate">{t.assignee_id === meId ? 'Me' : t.assignee_name}</span></>
        : <span className="truncate text-zinc-400">Unassigned</span>}>
      <option value="0">Unassigned</option>
      {t.assignee_id && !people.some((p) => p.id === t.assignee_id) && <option value={t.assignee_id}>{t.assignee_name}</option>}
      {people.map((p) => <option key={p.id} value={p.id}>{optionLabel(p, meId)}</option>)}
    </RowSelect>
  )
  const prioritySel = (cls = '') => (
    <RowSelect key="priority" disabled={locked} className={cls} quiet={t.priority === 'normal'} label={`Priority of ticket ${t.id}`} value={t.priority} onChange={(v) => onQuick({ priority: v })}
      display={<><span className={`h-2 w-2 shrink-0 rounded-full ${PRIORITY_DOT[t.priority]}`} />{PRIORITY_LABEL[t.priority]}</>}>
      {PRIORITIES.map((p) => <option key={p} value={p}>{PRIORITY_LABEL[p]}</option>)}
    </RowSelect>
  )
  const groupSel = (cls = '') => (
    <RowSelect key="group" disabled={locked} className={cls} label={`Group of ticket ${t.id}`} value={groupValue}
      onChange={(v) => onQuick(v.startsWith('g') ? { group_id: Number(v.slice(1)) } : { project_id: Number(v.slice(1)), group_id: 0 })}
      display={<><span className="h-2 w-2 shrink-0 rounded-sm" style={{ background: t.group_color || t.project_color || '#a1a1aa' }} />
        <span className="truncate">{!t.project_key ? 'No client' : projects.length === 1 ? (t.group_name || 'Ungrouped') : t.group_name ? `${t.project_key} / ${t.group_name}` : t.project_key}</span></>}>
      {!groupValue && <option value="">No client</option>}
      {projects.length === 1 ? [
        <option key="p" value={`p${projects[0].project_id}`}>Ungrouped</option>,
        ...(groupsByProject.get(projects[0].project_id) ?? []).map((g) => <option key={g.id} value={`g${g.id}`}>{g.name}</option>),
      ] : projects.map((p) => (
        <optgroup key={p.project_id} label={p.name}>
          <option value={`p${p.project_id}`}>{p.name} / Ungrouped</option>
          {(groupsByProject.get(p.project_id) ?? []).map((g) => <option key={g.id} value={`g${g.id}`}>{p.name} / {g.name}</option>)}
        </optgroup>
      ))}
    </RowSelect>
  )
  const badges = (
    <>
      {t.unread && t.status !== 'new' && t.message_count > 1 && <Badge cls="bg-violet-100 text-violet-800">They replied</Badge>}
      {overdue && <Badge cls="bg-red-100 text-red-700">Overdue</Badge>}
      {t.sla_paused && (t.status === 'pending' || t.status === 'snoozed') && <Badge cls="bg-violet-50 text-violet-700">SLA paused</Badge>}
      {t.status === 'snoozed' && <Badge cls="bg-violet-100 text-violet-800">Snoozed</Badge>}
    </>
  )
  const stripe = (t.priority === 'high' || t.priority === 'urgent') && <span className={`absolute inset-y-0 left-0 w-1 ${PRIORITY_DOT[t.priority]}`} aria-hidden />
  const unreadDot = <span className={`h-2 w-2 shrink-0 rounded-full ${t.unread ? 'bg-brand-500' : ''}`} title={t.unread ? 'Unread' : undefined} aria-label={t.unread ? 'Unread' : undefined} />

  // Compact: a table row under the column head (one line per ticket).
  if (compact) {
    return (
      <li data-row={index} data-ticket={t.id} onClick={onOpen}
        className={`${GRID} group relative cursor-pointer border-b border-zinc-200/80 py-1 pl-4 pr-3 text-sm
          ${selected ? 'bg-brand-50' : t.unread ? 'bg-white' : 'bg-zinc-50/70'} hover:bg-zinc-100/70 ${active ? 'z-[1] outline-2 -outline-offset-2 outline-brand-400' : ''}`}>
        {stripe}
        <input type="checkbox" className="h-4 w-4" aria-label={`Select ticket ${t.id}`} checked={selected} onClick={stop} onChange={onToggle} />
        <p className="flex min-w-0 items-center gap-1.5">
          {unreadDot}
          <span className={`hidden w-28 shrink-0 truncate @4xl:block @6xl:w-40 ${t.unread ? 'font-semibold text-zinc-900' : 'text-zinc-600'}`} title={`${who} <${t.requester_email}>${t.company_name ? ` · ${t.company_name}` : ''}`}>{who}</span>
          {badges}
          <span className={`truncate ${t.unread ? 'font-semibold text-zinc-900' : 'text-zinc-700'}`} title={`${subject} — ${who}`}>{subject}</span>
          {t.message_count > 1 && <span className="shrink-0 rounded bg-zinc-200/70 px-1 text-[10px] text-zinc-600" title={`${t.message_count} messages`}>{t.message_count}</span>}
          {t.merged_into_id != null && <span className="shrink-0 rounded bg-sky-50 px-1.5 text-[10px] font-medium text-sky-700">Merged into #{t.merged_into_id}</span>}
          {t.source && t.source !== 'email' && <span className="hidden shrink-0 @4xl:inline-flex" title={`Source: ${SOURCE_LABEL[t.source]}`} data-testid="row-source"><SourceIcon source={t.source} className="h-3 w-3 text-zinc-400" /></span>}
          {t.tags.slice(0, 2).map((g) => <span key={g.id} className="hidden shrink-0 rounded px-1.5 text-[10px] font-medium leading-4 text-white @4xl:inline" style={{ background: g.color }}>{g.name}</span>)}
          <span className="shrink-0 font-mono text-[11px] text-zinc-400">#{t.id}</span>
          {mailbox && <span className="hidden shrink-0 @5xl:inline-flex"><MailboxTag t={t} name={mailbox} className="max-w-32 text-[11px] text-zinc-500" /></span>}
          {next && !trashed && next.level !== 'ok' && <span className={`hidden shrink-0 whitespace-nowrap text-[11px] @4xl:inline ${SHOW_NARROW} ${dueTone(next.level)}`} title={dueTitle} data-testid="row-due">{next.text.replace(/^due /, '')}</span>}
          <PresenceDots others={t.present} />
        </p>
        {statusSel}
        {prioritySel(COL_PRIORITY)}
        {agentSel}
        {groupSel(COL_WIDE)}
        {trashed && t.purge_at
          ? <span className={`${COL_WIDE} text-xs text-red-600`} title={`Deleted ${fullTime(t.deleted_at!)}${t.deleted_by ? ` by ${t.deleted_by}` : ''}; deleted for good ${daysLeft(t.purge_at)}`}>{left}d left</span>
          : <span className={`${COL_WIDE} min-w-0 truncate text-xs ${next ? dueTone(next.level) || 'text-zinc-600' : 'text-zinc-300'}`} title={dueTitle || undefined}>{next ? next.text.replace(/^due /, '') : '—'}</span>}
        <span className="text-right text-xs tabular-nums text-zinc-500" title={`Updated ${fullTime(t.last_message_at)} · created ${fullTime(t.created_at)}`}>
          {ago(t.last_message_at).replace(' ago', '').replace(/^on /, '')}
        </span>
      </li>
    )
  }

  // Comfortable (and every phone): a card with the subject over two lines, the
  // details under it and the properties beside it.
  return (
    <li data-row={index} data-ticket={t.id} onClick={onOpen}
      className={`group relative flex cursor-pointer items-center gap-3 overflow-hidden rounded-lg border py-2 pl-4 pr-2 transition-shadow hover:shadow-md ${selected ? 'border-brand-300 bg-brand-50/50' : `border-zinc-200 ${t.unread ? 'bg-white' : 'bg-zinc-50/80'}`} ${active ? 'ring-2 ring-brand-400' : ''}`}>
      {stripe}
      <input type="checkbox" className="h-5 w-5 shrink-0 md:h-4 md:w-4" aria-label={`Select ticket ${t.id}`} checked={selected} onClick={stop} onChange={onToggle} />
      {!phone && (
        <span className="hidden h-9 w-9 shrink-0 items-center justify-center rounded-full text-xs font-semibold text-white sm:flex" style={{ background: avatarColor(t.requester_email) }} aria-hidden>
          {initials(t.requester_name, t.requester_email)}
        </span>
      )}
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5 empty:hidden">
          {badges}
          {typeText && <Badge cls="bg-sky-50 text-sky-800">{typeText}</Badge>}
          {t.category && <Badge cls="bg-zinc-100 text-zinc-600">{CATEGORY_LABEL[t.category]}</Badge>}
          {t.tags.slice(0, 3).map((g) => <span key={g.id} className="rounded px-1.5 text-[10px] font-medium leading-4 text-white" style={{ background: g.color }}>{g.name}</span>)}
        </div>
        <p className="mt-0.5 flex min-w-0 items-start gap-1.5 text-[15px] leading-snug">
          {t.unread && <span className="mt-2 h-2 w-2 shrink-0 rounded-full bg-brand-500" title="Unread" aria-label="Unread" />}
          <span className={`line-clamp-2 break-words ${t.unread ? 'font-semibold text-zinc-900' : 'font-medium text-zinc-700'}`} title={subject}>
            {subject}
            <span className="ml-1.5 font-mono text-xs font-normal text-zinc-400">#{t.id}</span>
            {t.message_count > 1 && <span className="ml-1.5 rounded bg-zinc-100 px-1 align-middle text-[10px] font-normal text-zinc-500">{t.message_count}</span>}
            {t.merged_into_id != null && <span className="ml-1.5 rounded bg-sky-50 px-1.5 align-middle text-[10px] font-medium text-sky-700">Merged into #{t.merged_into_id}</span>}
          </span>
          <PresenceDots others={t.present} />
        </p>
        <Meta className="mt-0.5 text-xs text-zinc-500">
          <span className="truncate font-medium text-zinc-600" title={t.requester_email}>{who}</span>
          {mailbox && <MailboxTag t={t} name={mailbox} className="max-w-48" />}
          {!!t.copies?.length && <CopyMark copies={t.copies} />}
          {t.source && t.source !== 'email' && <span className="inline-flex items-center gap-1 whitespace-nowrap" title={`Source: ${SOURCE_LABEL[t.source]}`} data-testid="row-source"><SourceIcon source={t.source} className="h-3 w-3 shrink-0 text-zinc-400" />{SOURCE_LABEL[t.source]}</span>}
          {t.company_name && <span className="inline-flex min-w-0 items-center gap-1 truncate" title="Company"><Building2 size={11} className="shrink-0 text-zinc-400" />{t.company_name}</span>}
          {!phone && <span className="whitespace-nowrap" title={fullTime(t.created_at)}>Created {ago(t.created_at)}</span>}
          {(phone || t.last_message_at !== t.created_at) && <span className="whitespace-nowrap" title={fullTime(t.last_message_at)}>{phone ? ago(t.last_message_at) : `Updated ${ago(t.last_message_at)}`}</span>}
          {next && !trashed && <span className={`whitespace-nowrap ${dueTone(next.level)}`} title={dueTitle} data-testid="row-due">{next.label} {next.text}</span>}
          {trashed && t.purge_at && <span className="min-w-0 text-red-600 [overflow-wrap:anywhere]" title={fullTime(t.purge_at)}>Deleted {ago(t.deleted_at!)}{t.deleted_by && ` by ${t.deleted_by}`} · gone for good {daysLeft(t.purge_at)}</span>}
          <MetaItem className="whitespace-nowrap md:hidden">{t.status_name || STATUS_LABEL[t.status]}</MetaItem>
        </Meta>
      </div>
      {/* Properties, editable in place */}
      <div className="hidden w-40 shrink-0 grid-cols-1 gap-x-1 md:grid @xl:w-64 @xl:grid-cols-2 @4xl:w-80">
        {statusSel}{agentSel}{prioritySel()}{groupSel()}
      </div>
    </li>
  )
}

function Badge({ cls, children }: { cls: string; children: ReactNode }) {
  return <span className={`shrink-0 rounded px-1.5 text-[10px] font-semibold uppercase leading-4 tracking-wide ${cls}`}>{children}</span>
}

// A compact property control in a row: shows its value, opens a native
// select. The chevron only shows when the row is hovered or focused; a quiet
// value (Normal priority) is greyed.
function RowSelect({ label, value, onChange, display, children, className = '', quiet, disabled }: {
  label: string; value: string; onChange: (v: string) => void; display: ReactNode; children: ReactNode; className?: string; quiet?: boolean; disabled?: boolean
}) {
  return (
    <label onClick={(e) => e.stopPropagation()} className={`relative flex h-7 min-w-0 items-center gap-1.5 rounded px-2 text-xs text-zinc-700 ${disabled ? '' : 'cursor-pointer hover:bg-zinc-200/60 focus-within:ring-2 focus-within:ring-brand-400'} ${className}`} title={label}>
      <span className={`flex min-w-0 items-center gap-1.5 ${quiet ? 'text-zinc-400' : ''}`}>{display}</span>
      {!disabled && <ChevronDown size={12} className="ml-auto shrink-0 text-zinc-400 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100" />}
      <select className="absolute inset-0 cursor-pointer opacity-0 disabled:cursor-default" disabled={disabled} aria-label={label} value={value} onChange={(e) => e.target.value && onChange(e.target.value)}>{children}</select>
    </label>
  )
}

// In a view you work through, empty is good news; elsewhere it just says what
// the view would hold.
const HOLDS: Record<string, string> = {
  watching: 'Unresolved tickets you watch show here.', snoozed: 'Tickets you hide until a set time wait here.', updates: 'Newsletters and other automated mail land here.',
  resolved: 'Resolved and closed tickets show here.', spam: 'Tickets marked as spam show here.', all: 'Every ticket except spam, the Archive and Trash shows here.',
  trash: 'Deleted tickets wait here for 30 days. Restore one to bring it back as it was.',
  archive: 'Archived tickets wait here. A new email from the customer brings one back.',
  mine: 'New, open and waiting tickets you own show here.', unassigned: 'Tickets nobody owns yet show here.', overdue: 'Tickets past a response target or their due date show here.',
  pending: 'Tickets where you replied and wait for an answer show here.', active: 'New, open and waiting tickets show here.',
}
const TO_DO = ['inbox', 'mine', 'unassigned', 'overdue', 'pending', 'active']
function EmptyState({ view, filtered, onClear }: { view: string; filtered: boolean; onClear: () => void }) {
  if (filtered) return <Empty card={false} icon={Search} title="No tickets match these filters" action={<ClearButton onClick={onClear}>Clear filters</ClearButton>} />
  if (view === 'inbox') return <Empty card={false} icon={CheckCircle2} good title="All caught up">New mail turns into tickets here on its own.</Empty>
  const v = VIEWS.find((x) => x.key === view)
  const todo = TO_DO.includes(view)
  return <Empty card={false} icon={todo ? CheckCircle2 : v?.icon ?? Inbox} good={todo} title={v?.empty ?? 'No tickets here'}>{HOLDS[view]}</Empty>
}

function ActiveChips({ f, set, tags, mailboxes, projectName, groupName }: {
  f: Filters; set: (p: Filters) => void; tags: Tag[]; mailboxes: Mailbox[]; projectName: (id: string) => string; groupName: (id: string) => string
}) {
  const { people } = useTeam()
  const teams = useTeams()
  const fieldDefs = useFields().data ?? []
  const customStatuses = useCustomStatuses()
  const { can } = useAccess()
  const companies = useCompanies(can('contacts'))
  const chips: [string, string, Filters][] = []
  const many = (v: string, name: (x: string) => string) => v.split(',').map(name).join(', ')
  if (f.team) chips.push(['team', 'Team: ' + many(f.team, (v) => v === 'mine' ? 'My teams' : teams.data?.find((x) => String(x.id) === v)?.name ?? '#' + v), { team: '' }])
  if (f.company) chips.push(['company', 'Company: ' + many(f.company, (c) => c === 'none' ? 'No company' : companies.data?.items.find((x) => String(x.id) === c)?.name ?? '#' + c), { company: '' }])
  if (f.assignee) chips.push(['assignee', 'Agent: ' + many(f.assignee, (a) => a === 'me' ? 'Me' : a === 'none' ? 'Unassigned' : personName(people.find((p) => String(p.id) === a) ?? { name: '#' + a, email: '' })), { assignee: '' }])
  if (f.projects) chips.push(['projects', 'Client: ' + many(f.projects, projectName), { projects: '' }])
  if (f.groups) chips.push(['groups', 'Group: ' + many(f.groups, groupName), { groups: '' }])
  if (f.status) chips.push(['status', 'Status: ' + many(f.status, (s) => statusLabelOf(s, customStatuses.data?.items)), { status: '' }])
  if (f.priority) chips.push(['priority', 'Priority: ' + many(f.priority, (p) => PRIORITY_LABEL[p as keyof typeof PRIORITY_LABEL] ?? p), { priority: '' }])
  if (f.source) chips.push(['source', 'Source: ' + many(f.source, (v) => SOURCE_LABEL[v as keyof typeof SOURCE_LABEL] ?? v), { source: '' }])
  if (f.category) chips.push(['category', 'Gmail tab: ' + many(f.category, (c) => CATEGORY_LABEL[c === 'primary' ? '' : c] ?? c), { category: '' }])
  if (f.due) chips.push(['due', DUE_LABEL[f.due] ?? f.due, { due: '' }])
  if (f.mailbox) chips.push(['mailbox', 'Mailbox: ' + many(f.mailbox, (id) => mailboxes.find((m) => String(m.id) === id)?.email ?? id), { mailbox: '' }])
  if (f.tag) chips.push(['tag', (f.tag.includes(',') ? 'Tags: ' : 'Tag: ') + many(f.tag, (id) => tags.find((t) => String(t.id) === id)?.name ?? id), { tag: '' }])
  for (const df of DATE_FILTERS) if (f[df.from] || f[df.to]) chips.push([`date-${df.id}`, dateChip(df, f[df.from], f[df.to]), { [df.from]: '', [df.to]: '' }])
  if (f.unread) chips.push(['unread', 'Unread', { unread: '' }])
  if (f.auto) chips.push(['auto', f.auto === 'only' ? 'Automated mail only' : 'Automated mail hidden', { auto: '' }])
  if (f.q) chips.push(['q', `“${f.q}”`, { q: '' }])
  for (const [k, v] of Object.entries(f)) {
    if (!isFieldKey(k) || !v) continue
    const fd = fieldDefs.find((x) => `f${x.id}` === k)
    if (!fd) continue
    const shown = fd.kind === 'checkbox' ? (v === 'yes' ? 'Yes' : 'No')
      : v.split(',').map((c) => (c === 'none' ? 'Not set' : fd.choices.find((x) => x.id === c)?.label ?? c)).join(', ')
    chips.push([k, `${fd.label}: ${shown}`, { [k]: '' }])
  }
  if (!chips.length) return null
  // "Any" only joins the filters other than keywords.
  const anyOf = f.match === 'any' && chips.filter(([k]) => k !== 'q').length > 1
  return (
    <div className="mt-2 flex flex-wrap items-center gap-1.5">
      {anyOf && <button data-testid="match-any-chip" className="rounded-full border border-brand-200 bg-brand-50 px-2 py-0.5 text-xs font-medium text-brand-700 hover:bg-brand-100"
        onClick={() => set({ match: '' })} title="Showing tickets that match any of these filters. Click to require all of them.">Any of</button>}
      {chips.map(([k, label, clear]) => (
        <span key={k} className="inline-flex max-w-full items-center gap-1 rounded-full bg-zinc-100 py-0.5 pl-2.5 pr-1 text-xs text-zinc-700">
          <span className="truncate">{label}</span><button className="rounded-full p-1 hover:bg-zinc-200 md:p-0.5" onClick={() => set(clear)} aria-label={`Remove ${label}`}><X size={11} /></button>
        </span>
      ))}
      {chips.length > 1 && <button className="text-xs text-brand-600 hover:underline" onClick={() => set({ ...Object.fromEntries(chips.flatMap(([, , c]) => Object.entries(c))), match: '' } as Filters)}>Clear all</button>}
    </div>
  )
}

// The Spam view's note: what happens to spam, and where blocking lives.
function SpamInfo({ isAdmin }: { isAdmin: boolean }) {
  const st = useQuery({ queryKey: ['settings'], queryFn: () => get<{ spam_delete_days: number }>('/api/settings') })
  const days = st.data?.spam_delete_days ?? 0
  return (
    <div className="flex flex-wrap items-center gap-2 border-b border-zinc-200 bg-zinc-50 px-3 py-2 text-sm text-zinc-600 md:px-5" data-testid="spam-info">
      <ShieldOff size={14} className="shrink-0 text-zinc-400" />
      <span className="flex-1">{st.isSuccess ? (days > 0 ? `Spam moves to Trash ${days} days after it was marked.` : 'Spam stays here until someone deletes it.') : 'Spam'} Mail from blocked senders lands here on its own.</span>
      {isAdmin && <Link to="/settings/spam" className="text-xs font-medium text-brand-600 hover:underline">Spam settings</Link>}
    </div>
  )
}

