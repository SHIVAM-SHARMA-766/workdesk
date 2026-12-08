import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { LogOut, Menu, Moon, PanelLeftClose, PanelLeftOpen, Search, Sun, X } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { NavLink, Outlet, useLocation } from 'react-router-dom'
import { useMe } from '../auth/useMe'
import { RunningTimer } from '../components/Timer'
import { get, post } from '../lib/api'
import { useTheme } from '../lib/theme'
import { CommandPalette } from './CommandPalette'
import { MOBILE_TABS, NAV } from './nav'

const COLLAPSE_KEY = 'wd.sidebar.collapsed'

// Badges shown on nav items: a count when the sidebar is open, a dot when it is collapsed.
function useNavBadges(): Record<string, { count: number; urgent: boolean }> {
  const counts = useQuery({
    queryKey: ['ticket-counts'],
    queryFn: () => get<Record<string, number>>('/api/tickets/counts'),
    refetchInterval: 60_000,
  })
  const inbox = counts.data?.inbox ?? 0
  const overdue = counts.data?.overdue ?? 0
  return { '/tickets': { count: inbox, urgent: overdue > 0 } }
}

// Hover label for icon-only items in the collapsed rail.
function Tip({ show, children }: { show: boolean; children: ReactNode }) {
  if (!show) return null
  return (
    <span role="tooltip"
      className="pointer-events-none absolute left-full top-1/2 z-50 ml-3 -translate-y-1/2 whitespace-nowrap rounded-md bg-zinc-900 px-2 py-1 text-xs font-medium text-white opacity-0 shadow-lg transition-opacity delay-150 group-hover:opacity-100 group-focus-visible:opacity-100 dark:bg-zinc-700">
      {children}
    </span>
  )
}

