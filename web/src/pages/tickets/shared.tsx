import { useQuery } from '@tanstack/react-query'
import { Check, ChevronDown, CircleDot, FolderInput, Mail, MessagesSquare, Phone, Search, Send, Users, type LucideIcon } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { get } from '../../lib/api'
import type { Company, CustomStatus, Priority, ProjectCount, TicketGroup, TicketSource, TicketStatus } from '../../lib/types'

export const STATUS_LABEL: Record<TicketStatus, string> = {
  new: 'New', open: 'Open', pending: 'Waiting on them', snoozed: 'Snoozed', resolved: 'Resolved', closed: 'Closed', spam: 'Spam',
}
export const STATUS_STYLE: Record<TicketStatus, string> = {
  new: 'bg-sky-100 text-sky-800',
  open: 'bg-brand-50 text-brand-700',
  pending: 'bg-amber-100 text-amber-800',
  snoozed: 'bg-violet-100 text-violet-800',
  resolved: 'bg-emerald-100 text-emerald-800',
  closed: 'bg-zinc-200 text-zinc-700',
  spam: 'bg-red-100 text-red-800',
}
export const STATUS_DOT: Record<TicketStatus, string> = {
  new: 'bg-sky-500', open: 'bg-brand-500', pending: 'bg-amber-500', snoozed: 'bg-violet-500', resolved: 'bg-emerald-500', closed: 'bg-zinc-400', spam: 'bg-red-500',
}
export const VIEW_LABEL: Record<string, string> = {
  mine: 'My tickets', watching: 'Tickets I follow', unassigned: 'Unassigned tickets', inbox: 'New and open', overdue: 'Overdue tickets', pending: 'Waiting on them', snoozed: 'Snoozed tickets', updates: 'Automated tickets', active: 'All unresolved', all: 'All tickets', resolved: 'Resolved tickets', archive: 'Archived tickets', spam: 'Spam', trash: 'Deleted tickets',
}
export const PRIORITY_LABEL: Record<Priority, string> = { low: 'Low', normal: 'Normal', high: 'High', urgent: 'Urgent' }
export const PRIORITY_DOT: Record<Priority, string> = { low: 'bg-zinc-400', normal: 'bg-sky-500', high: 'bg-amber-500', urgent: 'bg-red-600' }
// Only high and urgent are tinted, so they stand out; the dot tells the rest apart.
export const PRIORITY_STYLE: Record<Priority, string> = { low: 'bg-zinc-100 text-zinc-600', normal: 'bg-zinc-100 text-zinc-800', high: 'bg-amber-100 text-amber-800', urgent: 'bg-red-100 text-red-800' }
export const STATUSES: TicketStatus[] = ['new', 'open', 'pending', 'snoozed', 'resolved', 'closed', 'spam']
export const PRIORITIES: Priority[] = ['urgent', 'high', 'normal', 'low']

// Where a ticket came from. Email and outbound come from mail; the rest are
// logged by an agent (New ticket → Log a call or visit).
export const SOURCE_LABEL: Record<TicketSource, string> = { email: 'Email', outbound: 'Outbound email', phone: 'Phone', chat: 'Chat', in_person: 'In person', other: 'Other' }
export const SOURCES: TicketSource[] = ['email', 'outbound', 'phone', 'chat', 'in_person', 'other']
export const LOGGED_SOURCES: TicketSource[] = ['phone', 'chat', 'in_person', 'other']
const SOURCE_ICON: Record<TicketSource, LucideIcon> = { email: Mail, outbound: Send, phone: Phone, chat: MessagesSquare, in_person: Users, other: CircleDot }
export function SourceIcon({ source, className = 'h-3.5 w-3.5' }: { source: TicketSource; className?: string }) {
  const I = SOURCE_ICON[source] ?? Mail
  return <I className={className} aria-hidden />
}

// A custom status shows its own name and colour (it behaves like s).
export function StatusPill({ s, name, color }: { s: TicketStatus; name?: string; color?: string }) {
  if (name) return (
    <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-full bg-zinc-100 px-2 py-0.5 text-[11px] font-medium text-zinc-800" title={`Behaves like ${STATUS_LABEL[s]}`}>
      <span className="h-1.5 w-1.5 rounded-full" style={{ background: color || '#64748b' }} />{name}
    </span>
  )
  return <span className={`inline-flex whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium ${STATUS_STYLE[s]}`}>{STATUS_LABEL[s]}</span>
}

// --- Custom statuses ---
// A status value is a built-in status or "s<id>" for a custom one.
// Companies for the ticket filter (needs the Contacts module).
export function useCompanies(enabled: boolean) {
  return useQuery({ queryKey: ['companies', ''], queryFn: () => get<{ items: Company[] }>('/api/companies?q='), enabled, staleTime: 60_000 })
}

export function useCustomStatuses() {
  return useQuery({ queryKey: ['ticket-statuses'], queryFn: () => get<{ items: CustomStatus[] }>('/api/ticket-statuses'), staleTime: 60_000 })
}
export const statusKeyOf = (t: { status: TicketStatus; status_id?: number | null }) => (t.status_id ? `s${t.status_id}` : t.status)
// statusChoices lists the given built-in statuses in order, each custom
// status right after the one it behaves like.
export function statusChoices(custom: CustomStatus[] | undefined, builtins: readonly TicketStatus[] = STATUSES): [string, string][] {
  const out: [string, string][] = []
  for (const s of builtins) {
    out.push([s, STATUS_LABEL[s]])
    if (s === 'open' || s === 'pending') for (const c of (custom ?? []).filter((x) => x.base === s)) out.push([`s${c.id}`, c.name])
  }
  return out
}
export function statusLabelOf(key: string, custom: CustomStatus[] | undefined): string {
  if (key in STATUS_LABEL) return STATUS_LABEL[key as TicketStatus]
  return custom?.find((c) => `s${c.id}` === key)?.name ?? 'Deleted status'
}

