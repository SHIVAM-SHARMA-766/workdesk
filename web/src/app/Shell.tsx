import { BrandMark } from '../components/Brand'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Bell, ChevronRight, ChevronsUpDown, CircleUser, Keyboard, LogOut, Menu, ShieldCheck, PanelLeftClose, PanelLeftOpen, Plus, Search, X } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom'
import { useMe } from '../auth/useMe'
import { RunningTimer } from '../components/Timer'
import { get, post } from '../lib/api'
import { cachedZone, getLocale, setLocale, setTimeZone } from '../lib/format'
import { TopBar } from './TopBar'
import { useNav } from './nav'
import { useUnreadNotifications } from '../pages/Notifications'
import { ROLE_LABEL, useAccess } from '../lib/access'
import { StatusChooser, StatusDot } from '../components/Availability'
import { Popover } from '../pages/tickets/shared'

const COLLAPSE_KEY = 'wd.sidebar.collapsed'

// Badges shown on nav items: a count when the sidebar is open, a dot when it is collapsed.
// The workspace's name for the sidebar and the phone header.
function useOrgName(): string {
  const org = useQuery({ queryKey: ['settings'], queryFn: () => get<{ org_name: string; locale?: string }>('/api/settings'), staleTime: 300_000 })
  return org.data?.org_name?.trim() || 'workdesk'
}

// The workspace's date format and time zone. When either differs from what
// the page was drawn with, the page re-renders (the Outlet is keyed by them)
// so every date and day count follows. Only the Shell calls this.
function useWorkspaceLocale(): string {
  const org = useQuery({ queryKey: ['settings'], queryFn: () => get<{ org_name: string; locale?: string; timezone?: string }>('/api/settings'), staleTime: 300_000 })
  const [key, setKey] = useState(() => `${getLocale()}|${cachedZone()}`)
  const wanted = org.data?.locale
  const zone = org.data?.timezone
  useEffect(() => {
    if (wanted === undefined) return
    setLocale(wanted)
    setTimeZone(zone ?? '')
    setKey(`${wanted}|${zone ?? ''}`)
  }, [wanted, zone])
  return key
}

function useNavBadges(): Record<string, { count: number; urgent: boolean }> {
  const { can } = useAccess()
  const counts = useQuery({
    queryKey: ['ticket-counts'],
    queryFn: () => get<Record<string, number>>('/api/tickets/counts'),
    refetchInterval: 60_000,
    enabled: can('tickets'),
  })
  // Tickets waiting on me or on anyone (unowned), not the whole team's inbox.
  return { '/tickets': { count: counts.data?.attention ?? 0, urgent: (counts.data?.attention_overdue ?? 0) > 0 } }
}

// Hover label for icon-only items in the collapsed rail.
function Tip({ show, children }: { show: boolean; children: ReactNode }) {
  if (!show) return null
  return (
    <span role="tooltip"
      className="pointer-events-none absolute left-full top-1/2 z-50 ml-3 -translate-y-1/2 whitespace-nowrap rounded-md bg-zinc-900 px-2 py-1 text-xs font-medium text-white opacity-0 shadow-lg transition-opacity delay-150 group-hover:opacity-100 group-focus-visible:opacity-100">
      {children}
    </span>
  )
}