function Sidebar({ collapsed, mobile, onToggle, onClose, onSearch, onLogout }: {
  collapsed: boolean; mobile?: boolean
  onToggle?: () => void; onClose?: () => void; onSearch: () => void; onLogout: () => void
}) {
  const { data: me } = useMe()
  const theme = useTheme()
  const badges = useNavBadges()
  const c = collapsed && !mobile
  const email = me?.user?.email ?? ''
  const item = 'group relative flex items-center rounded-lg text-sm transition-colors'
  const idle = 'text-zinc-600 hover:bg-zinc-200/70 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100'

  return (
    <>
      <div className={`flex h-14 shrink-0 items-center gap-2.5 ${c ? 'justify-center' : 'px-4'}`}>
        <img src="/favicon.svg" alt="" className="h-7 w-7 shrink-0" />
        {!c && <span className="text-[15px] font-semibold tracking-tight">workdesk</span>}
        {mobile && <button className="btn-ghost ml-auto p-1.5" onClick={onClose} aria-label="Close menu"><X size={18} /></button>}
      </div>

      <div className={c ? 'flex justify-center pb-2' : 'px-3 pb-3'}>
        {c ? (
          <button onClick={onSearch} className={`${item} ${idle} h-10 w-10 justify-center`} aria-label="Search">
            <Search size={18} /><Tip show>Search <kbd className="ml-1 text-zinc-400">Ctrl K</kbd></Tip>
          </button>
        ) : (
          <button onClick={onSearch}
            className="flex w-full items-center gap-2 rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 text-left text-sm text-zinc-500 hover:border-zinc-300 dark:border-zinc-700 dark:bg-zinc-900 dark:hover:border-zinc-600">
            <Search size={14} /><span className="flex-1">Search</span>
            <kbd className="hidden rounded bg-zinc-100 px-1.5 text-[10px] md:inline dark:bg-zinc-800">Ctrl K</kbd>
          </button>
        )}
      </div>

      <nav className={`flex-1 space-y-1 ${c ? 'flex flex-col items-center' : 'overflow-y-auto px-3'}`} aria-label="Main">
        {NAV.map((n) => {
          const b = badges[n.to]
          const tone = b?.urgent ? 'bg-red-500' : 'bg-brand-500'
          return (
            <NavLink key={n.to} to={n.to} end={n.to === '/'} aria-label={c ? n.label : undefined}
              className={({ isActive }) => `${item} ${c ? 'h-10 w-10 justify-center' : 'gap-3 px-2.5 py-2'} ${isActive
                ? 'bg-zinc-200 font-medium text-zinc-900 ring-1 ring-zinc-300/70 dark:bg-zinc-800 dark:text-zinc-50 dark:ring-zinc-700'
                : idle}`}>
              <span className="relative flex">
                <n.icon size={18} />
                {c && !!b?.count && <span className={`absolute -right-1 -top-1 h-2.5 w-2.5 rounded-full ring-2 ring-zinc-100 dark:ring-zinc-900 ${tone}`} />}
              </span>
              {!c && <span className="flex-1 truncate">{n.label}</span>}
              {!c && !!b?.count && (
                <span className={`min-w-5 rounded-full px-1.5 text-center text-[11px] font-semibold leading-5 text-white ${tone}`}>{b.count > 99 ? '99+' : b.count}</span>
              )}
              <Tip show={c}>{n.label}{b?.count ? ` · ${b.count}` : ''}</Tip>
            </NavLink>
          )
        })}
      </nav>

      <RunningTimer mini={c} />

      <div className={`shrink-0 space-y-1 border-t border-zinc-200 py-2 dark:border-zinc-800 ${c ? 'flex flex-col items-center' : 'px-3'} ${mobile ? 'pb-[max(0.5rem,env(safe-area-inset-bottom))]' : ''}`}>
        {c ? (
          <>
            <button className={`${item} ${idle} h-10 w-10 justify-center`} onClick={theme.toggle} aria-label="Toggle theme">
              {theme.dark ? <Sun size={18} /> : <Moon size={18} />}<Tip show>{theme.dark ? 'Light mode' : 'Dark mode'}</Tip>
            </button>
            <button className={`${item} ${idle} h-10 w-10 justify-center`} onClick={onLogout} aria-label="Sign out">
              <span className="flex h-7 w-7 items-center justify-center rounded-full bg-brand-600 text-xs font-semibold uppercase text-white">{email.charAt(0) || '?'}</span>
              <Tip show>{email} · Sign out</Tip>
            </button>
          </>
        ) : (
          <div className="flex items-center gap-2 px-1 py-1">
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-brand-600 text-xs font-semibold uppercase text-white">{email.charAt(0) || '?'}</span>
            <span className="min-w-0 flex-1 truncate text-xs text-zinc-500" title={email}>{email}</span>
            <button className="btn-ghost p-1.5" onClick={theme.toggle} aria-label="Toggle theme" title="Toggle theme">{theme.dark ? <Sun size={15} /> : <Moon size={15} />}</button>
            <button className="btn-ghost p-1.5" onClick={onLogout} aria-label="Sign out" title="Sign out"><LogOut size={15} /></button>
          </div>
        )}
        {!mobile && (
          <button onClick={onToggle} aria-label={c ? 'Expand sidebar' : 'Collapse sidebar'} aria-expanded={!c}
            className={`${item} ${idle} ${c ? 'h-10 w-10 justify-center' : 'w-full gap-3 px-2.5 py-2'}`}>
            {c ? <PanelLeftOpen size={18} /> : <PanelLeftClose size={18} />}
            {!c && <span className="flex-1 text-left">Collapse</span>}
            {!c && <kbd className="rounded bg-zinc-200/70 px-1.5 text-[10px] text-zinc-500 dark:bg-zinc-800">[</kbd>}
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
  const theme = useTheme()
  const badges = useNavBadges()
  const qc = useQueryClient()
  const location = useLocation()
  const [paletteOpen, setPaletteOpen] = useState(false)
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

  const openSearch = () => { setMenuOpen(false); setPaletteOpen(true) }

  return (
    <div className="flex h-full flex-col md:flex-row">
      {/* Desktop sidebar: full or icon rail */}
      <aside className={`hidden shrink-0 flex-col border-r border-zinc-200 bg-zinc-100 transition-[width] duration-200 md:flex dark:border-zinc-800 dark:bg-zinc-900 ${collapsed ? 'w-16' : 'w-60'}`}>
        <Sidebar collapsed={collapsed} onToggle={toggle} onSearch={openSearch} onLogout={() => logout.mutate()} />
      </aside>

      {/* Mobile top bar */}
      <header className="flex h-12 shrink-0 items-center gap-1 border-b border-zinc-200 bg-white px-2 pt-[env(safe-area-inset-top)] md:hidden dark:border-zinc-800 dark:bg-zinc-900">
        <button className="btn-ghost p-2" onClick={() => setMenuOpen(true)} aria-label="Open menu"><Menu size={20} /></button>
        <img src="/favicon.svg" alt="" className="h-5 w-5" />
        <span className="font-semibold tracking-tight">workdesk</span>
        <div className="ml-auto"><RunningTimer compact /></div>
        <button className="btn-ghost p-2" onClick={() => setPaletteOpen(true)} aria-label="Search"><Search size={20} /></button>
      </header>

      {/* Mobile slide-over menu */}
      {menuOpen && (
        <div className="fixed inset-0 z-50 flex md:hidden" role="dialog" aria-modal="true" aria-label="Menu">
          <div className="absolute inset-0 bg-black/40" onClick={() => setMenuOpen(false)} />
          <aside className="relative flex w-72 max-w-[85vw] flex-col bg-zinc-100 pt-[env(safe-area-inset-top)] shadow-2xl dark:bg-zinc-900">
            <Sidebar collapsed={false} mobile onClose={() => setMenuOpen(false)} onSearch={openSearch} onLogout={() => logout.mutate()} />
          </aside>
        </div>
      )}

      <main className="min-h-0 min-w-0 flex-1 overflow-y-auto">
        <Outlet />
      </main>

      {/* Mobile bottom tabs */}
      <nav className="grid shrink-0 grid-cols-5 border-t border-zinc-200 bg-white pb-[env(safe-area-inset-bottom)] md:hidden dark:border-zinc-800 dark:bg-zinc-900" aria-label="Primary">
        {MOBILE_TABS.map((n) => (
          <NavLink key={n.to} to={n.to} end={n.to === '/'}
            className={({ isActive }) => `flex flex-col items-center gap-0.5 py-1.5 text-[10px] ${isActive ? 'text-brand-600 dark:text-brand-500' : 'text-zinc-500'}`}>
            <span className="relative flex">
              <n.icon size={20} />
              {!!badges[n.to]?.count && <span className={`absolute -right-1 -top-0.5 h-2.5 w-2.5 rounded-full ring-2 ring-white dark:ring-zinc-900 ${badges[n.to].urgent ? 'bg-red-500' : 'bg-brand-500'}`} />}
            </span>{n.short}
          </NavLink>
        ))}
      </nav>

      <CommandPalette open={paletteOpen} setOpen={setPaletteOpen} onToggleTheme={theme.toggle} onLogout={() => logout.mutate()} />
    </div>
  )
}
