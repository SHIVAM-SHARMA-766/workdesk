import { useMutation, useQueryClient } from '@tanstack/react-query'
import {
  AlarmClock, Archive, ArrowDown, ArrowUp, Bell, Bookmark, CheckCircle2, ChevronDown, Clock, Eye, Inbox as InboxIcon, Layers, Mail, MoreHorizontal, PanelLeftClose, Pencil,
  Plus, Search, Share2, ShieldOff, Trash2, UserRound, Users, UserX, type LucideIcon,
} from 'lucide-react'
import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAccess } from '../../lib/access'
import { FormError } from '../../auth/AuthLayout'
import { del, patch, post } from '../../lib/api'
import type { SavedView } from '../../lib/types'
import { Popover } from './shared'

export const VIEWS: { key: string; label: string; icon: LucideIcon; hint: string; empty: string; bottom?: boolean }[] = [
  { key: 'mine', label: 'My tickets', empty: 'No tickets of yours', icon: UserRound, hint: 'New, open and waiting tickets you own' },
  { key: 'watching', label: 'Tickets I follow', empty: 'No tickets you follow', icon: Eye, hint: 'Unresolved tickets you watch' },
  { key: 'unassigned', label: 'Unassigned tickets', empty: 'No unassigned tickets', icon: UserX, hint: 'New, open and waiting tickets nobody owns yet' },
  { key: 'inbox', label: 'New and open', empty: 'All caught up', icon: InboxIcon, hint: 'Tickets that need you: new and open, from people (plus raised alerts)' },
  { key: 'overdue', label: 'Overdue tickets', empty: 'No overdue tickets', icon: AlarmClock, hint: 'Past a response target or their due date' },
  { key: 'pending', label: 'Waiting on them', empty: 'No tickets waiting on them', icon: Clock, hint: 'You replied; waiting for an answer' },
  { key: 'snoozed', label: 'Snoozed tickets', empty: 'No snoozed tickets', icon: Bell, hint: 'Hidden until a set time' },
  { key: 'updates', label: 'Automated tickets', empty: 'No automated tickets', icon: Layers, hint: 'Newsletters, notifications, Gmail tabs' },
  { key: 'active', label: 'All unresolved', empty: 'No unresolved tickets', icon: Layers, hint: 'New, open and waiting, automated included' },
  { key: 'all', label: 'All tickets', empty: 'No tickets', icon: Mail, hint: 'Everything except spam, archived and deleted tickets' },
  { key: 'resolved', label: 'Resolved tickets', empty: 'No resolved tickets', icon: CheckCircle2, hint: 'Resolved and closed', bottom: true },
  { key: 'archive', label: 'Archived tickets', empty: 'No archived tickets', icon: Archive, hint: 'Resolved and closed tickets put away; a new email brings one back', bottom: true },
  { key: 'spam', label: 'Spam', empty: 'No spam', icon: ShieldOff, hint: 'Marked as spam', bottom: true },
  { key: 'trash', label: 'Deleted tickets', empty: 'No deleted tickets', icon: Trash2, hint: 'Deleted tickets; gone for good 30 days after deleting', bottom: true },
]

function useFold(id: string) {
  const key = `wd.views.fold.${id}`
  const [open, setOpen] = useState(() => localStorage.getItem(key) !== '0')
  return [open, () => setOpen((o) => { localStorage.setItem(key, o ? '0' : '1'); return !o })] as const
}