// Your own things live under your name: availability, profile, security,
// shortcuts and signing out. Workspace settings stay in Settings. Signing out
// is never one click away from a misclick (the collapsed rail used to do it).
function AccountMenu({ collapsed: c, onLogout, onNavigate }: { collapsed: boolean; onLogout: () => void; onNavigate?: () => void }) {
  const { data: me } = useMe()
  const [statusOpen, setStatusOpen] = useState(false)
  const email = me?.user?.email ?? ''
  const name = me?.user?.name || email
  const away = !!me?.user?.away
  const avatar = (
    <span className="relative flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-brand-600 text-xs font-semibold uppercase text-white">
      {(name || email).charAt(0) || '?'}<StatusDot away={away} />
    </span>
  )
  const row = 'flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-left text-sm text-zinc-700 hover:bg-zinc-100'
  const go = (close: () => void) => () => { close(); setStatusOpen(false); onNavigate?.() }
  return (
    <Popover width="w-64" button={(open, toggle) => (
      <button onClick={() => { setStatusOpen(false); toggle() }} aria-haspopup="menu" aria-expanded={open} aria-label={`Your account: ${name}`} data-testid="account-menu"
        className={`group relative flex items-center rounded-lg transition-colors hover:bg-zinc-200/70 ${open ? 'bg-zinc-200/70' : ''} ${c ? 'h-10 w-10 justify-center' : 'w-full gap-2 px-1.5 py-1.5 text-left'}`}>
        {avatar}
        {!c && (
          <span className="min-w-0 flex-1 leading-tight">
            <span className="block truncate text-xs font-medium text-zinc-800">{name}</span>
            <span className="block truncate text-[11px] text-zinc-500">{away ? <span className="text-amber-700">Away</span> : 'Available'} · {me?.user ? ROLE_LABEL[me.user.role] : ''}</span>
          </span>
        )}
        {!c && <ChevronsUpDown size={14} className="shrink-0 text-zinc-400" />}
        <Tip show={c && !open}>{name}</Tip>
      </button>
    )}>
      {(close) => (
        <div role="menu" aria-label="Your account">
          <div className="flex items-center gap-2.5 border-b border-zinc-100 px-2.5 pb-2.5 pt-2">
            {avatar}
            <div className="min-w-0 leading-tight">
              <p className="truncate text-sm font-medium">{name}</p>
              <p className="truncate text-xs text-zinc-500" title={email}>{email}</p>
            </div>
          </div>
          <div className="py-1">
            <button role="menuitem" className={row} onClick={() => setStatusOpen(!statusOpen)} aria-expanded={statusOpen}>
              <span className={`mx-1 h-2 w-2 rounded-full ${away ? 'bg-amber-400' : 'bg-emerald-500'}`} />
              <span className="flex-1">{away ? 'Away' : 'Available'}</span>
              <span className="text-xs text-zinc-400">Change</span>
              <ChevronRight size={14} className={`text-zinc-400 transition-transform ${statusOpen ? 'rotate-90' : ''}`} />
            </button>
            {statusOpen && me?.user && <div className="px-1"><StatusChooser away={me.user.away} until={me.user.away_until} onDone={() => setStatusOpen(false)} /></div>}
          </div>
          <div className="border-t border-zinc-100 py-1">
            <Link role="menuitem" to="/settings/profile" className={row} onClick={go(close)}><CircleUser size={16} className="text-zinc-500" />Profile</Link>
            <Link role="menuitem" to="/settings/security" className={row} onClick={go(close)}><ShieldCheck size={16} className="text-zinc-500" />Security</Link>
            <Link role="menuitem" to="/settings/shortcuts" className={row} onClick={go(close)}><Keyboard size={16} className="text-zinc-500" />Keyboard shortcuts</Link>
          </div>
          <div className="border-t border-zinc-100 pt-1">
            <button role="menuitem" className={row} onClick={() => { close(); onLogout() }}><LogOut size={16} className="text-zinc-500" />Sign out</button>
          </div>
        </div>
      )}
    </Popover>
  )
}

