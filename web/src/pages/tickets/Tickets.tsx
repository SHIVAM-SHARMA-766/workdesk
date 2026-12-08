import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  AlarmClock, AlertCircle, Archive, Bell, Bookmark, BookmarkPlus, CheckCircle2, ChevronDown, ChevronRight, Clock, Filter, Inbox as InboxIcon,
  Layers, ListFilter, Mail, MailOpen, PenSquare, Plus, RefreshCw, Search, Settings2, ShieldOff, Tag as TagIcon, X,
} from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { FormError } from '../../auth/AuthLayout'
import { del, get, patch, post } from '../../lib/api'
import { relTime, slaClass, slaLabel } from '../../lib/format'
import type { Mailbox, SavedView, Tag, Ticket, TicketStatus } from '../../lib/types'
import { ComposeDialog } from './ComposeDialog'
import {
  MovePicker, PRIORITIES, PRIORITY_LABEL, PriorityBadge, ProjectChip, STATUS_LABEL, STATUSES, StatusPill, useGroups, useProjectCounts,
} from './shared'

const VIEWS = [
  { key: 'inbox', label: 'Open', icon: InboxIcon, hint: 'New and open tickets' },
  { key: 'overdue', label: 'Overdue', icon: AlarmClock, hint: 'Past their response target' },
  { key: 'pending', label: 'Waiting on them', icon: Clock, hint: 'You replied; waiting for an answer' },
  { key: 'snoozed', label: 'Snoozed', icon: Bell, hint: 'Hidden until a set time' },
  { key: 'updates', label: 'Updates', icon: Layers, hint: 'Newsletters and automated mail' },
  { key: 'resolved', label: 'Resolved', icon: Archive, hint: 'Resolved and closed' },
  { key: 'all', label: 'All tickets', icon: Mail, hint: 'Everything except spam' },
  { key: 'spam', label: 'Spam', icon: ShieldOff, hint: 'Marked as spam' },
] as const
// Project/group queues default to everything still in play (automated mail too).
const ACTIVE = { key: 'active', label: 'Active', icon: Layers, hint: 'New, open and waiting' } as const

// URL params that make up a filter (and a saved view).
const FILTER_KEYS = ['view', 'project', 'group', 'status', 'priority', 'mailbox', 'tag', 'q', 'from', 'to', 'unread', 'sort'] as const
type Filters = Partial<Record<(typeof FILTER_KEYS)[number], string>>

const SORTS = [
  { key: '', label: 'Last activity' }, { key: 'created', label: 'Date created' },
  { key: 'due', label: 'Due soonest' }, { key: 'priority', label: 'Priority' },
]

