import { Command } from 'cmdk'
import { LogOut, Moon } from 'lucide-react'
import { useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import { NAV } from './nav'

interface Props {
  open: boolean
  setOpen: (v: boolean | ((v: boolean) => boolean)) => void
  onToggleTheme: () => void
  onLogout: () => void
}

export function CommandPalette({ open, setOpen, onToggleTheme, onLogout }: Props) {
  const navigate = useNavigate()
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

  return (
    <Command.Dialog open={open} onOpenChange={setOpen} label="Command palette"
      overlayClassName="fixed inset-0 bg-black/40"
      contentClassName="fixed left-1/2 top-[15%] w-full max-w-lg -translate-x-1/2 overflow-hidden rounded-xl border border-zinc-200 bg-white shadow-2xl dark:border-zinc-800 dark:bg-zinc-900">
      <Command.Input placeholder="Search or jump to…" className="w-full border-b border-zinc-200 bg-transparent px-4 py-3 text-sm outline-none dark:border-zinc-800" />
      <Command.List className="max-h-80 overflow-y-auto p-2">
        <Command.Empty className="px-3 py-6 text-center text-sm text-zinc-500">No results.</Command.Empty>
        <Command.Group heading="Go to" className="text-xs text-zinc-500 [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1">
          {NAV.map((n) => (
            <Command.Item key={n.to} value={n.label} onSelect={run(() => navigate(n.to))}
              className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-2 text-sm text-zinc-800 data-[selected=true]:bg-zinc-100 dark:text-zinc-200 dark:data-[selected=true]:bg-zinc-800">
              <n.icon size={16} />{n.label}
            </Command.Item>
          ))}
        </Command.Group>
        <Command.Group heading="Actions" className="text-xs text-zinc-500 [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1">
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
