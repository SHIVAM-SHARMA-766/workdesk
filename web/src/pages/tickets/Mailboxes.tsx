import { useQuery } from '@tanstack/react-query'
import { AlertCircle, Check, ChevronDown, Copy, Mails, Merge } from 'lucide-react'
import { Link } from 'react-router-dom'
import { get } from '../../lib/api'
import type { Mailbox, Ticket, TicketCopy, TicketStatus } from '../../lib/types'
import { Popover, STATUS_LABEL } from './shared'

// What only shows once several mailboxes share one list: which mailbox a
// ticket came to, switching between them, and one email that reached two.

// Short names: the display name, or the address when two mailboxes share a
// name or have none.
export function mailboxNames(items: Mailbox[]): Map<number, string> {
  const same = (n: string) => items.filter((m) => m.display_name.trim().toLowerCase() === n.trim().toLowerCase()).length > 1
  return new Map(items.map((m) => [m.id, m.display_name.trim() && !same(m.display_name) ? m.display_name.trim() : m.email]))
}

interface Count { mailbox_id: number; total: number; unread: number }

// The list header's switcher. Counts are the open list's own (view and other
// filters), per mailbox. `query` is the list's query string.
export function MailboxSwitcher({ mailboxes, value, query, onPick }: { mailboxes: Mailbox[]; value: string; query: string; onPick: (v: string) => void }) {
  const sp = new URLSearchParams(query)
  sp.delete('mailbox'); sp.delete('sort')
  const key = sp.toString()
  const counts = useQuery({ queryKey: ['tickets', 'mailbox-counts', key], queryFn: () => get<{ items: Count[] }>(`/api/tickets/mailbox-counts?${key}`), refetchInterval: 60_000 })
  const names = mailboxNames(mailboxes)
  const by = new Map(counts.data?.items.map((c) => [c.mailbox_id, c]))
  const sum = (k: 'total' | 'unread') => (counts.data?.items ?? []).reduce((n, c) => n + c[k], 0)
  const picked = value ? value.split(',') : []
  const one = picked.length === 1 ? mailboxes.find((m) => String(m.id) === picked[0]) : undefined
  const label = picked.length === 0 ? 'All mailboxes' : one ? names.get(one.id)! : `${picked.length} mailboxes`
  const row = 'flex min-h-10 w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm hover:bg-zinc-100 md:min-h-0'
  const num = (total: number, unread: number) => counts.data && (
    <span className="flex shrink-0 items-center gap-1.5 text-xs tabular-nums text-zinc-500">
      {unread > 0 && <span className="rounded-full bg-brand-50 px-1.5 font-medium text-brand-700">{unread} unread</span>}{total}
    </span>
  )
  return (
    <Popover width="w-80" button={(o, t) => (
      <button onClick={t} aria-haspopup="menu" aria-expanded={o} aria-label={`Mailbox: ${label}`} title="Switch mailbox" data-testid="mailbox-switcher"
        className={`flex max-w-40 items-center gap-1.5 rounded-md border px-2 py-1 text-sm font-medium hover:bg-zinc-100 sm:max-w-56 ${picked.length ? 'border-brand-300 bg-brand-50 text-brand-800' : 'border-zinc-200 text-zinc-700'}`}>
        {one ? <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: one.color }} /> : <Mails size={14} className="shrink-0 text-zinc-500" />}
        {/* Squeezed by the filter panel, the switcher keeps only its icon. */}<span className="truncate @md:@max-2xl:hidden">{label}</span><ChevronDown size={13} className="shrink-0 text-zinc-400" />
      </button>
    )}>
      {(close) => (
        <div role="menu" aria-label="Mailbox" className="max-h-[70vh] overflow-y-auto">
          <button role="menuitemradio" aria-checked={picked.length === 0} className={row} onClick={() => { close(); onPick('') }}>
            <Mails size={14} className="shrink-0 text-zinc-500" /><span className="flex-1 font-medium">All mailboxes</span>
            {num(sum('total'), sum('unread'))}<Check size={14} className={`shrink-0 text-brand-600 ${picked.length ? 'invisible' : ''}`} />
          </button>
          {mailboxes.map((m) => {
            const on = picked.includes(String(m.id))
            const name = names.get(m.id)!
            return (
              <button key={m.id} role="menuitemradio" aria-checked={on} data-mailbox-pick={m.id} className={row} onClick={() => { close(); onPick(String(m.id)) }}>
                <span className="mx-[3px] h-2 w-2 shrink-0 rounded-full" style={{ background: m.color }} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{name}</span>
                  {name !== m.email && <span className="block truncate text-xs text-zinc-500">{m.email}</span>}
                </span>
                {m.enabled && m.last_error && <span title="Cannot sync" className="shrink-0 text-red-600"><AlertCircle size={13} aria-label="Cannot sync" /></span>}
                {!m.enabled && <span className="shrink-0 text-xs text-zinc-500">Paused</span>}
                {num(by.get(m.id)?.total ?? 0, by.get(m.id)?.unread ?? 0)}
                <Check size={14} className={`shrink-0 text-brand-600 ${on ? '' : 'invisible'}`} />
              </button>
            )
          })}
        </div>
      )}
    </Popover>
  )
}

// A list row's mailbox.
export function MailboxTag({ t, name, className = '' }: { t: Ticket; name: string; className?: string }) {
  return (
    <span className={`inline-flex min-w-0 items-center gap-1 ${className}`} title={`Received in ${t.mailbox_email}`} data-testid="row-mailbox">
      <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: t.mailbox_color }} /><span className="truncate">{name}</span>
    </span>
  )
}

const listOf = (xs: string[]) => [...new Set(xs)].join(', ')

// A list row's mark that the same email opened a ticket elsewhere too.
export function CopyMark({ copies }: { copies: TicketCopy[] }) {
  return (
    <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap font-medium text-sky-700" data-testid="row-copies"
      title={`The same email also came to ${listOf(copies.map((c) => c.mailbox_email))}`}>
      <Copy size={11} className="shrink-0" />Also {copies.map((c) => `#${c.ticket_id}`).join(', ')}
    </span>
  )
}

// On the ticket: the other tickets this email opened, so two people do not
// answer the same customer, and a way to make them one.
export function CopiesBanner({ t, copies, canMerge, back }: { t: Ticket; copies: TicketCopy[]; canMerge: boolean; back: string }) {
  const mergeable = copies.filter((c) => !c.archived)
  return (
    <div className="flex flex-wrap items-center gap-2 border-b border-sky-200 bg-sky-50 px-4 py-2 text-sm text-sky-900 md:px-6" role="status" data-testid="copies-banner">
      <Copy size={14} className="shrink-0" />
      <span className="min-w-0 flex-1">The same email also came to {copies.map((c, i) => (
        <span key={c.ticket_id}>{i > 0 && ', '}<b className="[overflow-wrap:anywhere]">{c.mailbox_email}</b> as <Link to={`/tickets/${c.ticket_id}`} className="font-medium underline">#{c.ticket_id}</Link>
          {' '}<span className="text-sky-700">({c.status_name || STATUS_LABEL[c.status as TicketStatus]}, {c.assignee_name || 'unassigned'}{c.archived && ', archived'})</span></span>
      ))}.</span>
      {canMerge && mergeable.length > 0 && (
        <Link to={`/tickets/merge?ids=${[t.id, ...mergeable.map((c) => c.ticket_id)].join(',')}`} state={{ back }} className="btn border border-sky-300 bg-white py-1 text-xs text-sky-900 hover:bg-sky-100">
          <Merge size={13} />Merge…
        </Link>
      )}
    </div>
  )
}
