import { useQuery } from '@tanstack/react-query'
import { AlarmClock, PanelLeftClose } from 'lucide-react'
import { useEffect, useRef } from 'react'
import { get } from '../../lib/api'
import { initials } from '../../lib/format'
import type { Mailbox, Ticket } from '../../lib/types'
import { PRIORITY_DOT, VIEW_LABEL } from './shared'
import { nearestDue } from '../../components/Sla'
import { PresenceDots } from './Presence'
import { mailboxNames } from './Mailboxes'

const SORT_LABEL: Record<string, string> = { '': 'Last activity', created: 'Date created', due: 'Due soonest', priority: 'Priority' }

// Compact time to the response target: "15h", "3d", red once overdue.
function dueChip(iso: string | null) {
  if (!iso) return null
  const mins = (new Date(iso).getTime() - Date.now()) / 60000
  const a = Math.abs(mins)
  const text = a < 60 ? `${Math.max(1, Math.round(a))}m` : a < 1440 ? `${Math.round(a / 60)}h` : a < 43200 ? `${Math.round(a / 1440)}d` : `${Math.round(a / 43200)}mo`
  return { text, over: mins < 0 }
}

// The list the ticket was opened from, beside the conversation
// (Freshdesk split view). `search` is the list page's query string.
export function TicketListPane({ search, currentId, onOpen, onCollapse, onIds }: {
  search: string
  currentId: number
  onOpen: (id: number) => void
  onCollapse: () => void
  onIds: (ids: number[]) => void
}) {
  const sp = new URLSearchParams(search)
  if (!sp.get('view')) sp.set('view', 'inbox')
  sp.set('limit', '100')
  const q = sp.toString()
  const list = useQuery({ queryKey: ['tickets', 'pane', q], queryFn: () => get<{ items: Ticket[]; next_cursor?: string }>(`/api/tickets?${q}`), refetchInterval: 30_000 })
  const items = list.data?.items ?? []
  const boxes = useQuery({ queryKey: ['mailboxes'], queryFn: () => get<{ items: Mailbox[] }>('/api/mailboxes') }).data?.items ?? []
  const picked = sp.get('mailbox') ?? ''
  const only = picked && !picked.includes(',') ? boxes.find((m) => String(m.id) === picked) : undefined
  const names = mailboxNames(boxes)
  const idsKey = items.map((t) => t.id).join(',')
  useEffect(() => { if (list.data) onIds(items.map((t) => t.id)) }, [idsKey]) // eslint-disable-line react-hooks/exhaustive-deps

  // Keep the open ticket in view as j/k move through the list.
  const activeRef = useRef<HTMLButtonElement>(null)
  useEffect(() => { activeRef.current?.scrollIntoView({ block: 'nearest' }) }, [currentId, list.isSuccess])

  const view = sp.get('view') ?? 'inbox'
  const filtered = [...sp.keys()].some((k) => !['view', 'sort', 'limit', 'sv', 'tz', ...(only ? ['mailbox'] : [])].includes(k))
  return (
    <nav aria-label="Ticket list" className="flex h-full w-72 shrink-0 flex-col border-r border-zinc-200 bg-white">
      <div className="flex items-center gap-2 border-b border-zinc-100 px-3 py-2">
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium">{VIEW_LABEL[view] ?? 'Tickets'}{only && <span className="font-normal text-zinc-500"> · {names.get(only.id)}</span>}{filtered && <span className="font-normal text-zinc-500"> · filtered</span>}</p>
          <p className="text-[11px] text-zinc-500">{list.data ? `${items.length}${list.data.next_cursor ? '+' : ''} ticket${items.length === 1 ? '' : 's'}` : 'Loading…'} · {SORT_LABEL[sp.get('sort') ?? ''] ?? 'Last activity'}</p>
        </div>
        <button className="btn-ghost p-1.5" onClick={onCollapse} aria-label="Hide ticket list" title="Hide ticket list"><PanelLeftClose size={16} /></button>
      </div>
      <ul className="flex-1 overflow-y-auto">
        {list.data && items.length === 0 && <li className="p-4 text-sm text-zinc-500">No tickets in this list.</li>}
        {items.map((t) => {
          const active = t.id === currentId
          const nd = nearestDue(t)
          const due = nd ? { ...dueChip(nd.iso)!, what: nd.what } : null
          return (
            <li key={t.id}>
              <button ref={active ? activeRef : undefined} onClick={() => onOpen(t.id)} aria-current={active ? 'page' : undefined} data-pane-ticket={t.id}
                className={`flex w-full gap-2.5 border-b border-l-[3px] border-b-zinc-100 px-3 py-2.5 text-left ${active ? 'border-l-brand-600 bg-brand-50/70' : 'border-l-transparent hover:bg-zinc-50'}`}>
                <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-zinc-100 text-[10px] font-semibold text-zinc-600">
                  {initials(t.requester_name, t.requester_email)}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-center gap-1.5">
                    {boxes.length > 1 && !only && <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: t.mailbox_color }} title={`Received in ${t.mailbox_email}`} />}
                    <span className="truncate text-xs text-zinc-500">{t.requester_name || t.requester_email}</span>
                    {due && (
                      <span className={`ml-auto flex shrink-0 items-center gap-0.5 text-[11px] ${due.over ? 'font-medium text-red-600' : 'text-zinc-500'}`} title={`${due.what} ${due.over ? 'overdue' : 'due'}`}>
                        <AlarmClock size={11} />{due.text}
                      </span>
                    )}
                  </span>
                  <span className={`mt-0.5 flex items-center gap-1.5 text-sm ${t.unread ? 'font-semibold' : ''}`}>
                    {(t.priority === 'high' || t.priority === 'urgent') && <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${PRIORITY_DOT[t.priority]}`} />}
                    <span className="truncate">{t.subject || '(no subject)'}</span>
                    {t.id !== currentId && <span className="ml-auto"><PresenceDots others={t.present} /></span>}
                  </span>
                  <span className="mt-0.5 block truncate text-xs italic text-zinc-400">{t.snippet}</span>
                </span>
              </button>
            </li>
          )
        })}
      </ul>
    </nav>
  )
}
