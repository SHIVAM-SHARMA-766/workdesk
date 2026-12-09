import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  AlertCircle, Bookmark, BookmarkPlus, Check, CheckCircle2, ChevronDown, Filter, Mail, MailOpen, PanelLeftOpen, RefreshCw, ShieldOff, X,
} from 'lucide-react'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { FormError } from '../../auth/AuthLayout'
import { get, patch, post } from '../../lib/api'
import { ago, initials, slaLabel } from '../../lib/format'
import type { Mailbox, SavedView, Tag, Ticket, TicketGroup, TicketStatus } from '../../lib/types'
import { ViewsColumn, VIEWS } from './TicketViews'
import {
  MovePicker, Popover, PRIORITIES, PRIORITY_DOT, PRIORITY_LABEL, STATUS_LABEL, STATUSES, useGroups, useProjectCounts,
} from './shared'


const CATEGORIES = [['primary', 'Primary'], ['updates', 'Updates'], ['promotions', 'Promotions'], ['social', 'Social'], ['forums', 'Forums']] as const
const CATEGORY_LABEL: Record<string, string> = { '': 'Primary', updates: 'Updates', promotions: 'Promotions', social: 'Social', forums: 'Forums' }

// URL params that make up a filter (and a saved view).
const FILTER_KEYS = ['view', 'projects', 'groups', 'status', 'priority', 'category', 'mailbox', 'tag', 'q', 'from', 'to', 'due', 'unread', 'sort'] as const
type Filters = Partial<Record<(typeof FILTER_KEYS)[number], string>>
const PANEL_KEYS = ['q', 'projects', 'groups', 'status', 'priority', 'category', 'mailbox', 'tag', 'from', 'to', 'due', 'unread'] as const

const SORTS = [
  { key: '', label: 'Last activity' }, { key: 'created', label: 'Date created' },
  { key: 'due', label: 'Due soonest' }, { key: 'priority', label: 'Priority' },
]

const AVATAR = ['#6366f1', '#0ea5e9', '#10b981', '#f59e0b', '#ef4444', '#8b5cf6', '#ec4899', '#14b8a6']
const avatarColor = (s: string) => AVATAR[[...s].reduce((a, c) => a + c.charCodeAt(0), 0) % AVATAR.length]

