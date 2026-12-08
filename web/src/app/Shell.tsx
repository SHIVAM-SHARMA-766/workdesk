import { useMutation, useQueryClient } from '@tanstack/react-query'
import { LogOut, Moon, Search, Sun } from 'lucide-react'
import { useState } from 'react'
import { NavLink, Outlet } from 'react-router-dom'
import { useMe } from '../auth/useMe'
import { post } from '../lib/api'
import { useTheme } from '../lib/theme'
import { RunningTimer } from '../components/Timer'
import { CommandPalette } from './CommandPalette'
import { NAV } from './nav'

export function Shell() {
  const { data: me } = useMe()
  const theme = useTheme()
  const qc = useQueryClient()
  const [paletteOpen, setPaletteOpen] = useState(false)
  const logout = useMutation({
    mutationFn: () => post('/api/auth/logout'),
    onSuccess: () => qc.clear(),
    onSettled: () => qc.invalidateQueries({ queryKey: ['me'] }),
  })

  return (
    <div className="flex h-full">
      <aside className="flex w-56 shrink-0 flex-col border-r border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-900">
        <div className="flex items-center gap-2 px-4 py-4">
          <img src="/favicon.svg" alt="" className="h-6 w-6" />
          <span className="font-semibold tracking-tight">workdesk</span>
        </div>
        <button onClick={() => setPaletteOpen(true)}
          className="mx-3 mb-3 flex items-center gap-2 rounded-md border border-zinc-200 px-2 py-1.5 text-left text-sm text-zinc-500 hover:bg-zinc-50 dark:border-zinc-700 dark:hover:bg-zinc-800">
          <Search size={14} /><span className="flex-1">Search</span>
          <kbd className="rounded bg-zinc-100 px-1.5 text-[10px] dark:bg-zinc-800">Ctrl K</kbd>
        </button>
        <nav className="flex-1 space-y-0.5 px-2">
          {NAV.map((n) => (
            <NavLink key={n.to} to={n.to} end={n.to === '/'}
              className={({ isActive }) =>
                `flex items-center gap-2.5 rounded-md px-2 py-1.5 text-sm ${isActive
                  ? 'bg-brand-50 font-medium text-brand-700 dark:bg-brand-500/15 dark:text-brand-50'
                  : 'text-zinc-700 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-800'}`}>
              <n.icon size={16} />
              <span className="flex-1">{n.label}</span>
              {n.phase && <span className="text-[10px] text-zinc-400">P{n.phase}</span>}
            </NavLink>
          ))}
        </nav>
        <RunningTimer />
        <div className="flex items-center gap-1 border-t border-zinc-200 p-2 dark:border-zinc-800">
          <span className="flex-1 truncate px-2 text-xs text-zinc-500" title={me?.user?.email}>{me?.user?.email}</span>
          <button className="btn-ghost p-1.5" onClick={theme.toggle} aria-label="Toggle theme">
            {theme.dark ? <Sun size={16} /> : <Moon size={16} />}
          </button>
          <button className="btn-ghost p-1.5" onClick={() => logout.mutate()} aria-label="Sign out"><LogOut size={16} /></button>
        </div>
      </aside>
      <main className="min-w-0 flex-1 overflow-y-auto">
        <Outlet />
      </main>
      <CommandPalette open={paletteOpen} setOpen={setPaletteOpen} onToggleTheme={theme.toggle} onLogout={() => logout.mutate()} />
    </div>
  )
}