export function PriorityBadge({ p }: { p: Priority }) {
  return (
    <span className="inline-flex items-center gap-1.5 whitespace-nowrap text-xs text-zinc-600">
      <span className={`h-2 w-2 rounded-full ${PRIORITY_DOT[p]}`} />{PRIORITY_LABEL[p]}
    </span>
  )
}

export function ProjectChip({ name, color, keyText, group, groupColor }: { name: string; color: string; keyText?: string; group?: string; groupColor?: string }) {
  const single = useSingleProject()
  if (!name) return <span className="text-xs text-zinc-400">No client</span>
  // Same pill as StatusPill: client key, then the group (or Ungrouped).
  if (single) return (
    <span className="inline-flex min-w-0 max-w-full items-center gap-1 whitespace-nowrap rounded-full bg-zinc-100 px-2 py-0.5 text-[11px] font-medium text-zinc-700" title={group || 'Ungrouped'}>
      <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: (group && groupColor) || color || '#6366f1' }} />
      <span className={`truncate ${group ? '' : 'text-zinc-500'}`}>{group || 'Ungrouped'}</span>
    </span>
  )
  return (
    <span className="inline-flex min-w-0 max-w-full items-center gap-1 whitespace-nowrap rounded-full bg-zinc-100 px-2 py-0.5 text-[11px] font-medium text-zinc-700" title={group ? `${name} / ${group}` : name}>
      <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: (group && groupColor) || color || '#6366f1' }} />
      <span className="min-w-0 truncate font-semibold" title={keyText ? `${name} (${keyText})` : name}>{name}</span>
      <span className="text-zinc-400">/</span>
      <span className={`truncate ${group ? '' : 'text-zinc-500'}`}>{group || 'Ungrouped'}</span>
    </span>
  )
}

export function useProjectCounts() {
  return useQuery({ queryKey: ['project-counts'], queryFn: () => get<{ items: ProjectCount[] }>('/api/tickets/project-counts'), refetchInterval: 60_000 })
}
// A workspace with one client (ticket project) never shows the word: the
// client is implied and only its groups matter.
export function useSingleProject() {
  const p = useProjectCounts()
  return (p.data?.items.length ?? 0) === 1
}
export function useGroups() {
  return useQuery({ queryKey: ['ticket-groups'], queryFn: () => get<{ items: TicketGroup[] }>('/api/ticket-groups') })
}

// A small popover anchored to a button; closes on outside click or Esc.
// The panel is fixed-positioned from the button's on-screen box, so a
// scrolling or overflow-hidden parent (toolbars, tables) can never clip it.
// It flips above the button when there is no room below.
export function Popover({ button, children, align = 'left', width = 'w-64', fit }: {
  button: (open: boolean, toggle: () => void) => ReactNode; children: (close: () => void) => ReactNode; align?: 'left' | 'right'; width?: string
  fit?: boolean // panel as wide as the button (form-field dropdowns)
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
    if (fit) style.width = r.width
    if (align === 'right') style.right = Math.max(8, window.innerWidth - r.right); else style.left = Math.max(8, r.left)
    setPos(style)
  }
  useLayoutEffect(() => { if (open) place() }, [open]) // eslint-disable-line react-hooks/exhaustive-deps
  // Keep the panel on screen: a left-aligned menu near the right edge (phones)
  // slides left instead of running off it, and never wider than the screen.
  useLayoutEffect(() => {
    const el = panel.current
    if (!open || !el) return
    const r = el.getBoundingClientRect()
    const room = window.innerWidth - 16
    if (r.width > room && el.style.maxWidth !== `${room}px`) el.style.maxWidth = `${room}px`
    if (r.right > window.innerWidth - 8 && pos.left !== undefined) setPos((p) => ({ ...p, left: Math.max(8, window.innerWidth - 8 - Math.min(r.width, room)) }))
  }, [open, pos])
  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => { if (!(e.target instanceof Node && ref.current?.contains(e.target))) setOpen(false) }
    // preventDefault marks the Esc as used, so page-level Esc (go back) skips it.
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); setOpen(false) } }
    // Scrolling the page under an open menu would leave it floating: follow the button.
    const onMove = (e: Event) => { if (!(e.target instanceof Node && panel.current?.contains(e.target))) place() }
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
        <div ref={panel} data-popover="" style={pos} className={`card fixed z-50 ${fit ? '' : width} overflow-y-auto p-1 shadow-xl`}>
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
      <button className={`btn-ghost ${compact ? 'py-1' : 'py-1.5'} ${open ? 'bg-zinc-200' : ''}`} onClick={toggle} aria-haspopup="menu" aria-expanded={open}>
        <FolderInput size={14} />{label}<ChevronDown size={12} className="text-zinc-400" />
      </button>
    )}>
      {(close) => (
        <div>
          <div className="relative mb-1">
            <Search size={13} className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-zinc-400" />
            <input autoFocus className="input py-1.5 pl-7 text-sm" placeholder={projects.data?.items.length === 1 ? 'Group' : 'Client or group'} value={q} onChange={(e) => setQ(e.target.value)} />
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
                    className={`flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm hover:bg-zinc-100 disabled:opacity-60 ${sub ? 'pl-7' : ''}`}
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
            {projects.data?.items.length === 0 && <p className="p-2 text-xs text-zinc-500">No clients yet.</p>}
          </div>
        </div>
      )}
    </Popover>
  )
}
