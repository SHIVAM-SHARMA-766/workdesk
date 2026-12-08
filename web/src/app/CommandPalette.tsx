import { useQuery } from '@tanstack/react-query'
import { Command } from 'cmdk'
import { BookOpen, Briefcase, Building2, CalendarDays, HelpCircle, KanbanSquare, LogOut, Mail, Moon, PenTool, UserRound } from 'lucide-react'
import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { get } from '../lib/api'
import type { KBPage, SearchResult } from '../lib/types'
import { NAV } from './nav'
import { ITEMS as SETTINGS } from '../pages/settings/registry'

const RESULT_ICON = { ticket: Mail, issue: KanbanSquare, page: BookOpen, drawing: PenTool, contact: UserRound, company: Building2, application: Briefcase, question: HelpCircle }

function useDebounced<T>(v: T, ms: number) {
  const [d, setD] = useState(v)
  useEffect(() => { const t = setTimeout(() => setD(v), ms); return () => clearTimeout(t) }, [v, ms])
  return d
}

interface Props {
  open: boolean
  setOpen: (v: boolean | ((v: boolean) => boolean)) => void
  onToggleTheme: () => void
  onLogout: () => void
}

export function CommandPalette({ open, setOpen, onToggleTheme, onLogout }: Props) {
  const navigate = useNavigate()
  const [query, setQuery] = useState('')
  const q = useDebounced(query.trim(), 200)
  const results = useQuery({
    queryKey: ['search', q],
    queryFn: () => get<{ items: SearchResult[] }>(`/api/search?q=${encodeURIComponent(q)}`),
    enabled: open && q.length >= 2,
    placeholderData: (prev) => prev,
  })
  useEffect(() => { if (!open) setQuery('') }, [open])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setOpen((o) => !o)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [setOpen])

  const run = (fn: () => void) => () => {
    setOpen(false)
    fn()
  }

  const navHits = NAV.filter((n) => !query || n.label.toLowerCase().includes(query.toLowerCase()))
  return (
    <Command.Dialog open={open} onOpenChange={setOpen} label="Command palette" shouldFilter={false}
      overlayClassName="fixed inset-0 bg-black/40"
      contentClassName="fixed left-1/2 top-[15%] w-full max-w-lg -translate-x-1/2 overflow-hidden rounded-xl border border-zinc-200 bg-white shadow-2xl dark:border-zinc-800 dark:bg-zinc-900">
      <Command.Input value={query} onValueChange={setQuery} placeholder="Search tickets, issues, pages… or jump to" className="w-full border-b border-zinc-200 bg-transparent px-4 py-3 text-sm outline-none dark:border-zinc-800" />
      <Command.List className="max-h-80 overflow-y-auto p-2">
        {q.length >= 2 && results.isFetched && !results.data?.items.length && <p className="px-3 py-3 text-center text-sm text-zinc-500">No matches for "{q}".</p>}
        {q.length >= 2 && (results.data?.items.length ?? 0) > 0 && (
          <Command.Group heading="Results" className="text-xs text-zinc-500 [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1">
            {results.data!.items.map((r) => {
              const Icon = RESULT_ICON[r.type]
              return (
                <Command.Item key={`${r.type}-${r.id}`} value={`${r.type}-${r.id}`} onSelect={run(() => navigate(r.href))}
                  className="flex cursor-pointer items-start gap-2 rounded-md px-2 py-2 text-sm text-zinc-800 data-[selected=true]:bg-zinc-100 dark:text-zinc-200 dark:data-[selected=true]:bg-zinc-800">
                  <Icon size={16} className="mt-0.5 shrink-0 text-zinc-400" />
                  <span className="min-w-0"><span className="block truncate">{r.title}</span>{r.snippet && <span className="block truncate text-xs text-zinc-500">{r.snippet}</span>}</span>
                </Command.Item>
              )
            })}
          </Command.Group>
        )}
        {navHits.length > 0 && <Command.Group heading="Go to" className="text-xs text-zinc-500 [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1">
          {navHits.map((n) => (
            <Command.Item key={n.to} value={n.label} onSelect={run(() => navigate(n.to))}
              className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-2 text-sm text-zinc-800 data-[selected=true]:bg-zinc-100 dark:text-zinc-200 dark:data-[selected=true]:bg-zinc-800">
              <n.icon size={16} />{n.label}
            </Command.Item>
          ))}
        </Command.Group>}
        {query.trim().length > 1 && (
          <Command.Group heading="Settings" className="text-xs text-zinc-500 [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1">
            {SETTINGS.filter((s) => `${s.title} ${s.desc} ${s.keywords ?? ''}`.toLowerCase().includes(query.trim().toLowerCase())).slice(0, 5).map((s) => (
              <Command.Item key={s.key} value={`settings ${s.title} ${s.desc} ${s.keywords ?? ''}`} onSelect={run(() => navigate(s.href ?? `/settings/${s.key}`))}
                className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-2 text-sm text-zinc-800 data-[selected=true]:bg-zinc-100 dark:text-zinc-200 dark:data-[selected=true]:bg-zinc-800">
                <s.icon size={16} />{s.title}<span className="ml-auto truncate pl-3 text-xs text-zinc-400">{s.group.title}</span>
              </Command.Item>
            ))}
          </Command.Group>
        )}
        <Command.Group heading="Actions" className="text-xs text-zinc-500 [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1">
          <Command.Item value="today journal daily log" onSelect={run(async () => { const p = await get<KBPage>('/api/kb/daily'); navigate(`/kb/${p.id}`) })}
            className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-2 text-sm text-zinc-800 data-[selected=true]:bg-zinc-100 dark:text-zinc-200 dark:data-[selected=true]:bg-zinc-800">
            <CalendarDays size={16} />Today's log
          </Command.Item>
          <Command.Item value="Toggle theme dark light" onSelect={run(onToggleTheme)}
            className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-2 text-sm text-zinc-800 data-[selected=true]:bg-zinc-100 dark:text-zinc-200 dark:data-[selected=true]:bg-zinc-800">
            <Moon size={16} />Toggle theme
          </Command.Item>
          <Command.Item value="Sign out logout" onSelect={run(onLogout)}
            className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-2 text-sm text-zinc-800 data-[selected=true]:bg-zinc-100 dark:text-zinc-200 dark:data-[selected=true]:bg-zinc-800">
            <LogOut size={16} />Sign out
          </Command.Item>
        </Command.Group>
      </Command.List>
    </Command.Dialog>
  )
}
