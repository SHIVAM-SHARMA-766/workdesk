import { useQuery } from '@tanstack/react-query'
import { Check, ChevronDown, FolderInput, Search } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { get } from '../../lib/api'
import type { Priority, ProjectCount, TicketGroup, TicketStatus } from '../../lib/types'

export const STATUS_LABEL: Record<TicketStatus, string> = {
  new: 'New', open: 'Open', pending: 'Waiting on them', snoozed: 'Snoozed', resolved: 'Resolved', closed: 'Closed', spam: 'Spam',
}
export const STATUS_STYLE: Record<TicketStatus, string> = {
  new: 'bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-200',
  open: 'bg-brand-50 text-brand-700 dark:bg-brand-500/15 dark:text-brand-50',
  pending: 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-200',
  snoozed: 'bg-violet-100 text-violet-800 dark:bg-violet-950 dark:text-violet-200',
  resolved: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200',
  closed: 'bg-zinc-200 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300',
  spam: 'bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-200',
}
export const VIEW_LABEL: Record<string, string> = {
  inbox: 'Open tickets', overdue: 'Overdue', pending: 'Waiting on them', snoozed: 'Snoozed', updates: 'Updates',
  active: 'All active', resolved: 'Resolved', all: 'All tickets', spam: 'Spam',
}
export const PRIORITY_LABEL: Record<Priority, string> = { low: 'Low', normal: 'Normal', high: 'High', urgent: 'Urgent' }
export const PRIORITY_DOT: Record<Priority, string> = { low: 'bg-zinc-400', normal: 'bg-sky-500', high: 'bg-amber-500', urgent: 'bg-red-600' }
export const STATUSES: TicketStatus[] = ['new', 'open', 'pending', 'snoozed', 'resolved', 'closed', 'spam']
export const PRIORITIES: Priority[] = ['urgent', 'high', 'normal', 'low']

export function StatusPill({ s }: { s: TicketStatus }) {
  return <span className={`inline-flex whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium ${STATUS_STYLE[s]}`}>{STATUS_LABEL[s]}</span>
}

export function PriorityBadge({ p }: { p: Priority }) {
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-xs text-zinc-600 dark:text-zinc-300">
      <span className={`h-2 w-2 rounded-full ${PRIORITY_DOT[p]}`} />{PRIORITY_LABEL[p]}
    </span>
  )
}

export function ProjectChip({ name, color, keyText, group, groupColor }: { name: string; color: string; keyText?: string; group?: string; groupColor?: string }) {
  if (!name) return <span className="text-xs text-zinc-400">No project</span>
  return (
    <span className="inline-flex min-w-0 max-w-full items-center gap-1 text-xs">
      <span className="shrink-0 rounded px-1 font-mono text-[10px] font-semibold text-white" style={{ background: color || '#6366f1' }} title={name}>{keyText || name.slice(0, 3).toUpperCase()}</span>
      {group
        ? <span className="truncate rounded-full border px-1.5 py-px text-zinc-700 dark:text-zinc-300" style={{ borderColor: groupColor || '#cbd5e1' }}>{group}</span>
        : <span className="truncate text-zinc-400">Ungrouped</span>}
    </span>
  )
}

export function useProjectCounts() {
  return useQuery({ queryKey: ['project-counts'], queryFn: () => get<{ items: ProjectCount[] }>('/api/tickets/project-counts'), refetchInterval: 60_000 })
}
export function useGroups() {
  return useQuery({ queryKey: ['ticket-groups'], queryFn: () => get<{ items: TicketGroup[] }>('/api/ticket-groups') })
}

