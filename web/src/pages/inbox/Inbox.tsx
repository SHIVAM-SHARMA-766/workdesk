import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { AlertCircle, Archive, Bell, Clock, Inbox as InboxIcon, Layers, Mail, RefreshCw, Search, ShieldOff } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { get, post } from '../../lib/api'
import { initials, relTime } from '../../lib/format'
import type { Mailbox, Ticket } from '../../lib/types'
import { TicketView } from './TicketView'

const VIEWS = [
  { key: 'inbox', label: 'Inbox', icon: InboxIcon },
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
  const selected = Number(params.get('t')) || null
  const [search, setSearch] = useState(q)

  const set = (patch: Record<string, string | null>) => {
    const next = new URLSearchParams(params)
    for (const [k, v] of Object.entries(patch)) v ? next.set(k, v) : next.delete(k)
    setParams(next, { replace: true })
  }

  const mailboxes = useQuery({ queryKey: ['mailboxes'], queryFn: () => get<{ items: Mailbox[] }>('/api/mailboxes') })
  const counts = useQuery({
    queryKey: ['ticket-counts'],
    queryFn: () => get<Record<string, number>>('/api/tickets/counts'),
    refetchInterval: 60_000,
  })
  const list = useInfiniteQuery({
    queryKey: ['tickets', view, mailbox, q],
    queryFn: ({ pageParam }) => {
      const sp = new URLSearchParams({ view })
      if (mailbox) sp.set('mailbox', mailbox)
      if (q) sp.set('q', q)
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
    <div className="flex h-full">
      {/* Folders */}
      <div className="flex w-52 shrink-0 flex-col border-r border-zinc-200 bg-white/50 p-2 dark:border-zinc-800 dark:bg-zinc-900/50">
        {VIEWS.map((v) => (
          <button key={v.key} onClick={() => set({ view: v.key === 'inbox' ? null : v.key, t: null })}
            className={`flex items-center gap-2 rounded-md px-2 py-1.5 text-sm ${view === v.key
              ? 'bg-zinc-200/70 font-medium dark:bg-zinc-800' : 'text-zinc-600 hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-800/60'}`}>
            <v.icon size={15} />
            <span className="flex-1 text-left">{v.label}</span>
            {!!counts.data?.[v.key] && <span className="text-xs text-zinc-500">{counts.data[v.key]}</span>}
          </button>
        ))}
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
        <Link to="/settings#mailboxes" className="mt-1 px-2 py-1 text-xs text-brand-600 hover:underline">Manage mailboxes</Link>
      </div>

      {/* List */}
      <div className="flex w-96 shrink-0 flex-col border-r border-zinc-200 dark:border-zinc-800">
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
          <Link to="/settings#mailboxes" className="border-b border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
            {failing.map((m) => m.email).join(', ')}: sync failing. Check the app password.
          </Link>
        )}
        <div className="flex-1 overflow-y-auto">
          {noMailboxes && (
            <div className="p-6 text-center text-sm text-zinc-500">
              No mailboxes yet. <Link className="text-brand-600 hover:underline" to="/settings#mailboxes">Connect a Gmail account</Link>.
            </div>
          )}
          {list.isSuccess && tickets.length === 0 && !noMailboxes && <p className="p-6 text-center text-sm text-zinc-500">Nothing here.</p>}
          {tickets.map((t) => (
            <button key={t.id} onClick={() => set({ t: String(t.id) })}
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

      {/* Detail */}
      <div className="min-w-0 flex-1">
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