// Left column of the tickets page (Freshdesk-style): the user's saved views
// and the built-in ones, with live counts. Everything happens inline.
export function ViewsColumn({ view, savedId, saved, counts, currentParams, onPickDefault, onPickSaved, onCollapse, createRequest }: {
  view: string
  savedId: number | null
  saved: SavedView[]
  counts: Record<string, number>
  currentParams: Record<string, string>
  onPickDefault: (key: string) => void
  onPickSaved: (v: SavedView) => void
  onCollapse: () => void
  createRequest: number // bumped by the header's "Save as view"
}) {
  const qc = useQueryClient()
  const nav = useNavigate()
  const { readOnly } = useAccess()
  const [q, setQ] = useState('')
  const [mineOpen, toggleMine] = useFold('mine')
  const [sharedOpen, toggleShared] = useFold('shared')
  const [shareNext, setShareNext] = useState(false)
  const own = saved.filter((v) => v.mine)
  const others = saved.filter((v) => !v.mine)
  const [defOpen, toggleDef] = useFold('default')
  const [creating, setCreating] = useState(false)
  const [name, setName] = useState('')
  useEffect(() => { if (createRequest) setCreating(true) }, [createRequest])
  const [renaming, setRenaming] = useState<{ id: number; name: string } | null>(null)
  const refresh = () => qc.invalidateQueries({ queryKey: ['saved-views'] })
  const create = useMutation({
    mutationFn: () => post<SavedView>('/api/saved-views', { name: name.trim(), params: currentParams }),
    onSuccess: (v) => {
      refresh(); setCreating(false); setName('')
      if (shareNext) { setShareNext(false); nav(`/tickets/views/${v.id}`) } else onPickSaved(v)
    },
  })
  const rename = useMutation({
    mutationFn: (r: { id: number; name: string }) => patch(`/api/saved-views/${r.id}`, { name: r.name.trim() }),
    onSuccess: () => { refresh(); setRenaming(null) },
  })
  const remove = useMutation({ mutationFn: (id: number) => del(`/api/saved-views/${id}`), onSuccess: refresh })
  // Swap positions with the neighbour; positions are renumbered so ties never stick.
  const move = useMutation({
    mutationFn: async ({ from, to }: { from: number; to: number }) => {
      const list = [...own]
      const [v] = list.splice(from, 1)
      list.splice(to, 0, v)
      for (const [i, x] of list.entries()) if (x.position !== i) await patch(`/api/saved-views/${x.id}`, { position: i })
    },
    onSuccess: refresh,
  })

  const needle = q.trim().toLowerCase()
  const mine = own.filter((v) => !needle || v.name.toLowerCase().includes(needle))
  const shared = others.filter((v) => !needle || v.name.toLowerCase().includes(needle) || v.owner_name.toLowerCase().includes(needle))
  const shareLabel = (v: SavedView) => v.visibility === 'everyone' ? 'Shared with everyone' : v.visibility === 'teams' ? `Shared with ${v.team_ids.length} team${v.team_ids.length === 1 ? '' : 's'}` : ''
  const defaults = VIEWS.filter((v) => !needle || v.label.toLowerCase().includes(needle))
  const item = 'flex w-full items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left text-sm'
  const on = 'bg-brand-50 font-medium text-brand-700'
  const off = 'text-zinc-700 hover:bg-zinc-100'

  const countBadge = (key: string) => {
    const n = counts[key]
    if (!n) return null
    return <span className={`ml-auto text-xs tabular-nums ${key === 'overdue' ? 'rounded bg-red-100 px-1.5 font-medium text-red-700' : 'text-zinc-500'}`}>{n}</span>
  }
  const defaultRow = (v: (typeof VIEWS)[number]) => (
    <li key={v.key}>
      <button className={`${item} ${!savedId && view === v.key ? on : off}`} title={v.hint} onClick={() => onPickDefault(v.key)} aria-current={!savedId && view === v.key ? 'page' : undefined}>
        <v.icon size={15} className="shrink-0 opacity-70" /><span className="truncate">{v.label}</span>{countBadge(v.key)}
      </button>
    </li>
  )

  return (
    <nav aria-label="Ticket views" className="flex h-full w-64 shrink-0 flex-col border-r border-zinc-200 bg-white">
      <div className="flex items-center gap-2 px-3 pb-2 pt-3">
        <div className="relative flex-1">
          <Search size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-zinc-400" />
          <input className="input py-1.5 pl-8 text-sm" placeholder="Search for a view" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search for a view" />
        </div>
        <button className="btn-ghost p-1.5" onClick={onCollapse} aria-label="Hide views" title="Hide views"><PanelLeftClose size={16} /></button>
      </div>

      <div className="flex-1 overflow-y-auto px-2 pb-4">
        {/* My views */}
        <div className="mt-2 flex items-center border-b border-zinc-100 pb-1">
          <button className="flex flex-1 items-center gap-1 px-1.5 py-1.5 text-sm font-semibold" onClick={toggleMine} aria-expanded={mineOpen}>
            My views<ChevronDown size={14} className={`ml-auto text-zinc-400 transition-transform ${mineOpen ? 'rotate-180' : ''}`} />
          </button>
          {!readOnly && <button className="btn-ghost p-1" onClick={() => { setCreating(true); if (!mineOpen) toggleMine() }} aria-label="New view" title="Save the current filters as a view"><Plus size={15} /></button>}
        </div>
        {mineOpen && (
          <ul className="mt-1 space-y-0.5" aria-label="My views">
            {creating && (
              <li className="rounded-md border border-brand-200 bg-brand-50/50 p-2">
                <form onSubmit={(e) => { e.preventDefault(); if (name.trim()) create.mutate() }}>
                  <label htmlFor="new-view-name" className="label">Name for the current filters</label>
                  <input id="new-view-name" autoFocus className="input py-1 text-sm" maxLength={60} value={name} onChange={(e) => setName(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Escape') { setCreating(false); setName('') } }} placeholder="e.g. Urgent GitHub" />
                  <label className="mt-1.5 flex items-center gap-1.5 text-xs text-zinc-700">
                    <input type="checkbox" checked={shareNext} onChange={(e) => setShareNext(e.target.checked)} />Share it with my team next
                  </label>
                  <p className="mt-1 text-[11px] text-zinc-500">{Object.keys(currentParams).length ? `Saves ${Object.keys(currentParams).length} filter setting${Object.keys(currentParams).length === 1 ? '' : 's'} from the list.` : 'No filters set: the view will show New and open.'}</p>
                  <div className="mt-2 flex gap-1.5">
                    <button className="btn-primary px-2.5 py-1 text-xs" disabled={!name.trim() || create.isPending}>{create.isPending ? 'Saving…' : 'Save view'}</button>
                    <button type="button" className="btn-ghost px-2 py-1 text-xs" onClick={() => { setCreating(false); setName('') }}>Cancel</button>
                  </div>
                  <FormError error={create.error} />
                </form>
              </li>
            )}
            {own.length === 0 && !creating && <li className="px-2.5 py-1.5 text-xs text-zinc-500">{readOnly ? 'Views shared with you are below.' : 'Filter the list, then press + to keep it as a view.'}</li>}
            {mine.map((v) => {
              const i = own.indexOf(v)
              if (renaming?.id === v.id) return (
                <li key={v.id}>
                  <form className="flex gap-1 p-1" onSubmit={(e) => { e.preventDefault(); if (renaming.name.trim()) rename.mutate(renaming) }}>
                    <input autoFocus className="input py-1 text-sm" aria-label={`New name for ${v.name}`} maxLength={60} value={renaming.name}
                      onChange={(e) => setRenaming({ id: v.id, name: e.target.value })} onKeyDown={(e) => { if (e.key === 'Escape') setRenaming(null) }} />
                    <button className="btn-primary px-2 py-1 text-xs" disabled={!renaming.name.trim() || rename.isPending}>Save</button>
                  </form>
                  <FormError error={rename.error} />
                </li>
              )
              const active = savedId === v.id
              return (
                <li key={v.id} className={`group flex items-center rounded-md ${active ? on : off}`}>
                  <button className="flex min-w-0 flex-1 items-center gap-2.5 px-2.5 py-1.5 text-left text-sm" onClick={() => onPickSaved(v)} aria-current={active ? 'page' : undefined}>
                    <Bookmark size={15} className="shrink-0 opacity-70" /><span className="truncate">{v.name}</span>
                    {v.visibility !== 'me' && <Share2 size={12} className="shrink-0 text-zinc-400" aria-label={shareLabel(v)}><title>{shareLabel(v)}</title></Share2>}
                    <span className="ml-auto text-xs tabular-nums text-zinc-500">{v.count || ''}</span>
                  </button>
                  <Popover align="right" width="w-44" button={(open, toggle) => (
                    <button className={`mr-1 rounded p-1 text-zinc-400 hover:bg-zinc-200 hover:text-zinc-700 ${open ? 'visible' : 'invisible group-hover:visible group-focus-within:visible'}`}
                      onClick={toggle} aria-label={`Actions for ${v.name}`} aria-haspopup="menu" aria-expanded={open}><MoreHorizontal size={14} /></button>
                  )}>
                    {(close) => <ViewMenu disabledUp={i === 0} disabledDown={i === own.length - 1}
                      onEdit={() => { close(); nav(`/tickets/views/${v.id}`) }}
                      onRename={() => { close(); setRenaming({ id: v.id, name: v.name }) }}
                      onUp={() => { close(); move.mutate({ from: i, to: i - 1 }) }} onDown={() => { close(); move.mutate({ from: i, to: i + 1 }) }}
                      onDelete={() => { close(); remove.mutate(v.id) }} />}
                  </Popover>
                </li>
              )
            })}
            {needle && mine.length === 0 && own.length > 0 && <li className="px-2.5 py-1.5 text-xs text-zinc-500">No saved view matches.</li>}
          </ul>
        )}

        {/* Shared with me */}
        {others.length > 0 && (
          <>
            <div className="mt-4 border-b border-zinc-100 pb-1">
              <button className="flex w-full items-center gap-1 px-1.5 py-1.5 text-sm font-semibold" onClick={toggleShared} aria-expanded={sharedOpen}>
                Shared views<ChevronDown size={14} className={`ml-auto text-zinc-400 transition-transform ${sharedOpen ? 'rotate-180' : ''}`} />
              </button>
            </div>
            {sharedOpen && (
              <ul className="mt-1 space-y-0.5" aria-label="Shared views">
                {shared.map((v) => {
                  const active = savedId === v.id
                  return (
                    <li key={v.id} className={`group flex items-center rounded-md ${active ? on : off}`}>
                      <button className="flex min-w-0 flex-1 items-center gap-2.5 px-2.5 py-1.5 text-left text-sm" onClick={() => onPickSaved(v)} aria-current={active ? 'page' : undefined}
                        title={`${shareLabel(v)} by ${v.owner_name}`}>
                        <Users size={15} className="shrink-0 opacity-70" /><span className="truncate">{v.name}</span>
                        <span className="ml-auto text-xs tabular-nums text-zinc-500">{v.count || ''}</span>
                      </button>
                      {v.can_edit && !readOnly && (
                        <Popover align="right" width="w-44" button={(open, toggle) => (
                          <button className={`mr-1 rounded p-1 text-zinc-400 hover:bg-zinc-200 hover:text-zinc-700 ${open ? 'visible' : 'invisible group-hover:visible group-focus-within:visible'}`}
                            onClick={toggle} aria-label={`Actions for ${v.name}`} aria-haspopup="menu" aria-expanded={open}><MoreHorizontal size={14} /></button>
                        )}>
                          {(close) => <ViewMenu onEdit={() => { close(); nav(`/tickets/views/${v.id}`) }} onDelete={() => { close(); remove.mutate(v.id) }} />}
                        </Popover>
                      )}
                    </li>
                  )
                })}
                {needle && shared.length === 0 && <li className="px-2.5 py-1.5 text-xs text-zinc-500">No shared view matches.</li>}
              </ul>
            )}
          </>
        )}
        <FormError error={remove.error || move.error} />

        {/* Default views */}
        <div className="mt-4 border-b border-zinc-100 pb-1">
          <button className="flex w-full items-center gap-1 px-1.5 py-1.5 text-sm font-semibold" onClick={toggleDef} aria-expanded={defOpen}>
            Default views<ChevronDown size={14} className={`ml-auto text-zinc-400 transition-transform ${defOpen ? 'rotate-180' : ''}`} />
          </button>
        </div>
        {defOpen && <ul className="mt-1 space-y-0.5" aria-label="Default views">{defaults.filter((v) => !v.bottom).map(defaultRow)}</ul>}
        {defaults.some((v) => v.bottom) && (
          <ul className="mt-3 space-y-0.5 border-t border-zinc-100 pt-3" aria-label="Closed tickets">{defaults.filter((v) => v.bottom).map(defaultRow)}</ul>
        )}
        {needle && mine.length === 0 && shared.length === 0 && defaults.length === 0 && <p className="px-2.5 py-3 text-xs text-zinc-500">No view called “{q}”.</p>}
      </div>
    </nav>
  )
}

// Row menu for a saved view; delete asks for a second click in place.
// Shared views of someone else have no rename/move (edit page only).
function ViewMenu({ onEdit, onRename, onUp, onDown, onDelete, disabledUp, disabledDown }: {
  onEdit: () => void; onRename?: () => void; onUp?: () => void; onDown?: () => void; onDelete: () => void; disabledUp?: boolean; disabledDown?: boolean
}) {
  const [armed, setArmed] = useState(false)
  const row = 'flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm hover:bg-zinc-100 disabled:opacity-40'
  return (
    <div role="menu">
      <button role="menuitem" className={row} onClick={onEdit}><Share2 size={13} />Edit and share…</button>
      {onRename && <button role="menuitem" className={row} onClick={onRename}><Pencil size={13} />Rename</button>}
      {onUp && <button role="menuitem" className={row} disabled={disabledUp} onClick={onUp}><ArrowUp size={13} />Move up</button>}
      {onDown && <button role="menuitem" className={row} disabled={disabledDown} onClick={onDown}><ArrowDown size={13} />Move down</button>}
      <button role="menuitem" className={`${row} ${armed ? 'bg-red-600 text-white hover:bg-red-700' : 'text-red-600'}`} onClick={() => (armed ? onDelete() : setArmed(true))}>
        <Trash2 size={13} />{armed ? 'Click again to delete' : 'Delete'}
      </button>
    </div>
  )
}