function Sidebar({ collapsed, mobile, onToggle, onClose, onLogout }: {
  collapsed: boolean; mobile?: boolean
  onToggle?: () => void; onClose?: () => void; onLogout: () => void
}) {
  const badges = useNavBadges()
  const c = collapsed && !mobile
  const { nav } = useNav()
  const orgName = useOrgName()
  const item = 'group relative flex items-center rounded-lg text-sm transition-colors'
  const idle = 'text-zinc-600 hover:bg-zinc-200/70 hover:text-zinc-900'

  return (
    <>
      <div className={`flex h-14 shrink-0 items-center gap-2.5 ${c ? 'justify-center' : 'px-4'}`}>
        <BrandMark className="h-7 w-7" />
        {!c && <span className="truncate text-[15px] font-semibold tracking-tight" title={orgName}>{orgName}</span>}
        {mobile && <button className="btn-ghost ml-auto p-1.5" onClick={onClose} aria-label="Close menu"><X size={18} /></button>}
      </div>

      <nav className={`flex-1 space-y-1 ${c ? 'flex flex-col items-center' : 'overflow-y-auto px-3'}`} aria-label="Main">
        {nav.map((n) => {
          const b = badges[n.to]
          const tone = b?.urgent ? 'bg-red-500' : 'bg-brand-500'
          return (
            <NavLink key={n.to} to={n.to} end={n.to === '/'} aria-label={c ? n.label : undefined}
              className={({ isActive }) => `${item} ${c ? 'h-10 w-10 justify-center' : 'gap-3 px-2.5 py-2'} ${isActive
                ? 'bg-zinc-200 font-medium text-zinc-900 ring-1 ring-zinc-300/70'
                : idle}`}>
              <span className="relative flex">
                <n.icon size={18} />
                {c && !!b?.count && <span className={`absolute -right-1 -top-1 h-2.5 w-2.5 rounded-full ring-2 ring-zinc-100 ${tone}`} />}
              </span>
              {!c && <span className="flex-1 truncate">{n.label}</span>}
              {!c && !!b?.count && (
                <span className={`min-w-5 rounded-full px-1.5 text-center text-[11px] font-semibold leading-5 text-white ${tone}`}
                  title={`${b.count} ticket${b.count === 1 ? '' : 's'} waiting on you or unassigned${b.urgent ? ', some overdue' : ''}`}>{b.count > 99 ? '99+' : b.count}</span>
              )}
              <Tip show={c}>{n.label}{b?.count ? ` · ${b.count}` : ''}</Tip>
            </NavLink>
          )
        })}
      </nav>

      <RunningTimer mini={c} />

      <div className={`shrink-0 space-y-1 border-t border-zinc-200 py-2 ${c ? 'flex flex-col items-center' : 'px-3'} ${mobile ? 'pb-[max(0.5rem,env(safe-area-inset-bottom))]' : ''}`}>
        <AccountMenu collapsed={c} onLogout={onLogout} onNavigate={onClose} />
        {!mobile && (
          <button onClick={onToggle} aria-label={c ? 'Expand sidebar' : 'Collapse sidebar'} aria-expanded={!c}
            className={`${item} ${idle} ${c ? 'h-10 w-10 justify-center' : 'w-full gap-3 px-2.5 py-2'}`}>
            {c ? <PanelLeftOpen size={18} /> : <PanelLeftClose size={18} />}
            {!c && <span className="flex-1 text-left">Collapse</span>}
            {!c && <kbd className="rounded bg-zinc-200/70 px-1.5 text-[10px] text-zinc-500">[</kbd>}
            <Tip show={c}>Expand <kbd className="ml-1 text-zinc-400">[</kbd></Tip>
          </button>
        )}
      </div>
    </>
  )
}

function isTyping(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null
  return !!el && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName))
}

