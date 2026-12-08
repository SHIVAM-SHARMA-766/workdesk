import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertCircle, AlarmClock, Archive, Bell, Bookmark, BookmarkPlus, Clock, Inbox as InboxIcon, Layers, Mail, PenSquare, RefreshCw, Search, ShieldOff, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { del, get, post } from '../../lib/api'
import { initials, relTime, slaClass, slaLabel } from '../../lib/format'
import type { Mailbox, SavedView, Ticket } from '../../lib/types'
import { ComposeDialog } from './ComposeDialog'
import { TicketView } from './TicketView'

const VIEWS = [
  { key: 'inbox', label: 'Inbox', icon: InboxIcon },
  { key: 'overdue', label: 'Overdue', icon: AlarmClock },
  { key: 'pending', label: 'Waiting on them', icon: Clock },
  { key: 'snoozed', label: 'Snoozed', icon: Bell },
  { key: 'updates', label: 'Updates', icon: Layers },
  { key: 'resolved', label: 'Resolved', icon: Archive },
  { key: 'all', label: 'All', icon: Mail },
  { key: 'spam', label: 'Spam', icon: ShieldOff },
] as const

export function Inbox() {
  const [params, setParams] = useSearchParams()
  const view = params.get('view') ?? 'inbox'
  const mailbox = params.get('mailbox') ?? ''
  const q = params.get('q') ?? ''
  const tag = params.get('tag') ?? ''
  const selected = Number(params.get('t')) || null
  const [search, setSearch] = useState(q)
  const [composing, setComposing] = useState(false)

  const set = (patch: Record<string, string | null>) => {
    const next = new URLSearchParams(params)
    for (const [k, v] of Object.entries(patch)) v ? next.set(k, v) : next.delete(k)
    setParams(next, { replace: true })
  }

  const qc = useQueryClient()
  const views = useQuery({ queryKey: ['saved-views'], queryFn: () => get<{ items: SavedView[] }>('/api/saved-views') })
  const saveView = useMutation({
    mutationFn: (name: string) => post('/api/saved-views', { name, params: { view, mailbox, q, tag } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['saved-views'] }),
  })
  const deleteView = useMutation({
    mutationFn: (id: number) => del(`/api/saved-views/${id}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['saved-views'] }),
  })
  const filtered = view !== 'inbox' || !!mailbox || !!q || !!tag
  const activeView = views.data?.items.find((v) =>
    (v.params.view ?? 'inbox') === view && (v.params.mailbox ?? '') === mailbox && (v.params.q ?? '') === q && (v.params.tag ?? '') === tag)

  const mailboxes = useQuery({ queryKey: ['mailboxes'], queryFn: () => get<{ items: Mailbox[] }>('/api/mailboxes') })
  const counts = useQuery({
    queryKey: ['ticket-counts'],
    queryFn: () => get<Record<string, number>>('/api/tickets/counts'),
    refetchInterval: 60_000,
  })
  const list = useInfiniteQuery({
    queryKey: ['tickets', view, mailbox, q, tag],
    queryFn: ({ pageParam }) => {
      const sp = new URLSearchParams({ view })
      if (mailbox) sp.set('mailbox', mailbox)
      if (q) sp.set('q', q)
      if (tag) sp.set('tag', tag)
      if (pageParam) sp.set('cursor', pageParam)
      return get<{ items: Ticket[]; next_cursor?: string }>(`/api/tickets?${sp}`)
    },
    initialPageParam: '',
    getNextPageParam: (last) => last.next_cursor || undefined,
    refetchInterval: 60_000,
  })
  const tickets = useMemo(() => list.data?.pages.flatMap((p) => p.items) ?? [], [list.data])

  // j/k move through the list, / focuses search.
  const searchRef = useRef<HTMLInputElement>(null)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement
      if (t.closest('input, textarea, select, [contenteditable]') || e.metaKey || e.ctrlKey || e.altKey) return
      if (e.key === '/') {
        e.preventDefault()
        searchRef.current?.focus()
        return
      }
      if (e.key === 'c') {
        e.preventDefault()
        setComposing(true)
        return
      }
      if (e.key !== 'j' && e.key !== 'k') return
      if (!tickets.length) return
      const idx = tickets.findIndex((x) => x.id === selected)
      const next = e.key === 'j' ? Math.min(idx + 1, tickets.length - 1) : Math.max(idx - 1, 0)
      set({ t: String(tickets[idx === -1 ? 0 : next].id) })
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const noMailboxes = mailboxes.data && mailboxes.data.items.length === 0
  const failing = mailboxes.data?.items.filter((m) => m.enabled && m.last_error) ?? []

  return (
    <div className="relative flex h-full">
      {/* Folders (desktop) */}
      <div className="hidden w-52 shrink-0 flex-col border-r border-zinc-200 bg-white/50 p-2 md:flex dark:border-zinc-800 dark:bg-zinc-900/50">
        <button className="btn-primary mb-3 w-full" onClick={() => setComposing(true)} title="New email (c)">
          <PenSquare size={15} />New email
        </button>
        {VIEWS.map((v) => (
          <button key={v.key} onClick={() => set({ view: v.key === 'inbox' ? null : v.key, t: null })}
            className={`flex items-center gap-2 rounded-md px-2 py-1.5 text-sm ${view === v.key
              ? 'bg-zinc-200/70 font-medium dark:bg-zinc-800' : 'text-zinc-600 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800/60'}`}>
            <v.icon size={15} />
            <span className="flex-1 text-left">{v.label}</span>
            {!!counts.data?.[v.key] && (
              <span className={`text-xs ${v.key === 'overdue' ? 'rounded bg-red-100 px-1.5 font-medium text-red-700 dark:bg-red-950 dark:text-red-300' : 'text-zinc-500'}`}>
                {counts.data[v.key]}
              </span>
            )}
          </button>
        ))}
        {(views.data?.items.length ?? 0) > 0 && <p className="mb-1 mt-5 px-2 text-[11px] font-medium uppercase tracking-wide text-zinc-400">Saved views</p>}
        {views.data?.items.map((sv) => (
          <div key={sv.id} className={`group flex items-center rounded-md text-sm ${activeView?.id === sv.id ? 'bg-zinc-200/70 font-medium dark:bg-zinc-800' : 'text-zinc-600 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800/60'}`}>
            <button className="flex flex-1 items-center gap-2 truncate px-2 py-1.5 text-left"
              onClick={() => { setSearch(sv.params.q ?? ''); set({ view: sv.params.view === 'inbox' ? null : sv.params.view ?? null, mailbox: sv.params.mailbox ?? null, q: sv.params.q ?? null, tag: sv.params.tag ?? null, t: null }) }}>
              <Bookmark size={14} className="shrink-0" /><span className="truncate">{sv.name}</span>
            </button>
            <button className="hidden px-1.5 text-zinc-400 hover:text-red-600 group-hover:block" aria-label={`Delete view ${sv.name}`}
              onClick={() => confirm(`Delete saved view "${sv.name}"?`) && deleteView.mutate(sv.id)}><X size={13} /></button>
          </div>
        ))}
        {filtered && !activeView && (
          <button className="mt-1 flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs text-brand-600 hover:bg-zinc-100 dark:hover:bg-zinc-800/60"
            onClick={() => { const n = prompt('Name this view'); if (n?.trim()) saveView.mutate(n.trim()) }}>
            <BookmarkPlus size={14} />Save current view
          </button>
        )}
        <p className="mb-1 mt-5 px-2 text-[11px] font-medium uppercase tracking-wide text-zinc-400">Mailboxes</p>
        <button onClick={() => set({ mailbox: null, t: null })}
          className={`rounded-md px-2 py-1 text-left text-sm ${!mailbox ? 'font-medium' : 'text-zinc-600 dark:text-zinc-400'}`}>All mailboxes</button>
        {mailboxes.data?.items.map((m) => (
          <button key={m.id} onClick={() => set({ mailbox: String(m.id), t: null })} title={m.last_error || m.email}
            className={`flex items-center gap-2 truncate rounded-md px-2 py-1 text-left text-sm ${mailbox === String(m.id) ? 'font-medium' : 'text-zinc-600 dark:text-zinc-400'}`}>
            <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: m.color }} />
            <span className="truncate">{m.display_name || m.email}</span>
            {m.last_error && <AlertCircle size={13} className="ml-auto shrink-0 text-red-500" />}
          </button>
        ))}
        <Link to="/settings/mailboxes" className="mt-1 px-2 py-1 text-xs text-brand-600 hover:underline">Manage mailboxes</Link>
      </div>

      {/* List: full width on phones, hidden while a conversation is open there */}
      <div className={`${selected ? 'hidden md:flex' : 'flex'} w-full shrink-0 flex-col border-r border-zinc-200 md:w-80 lg:w-96 dark:border-zinc-800`}>
        {/* Folder chips (phones) */}
        <div className="flex gap-1.5 overflow-x-auto border-b border-zinc-200 px-2 py-2 md:hidden dark:border-zinc-800">
          {VIEWS.map((v) => (
            <button key={v.key} onClick={() => set({ view: v.key === 'inbox' ? null : v.key, t: null })}
              className={`flex shrink-0 items-center gap-1 rounded-full border px-3 py-1 text-xs ${view === v.key ? 'border-brand-500 bg-brand-50 font-medium text-brand-700 dark:bg-brand-500/15 dark:text-brand-50' : 'border-zinc-200 text-zinc-600 dark:border-zinc-700 dark:text-zinc-300'}`}>
              {v.label}{!!counts.data?.[v.key] && <span className="opacity-70">{counts.data[v.key]}</span>}
            </button>
          ))}
          {views.data?.items.map((sv) => (
            <button key={sv.id} onClick={() => { setSearch(sv.params.q ?? ''); set({ view: sv.params.view === 'inbox' ? null : sv.params.view ?? null, mailbox: sv.params.mailbox ?? null, q: sv.params.q ?? null, tag: sv.params.tag ?? null, t: null }) }}
              className={`flex shrink-0 items-center gap-1 rounded-full border px-3 py-1 text-xs ${activeView?.id === sv.id ? 'border-brand-500 bg-brand-50 text-brand-700 dark:bg-brand-500/15' : 'border-zinc-200 text-zinc-600 dark:border-zinc-700 dark:text-zinc-300'}`}>
              <Bookmark size={11} />{sv.name}
            </button>
          ))}
        </div>
        {(mailboxes.data?.items.length ?? 0) > 1 && (
          <div className="border-b border-zinc-200 px-2 py-1.5 md:hidden dark:border-zinc-800">
            <select className="input py-1 text-xs" value={mailbox} onChange={(e) => set({ mailbox: e.target.value || null, t: null })} aria-label="Mailbox">
              <option value="">All mailboxes</option>
              {mailboxes.data?.items.map((m) => <option key={m.id} value={m.id}>{m.display_name || m.email}</option>)}
            </select>
          </div>
        )}
        <form className="flex items-center gap-2 border-b border-zinc-200 p-2 dark:border-zinc-800"
          onSubmit={(e) => { e.preventDefault(); set({ q: search || null, t: null }) }}>
          <div className="relative flex-1">
            <Search size={14} className="absolute left-2.5 top-2.5 text-zinc-400" />
            <input ref={searchRef} className="input py-1.5 pl-8" placeholder="Search mail  ( / )" value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
          <button type="button" className="btn-ghost p-2" title="Sync now" aria-label="Sync all mailboxes"
            onClick={async () => {
              await Promise.all((mailboxes.data?.items ?? []).filter((m) => m.enabled).map((m) => post(`/api/mailboxes/${m.id}/sync`)))
              setTimeout(() => list.refetch(), 4000)
            }}>
            <RefreshCw size={15} className={list.isFetching ? 'animate-spin' : ''} />
          </button>
        </form>
        {failing.length > 0 && (
          <Link to="/settings/mailboxes" className="border-b border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
            {failing.map((m) => m.email).join(', ')}: sync failing. Check the app password.
          </Link>
        )}
        <div className="flex-1 overflow-y-auto">
          {noMailboxes && (
            <div className="p-6 text-center text-sm text-zinc-500">
              No mailboxes yet. <Link className="text-brand-600 hover:underline" to="/settings/mailboxes">Connect a Gmail account</Link>.
            </div>
          )}
          {list.isSuccess && tickets.length === 0 && !noMailboxes && <p className="p-6 text-center text-sm text-zinc-500">Nothing here.</p>}
          {tickets.map((t) => (
            <button key={t.id} data-ticket={t.id} onClick={() => set({ t: String(t.id) })}
              className={`flex w-full gap-3 border-b border-zinc-100 px-3 py-2.5 text-left dark:border-zinc-800/70 ${selected === t.id
                ? 'bg-brand-50 dark:bg-brand-500/10' : 'hover:bg-zinc-50 dark:hover:bg-zinc-900'}`}>
              <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold text-white"
                style={{ background: t.mailbox_color }} title={t.mailbox_email}>
                {initials(t.requester_name, t.requester_email)}
              </span>
              <span className="min-w-0 flex-1">
                <span className="flex items-baseline gap-2">
                  <span className={`truncate text-sm ${t.unread ? 'font-semibold' : ''}`}>{t.requester_name || t.requester_email}</span>
                  {t.message_count > 1 && <span className="text-xs text-zinc-400">{t.message_count}</span>}
                  <span className="ml-auto shrink-0 text-xs text-zinc-500">{relTime(t.last_message_at)}</span>
                </span>
                <span className={`block truncate text-sm ${t.unread ? 'font-medium' : 'text-zinc-700 dark:text-zinc-300'}`}>
                  {t.priority === 'urgent' && <span className="mr-1 text-red-600">●</span>}
                  {t.priority === 'high' && <span className="mr-1 text-amber-500">●</span>}
                  {t.subject || '(no subject)'}
                </span>
                <span className="block truncate text-xs text-zinc-500">{t.snippet}</span>
                {t.sla_due_at && ['new', 'open'].includes(t.status) && (() => {
                  const s = slaLabel(t.sla_due_at)
                  return s.level !== 'ok' && <span className={`mt-1 inline-block rounded px-1.5 text-[10px] font-medium ${slaClass[s.level]}`}>{s.text}</span>
                })()}
                {t.tags.length > 0 && (
                  <span className="mt-1 flex flex-wrap gap-1">
                    {t.tags.map((g) => (
                      <span key={g.id} className="rounded px-1.5 text-[10px] text-white" style={{ background: g.color }}>{g.name}</span>
                    ))}
                  </span>
                )}
              </span>
            </button>
          ))}
          {list.hasNextPage && (
            <button className="btn-ghost m-2 w-[calc(100%-1rem)]" onClick={() => list.fetchNextPage()} disabled={list.isFetchingNextPage}>
              Load more
            </button>
          )}
        </div>
      </div>

      {/* New email (phones) */}
      {!selected && (
        <button onClick={() => setComposing(true)} aria-label="New email"
          className="absolute bottom-4 right-4 z-10 flex h-14 w-14 items-center justify-center rounded-full bg-brand-600 text-white shadow-lg md:hidden">
          <PenSquare size={22} />
        </button>
      )}

      {composing && (
        <ComposeDialog defaultMailbox={mailbox ? Number(mailbox) : undefined} onClose={() => setComposing(false)}
          onSent={(id) => {
            setComposing(false)
            qc.invalidateQueries({ queryKey: ['tickets'] })
            qc.invalidateQueries({ queryKey: ['ticket-counts'] })
            set({ view: 'pending', t: String(id) })
          }} />
      )}

      {/* Detail: full screen on phones */}
      <div className={`${selected ? 'flex' : 'hidden md:flex'} min-w-0 flex-1 flex-col`}>
        {selected ? (
          <TicketView key={selected} id={selected} onClose={() => set({ t: null })} />
        ) : (
          <div className="flex h-full items-center justify-center text-sm text-zinc-400">
            Select a conversation · <kbd className="mx-1 rounded bg-zinc-100 px-1 dark:bg-zinc-800">j</kbd>/<kbd className="mx-1 rounded bg-zinc-100 px-1 dark:bg-zinc-800">k</kbd> to move
          </div>
        )}
      </div>
    </div>
  )
}
