import { useMutation, useQueryClient } from '@tanstack/react-query'
import { LogOut, Menu, Moon, Search, Sun, X } from 'lucide-react'
import { useEffect, useState } from 'react'
import { NavLink, Outlet, useLocation } from 'react-router-dom'
import { useMe } from '../auth/useMe'
import { RunningTimer } from '../components/Timer'
import { post } from '../lib/api'
import { useTheme } from '../lib/theme'
import { CommandPalette } from './CommandPalette'
import { MOBILE_TABS, NAV } from './nav'

export function Shell() {
  const { data: me } = useMe()
  const theme = useTheme()
  const qc = useQueryClient()
  const location = useLocation()
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const logout = useMutation({
    mutationFn: () => post('/api/auth/logout'),
    onSuccess: () => qc.clear(),
    onSettled: () => qc.invalidateQueries({ queryKey: ['me'] }),
  })
  // Close the mobile menu whenever the route changes.
  useEffect(() => { setMenuOpen(false) }, [location.pathname, location.search])

  const sidebar = (
    <>
      <div className="flex items-center gap-2 px-4 py-4">
        <img src="/favicon.svg" alt="" className="h-6 w-6" />
        <span className="font-semibold tracking-tight">workdesk</span>
        <button className="btn-ghost ml-auto p-1.5 md:hidden" onClick={() => setMenuOpen(false)} aria-label="Close menu"><X size={18} /></button>
      </div>
      <button onClick={() => { setMenuOpen(false); setPaletteOpen(true) }}
        className="mx-3 mb-3 flex items-center gap-2 rounded-md border border-zinc-200 px-2 py-1.5 text-left text-sm text-zinc-500 hover:bg-zinc-50 dark:border-zinc-700 dark:hover:bg-zinc-800">
        <Search size={14} /><span className="flex-1">Search</span>
        <kbd className="hidden rounded bg-zinc-100 px-1.5 text-[10px] md:inline dark:bg-zinc-800">Ctrl K</kbd>
      </button>
      <nav className="flex-1 space-y-0.5 overflow-y-auto px-2">
        {NAV.map((n) => (
          <NavLink key={n.to} to={n.to} end={n.to === '/'}
            className={({ isActive }) =>
              `flex items-center gap-2.5 rounded-md px-2 py-2 text-sm md:py-1.5 ${isActive
                ? 'bg-brand-50 font-medium text-brand-700 dark:bg-brand-500/15 dark:text-brand-50'
                : 'text-zinc-700 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-800'}`}>
            <n.icon size={16} />
            <span className="flex-1">{n.label}</span>
          </NavLink>
        ))}
      </nav>
      <RunningTimer />
      <div className="flex items-center gap-1 border-t border-zinc-200 p-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] dark:border-zinc-800">
        <span className="flex-1 truncate px-2 text-xs text-zinc-500" title={me?.user?.email}>{me?.user?.email}</span>
        <button className="btn-ghost p-1.5" onClick={theme.toggle} aria-label="Toggle theme">{theme.dark ? <Sun size={16} /> : <Moon size={16} />}</button>
        <button className="btn-ghost p-1.5" onClick={() => logout.mutate()} aria-label="Sign out"><LogOut size={16} /></button>
      </div>
    </>
  )

  return (
    <div className="flex h-full flex-col md:flex-row">
      {/* Desktop sidebar */}
      <aside className="hidden w-56 shrink-0 flex-col border-r border-zinc-200 bg-white md:flex dark:border-zinc-800 dark:bg-zinc-900">{sidebar}</aside>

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
          <aside className="relative flex w-72 max-w-[85vw] flex-col bg-white pt-[env(safe-area-inset-top)] shadow-2xl dark:bg-zinc-900">{sidebar}</aside>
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
            <n.icon size={20} />{n.short}
          </NavLink>
        ))}
      </nav>

      <CommandPalette open={paletteOpen} setOpen={setPaletteOpen} onToggleTheme={theme.toggle} onLogout={() => logout.mutate()} />
    </div>
  )
}