export function Tickets() {
  const [params, setParams] = useSearchParams()
  const location = useLocation()
  const nav = useNavigate()
  const qc = useQueryClient()
  const f: Filters = Object.fromEntries(FILTER_KEYS.map((k) => [k, params.get(k) ?? ''])) as Filters
  const view = f.view || 'inbox'
  const set = (patch: Filters) => {
    const next = new URLSearchParams(params)
    for (const [k, v] of Object.entries(patch)) v ? next.set(k, v) : next.delete(k)
    setParams(next, { replace: true })
  }
  const [search, setSearch] = useState(f.q ?? '')
  useEffect(() => setSearch(f.q ?? ''), [f.q])
  const [composing, setComposing] = useState(false)
  const [showFilters, setShowFilters] = useState(() => localStorage.getItem('wd.tickets.filters') === '1')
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
    queryFn: ({ pageParam }) => get<{ items: Ticket[]; next_cursor?: string }>(`/api/tickets?${apiQuery}${pageParam ? `&cursor=${encodeURIComponent(pageParam)}` : ''}`),
    initialPageParam: '',
    getNextPageParam: (last) => last.next_cursor || undefined,
  })
  const tickets = useMemo(() => list.data?.pages.flatMap((p) => p.items) ?? [], [list.data])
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
  useEffect(() => setSelected(new Set()), [apiQuery])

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

  // Saved views store every filter param.
  const views = useQuery({ queryKey: ['saved-views'], queryFn: () => get<{ items: SavedView[] }>('/api/saved-views') })
  const currentParams = Object.fromEntries(FILTER_KEYS.filter((k) => f[k] && !(k === 'view' && f[k] === 'inbox')).map((k) => [k, f[k]!]))
  const sameAs = (p: Record<string, string>) => FILTER_KEYS.every((k) => (p[k] ?? '') === (currentParams[k] ?? ''))
  const activeView = views.data?.items.find((v) => sameAs(v.params))
  const saveView = useMutation({ mutationFn: (name: string) => post('/api/saved-views', { name, params: currentParams }), onSuccess: () => qc.invalidateQueries({ queryKey: ['saved-views'] }) })
  const deleteView = useMutation({ mutationFn: (id: number) => del(`/api/saved-views/${id}`), onSuccess: () => qc.invalidateQueries({ queryKey: ['saved-views'] }) })

  // Keyboard: / search, c compose, j/k + Enter open, x select.
  const searchRef = useRef<HTMLInputElement>(null)
  const [cursor, setCursor] = useState(-1)
  useEffect(() => setCursor(-1), [apiQuery])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement
      if (t.closest('input, textarea, select, [contenteditable]') || e.metaKey || e.ctrlKey || e.altKey) return
      if (e.key === '/') { e.preventDefault(); searchRef.current?.focus() }
      else if (e.key === 'c') { e.preventDefault(); setComposing(true) }
      else if (e.key === 'j' || e.key === 'k') { e.preventDefault(); setCursor((c) => Math.max(0, Math.min(tickets.length - 1, c + (e.key === 'j' ? 1 : -1)))) }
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

  const proj = projects.data?.items.find((p) => String(p.project_id) === f.project)
  const grp = groups.data?.items.find((g) => String(g.id) === f.group)
  const vdef = view === 'active' ? ACTIVE : VIEWS.find((v) => v.key === view) ?? VIEWS[0]
  const title = proj ? (f.group === 'none' ? `${proj.name} · Ungrouped` : grp ? `${proj.name} · ${grp.name}` : proj.name) : vdef.label
  const activeFilters = (['status', 'priority', 'mailbox', 'tag', 'from', 'to', 'unread'] as const).filter((k) => f[k]).length
  const failing = mailboxes.data?.items.filter((m) => m.enabled && m.last_error) ?? []

  return (
    <div className="flex h-full min-h-0">
      <TicketRail f={f} view={view} set={set} counts={counts.data} onCompose={() => setComposing(true)}
        views={views.data?.items ?? []} activeViewId={activeView?.id}
        onSaveView={Object.keys(currentParams).length > 0 && !activeView ? () => { const n = prompt('Name this view'); if (n?.trim()) saveView.mutate(n.trim()) } : undefined}
        onDeleteView={(sv) => confirm(`Delete saved view "${sv.name}"?`) && deleteView.mutate(sv.id)} />

      <div className="flex min-w-0 flex-1 flex-col">
        {/* Header */}
        <div className="border-b border-zinc-200 bg-white px-3 py-3 md:px-5 dark:border-zinc-800 dark:bg-zinc-900">
          <div className="flex flex-wrap items-center gap-2">
            <div className="mr-auto min-w-0">
              <h1 className="flex items-center gap-2 truncate text-lg font-semibold tracking-tight">
                {proj && <span className="rounded px-1.5 font-mono text-xs text-white" style={{ background: proj.color }}>{proj.key}</span>}
                <span className="truncate">{title}</span>
              </h1>
              <p className="text-xs text-zinc-500">{list.isPending ? 'Loading…' : `${tickets.length}${list.hasNextPage ? '+' : ''} ticket${tickets.length === 1 ? '' : 's'}`}{proj ? ` · ${vdef.label}` : ''}</p>
            </div>
            <form className="relative order-last w-full sm:order-none sm:w-64" onSubmit={(e) => { e.preventDefault(); set({ q: search.trim() }) }}>
              <Search size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-zinc-400" />
              <input ref={searchRef} className="input py-1.5 pl-8 pr-8" placeholder="Search tickets  ( / )" value={search}
                onChange={(e) => setSearch(e.target.value)} aria-label="Search tickets" />
              {f.q && <button type="button" className="absolute right-2 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-zinc-700" onClick={() => { setSearch(''); set({ q: '' }) }} aria-label="Clear search"><X size={14} /></button>}
            </form>
            <select className="input w-auto py-1.5 text-sm" value={f.sort ?? ''} onChange={(e) => set({ sort: e.target.value })} aria-label="Sort">
              {SORTS.map((s) => <option key={s.key} value={s.key}>Sort: {s.label}</option>)}
            </select>
            <button className={`btn-ghost py-1.5 ${showFilters ? 'bg-zinc-200 dark:bg-zinc-800' : ''}`} onClick={toggleFilters} aria-pressed={showFilters}>
              <ListFilter size={15} />Filters{activeFilters > 0 && <span className="rounded-full bg-brand-600 px-1.5 text-[10px] font-semibold leading-4 text-white">{activeFilters}</span>}
            </button>
            <button className="btn-ghost p-2" onClick={() => sync.mutate()} disabled={sync.isPending} title="Check mail now" aria-label="Check mail now">
              <RefreshCw size={15} className={sync.isPending || list.isFetching ? 'animate-spin' : ''} />
            </button>
            <button className="btn-primary py-1.5 lg:hidden" onClick={() => setComposing(true)}><PenSquare size={14} /><span className="hidden sm:inline">New</span></button>
          </div>
          {failing.length > 0 && (
            <Link to="/settings/mailboxes" className="mt-2 flex items-center gap-2 rounded-md bg-red-50 px-3 py-1.5 text-xs text-red-700 dark:bg-red-950/40 dark:text-red-300">
              <AlertCircle size={13} />{failing.map((m) => m.email).join(', ')} cannot sync. Check the app password.
            </Link>
          )}
          <ActiveChips f={f} set={set} tags={tags.data?.items ?? []} mailboxes={mailboxes.data?.items ?? []} />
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

        <div className="flex min-h-0 flex-1">
          <div className="min-w-0 flex-1 overflow-auto">
            {list.isError && <div className="p-4"><FormError error={list.error} /></div>}
            {changed > 0 && (
              <div className="sticky top-0 z-20 flex justify-center py-2">
                <button className="rounded-full bg-brand-600 px-4 py-1.5 text-xs font-medium text-white shadow-lg hover:bg-brand-700" onClick={() => { list.refetch(); refreshAll() }}>
                  {changed} new or updated ticket{changed === 1 ? '' : 's'} · Show
                </button>
              </div>
            )}
            {/* Table (md+) */}
            <table className="hidden w-full min-w-[620px] table-fixed text-sm md:table">
              <thead className="sticky top-0 z-10 bg-zinc-50 text-left text-[11px] font-medium uppercase tracking-wide text-zinc-500 dark:bg-zinc-950">
                <tr className="border-b border-zinc-200 dark:border-zinc-800">
                  <th className="w-10 px-3 py-2"><input type="checkbox" aria-label="Select all" checked={allOn} onChange={() => setSelected(allOn ? new Set() : new Set(tickets.map((t) => t.id)))} /></th>
                  <th className="px-2 py-2">Ticket</th>
                  <th className={`hidden w-48 px-2 py-2 ${showFilters ? '2xl:table-cell' : 'lg:table-cell'}`}>Project / group</th>
                  <th className="w-32 px-2 py-2">Status</th>
                  <th className="w-24 px-2 py-2">Priority</th>
                  <th className={`hidden w-28 px-2 py-2 ${showFilters ? '' : 'xl:table-cell'}`}>Due</th>
                  <th className="w-20 px-3 py-2 text-right">Updated</th>
                </tr>
              </thead>
              <tbody>
                {tickets.map((t, i) => (
                  <tr key={t.id} data-row={i} data-ticket={t.id} onClick={() => open(t.id)}
                    className={`cursor-pointer border-b border-zinc-100 align-top hover:bg-zinc-50 dark:border-zinc-800/70 dark:hover:bg-zinc-900 ${selected.has(t.id) ? 'bg-brand-50/60 dark:bg-brand-500/10' : 'bg-white dark:bg-zinc-950'} ${cursor === i ? 'ring-2 ring-inset ring-brand-400' : ''}`}>
                    <td className="px-3 py-3" onClick={(e) => e.stopPropagation()}>
                      <input type="checkbox" aria-label={`Select ticket ${t.id}`} checked={selected.has(t.id)} onChange={() => toggle(t.id)} />
                    </td>
                    <td className="min-w-0 px-2 py-2.5">
                      <div className="flex items-center gap-2">
                        {t.unread && <span className="h-2 w-2 shrink-0 rounded-full bg-brand-500" aria-label="Unread" />}
                        <span className={`truncate ${t.unread ? 'font-semibold' : 'font-medium'}`}>{t.subject || '(no subject)'}</span>
                        {t.message_count > 1 && <span className="shrink-0 rounded bg-zinc-100 px-1 text-[10px] text-zinc-500 dark:bg-zinc-800">{t.message_count}</span>}
                      </div>
                      <div className="mt-0.5 flex min-w-0 items-center gap-1.5 text-xs text-zinc-500">
                        <span className="font-mono text-zinc-400">#{t.id}</span>
                        <span className="truncate">{t.requester_name || t.requester_email}</span>
                        <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: t.mailbox_color }} title={`via ${t.mailbox_email}`} />
                        {t.tags.slice(0, 3).map((g) => <span key={g.id} className="shrink-0 rounded px-1 text-[10px] text-white" style={{ background: g.color }}>{g.name}</span>)}
                        <span className="hidden truncate text-zinc-400 2xl:inline">— {t.snippet}</span>
                      </div>
                      <div className={`mt-1 ${showFilters ? '2xl:hidden' : 'lg:hidden'}`}><ProjectChip name={t.project_name} color={t.project_color} keyText={t.project_key} group={t.group_name} groupColor={t.group_color} /></div>
                    </td>
                    <td className={`hidden px-2 py-3 ${showFilters ? '2xl:table-cell' : 'lg:table-cell'}`}><ProjectChip name={t.project_name} color={t.project_color} keyText={t.project_key} group={t.group_name} groupColor={t.group_color} /></td>
                    <td className="px-2 py-3" onClick={(e) => e.stopPropagation()}>
                      <label className="relative inline-flex cursor-pointer rounded-full hover:ring-2 hover:ring-zinc-200 dark:hover:ring-zinc-700" title="Change status">
                        <StatusPill s={t.status} />
                        <select className="absolute inset-0 cursor-pointer opacity-0" value={t.status === 'snoozed' ? '' : t.status} aria-label={`Status of ticket ${t.id}`}
                          onChange={(e) => quick.mutate({ id: t.id, body: { status: e.target.value } })}>
                          {t.status === 'snoozed' && <option value="">Snoozed</option>}
                          {STATUSES.filter((s) => s !== 'snoozed').map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
                        </select>
                      </label>
                    </td>
                    <td className="px-2 py-3" onClick={(e) => e.stopPropagation()}>
                      <label className="relative inline-flex cursor-pointer rounded px-1 hover:bg-zinc-100 dark:hover:bg-zinc-800" title="Change priority">
                        <PriorityBadge p={t.priority} />
                        <select className="absolute inset-0 cursor-pointer opacity-0" value={t.priority} aria-label={`Priority of ticket ${t.id}`}
                          onChange={(e) => quick.mutate({ id: t.id, body: { priority: e.target.value } })}>
                          {PRIORITIES.map((p) => <option key={p} value={p}>{PRIORITY_LABEL[p]}</option>)}
                        </select>
                      </label>
                    </td>
                    <td className={`hidden px-2 py-3 ${showFilters ? '' : 'xl:table-cell'}`}>{t.sla_due_at ? (() => { const s = slaLabel(t.sla_due_at); return <span className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${slaClass[s.level]}`}>{s.text}</span> })() : <span className="text-xs text-zinc-300 dark:text-zinc-600">—</span>}</td>
                    <td className="px-3 py-3 text-right text-xs text-zinc-500" title={new Date(t.last_message_at).toLocaleString()}>{relTime(t.last_message_at)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {/* Cards (phones) */}
            <ul className="divide-y divide-zinc-100 md:hidden dark:divide-zinc-800">
              {tickets.map((t) => (
                <li key={t.id} data-ticket={t.id} className={`flex gap-3 px-3 py-3 ${selected.has(t.id) ? 'bg-brand-50/60 dark:bg-brand-500/10' : 'bg-white dark:bg-zinc-950'}`}>
                  <input type="checkbox" className="mt-1" aria-label={`Select ticket ${t.id}`} checked={selected.has(t.id)} onChange={() => toggle(t.id)} />
                  <button className="min-w-0 flex-1 text-left" onClick={() => open(t.id)}>
                    <div className="flex items-center gap-2">
                      {t.unread && <span className="h-2 w-2 shrink-0 rounded-full bg-brand-500" />}
                      <span className={`truncate text-sm ${t.unread ? 'font-semibold' : 'font-medium'}`}>{t.subject || '(no subject)'}</span>
                      <span className="ml-auto shrink-0 text-xs text-zinc-500">{relTime(t.last_message_at)}</span>
                    </div>
                    <p className="mt-0.5 truncate text-xs text-zinc-500"><span className="font-mono text-zinc-400">#{t.id}</span> {t.requester_name || t.requester_email}</p>
                    <div className="mt-1.5 flex flex-wrap items-center gap-2"><StatusPill s={t.status} /><PriorityBadge p={t.priority} />
                      <ProjectChip name={t.project_name} color={t.project_color} keyText={t.project_key} group={t.group_name} groupColor={t.group_color} /></div>
                  </button>
                </li>
              ))}
            </ul>
            {!list.isPending && tickets.length === 0 && <EmptyState view={view} filtered={activeFilters > 0 || !!f.q} />}
            {list.hasNextPage && (
              <div className="p-4 text-center">
                <button className="btn-ghost" onClick={() => list.fetchNextPage()} disabled={list.isFetchingNextPage}>{list.isFetchingNextPage ? 'Loading…' : 'Load more'}</button>
              </div>
            )}
          </div>
          {showFilters && (
            <FilterPanel f={f} set={set} onClose={toggleFilters} mailboxes={mailboxes.data?.items ?? []} tags={tags.data?.items ?? []} />
          )}
        </div>
      </div>
      {composing && <ComposeDialog onClose={() => setComposing(false)} onSent={(id) => { setComposing(false); refreshAll(); nav(`/tickets/${id}`) }} />}
    </div>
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

function TicketRail({ f, view, set, counts, onCompose, views, activeViewId, onSaveView, onDeleteView }: {
  f: Filters; view: string; set: (p: Filters) => void; counts?: Record<string, number>; onCompose: () => void
  views: SavedView[]; activeViewId?: number; onSaveView?: () => void; onDeleteView: (v: SavedView) => void
}) {
  const projects = useProjectCounts()
  const groups = useGroups()
  const [collapsed, setCollapsed] = useState<Record<number, boolean>>(() => { try { return JSON.parse(localStorage.getItem('wd.tickets.collapsed') ?? '{}') } catch { return {} } })
  const flip = (id: number) => setCollapsed((c) => { const n = { ...c, [id]: !c[id] }; localStorage.setItem('wd.tickets.collapsed', JSON.stringify(n)); return n })
  const item = 'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm'
  const on = 'bg-zinc-200/80 font-medium text-zinc-900 dark:bg-zinc-800 dark:text-zinc-50'
  const off = 'text-zinc-600 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800/60'
  const noProject = !f.project
  // Projects with no mailbox, groups or open tickets (say, board-only ones) fold away.
  const [showQuiet, setShowQuiet] = useState(false)
  const all = projects.data?.items ?? []
  const busy = (p: (typeof all)[number]) => p.mailboxes > 0 || p.open > 0 || f.project === String(p.project_id) || (groups.data?.items ?? []).some((g) => g.project_id === p.project_id)
  const quiet = all.filter((p) => !busy(p))
  const shownProjects = showQuiet ? all : all.filter(busy)
  return (
    <aside className="hidden w-60 shrink-0 flex-col overflow-y-auto border-r border-zinc-200 bg-white/60 p-2 lg:flex dark:border-zinc-800 dark:bg-zinc-900/60" aria-label="Ticket views">
      <button className="btn-primary mb-3 w-full" onClick={onCompose} title="New ticket by email (c)"><PenSquare size={15} />New ticket</button>
      {VIEWS.map((v) => (
        <button key={v.key} title={v.hint} onClick={() => set({ view: v.key === 'inbox' ? '' : v.key, project: '', group: '' })}
          className={`${item} ${noProject && view === v.key ? on : off}`}>
          <v.icon size={15} /><span className="flex-1">{v.label}</span>
          {!!counts?.[v.key] && <span className={`text-xs ${v.key === 'overdue' ? 'rounded bg-red-100 px-1.5 font-medium text-red-700 dark:bg-red-950 dark:text-red-300' : 'text-zinc-500'}`}>{counts[v.key]}</span>}
        </button>
      ))}

      <div className="mb-1 mt-5 flex items-center justify-between px-2">
        <span className="text-[11px] font-semibold uppercase tracking-wide text-zinc-400">Projects</span>
        <Link to="/settings/projects" className="rounded p-0.5 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 dark:hover:bg-zinc-800" title="Manage projects and groups" aria-label="Manage projects and groups"><Settings2 size={13} /></Link>
      </div>
      {shownProjects.map((p) => {
        const gs = (groups.data?.items ?? []).filter((g) => g.project_id === p.project_id)
        const isOpen = !collapsed[p.project_id]
        const here = f.project === String(p.project_id)
        return (
          <div key={p.project_id}>
            <div className={`group flex items-center rounded-md ${here && !f.group ? on : off}`}>
              <button className="rounded p-1 text-zinc-400 hover:text-zinc-700" onClick={() => flip(p.project_id)} aria-label={isOpen ? `Collapse ${p.name}` : `Expand ${p.name}`} aria-expanded={isOpen}>
                {isOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
              </button>
              <button className="flex min-w-0 flex-1 items-center gap-2 py-1.5 pr-2 text-left text-sm" onClick={() => set({ project: String(p.project_id), group: '', view: 'active' })}>
                <span className="h-2.5 w-2.5 shrink-0 rounded-sm" style={{ background: p.color }} />
                <span className="truncate">{p.name}</span>
                {p.open > 0 && <span className="ml-auto text-xs text-zinc-500">{p.open}</span>}
              </button>
            </div>
            {isOpen && (
              <div className="ml-4 border-l border-zinc-200 pl-1.5 dark:border-zinc-800">
                {gs.map((g) => (
                  <button key={g.id} className={`${item} py-1 ${f.group === String(g.id) ? on : off}`} onClick={() => set({ project: String(p.project_id), group: String(g.id), view: 'active' })}>
                    <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: g.color }} /><span className="flex-1 truncate">{g.name}</span>
                    {g.open > 0 && <span className="text-xs text-zinc-500">{g.open}</span>}
                  </button>
                ))}
                <button className={`${item} py-1 ${here && f.group === 'none' ? on : off}`} onClick={() => set({ project: String(p.project_id), group: 'none', view: 'active' })}>
                  <span className="h-2 w-2 shrink-0 rounded-full border border-dashed border-zinc-400" /><span className="flex-1 italic">Ungrouped</span>
                  {p.ungrouped > 0 && <span className="text-xs text-zinc-500">{p.ungrouped}</span>}
                </button>
                <Link to={`/settings/projects?project=${p.project_id}`} className={`${item} py-1 text-xs text-zinc-400 hover:text-brand-600`}><Plus size={12} />Add group</Link>
              </div>
            )}
          </div>
        )
      })}

      {quiet.length > 0 && (
        <button className="mt-1 px-2 py-1 text-left text-xs text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200" onClick={() => setShowQuiet((v) => !v)}>
          {showQuiet ? 'Hide quiet projects' : `${quiet.length} more project${quiet.length === 1 ? '' : 's'} with no tickets`}
        </button>
      )}

      {(views.length > 0 || onSaveView) && <p className="mb-1 mt-5 px-2 text-[11px] font-semibold uppercase tracking-wide text-zinc-400">Saved views</p>}
      {views.map((sv) => (
        <div key={sv.id} className={`group flex items-center rounded-md text-sm ${activeViewId === sv.id ? on : off}`}>
          <button className="flex flex-1 items-center gap-2 truncate px-2 py-1.5 text-left"
            onClick={() => set(Object.fromEntries(FILTER_KEYS.map((k) => [k, sv.params[k] ?? ''])) as Filters)}>
            <Bookmark size={14} className="shrink-0" /><span className="truncate">{sv.name}</span>
          </button>
          <button className="hidden px-1.5 text-zinc-400 hover:text-red-600 group-hover:block" aria-label={`Delete view ${sv.name}`} onClick={() => onDeleteView(sv)}><X size={13} /></button>
        </div>
      ))}
      {onSaveView && (
        <button className="mt-1 flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-brand-600 hover:bg-zinc-100 dark:hover:bg-zinc-800/60" onClick={onSaveView}>
          <BookmarkPlus size={14} />Save current view
        </button>
      )}
    </aside>
  )
}

function CheckList<T extends string>({ title, options, value, onChange, render }: {
  title: string; options: T[]; value: string; onChange: (v: string) => void; render: (o: T) => React.ReactNode
}) {
  const sel = new Set(value ? value.split(',') : [])
  return (
    <fieldset>
      <legend className="label">{title}</legend>
      <div className="space-y-1">
        {options.map((o) => (
          <label key={o} className="flex cursor-pointer items-center gap-2 rounded px-1 py-0.5 text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800">
            <input type="checkbox" checked={sel.has(o)} onChange={(e) => { const n = new Set(sel); if (e.target.checked) n.add(o); else n.delete(o); onChange([...n].join(',')) }} />
            {render(o)}
          </label>
        ))}
      </div>
    </fieldset>
  )
}

function FilterPanel({ f, set, onClose, mailboxes, tags }: { f: Filters; set: (p: Filters) => void; onClose: () => void; mailboxes: Mailbox[]; tags: Tag[] }) {
  const projects = useProjectCounts()
  const groups = useGroups()
  const projGroups = (groups.data?.items ?? []).filter((g) => String(g.project_id) === f.project)
  return (
    <aside className="fixed inset-y-0 right-0 z-40 flex w-80 max-w-[90vw] flex-col border-l border-zinc-200 bg-white shadow-2xl xl:static xl:z-auto xl:w-72 xl:shadow-none dark:border-zinc-800 dark:bg-zinc-900" aria-label="Filters">
      <div className="flex items-center justify-between border-b border-zinc-200 px-4 py-3 dark:border-zinc-800">
        <h2 className="flex items-center gap-2 text-sm font-semibold"><Filter size={14} />Filters</h2>
        <div className="flex items-center gap-1">
          <button className="text-xs text-brand-600 hover:underline" onClick={() => set({ status: '', priority: '', mailbox: '', tag: '', from: '', to: '', unread: '', project: '', group: '' })}>Clear all</button>
          <button className="btn-ghost p-1" onClick={onClose} aria-label="Close filters"><X size={15} /></button>
        </div>
      </div>
      <div className="flex-1 space-y-5 overflow-y-auto px-4 py-4">
        <div>
          <label className="label" htmlFor="flt-project">Project</label>
          <select id="flt-project" className="input py-1.5" value={f.project ?? ''} onChange={(e) => set({ project: e.target.value, group: '' })}>
            <option value="">Any project</option>
            {projects.data?.items.map((p) => <option key={p.project_id} value={p.project_id}>{p.name}</option>)}
          </select>
        </div>
        {f.project && (
          <div>
            <label className="label" htmlFor="flt-group">Group</label>
            <select id="flt-group" className="input py-1.5" value={f.group ?? ''} onChange={(e) => set({ group: e.target.value })}>
              <option value="">Any group</option><option value="none">Ungrouped</option>
              {projGroups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
            </select>
          </div>
        )}
        <CheckList title="Status" options={STATUSES as TicketStatus[]} value={f.status ?? ''} onChange={(v) => set({ status: v })} render={(s) => <StatusPill s={s} />} />
        <CheckList title="Priority" options={PRIORITIES} value={f.priority ?? ''} onChange={(v) => set({ priority: v })} render={(p) => <PriorityBadge p={p} />} />
        <div>
          <label className="label" htmlFor="flt-mailbox">Received in</label>
          <select id="flt-mailbox" className="input py-1.5" value={f.mailbox ?? ''} onChange={(e) => set({ mailbox: e.target.value })}>
            <option value="">Any mailbox</option>
            {mailboxes.map((m) => <option key={m.id} value={m.id}>{m.display_name || m.email}</option>)}
          </select>
        </div>
        <div>
          <label className="label" htmlFor="flt-tag"><TagIcon size={11} className="mr-1 inline" />Tag</label>
          <select id="flt-tag" className="input py-1.5" value={f.tag ?? ''} onChange={(e) => set({ tag: e.target.value })}>
            <option value="">Any tag</option>
            {tags.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
        </div>
        <fieldset>
          <legend className="label">Created</legend>
          <div className="grid grid-cols-2 gap-2">
            <input type="date" className="input py-1.5 text-sm" aria-label="Created from" value={f.from ?? ''} onChange={(e) => set({ from: e.target.value })} />
            <input type="date" className="input py-1.5 text-sm" aria-label="Created to" value={f.to ?? ''} onChange={(e) => set({ to: e.target.value })} />
          </div>
        </fieldset>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.unread === '1'} onChange={(e) => set({ unread: e.target.checked ? '1' : '' })} />Unread only</label>
        <p className="text-xs text-zinc-500">Picking statuses here overrides the view on the left. Save a combination as a view from the left panel.</p>
      </div>
    </aside>
  )
}

function ActiveChips({ f, set, tags, mailboxes }: { f: Filters; set: (p: Filters) => void; tags: Tag[]; mailboxes: Mailbox[] }) {
  const chips: [string, string, Filters][] = []
  if (f.status) chips.push(['status', 'Status: ' + f.status.split(',').map((s) => STATUS_LABEL[s as TicketStatus] ?? s).join(', '), { status: '' }])
  if (f.priority) chips.push(['priority', 'Priority: ' + f.priority.split(',').map((p) => PRIORITY_LABEL[p as keyof typeof PRIORITY_LABEL] ?? p).join(', '), { priority: '' }])
  if (f.mailbox) chips.push(['mailbox', 'Mailbox: ' + (mailboxes.find((m) => String(m.id) === f.mailbox)?.email ?? f.mailbox), { mailbox: '' }])
  if (f.tag) chips.push(['tag', 'Tag: ' + (tags.find((t) => String(t.id) === f.tag)?.name ?? f.tag), { tag: '' }])
  if (f.from || f.to) chips.push(['date', `Created ${f.from || '…'} → ${f.to || '…'}`, { from: '', to: '' }])
  if (f.unread) chips.push(['unread', 'Unread', { unread: '' }])
  if (f.q) chips.push(['q', `“${f.q}”`, { q: '' }])
  if (!chips.length) return null
  return (
    <div className="mt-2 flex flex-wrap gap-1.5">
      {chips.map(([k, label, clear]) => (
        <span key={k} className="inline-flex items-center gap-1 rounded-full bg-zinc-100 py-0.5 pl-2.5 pr-1 text-xs text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
          {label}<button className="rounded-full p-0.5 hover:bg-zinc-200 dark:hover:bg-zinc-700" onClick={() => set(clear)} aria-label={`Remove ${label}`}><X size={11} /></button>
        </span>
      ))}
    </div>
  )
}

