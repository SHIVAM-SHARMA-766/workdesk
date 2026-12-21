import { useMutation, useQuery } from '@tanstack/react-query'
import { BookOpen, CalendarDays, ChevronDown, KanbanSquare, PenTool, Phone, Plus, Search, Ticket } from 'lucide-react'
import { useState, type RefObject } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { keyCaps } from '../lib/keys'
import { get, post } from '../lib/api'
import type { KBSpace } from '../lib/types'
import { useAccess } from '../lib/access'
import { Popover } from '../pages/tickets/shared'
import { NotificationBell } from '../pages/Notifications'
import { fmtDateTime } from '../lib/format'

// Global header (desktop): search everything and create anything, like
// Freshdesk's top bar. Search goes to the /search page; nothing pops up.
export function TopBar({ searchRef }: { searchRef: RefObject<HTMLInputElement | null> }) {
  const navigate = useNavigate()
  const location = useLocation()
  const [q, setQ] = useState('')
  // The search page has its own big box; the bar stays for the bell and New.
  const onSearch = location.pathname === '/search'
  return (
    <header className="hidden h-12 shrink-0 items-center gap-3 border-b border-zinc-200 bg-white px-4 md:flex">
      {!onSearch && <form className="relative w-full max-w-md" role="search" onSubmit={(e) => { e.preventDefault(); navigate(q.trim() ? `/search?q=${encodeURIComponent(q.trim())}` : '/search'); setQ('') }}>
        <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-zinc-400" />
        <input ref={searchRef} className="input h-8 bg-zinc-50 py-1 pl-9 pr-16 text-sm" placeholder="Search tickets, tasks, pages, contacts…"
          aria-label="Search everything" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape') { setQ(''); e.currentTarget.blur() } }} />
        <span className="pointer-events-none absolute right-2 top-1/2 flex -translate-y-1/2 gap-0.5">{keyCaps(['Ctrl', 'K']).map((k) => <kbd key={k} className="kbd">{k}</kbd>)}</span>
      </form>}
      <div className="ml-auto flex items-center gap-2"><NotificationBell /><NewMenuIfAllowed /></div>
    </header>
  )
}

function NewMenuIfAllowed() {
  const { readOnly } = useAccess()
  return readOnly ? null : <NewMenu />
}

export function NewMenu() {
  const navigate = useNavigate()
  const { can, allows } = useAccess()
  const spaces = useQuery({ queryKey: ['kb-spaces'], queryFn: () => get<{ items: KBSpace[] }>('/api/kb/spaces'), enabled: can('kb') })
  const stamp = () => fmtDateTime(new Date(), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
  const page = useMutation({
    mutationFn: () => {
      const space = spaces.data?.items.find((s) => s.kind === 'normal')
      return post<{ id: number }>('/api/kb/pages', { space_id: space?.id, title: `Untitled ${stamp()}` })
    },
    onSuccess: (p) => navigate(`/kb/${p.id}?edit=1`),
  })
  const drawing = useMutation({
    mutationFn: () => post<{ id: number }>('/api/drawings', { title: `Drawing ${stamp()}`, mode: 'sketch' }),
    onSuccess: (d) => navigate(`/canvas/${d.id}`),
  })
  const today = useMutation({ mutationFn: () => get<{ id: number }>('/api/kb/daily'), onSuccess: (p) => navigate(`/kb/${p.id}`) })
  const item = 'flex w-full items-center gap-2.5 rounded px-2 py-2 text-left text-sm hover:bg-zinc-100'
  return (
    <Popover align="right" width="w-60" button={(open, toggle) => (
      <button className={`btn-primary h-8 py-1 ${open ? 'ring-2 ring-brand-300' : ''}`} onClick={toggle} aria-haspopup="menu" aria-expanded={open}>
        <Plus size={15} />New<ChevronDown size={13} className="opacity-70" />
      </button>
    )}>
      {(close) => (
        <div role="menu">
          {allows('reply') && <button role="menuitem" className={item} onClick={() => { close(); navigate('/tickets/new') }}><Ticket size={15} className="text-zinc-500" />Ticket (send an email)</button>}
          {can('tickets') && <button role="menuitem" className={item} onClick={() => { close(); navigate('/tickets/new?mode=log') }}><Phone size={15} className="text-zinc-500" />Ticket (log a call or visit)</button>}
          {can('boards') && <button role="menuitem" className={item} onClick={() => { close(); navigate('/boards') }}><KanbanSquare size={15} className="text-zinc-500" />Board task</button>}
          {can('kb') && <button role="menuitem" className={item} disabled={page.isPending} onClick={() => { close(); page.mutate() }}><BookOpen size={15} className="text-zinc-500" />Knowledge page</button>}
          {can('canvas') && <button role="menuitem" className={item} disabled={drawing.isPending} onClick={() => { close(); drawing.mutate() }}><PenTool size={15} className="text-zinc-500" />Drawing</button>}
          {can('journal') && <button role="menuitem" className={item} onClick={() => { close(); today.mutate() }}><CalendarDays size={15} className="text-zinc-500" />Today's log</button>}
        </div>
      )}
    </Popover>
  )
}