export function Tickets() {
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

  const f: Filters = Object.fromEntries(FILTER_KEYS.map((k) => [k, params.get(k) ?? ''])) as Filters
  const view = f.view || 'inbox'
  const set = (patchF: Filters) => {
    const next = new URLSearchParams(params)
    for (const [k, v] of Object.entries(patchF)) v ? next.set(k, v) : next.delete(k)
    setParams(next, { replace: true })
  }
  const [showFilters, setShowFilters] = useState(() => localStorage.getItem('wd.tickets.filters') !== '0' && window.matchMedia('(min-width: 1280px)').matches)
  const toggleFilters = () => setShowFilters((v) => { localStorage.setItem('wd.tickets.filters', v ? '0' : '1'); return !v })
  const [selected, setSelected] = useState<Set<number>>(new Set())

  const projects = useProjectCounts()
  const groups = useGroups()
  const mailboxes = useQuery({ queryKey: ['mailboxes'], queryFn: () => get<{ items: Mailbox[] }>('/api/mailboxes') })
  const tags = useQuery({ queryKey: ['tags'], queryFn: () => get<{ items: Tag[] }>('/api/tags') })
  const counts = useQuery({ queryKey: ['ticket-counts'], queryFn: () => get<Record<string, number>>('/api/tickets/counts'), refetchInterval: 60_000 })

  const apiQuery = useMemo(() => {
    const sp = new URLSearchParams()
    for (const k of FILTER_KEYS) if (f[k]) sp.set(k, f[k]!)
    if (!sp.get('view')) sp.set('view', 'inbox')
    return sp.toString()
  }, [params]) // eslint-disable-line react-hooks/exhaustive-deps
  const list = useInfiniteQuery({
    queryKey: ['tickets', apiQuery],
    queryFn: ({ pageParam }) => get<{ items: Ticket[]; next_cursor?: string; total: number }>(`/api/tickets?${apiQuery}${pageParam ? `&cursor=${encodeURIComponent(pageParam)}` : ''}`),
    initialPageParam: '',
    getNextPageParam: (last) => last.next_cursor || undefined,
  })
  const tickets = useMemo(() => list.data?.pages.flatMap((p) => p.items) ?? [], [list.data])
  useEffect(() => setSelected(new Set()), [apiQuery])
  // Poll the first page quietly; offer a refresh instead of reshuffling rows under the cursor.
  const fresh = useQuery({
    queryKey: ['tickets-fresh', apiQuery],
    queryFn: () => get<{ items: Ticket[] }>(`/api/tickets?${apiQuery}&limit=25`),
    refetchInterval: 30_000,
    enabled: list.isSuccess,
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
  const bulk = useMutation({
    mutationFn: (body: { patch?: Record<string, unknown>; add_tag?: number }) => post<{ updated: number }>('/api/tickets/bulk', { ids: [...selected], patch: body.patch ?? {}, add_tag: body.add_tag ?? 0 }),
    onSuccess: () => { setSelected(new Set()); refreshAll() },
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
  const applyParams = (p: Record<string, string>, sv: number | null) => {
    const next = new URLSearchParams()
    for (const k of FILTER_KEYS) if (p[k]) next.set(k, p[k])
    if (sv) next.set('sv', String(sv))
    setParams(next, { replace: true })
  }
  const pickDefault = (key: string) => applyParams(key === 'inbox' ? {} : { view: key }, null)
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
  const total = list.data?.pages[0]?.total ?? 0
  const activeFilters = PANEL_KEYS.filter((k) => f[k] && !(k === 'to' && f.from)).length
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
        <div className="border-b border-zinc-200 bg-white px-3 py-2.5 md:px-5 dark:border-zinc-800 dark:bg-zinc-900">
          <div className="flex flex-wrap items-center gap-2">
            <div className="mr-auto flex min-w-0 items-center gap-2">
              {!showViews && <button className="btn-ghost hidden p-1.5 lg:flex" onClick={toggleViews} aria-label="Show views" title="Show views"><PanelLeftOpen size={16} /></button>}
              <input type="checkbox" className="hidden md:block" aria-label="Select all" checked={allOn} onChange={() => setSelected(allOn ? new Set() : new Set(tickets.map((t) => t.id)))} />
              {/* Phones (and a hidden column): the views as a menu */}
              <div className={showViews ? 'lg:hidden' : ''}>
                <Popover width="w-72" button={(o, t) => (
                  <button onClick={t} aria-haspopup="menu" aria-expanded={o} aria-label="Switch view" className="flex min-w-0 items-center gap-1 rounded-md px-1.5 py-1 hover:bg-zinc-100 dark:hover:bg-zinc-800">
                    <ChevronDown size={16} className="shrink-0 text-zinc-400" />
                  </button>
                )}>
                  {(close) => (
                    <div role="menu" className="max-h-[70vh] overflow-y-auto">
                      {(views.data?.items.length ?? 0) > 0 && <p className="px-2 pb-1 pt-1.5 text-[11px] font-semibold uppercase tracking-wide text-zinc-400">My views</p>}
                      {views.data?.items.map((sv) => (
                        <button key={sv.id} role="menuitem" onClick={() => { close(); pickSaved(sv) }}
                          className={`flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800 ${activeView?.id === sv.id ? 'font-medium text-brand-700 dark:text-brand-50' : ''}`}>
                          <Bookmark size={14} className="shrink-0 text-zinc-400" /><span className="flex-1 truncate">{sv.name}</span><span className="text-xs text-zinc-500">{sv.count || ''}</span>
                        </button>
                      ))}
                      <p className="mt-1 px-2 pb-1 pt-1.5 text-[11px] font-semibold uppercase tracking-wide text-zinc-400">Default views</p>
                      {VIEWS.map((v) => (
                        <button key={v.key} role="menuitem" title={v.hint} onClick={() => { close(); pickDefault(v.key) }}
                          className={`flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800 ${view === v.key && !activeView ? 'font-medium text-brand-700 dark:text-brand-50' : ''}`}>
                          <v.icon size={14} className="text-zinc-400" /><span className="flex-1">{v.label}</span>
                          {!!counts.data?.[v.key] && <span className="text-xs text-zinc-500">{counts.data[v.key]}</span>}
                        </button>
                      ))}
                    </div>
                  )}
                </Popover>
              </div>
              <h1 className="truncate text-lg font-semibold tracking-tight">
                {unsaved && <span className="text-amber-600" title="Changed since the view was saved">*</span>}{activeView?.name ?? vdef.label}
              </h1>
              <span className="shrink-0 rounded-full bg-zinc-800 px-2 py-0.5 text-xs font-semibold tabular-nums text-white dark:bg-zinc-200 dark:text-zinc-900">{list.isPending ? '…' : total}</span>
              {unsaved && (
                <>
                  <span className="shrink-0 rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-medium text-amber-800 dark:bg-amber-950 dark:text-amber-200">Unsaved</span>
                  <button className="btn-ghost shrink-0 p-1.5" onClick={() => updateView.mutate()} disabled={updateView.isPending} aria-label="Save changes to this view" title="Save changes to this view"><Check size={15} /></button>
                  <button className="btn-ghost shrink-0 p-1.5" onClick={() => activeView && pickSaved(activeView)} aria-label="Revert to the saved view" title="Revert to the saved view"><X size={15} /></button>
                </>
              )}
              {!activeView && activeFilters > 0 && (
                <button className="btn-ghost hidden shrink-0 py-1 text-xs text-brand-600 lg:flex" onClick={() => { if (!showViews) toggleViews(); setCreateRequest((n) => n + 1) }}>
                  <BookmarkPlus size={14} />Save as view
                </button>
              )}
            </div>
            <label className="flex items-center gap-1 text-sm text-zinc-500">
              <span className="hidden sm:inline">Sort by:</span>
              <select className="rounded-md border-0 bg-transparent py-1 pl-1 pr-6 text-sm font-medium text-zinc-800 hover:bg-zinc-100 focus:ring-2 focus:ring-brand-400 dark:text-zinc-200 dark:hover:bg-zinc-800" value={f.sort ?? ''} onChange={(e) => set({ sort: e.target.value })} aria-label="Sort">
                {SORTS.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
              </select>
            </label>
            <span className="hidden text-xs tabular-nums text-zinc-500 md:inline">{total > 0 ? `1–${tickets.length} of ${total}` : ''}</span>
            <button className="btn-ghost p-2" onClick={() => sync.mutate()} disabled={sync.isPending} title="Check mail now" aria-label="Check mail now">
              <RefreshCw size={15} className={sync.isPending || list.isFetching ? 'animate-spin' : ''} />
            </button>
            <button className={`btn-ghost border border-zinc-200 py-1.5 dark:border-zinc-700 ${showFilters ? 'bg-zinc-100 dark:bg-zinc-800' : ''}`} onClick={toggleFilters} aria-pressed={showFilters}>
              <Filter size={15} />Filters{activeFilters > 0 && <span className="text-brand-600">({activeFilters})</span>}
            </button>
          </div>
          <FormError error={updateView.error} />
          {failing.length > 0 && (
            <Link to="/settings/mailboxes" className="mt-2 flex items-center gap-2 rounded-md bg-red-50 px-3 py-1.5 text-xs text-red-700 dark:bg-red-950/40 dark:text-red-300">
              <AlertCircle size={13} />{failing.map((m) => m.email).join(', ')} cannot sync. Check the app password.
            </Link>
          )}
          <ActiveChips f={f} set={set} tags={tags.data?.items ?? []} mailboxes={mailboxes.data?.items ?? []}
            projectName={(id) => projects.data?.items.find((p) => String(p.project_id) === id)?.name ?? id}
            groupName={(id) => id === 'none' ? 'Ungrouped' : groups.data?.items.find((g) => String(g.id) === id)?.name ?? id} />
        </div>

        {/* Bulk bar */}
        {selected.size > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 border-b border-brand-200 bg-brand-50 px-3 py-2 text-sm md:px-5 dark:border-brand-500/30 dark:bg-brand-500/10" role="toolbar" aria-label="Bulk actions">
            <span className="mr-2 font-medium">{selected.size} selected</span>
            <select className="input w-auto py-1 text-sm" value="" onChange={(e) => e.target.value && bulk.mutate({ patch: { status: e.target.value } })} aria-label="Set status">
              <option value="">Status…</option>{STATUSES.filter((s) => s !== 'snoozed').map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
            </select>
            <select className="input w-auto py-1 text-sm" value="" onChange={(e) => e.target.value && bulk.mutate({ patch: { priority: e.target.value } })} aria-label="Set priority">
              <option value="">Priority…</option>{PRIORITIES.map((p) => <option key={p} value={p}>{PRIORITY_LABEL[p]}</option>)}
            </select>
            <MovePicker compact onPick={(d) => bulk.mutate({ patch: d.group_id ? { group_id: d.group_id } : { project_id: d.project_id, group_id: 0 } })} />
            <select className="input w-auto py-1 text-sm" value="" onChange={(e) => e.target.value && bulk.mutate({ add_tag: Number(e.target.value) })} aria-label="Add tag">
              <option value="">Add tag…</option>{tags.data?.items.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
            <button className="btn-ghost py-1" onClick={() => bulk.mutate({ patch: { unread: false } })} title="Mark as read"><MailOpen size={14} />Read</button>
            <button className="btn-ghost py-1" onClick={() => bulk.mutate({ patch: { unread: true } })} title="Mark as unread"><Mail size={14} />Unread</button>
            <button className="btn-ghost py-1" onClick={() => bulk.mutate({ patch: { status: 'resolved' } })}><CheckCircle2 size={14} />Resolve</button>
            <button className="btn-ghost py-1 text-red-600" onClick={() => bulk.mutate({ patch: { status: 'spam' } })}><ShieldOff size={14} />Spam</button>
            <button className="btn-ghost ml-auto py-1" onClick={() => setSelected(new Set())}><X size={14} />Clear</button>
            <FormError error={bulk.error} />
          </div>
        )}

        <div className="min-h-0 flex-1 overflow-y-auto bg-zinc-50 dark:bg-zinc-950">
          {list.isError && <div className="p-4"><FormError error={list.error} /></div>}
          {changed > 0 && (
            // Floats over the list (zero height) so rows never shift under the cursor.
            <div className="pointer-events-none sticky top-0 z-20 flex h-0 justify-center overflow-visible">
              <button className="pointer-events-auto mt-2 rounded-full bg-brand-600 px-4 py-1.5 text-xs font-medium text-white shadow-lg hover:bg-brand-700" onClick={() => { list.refetch(); refreshAll() }}>
                {changed} new or updated ticket{changed === 1 ? '' : 's'} · Show
              </button>
            </div>
          )}
          <ul className="space-y-1.5 p-2 md:p-3" aria-label="Tickets">
            {tickets.map((t, i) => (
              <TicketRow key={t.id} t={t} index={i} active={cursor === i} selected={selected.has(t.id)} onToggle={() => toggle(t.id)} onOpen={() => open(t.id)}
                groupsByProject={groupsByProject} projects={projects.data?.items ?? []} onQuick={(body) => quick.mutate({ id: t.id, body })} />
            ))}
          </ul>
          {!list.isPending && tickets.length === 0 && <EmptyState view={view} filtered={activeFilters > 0 || !!f.q} />}
          {list.hasNextPage && (
            <div className="p-4 text-center">
              <button className="btn-ghost" onClick={() => list.fetchNextPage()} disabled={list.isFetchingNextPage}>{list.isFetchingNextPage ? 'Loading…' : 'Load more'}</button>
            </div>
          )}
        </div>
      </div>
      {showFilters && <FilterPanel f={f} set={set} onClose={toggleFilters} mailboxes={mailboxes.data?.items ?? []} tags={tags.data?.items ?? []} />}
    </div>
  )
}

// One ticket as a Freshdesk-style card: avatar, state badges, subject and
// timing on the left; priority, group and status editable on the right.
function TicketRow({ t, index, active, selected, onToggle, onOpen, groupsByProject, projects, onQuick }: {
  t: Ticket; index: number; active: boolean; selected: boolean; onToggle: () => void; onOpen: () => void
  groupsByProject: Map<number, TicketGroup[]>; projects: { project_id: number; name: string; key: string; color: string }[]
  onQuick: (body: Record<string, unknown>) => void
}) {
  const who = t.requester_name || t.requester_email
  const sla = t.sla_due_at && ['new', 'open'].includes(t.status) ? slaLabel(t.sla_due_at) : null
  const groupValue = t.group_id ? `g${t.group_id}` : t.project_id ? `p${t.project_id}` : ''
  const stop = (e: React.SyntheticEvent) => e.stopPropagation()
  return (
    <li data-row={index} data-ticket={t.id} onClick={onOpen}
      className={`group relative flex cursor-pointer items-center gap-3 overflow-hidden rounded-lg border bg-white py-2 pl-4 pr-2 transition-shadow hover:shadow-md dark:bg-zinc-900 ${selected ? 'border-brand-300 bg-brand-50/50 dark:border-brand-500/40 dark:bg-brand-500/10' : 'border-zinc-200 dark:border-zinc-800'} ${active ? 'ring-2 ring-brand-400' : ''}`}>
      {(t.priority === 'high' || t.priority === 'urgent') && <span className={`absolute inset-y-0 left-0 w-1 ${PRIORITY_DOT[t.priority]}`} aria-hidden />}
      <input type="checkbox" className="shrink-0" aria-label={`Select ticket ${t.id}`} checked={selected} onClick={stop} onChange={onToggle} />
      <span className="hidden h-9 w-9 shrink-0 items-center justify-center rounded-full text-xs font-semibold text-white sm:flex" style={{ background: avatarColor(t.requester_email) }}>
        {initials(t.requester_name, t.requester_email)}
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5 empty:hidden">
          {t.unread && t.status !== 'new' && t.message_count > 1 && <Badge cls="bg-violet-100 text-violet-800 dark:bg-violet-950 dark:text-violet-200">They replied</Badge>}
          {sla?.level === 'overdue' && <Badge cls="bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300">Overdue</Badge>}
          {t.status === 'snoozed' && <Badge cls="bg-violet-100 text-violet-800 dark:bg-violet-950 dark:text-violet-200">Snoozed</Badge>}
          {t.category && <Badge cls="bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">{CATEGORY_LABEL[t.category]}</Badge>}
          {t.tags.slice(0, 3).map((g) => <span key={g.id} className="rounded px-1.5 text-[10px] font-medium leading-4 text-white" style={{ background: g.color }}>{g.name}</span>)}
        </div>
        <p className="mt-0.5 flex min-w-0 items-baseline gap-1.5">
          <span className={`truncate text-[15px] ${t.unread ? 'font-semibold text-zinc-900 dark:text-zinc-50' : 'font-medium text-zinc-800 dark:text-zinc-200'}`}>{t.subject || '(no subject)'}</span>
          <span className="shrink-0 font-mono text-xs text-zinc-400">#{t.id}</span>
          {t.message_count > 1 && <span className="shrink-0 rounded bg-zinc-100 px-1 text-[10px] text-zinc-500 dark:bg-zinc-800">{t.message_count}</span>}
        </p>
        <p className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-1.5 text-xs text-zinc-500">
          <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: t.mailbox_color }} title={`via ${t.mailbox_email}`} />
          <span className="truncate font-medium text-zinc-600 dark:text-zinc-400">{who}</span>
          <span>· Created {ago(t.created_at)}</span>
          {t.last_message_at !== t.created_at && <span>· Updated {ago(t.last_message_at)}</span>}
          {sla && <span className={sla.level === 'overdue' ? 'font-medium text-red-600' : sla.level === 'soon' ? 'font-medium text-amber-600' : ''}>· Response {sla.text.toLowerCase()}</span>}
          <span className="md:hidden">· {STATUS_LABEL[t.status]}</span>
        </p>
      </div>
      {/* Properties, editable in place */}
      <div className="hidden w-52 shrink-0 flex-col justify-center md:flex" onClick={stop}>
        <RowSelect label={`Priority of ticket ${t.id}`} value={t.priority} onChange={(v) => onQuick({ priority: v })}
          display={<><span className={`h-2 w-2 shrink-0 rounded-full ${PRIORITY_DOT[t.priority]}`} />{PRIORITY_LABEL[t.priority]}</>}>
          {PRIORITIES.map((p) => <option key={p} value={p}>{PRIORITY_LABEL[p]}</option>)}
        </RowSelect>
        <RowSelect label={`Group of ticket ${t.id}`} value={groupValue}
          onChange={(v) => onQuick(v.startsWith('g') ? { group_id: Number(v.slice(1)) } : { project_id: Number(v.slice(1)), group_id: 0 })}
          display={<><span className="h-2 w-2 shrink-0 rounded-sm" style={{ background: t.group_color || t.project_color || '#a1a1aa' }} />
            <span className="truncate">{t.project_key ? `${t.project_key} / ${t.group_name || 'Ungrouped'}` : 'No project'}</span></>}>
          {!groupValue && <option value="">No project</option>}
          {projects.map((p) => (
            <optgroup key={p.project_id} label={p.name}>
              <option value={`p${p.project_id}`}>{p.name} / Ungrouped</option>
              {(groupsByProject.get(p.project_id) ?? []).map((g) => <option key={g.id} value={`g${g.id}`}>{p.name} / {g.name}</option>)}
            </optgroup>
          ))}
        </RowSelect>
        <RowSelect label={`Status of ticket ${t.id}`} value={t.status === 'snoozed' ? '' : t.status} onChange={(v) => onQuick({ status: v })}
          display={<span className="truncate">{STATUS_LABEL[t.status]}</span>}>
          {t.status === 'snoozed' && <option value="">Snoozed</option>}
          {STATUSES.filter((s) => s !== 'snoozed').map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
        </RowSelect>
      </div>
    </li>
  )
}

function Badge({ cls, children }: { cls: string; children: ReactNode }) {
  return <span className={`rounded px-1.5 text-[10px] font-semibold uppercase leading-4 tracking-wide ${cls}`}>{children}</span>
}

// A compact property control: shows a label, opens a native select.
function RowSelect({ label, value, onChange, display, children }: { label: string; value: string; onChange: (v: string) => void; display: ReactNode; children: ReactNode }) {
  return (
    <label className="relative flex h-6 cursor-pointer items-center gap-1.5 rounded px-2 text-xs text-zinc-700 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-800" title={label}>
      {display}
      <ChevronDown size={12} className="ml-auto shrink-0 text-zinc-400 opacity-0 group-hover:opacity-100" />
      <select className="absolute inset-0 cursor-pointer opacity-0" aria-label={label} value={value} onChange={(e) => e.target.value && onChange(e.target.value)}>{children}</select>
    </label>
  )
}

function EmptyState({ view, filtered }: { view: string; filtered: boolean }) {
  return (
    <div className="flex flex-col items-center px-6 py-16 text-center">
      <CheckCircle2 size={32} className="text-emerald-500" />
      <p className="mt-3 font-medium">{filtered ? 'No tickets match these filters' : view === 'inbox' ? 'All caught up' : 'Nothing here'}</p>
      <p className="mt-1 text-sm text-zinc-500">{filtered ? 'Try removing a filter.' : 'New mail turns into tickets here automatically.'}</p>
    </div>
  )
}

// ---- Filters panel (staged, applied with a button, like Freshdesk) ----

const CREATED_PRESETS: { key: string; label: string; days?: number }[] = [
  { key: '', label: 'Any time' }, { key: 'today', label: 'Today', days: 0 }, { key: '7', label: 'Last 7 days', days: 7 },
  { key: '30', label: 'Last 30 days', days: 30 }, { key: '90', label: 'Last 90 days', days: 90 }, { key: 'custom', label: 'Custom range' },
]
const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

function FilterPanel({ f, set, onClose, mailboxes, tags }: { f: Filters; set: (p: Filters) => void; onClose: () => void; mailboxes: Mailbox[]; tags: Tag[] }) {
  const projects = useProjectCounts()
  const groups = useGroups()
  const fromUrl = () => Object.fromEntries(PANEL_KEYS.map((k) => [k, f[k] ?? ''])) as Filters
  const [d, setD] = useState<Filters>(fromUrl)
  const urlKey = PANEL_KEYS.map((k) => f[k] ?? '').join('|')
  useEffect(() => setD(fromUrl()), [urlKey]) // eslint-disable-line react-hooks/exhaustive-deps
  const dirty = PANEL_KEYS.some((k) => (d[k] ?? '') !== (f[k] ?? ''))
  const listOf = (k: keyof Filters) => new Set((d[k] ?? '').split(',').filter(Boolean))
  const flip = (k: keyof Filters, v: string) => { const s = listOf(k); if (s.has(v)) s.delete(v); else s.add(v); setD({ ...d, [k]: [...s].join(',') }) }
  const presetOf = (from?: string, to?: string) => (!from && !to ? '' : CREATED_PRESETS.find((p) => p.days !== undefined && from === ymd(new Date(Date.now() - p.days * 86400_000)) && !to)?.key ?? 'custom')
  const [custom, setCustom] = useState(presetOf(f.from, f.to) === 'custom')
  const selProjects = listOf('projects')
  const shownGroups = (groups.data?.items ?? []).filter((g) => selProjects.size === 0 || selProjects.has(String(g.project_id)))

  return (
    <aside className="fixed inset-y-0 right-0 z-40 flex w-80 max-w-[90vw] flex-col border-l border-zinc-200 bg-white shadow-2xl xl:static xl:z-auto xl:w-72 xl:shadow-none dark:border-zinc-800 dark:bg-zinc-900" aria-label="Filters">
      <div className="flex items-center justify-between border-b border-zinc-200 px-4 py-3 dark:border-zinc-800">
        <h2 className="flex items-center gap-2 text-sm font-semibold"><Filter size={14} />Filters</h2>
        <button className="btn-ghost p-1" onClick={onClose} aria-label="Close filters"><X size={15} /></button>
      </div>
      <div className="flex-1 overflow-y-auto">
        <div className="border-b border-zinc-100 px-4 py-3 dark:border-zinc-800">
          <label className="mb-1.5 block text-xs font-semibold uppercase tracking-wide text-zinc-500" htmlFor="flt-q">Keywords</label>
          <input id="flt-q" className="input py-1.5 text-sm" placeholder="Subject, sender or text" value={d.q ?? ''}
            onChange={(e) => setD({ ...d, q: e.target.value })} onKeyDown={(e) => { if (e.key === 'Enter') set(d) }} />
        </div>
        <Section title="Projects" count={selProjects.size}>
          {projects.data?.items.map((p) => (
            <CheckRow key={p.project_id} checked={selProjects.has(String(p.project_id))} onChange={() => flip('projects', String(p.project_id))}
              label={<><span className="h-2.5 w-2.5 shrink-0 rounded-sm" style={{ background: p.color }} /><span className="truncate">{p.name}</span></>} count={p.open} />
          ))}
        </Section>
        <Section title="Groups" count={listOf('groups').size}>
          <CheckRow checked={listOf('groups').has('none')} onChange={() => flip('groups', 'none')} label={<span className="italic">Ungrouped</span>} />
          {(projects.data?.items ?? []).filter((p) => shownGroups.some((g) => g.project_id === p.project_id)).map((p) => (
            <div key={p.project_id}>
              <p className="mt-1.5 px-1 text-[10px] font-semibold uppercase tracking-wide text-zinc-400">{p.name}</p>
              {shownGroups.filter((g) => g.project_id === p.project_id).map((g) => (
                <CheckRow key={g.id} checked={listOf('groups').has(String(g.id))} onChange={() => flip('groups', String(g.id))}
                  label={<><span className="h-2 w-2 shrink-0 rounded-full" style={{ background: g.color }} /><span className="truncate">{g.name}</span></>} count={g.open} />
              ))}
            </div>
          ))}
        </Section>
        <Section title="Status" count={listOf('status').size}>
          {(STATUSES as TicketStatus[]).map((s) => <CheckRow key={s} checked={listOf('status').has(s)} onChange={() => flip('status', s)} label={STATUS_LABEL[s]} />)}
        </Section>
        <Section title="Priority" count={listOf('priority').size}>
          {PRIORITIES.map((p) => <CheckRow key={p} checked={listOf('priority').has(p)} onChange={() => flip('priority', p)} label={<><span className={`h-2 w-2 rounded-full ${PRIORITY_DOT[p]}`} />{PRIORITY_LABEL[p]}</>} />)}
        </Section>
        <Section title="Response due" count={d.due ? 1 : 0}>
          <select className="input py-1.5 text-sm" value={d.due ?? ''} onChange={(e) => setD({ ...d, due: e.target.value })} aria-label="Response due">
            <option value="">Any</option><option value="overdue">Overdue</option><option value="today">Due today</option><option value="none">No response target</option>
          </select>
        </Section>
        <Section title="Created" count={d.from || d.to ? 1 : 0}>
          <select className="input py-1.5 text-sm" aria-label="Created" value={custom ? 'custom' : presetOf(d.from, d.to)}
            onChange={(e) => {
              const p = CREATED_PRESETS.find((x) => x.key === e.target.value)!
              if (p.key === 'custom') { setCustom(true); return }
              setCustom(false)
              setD({ ...d, from: p.days === undefined ? '' : ymd(new Date(Date.now() - p.days * 86400_000)), to: '' })
            }}>
            {CREATED_PRESETS.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}
          </select>
          {custom && (
            <div className="mt-2 grid grid-cols-2 gap-2">
              <input type="date" className="input py-1.5 text-sm" aria-label="Created from" value={d.from ?? ''} onChange={(e) => setD({ ...d, from: e.target.value })} />
              <input type="date" className="input py-1.5 text-sm" aria-label="Created to" value={d.to ?? ''} onChange={(e) => setD({ ...d, to: e.target.value })} />
            </div>
          )}
        </Section>
        <Section title="Gmail tab" count={listOf('category').size}>
          {CATEGORIES.map(([k, l]) => <CheckRow key={k} checked={listOf('category').has(k)} onChange={() => flip('category', k)} label={l} />)}
        </Section>
        <Section title="Received in" count={d.mailbox ? 1 : 0}>
          <select className="input py-1.5 text-sm" value={d.mailbox ?? ''} onChange={(e) => setD({ ...d, mailbox: e.target.value })} aria-label="Received in">
            <option value="">Any mailbox</option>
            {mailboxes.map((m) => <option key={m.id} value={m.id}>{m.display_name || m.email}</option>)}
          </select>
        </Section>
        <Section title="Tag" count={d.tag ? 1 : 0}>
          <select className="input py-1.5 text-sm" value={d.tag ?? ''} onChange={(e) => setD({ ...d, tag: e.target.value })} aria-label="Tag">
            <option value="">Any tag</option>
            {tags.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
        </Section>
        <div className="px-4 py-3">
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={d.unread === '1'} onChange={(e) => setD({ ...d, unread: e.target.checked ? '1' : '' })} />Unread only</label>
          <p className="mt-3 text-xs text-zinc-500">Picking statuses here overrides the view. Save a combination from the view menu.</p>
        </div>
      </div>
      <div className="flex items-center gap-2 border-t border-zinc-200 px-4 py-3 dark:border-zinc-800">
        <button className="btn-primary flex-1" onClick={() => set(d)} disabled={!dirty}><Check size={14} />Apply</button>
        <button className="btn-ghost" onClick={() => { const empty = Object.fromEntries(PANEL_KEYS.map((k) => [k, ''])) as Filters; setD(empty); setCustom(false); set(empty) }}>Clear all</button>
      </div>
    </aside>
  )
}

function Section({ title, count, children }: { title: string; count: number; children: ReactNode }) {
  const [open, setOpen] = useState(true)
  return (
    <section className="border-b border-zinc-100 px-4 py-3 dark:border-zinc-800">
      <button className="flex w-full items-center justify-between text-left text-xs font-semibold uppercase tracking-wide text-zinc-500" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
        <span>{title}{count > 0 && <span className="ml-1.5 rounded-full bg-brand-600 px-1.5 text-[10px] text-white">{count}</span>}</span>
        <ChevronDown size={13} className={`transition-transform ${open ? '' : '-rotate-90'}`} />
      </button>
      {open && <div className="mt-2 space-y-0.5">{children}</div>}
    </section>
  )
}

function CheckRow({ checked, onChange, label, count }: { checked: boolean; onChange: () => void; label: ReactNode; count?: number }) {
  return (
    <label className="flex cursor-pointer items-center gap-2 rounded px-1 py-1 text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800">
      <input type="checkbox" checked={checked} onChange={onChange} />
      <span className="flex min-w-0 flex-1 items-center gap-1.5">{label}</span>
      {!!count && <span className="text-xs text-zinc-400">{count}</span>}
    </label>
  )
}

function ActiveChips({ f, set, tags, mailboxes, projectName, groupName }: {
  f: Filters; set: (p: Filters) => void; tags: Tag[]; mailboxes: Mailbox[]; projectName: (id: string) => string; groupName: (id: string) => string
}) {
  const chips: [string, string, Filters][] = []
  const many = (v: string, name: (x: string) => string) => v.split(',').map(name).join(', ')
  if (f.projects) chips.push(['projects', 'Project: ' + many(f.projects, projectName), { projects: '' }])
  if (f.groups) chips.push(['groups', 'Group: ' + many(f.groups, groupName), { groups: '' }])
  if (f.status) chips.push(['status', 'Status: ' + many(f.status, (s) => STATUS_LABEL[s as TicketStatus] ?? s), { status: '' }])
  if (f.priority) chips.push(['priority', 'Priority: ' + many(f.priority, (p) => PRIORITY_LABEL[p as keyof typeof PRIORITY_LABEL] ?? p), { priority: '' }])
  if (f.category) chips.push(['category', 'Gmail tab: ' + many(f.category, (c) => CATEGORY_LABEL[c === 'primary' ? '' : c] ?? c), { category: '' }])
  if (f.due) chips.push(['due', ({ overdue: 'Overdue', today: 'Due today', none: 'No response target' } as Record<string, string>)[f.due] ?? f.due, { due: '' }])
  if (f.mailbox) chips.push(['mailbox', 'Mailbox: ' + (mailboxes.find((m) => String(m.id) === f.mailbox)?.email ?? f.mailbox), { mailbox: '' }])
  if (f.tag) chips.push(['tag', 'Tag: ' + (tags.find((t) => String(t.id) === f.tag)?.name ?? f.tag), { tag: '' }])
  if (f.from || f.to) chips.push(['date', `Created ${f.from || '…'} → ${f.to || 'now'}`, { from: '', to: '' }])
  if (f.unread) chips.push(['unread', 'Unread', { unread: '' }])
  if (f.q) chips.push(['q', `“${f.q}”`, { q: '' }])
  if (!chips.length) return null
  return (
    <div className="mt-2 flex flex-wrap gap-1.5">
      {chips.map(([k, label, clear]) => (
        <span key={k} className="inline-flex max-w-full items-center gap-1 rounded-full bg-zinc-100 py-0.5 pl-2.5 pr-1 text-xs text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
          <span className="truncate">{label}</span><button className="rounded-full p-0.5 hover:bg-zinc-200 dark:hover:bg-zinc-700" onClick={() => set(clear)} aria-label={`Remove ${label}`}><X size={11} /></button>
        </span>
      ))}
      {chips.length > 1 && <button className="text-xs text-brand-600 hover:underline" onClick={() => set(Object.fromEntries(chips.flatMap(([, , c]) => Object.entries(c))) as Filters)}>Clear all</button>}
    </div>
  )
}