export function Shell() {
  const badges = useNavBadges()
  const { mobile } = useNav()
  const unread = useUnreadNotifications().data ?? 0
  const orgName = useOrgName()
  const localeKey = useWorkspaceLocale()
  const qc = useQueryClient()
  const location = useLocation()
  const [menuOpen, setMenuOpen] = useState(false)
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem(COLLAPSE_KEY) === '1')
  const logout = useMutation({
    mutationFn: () => post('/api/auth/logout'),
    onSuccess: () => qc.clear(),
    onSettled: () => qc.invalidateQueries({ queryKey: ['me'] }),
  })
  const toggle = () => setCollapsed((v) => { localStorage.setItem(COLLAPSE_KEY, v ? '0' : '1'); return !v })

  // Close the mobile menu whenever the route changes.
  useEffect(() => { setMenuOpen(false) }, [location.pathname, location.search])
  // "[" toggles the sidebar, like Linear and Freshdesk.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '[' || e.ctrlKey || e.metaKey || e.altKey || isTyping(e.target)) return
      if (document.querySelector('.excalidraw')) return // canvas uses "[" itself
      e.preventDefault(); toggle()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const navigate = useNavigate()
  const headerSearch = useRef<HTMLInputElement>(null)
  // Ctrl+K: jump to the header search (or the search page on phones). No popup.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        if (window.location.pathname === '/search') return // the page focuses its own box
        if (headerSearch.current && headerSearch.current.offsetParent) headerSearch.current.focus()
        else navigate('/search')
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [navigate])

  return (
    <div className="flex h-full flex-col md:flex-row">
      {/* Desktop sidebar: full or icon rail */}
      <aside className={`hidden shrink-0 flex-col border-r border-zinc-200 bg-zinc-100 transition-[width] duration-200 md:flex ${collapsed ? 'w-16' : 'w-60'}`}>
        <Sidebar collapsed={collapsed} onToggle={toggle} onLogout={() => logout.mutate()} />
      </aside>

      {/* Mobile top bar */}
      <header className="flex h-12 shrink-0 items-center gap-1 border-b border-zinc-200 bg-white px-2 pt-[env(safe-area-inset-top)] md:hidden">
        <span className="ml-1.5"><BrandMark className="h-5 w-5" /></span>
        <span className="min-w-0 truncate font-semibold tracking-tight">{orgName}</span>
        <div className="ml-auto"><RunningTimer compact /></div>
        <Link to="/search" className="btn-ghost p-2" aria-label="Search"><Search size={20} /></Link>
        <Link to="/tickets/new" className="btn-ghost p-2" aria-label="New ticket"><Plus size={20} /></Link>
      </header>

      {/* Mobile slide-over menu */}
      {menuOpen && (
        <div className="fixed inset-0 z-50 flex md:hidden" role="dialog" aria-modal="true" aria-label="Menu">
          <div className="absolute inset-0 bg-black/40" onClick={() => setMenuOpen(false)} />
          <aside className="relative flex w-72 max-w-[85vw] flex-col bg-zinc-100 pt-[env(safe-area-inset-top)] shadow-2xl">
            <Sidebar collapsed={false} mobile onClose={() => setMenuOpen(false)} onLogout={() => logout.mutate()} />
          </aside>
        </div>
      )}

      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <TopBar searchRef={headerSearch} />
        <main className="min-h-0 min-w-0 flex-1 overflow-y-auto">
          <Outlet key={localeKey} />
        </main>
      </div>

      {/* Mobile bottom tabs */}
      <nav className="grid shrink-0 border-t border-zinc-200 bg-white pb-[env(safe-area-inset-bottom)] md:hidden" aria-label="Primary" style={{ gridTemplateColumns: `repeat(${mobile.length + 2}, minmax(0, 1fr))` }}>
        {mobile.map((n) => (
          <NavLink key={n.to} to={n.to} end={n.to === '/'}
            className={({ isActive }) => `flex flex-col items-center gap-0.5 py-1.5 text-[10px] ${isActive ? 'text-brand-600' : 'text-zinc-500'}`}>
            <span className="relative flex">
              <n.icon size={20} />
              {!!badges[n.to]?.count && <span className={`absolute -right-1 -top-0.5 h-2.5 w-2.5 rounded-full ring-2 ring-white ${badges[n.to].urgent ? 'bg-red-500' : 'bg-brand-500'}`} />}
            </span>{n.short}
          </NavLink>
        ))}
        <NavLink to="/notifications" className={({ isActive }) => `flex flex-col items-center gap-0.5 py-1.5 text-[10px] ${isActive ? 'text-brand-600' : 'text-zinc-500'}`}>
          <span className="relative flex">
            <Bell size={20} />
            {unread > 0 && <span className="absolute -right-1.5 -top-1 min-w-4 rounded-full bg-red-500 px-1 text-center text-[9px] font-semibold leading-4 text-white ring-2 ring-white">{unread > 99 ? '99+' : unread}</span>}
          </span>Notifications
        </NavLink>
        <button className={`flex flex-col items-center gap-0.5 py-1.5 text-[10px] ${menuOpen ? 'text-brand-600' : 'text-zinc-500'}`} onClick={() => setMenuOpen(true)} aria-label="More: the full menu" aria-expanded={menuOpen}>
          <Menu size={20} />More
        </button>
      </nav>

    </div>
  )
}