// A small popover anchored to a button; closes on outside click or Esc.
// The panel is fixed-positioned from the button's on-screen box, so a
// scrolling or overflow-hidden parent (toolbars, tables) can never clip it.
// It flips above the button when there is no room below.
export function Popover({ button, children, align = 'left', width = 'w-64' }: {
  button: (open: boolean, toggle: () => void) => ReactNode; children: (close: () => void) => ReactNode; align?: 'left' | 'right'; width?: string
}) {
  const [open, setOpen] = useState(false)
  const [pos, setPos] = useState<CSSProperties>({})
  const ref = useRef<HTMLDivElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const place = () => {
    const r = ref.current?.getBoundingClientRect()
    if (!r) return
    const below = window.innerHeight - r.bottom - 8
    const above = r.top - 8
    const up = below < 240 && above > below
    const style: CSSProperties = { maxHeight: Math.max(160, (up ? above : below) - 4) }
    if (up) style.bottom = window.innerHeight - r.top + 4; else style.top = r.bottom + 4
    if (align === 'right') style.right = Math.max(8, window.innerWidth - r.right); else style.left = Math.max(8, r.left)
    setPos(style)
  }
  useLayoutEffect(() => { if (open) place() }, [open]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false) }
    // preventDefault marks the Esc as used, so page-level Esc (go back) skips it.
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); setOpen(false) } }
    // Scrolling the page under an open menu would leave it floating: follow the button.
    const onMove = (e: Event) => { if (!panel.current?.contains(e.target as Node)) place() }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    window.addEventListener('resize', onMove)
    window.addEventListener('scroll', onMove, true)
    return () => {
      document.removeEventListener('mousedown', onDown); document.removeEventListener('keydown', onKey)
      window.removeEventListener('resize', onMove); window.removeEventListener('scroll', onMove, true)
    }
  }, [open]) // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div ref={ref} className="relative">
      {button(open, () => setOpen((v) => !v))}
      {open && (
        <div ref={panel} data-popover="" style={pos} className={`card fixed z-50 ${width} overflow-y-auto p-1 shadow-xl`}>
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  )
}

// Pick a destination: a project (ungrouped) or a group inside it.
export function MovePicker({ onPick, current, label = 'Move to', compact }: {
  onPick: (dest: { project_id: number; group_id: number }) => void
  current?: { project_id: number | null; group_id: number | null }
  label?: string
  compact?: boolean
}) {
  const projects = useProjectCounts()
  const groups = useGroups()
  const [q, setQ] = useState('')
  const needle = q.trim().toLowerCase()
  return (
    <Popover width="w-72" button={(open, toggle) => (
      <button className={`btn-ghost ${compact ? 'py-1' : 'py-1.5'} ${open ? 'bg-zinc-200 dark:bg-zinc-800' : ''}`} onClick={toggle} aria-haspopup="menu" aria-expanded={open}>
        <FolderInput size={14} />{label}<ChevronDown size={12} className="text-zinc-400" />
      </button>
    )}>
      {(close) => (
        <div>
          <div className="relative mb-1">
            <Search size={13} className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-zinc-400" />
            <input autoFocus className="input py-1.5 pl-7 text-sm" placeholder="Project or group" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          <div className="max-h-72 overflow-y-auto" role="menu">
            {projects.data?.items.map((p) => {
              const gs = (groups.data?.items ?? []).filter((g) => g.project_id === p.project_id)
              const pMatch = !needle || p.name.toLowerCase().includes(needle) || p.key.toLowerCase().includes(needle)
              const shown = gs.filter((g) => pMatch || g.name.toLowerCase().includes(needle))
              if (!pMatch && shown.length === 0) return null
              const item = (gid: number, text: ReactNode, sub?: boolean) => {
                const here = current?.project_id === p.project_id && (current?.group_id ?? 0) === gid
                return (
                  <button key={gid} role="menuitem" disabled={here}
                    className={`flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm hover:bg-zinc-100 disabled:opacity-60 dark:hover:bg-zinc-800 ${sub ? 'pl-7' : ''}`}
                    onClick={() => { close(); onPick({ project_id: p.project_id, group_id: gid }) }}>
                    {text}{here && <Check size={13} className="ml-auto text-emerald-600" />}
                  </button>
                )
              }
              return (
                <div key={p.project_id} className="py-0.5">
                  {item(0, <><span className="rounded px-1 font-mono text-[10px] font-semibold text-white" style={{ background: p.color }}>{p.key}</span>
                    <span className="truncate font-medium">{p.name}</span><span className="text-xs text-zinc-400">· ungrouped</span></>)}
                  {shown.map((g) => item(g.id, <><span className="h-2 w-2 shrink-0 rounded-full" style={{ background: g.color }} /><span className="truncate">{g.name}</span></>, true))}
                </div>
              )
            })}
            {projects.data?.items.length === 0 && <p className="p-2 text-xs text-zinc-500">No projects yet.</p>}
          </div>
        </div>
      )}
    </Popover>
  )
}
