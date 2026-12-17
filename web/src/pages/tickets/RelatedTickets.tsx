import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link2, Plus, Search, X } from 'lucide-react'
import { useDeferredValue, useState } from 'react'
import { Link } from 'react-router-dom'
import { FormError } from '../../auth/AuthLayout'
import { del, get, post } from '../../lib/api'
import { useAccess } from '../../lib/access'
import { ago } from '../../lib/format'
import type { Ticket } from '../../lib/types'
import { STATUS_DOT, STATUS_LABEL } from './shared'

// "Related tickets" in the ticket's fields: tickets about the same thing
// (one outage reported by several people, a follow-up to an older request).
// Linking is inline: search by number, subject, words or email; with an empty
// box the same requester's other tickets are offered. A link shows on both
// tickets and is undone from either.
export function RelatedTickets({ t }: { t: Ticket }) {
  const qc = useQueryClient()
  const { readOnly } = useAccess()
  const related = useQuery({ queryKey: ['ticket-related', t.id], queryFn: () => get<{ items: Ticket[] }>(`/api/tickets/${t.id}/related`) })
  const [adding, setAdding] = useState(false)
  const [q, setQ] = useState('')
  const term = useDeferredValue(q.trim())
  const lookup = term || t.requester_email
  const found = useQuery({
    queryKey: ['tickets', 'related-search', lookup],
    queryFn: () => get<{ items: Ticket[] }>(`/api/tickets?view=all&limit=8&q=${encodeURIComponent(lookup)}`),
    enabled: adding && lookup.length > 0,
  })
  const items = related.data?.items ?? []
  const linked = new Set([t.id, ...items.map((x) => x.id)])
  const candidates = (found.data?.items ?? []).filter((x) => !linked.has(x.id) && x.merged_into_id == null)
  const refresh = () => ['ticket-related', 'ticket-activity', 'links'].forEach((k) => qc.invalidateQueries({ queryKey: [k] }))
  const link = useMutation({
    mutationFn: (other: number) => post(`/api/tickets/${t.id}/related`, { ticket_id: other }),
    onSuccess: () => { refresh(); setQ('') },
  })
  const unlink = useMutation({ mutationFn: (other: number) => del(`/api/tickets/${t.id}/related/${other}`), onSuccess: refresh })
  const close = () => { setAdding(false); setQ('') }

  return (
    <div data-testid="related-tickets">
      <div className="mb-1.5 flex items-center justify-between">
        <span className="label mb-0">Related tickets{items.length > 0 && <span className="ml-1 font-normal text-zinc-500">{items.length}</span>}</span>
        {!readOnly && !adding && (
          <button className="flex items-center gap-1 rounded px-1.5 py-0.5 text-xs font-medium text-brand-600 hover:bg-brand-50" onClick={() => setAdding(true)}>
            <Plus size={12} />Link ticket
          </button>
        )}
      </div>

      {adding && (
        <div className="mb-2 rounded-lg border border-brand-200 bg-brand-50/40 p-2">
          <div className="relative">
            <Search size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-zinc-400" />
            <input className="input py-1.5 pl-7 pr-8 text-sm" placeholder="#number, subject or email" aria-label="Find a ticket to link"
              value={q} onChange={(e) => setQ(e.target.value)} autoFocus
              onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close() } }} />
            <button className="absolute right-1.5 top-1/2 -translate-y-1/2 rounded p-1 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700" onClick={close} aria-label="Stop linking" title="Done (Esc)"><X size={13} /></button>
          </div>
          <p className="mt-1.5 px-0.5 text-[11px] text-zinc-500">{term ? 'Matching tickets' : `Other tickets from ${t.requester_name || 'this requester'}`}</p>
          <ul className="mt-1 max-h-60 space-y-0.5 overflow-y-auto" aria-label="Tickets to link">
            {candidates.map((x) => (
              <li key={x.id}>
                <button className="flex w-full items-start gap-2 rounded px-1.5 py-1.5 text-left text-sm hover:bg-white disabled:opacity-50" disabled={link.isPending}
                  onClick={() => link.mutate(x.id)} aria-label={`Link #${x.id}`}>
                  <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${STATUS_DOT[x.status]}`} title={x.status_name || STATUS_LABEL[x.status]} />
                  <span className="min-w-0 flex-1">
                    <span className="line-clamp-2 leading-snug text-zinc-800"><span className="mr-1 font-mono text-[11px] text-zinc-500">#{x.id}</span>{x.subject || '(no subject)'}</span>
                    <span className="block truncate text-[11px] text-zinc-500">{x.requester_name || x.requester_email} · {ago(x.last_message_at)}</span>
                  </span>
                  <Link2 size={13} className="mt-1 shrink-0 text-brand-600" />
                </button>
              </li>
            ))}
          </ul>
          {found.data && candidates.length === 0 && <p className="px-1.5 py-1 text-xs text-zinc-500">{term ? 'No other ticket matches.' : 'No other tickets from them. Search above.'}</p>}
          <FormError error={link.error} />
        </div>
      )}

      {related.data && items.length === 0 && !adding && (
        <p className="rounded-md border border-dashed border-zinc-300 px-2.5 py-2 text-xs text-zinc-500">None.{!readOnly && ' Link tickets about the same problem so they are handled together.'}</p>
      )}
      <ul className="space-y-1.5" aria-label="Related tickets">
        {items.map((x) => (
          <li key={x.id} className="group relative rounded-lg border border-zinc-200 bg-white hover:border-brand-400" data-related={x.id}>
            <Link to={`/tickets/${x.id}`} className="block py-1.5 pl-2.5 pr-8 text-sm">
              <span className="line-clamp-2 leading-snug text-zinc-900"><span className="mr-1 font-mono text-[11px] text-zinc-500">#{x.id}</span>{x.subject || '(no subject)'}</span>
              <span className="mt-0.5 flex items-center gap-1.5 text-[11px] text-zinc-500">
                <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${x.status_color ? '' : STATUS_DOT[x.status]}`} style={x.status_color ? { background: x.status_color } : undefined} />
                {x.status_name || STATUS_LABEL[x.status]}<span>·</span><span className="truncate">{x.assignee_name || 'Unassigned'}</span>
              </span>
            </Link>
            {!readOnly && (
              <button className="absolute right-1 top-1 rounded p-1 text-zinc-400 hover:bg-red-50 hover:text-red-600 focus:opacity-100 disabled:opacity-50 lg:opacity-0 lg:group-hover:opacity-100"
                onClick={() => unlink.mutate(x.id)} disabled={unlink.isPending} aria-label={`Unlink #${x.id}`} title="Unlink"><X size={13} /></button>
            )}
          </li>
        ))}
      </ul>
      <FormError error={related.error ?? unlink.error} />
    </div>
  )
}
