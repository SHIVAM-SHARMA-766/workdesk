import { Meta } from '../../components/Meta'
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, Merge, Plus, Search, X } from 'lucide-react'
import { useDeferredValue, useEffect, useMemo, useState } from 'react'
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { FormError } from '../../auth/AuthLayout'
import { ConfirmButton } from '../../components/ConfirmButton'
import { get, post } from '../../lib/api'
import { ago, fullTime } from '../../lib/format'
import type { Ticket, TicketDetail } from '../../lib/types'
import { ProjectChip, StatusPill } from './shared'

const MAX = 21 // the primary plus 20 merged into it (server limit)

interface MergeResult { ticket: Ticket; merged: number[]; messages: number; cc_added: string[] }

// Merge duplicate tickets on a page of its own (no popup). The person picks
// which ticket stays (the primary); the others' conversations, time, links
// and tags move into it and they close, pointing at it.
export function MergeTickets() {
  const nav = useNavigate()
  const qc = useQueryClient()
  const back = (useLocation().state as { back?: string } | null)?.back ?? '/tickets'
  const [params, setParams] = useSearchParams()
  const ids = useMemo(() => [...new Set((params.get('ids') ?? '').split(',').map(Number).filter((n) => n > 0))].slice(0, MAX), [params])
  const setIds = (next: number[]) => setParams({ ids: next.join(',') }, { replace: true, state: { back } })

  const loaded = useQueries({
    queries: ids.map((id) => ({ queryKey: ['ticket', id, 'peek'], queryFn: () => get<TicketDetail>(`/api/tickets/${id}?peek=1`) })),
  })
  const tickets = loaded.map((q) => q.data?.ticket).filter((t): t is Ticket => !!t)
  const failed = ids.filter((_, i) => loaded[i]?.isError)
  const mergeable = tickets.filter((t) => t.merged_into_id == null && t.status !== 'spam')

  // The oldest ticket still in play stays by default (it holds the original
  // request); a resolved or closed one only when every ticket is.
  const [primaryPick, setPrimary] = useState<number | null>(null)
  const byAge = [...mergeable].sort((a, b) => a.created_at.localeCompare(b.created_at))
  const oldest = byAge.find((t) => !['resolved', 'closed'].includes(t.status)) ?? byAge[0]
  const primary = mergeable.find((t) => t.id === primaryPick) ?? oldest
  const others = mergeable.filter((t) => t.id !== primary?.id)
  const newPeople = [...new Set(others.flatMap((t) => [t.requester_email.toLowerCase(), ...(t.cc_emails ?? [])])
    .filter((e) => e && e !== primary?.requester_email.toLowerCase() && !(primary?.cc_emails ?? []).includes(e)))]
  const [addCc, setAddCc] = useState(true)

  // Search to add more, with the primary requester's other tickets suggested.
  const [q, setQ] = useState('')
  const term = useDeferredValue(q.trim())
  const lookup = term || primary?.requester_email || ''
  const found = useQuery({
    queryKey: ['tickets', 'merge-search', lookup],
    queryFn: () => get<{ items: Ticket[] }>(`/api/tickets?view=all&limit=8&q=${encodeURIComponent(lookup)}`),
    enabled: lookup.length > 0,
  })
  const candidates = (found.data?.items ?? []).filter((t) => !ids.includes(t.id))

  const merge = useMutation({
    mutationFn: () => post<MergeResult>(`/api/tickets/${primary!.id}/merge`, { ids: others.map((t) => t.id), add_cc: addCc && newPeople.length > 0 }),
    onSuccess: (r) => {
      ['ticket', 'tickets', 'tickets-fresh', 'ticket-counts', 'project-counts', 'ticket-activity'].forEach((k) => qc.invalidateQueries({ queryKey: [k] }))
      nav(`/tickets/${r.ticket.id}`, { replace: true })
    },
  })

  useEffect(() => { document.title = 'Merge tickets · workdesk' }, [])

  const messageCount = others.reduce((n, t) => n + t.message_count, 0)
  const loading = loaded.some((x) => x.isPending)

  return (
    <div className="h-full overflow-y-auto bg-zinc-50">
      <div className="mx-auto max-w-3xl px-4 py-6 md:py-8">
        <Link to={back} className="mb-4 inline-flex items-center gap-1 text-sm text-zinc-500 hover:text-brand-600"><ArrowLeft size={14} />Back</Link>
        <h1 className="flex items-center gap-2 text-xl font-semibold"><Merge size={20} className="text-brand-600" />Merge tickets</h1>
        <p className="mt-1 text-sm text-zinc-600">Pick the ticket that stays. The others’ conversations, time logs, links and tags move into it, and they close with a pointer to it. A merge cannot be undone.</p>

        <section className="card mt-6 p-0" aria-label="Tickets to merge">
          <header className="flex items-center justify-between border-b border-zinc-200 px-4 py-2.5">
            <h2 className="text-sm font-semibold">Tickets <span className="font-normal text-zinc-500">({mergeable.length})</span></h2>
            <span className="hidden text-xs text-zinc-500 sm:inline">The primary keeps its number, requester and properties</span>
          </header>
          {ids.length === 0 && <p className="px-4 py-6 text-sm text-zinc-500">No tickets yet. Search below to add the ones to merge.</p>}
          <ul className="divide-y divide-zinc-100">
            {ids.map((id, i) => {
              const t = loaded[i]?.data?.ticket
              if (!t) return (
                <li key={id} className="flex items-center gap-3 px-4 py-3 text-sm text-zinc-500">
                  <span className="font-mono">#{id}</span>
                  <span className="flex-1">{loaded[i]?.isError ? 'Not found, or not in your projects.' : 'Loading…'}</span>
                  <RemoveBtn id={id} onClick={() => setIds(ids.filter((x) => x !== id))} />
                </li>
              )
              const blocked = t.merged_into_id != null ? `Already merged into #${t.merged_into_id}` : t.status === 'spam' ? 'Marked as spam' : ''
              const isPrimary = !blocked && t.id === primary?.id
              return (
                <li key={id} className={`flex items-start gap-3 px-4 py-3 ${isPrimary ? 'bg-brand-50/60' : ''} ${blocked ? 'opacity-60' : ''}`}>
                  <input type="radio" name="primary" className="mt-1" aria-label={`Keep #${t.id} as the primary`} disabled={!!blocked}
                    checked={isPrimary} onChange={() => setPrimary(t.id)} />
                  <label className="min-w-0 flex-1 cursor-pointer" onClick={() => !blocked && setPrimary(t.id)}>
                    <span className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs text-zinc-500">#{t.id}</span>
                      <span className="truncate text-sm font-medium" title={t.subject}>{t.subject || '(no subject)'}</span>
                      {isPrimary && <span className="rounded bg-brand-600 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-white">Primary</span>}
                    </span>
                    <span className="mt-1 flex flex-wrap items-center gap-2 text-xs text-zinc-500">
                      <StatusPill s={t.status} name={t.status_name} color={t.status_color} />
                      <ProjectChip name={t.project_name} color={t.project_color} keyText={t.project_key} group={t.group_name} groupColor={t.group_color} />
                      <Meta>
                        <span className="truncate" title={t.requester_email}>{t.requester_name || t.requester_email}</span>
                        <span className="whitespace-nowrap">{t.message_count} message{t.message_count === 1 ? '' : 's'}</span>
                        <span className="whitespace-nowrap" title={fullTime(t.created_at)}>opened {ago(t.created_at)}</span>
                      </Meta>
                    </span>
                    {blocked && <span className="mt-1 block text-xs text-amber-700">{blocked}; it will be left out.</span>}
                  </label>
                  <RemoveBtn id={id} onClick={() => setIds(ids.filter((x) => x !== id))} />
                </li>
              )
            })}
          </ul>
          {ids.length < MAX && (
            <div className="border-t border-zinc-200 px-4 py-3">
              <label htmlFor="merge-search" className="label">Add a ticket</label>
              <div className="relative">
                <Search size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-zinc-400" />
                <input id="merge-search" className="input pl-8" placeholder="Search by #number, subject, words or email" value={q} onChange={(e) => setQ(e.target.value)} autoFocus={ids.length <= 1} />
              </div>
              {!term && primary && candidates.length > 0 && <p className="mt-2 text-xs text-zinc-500">Other tickets from {primary.requester_email}</p>}
              {candidates.length > 0 && (
                <ul className="mt-1.5 space-y-1" aria-label="Search results">
                  {candidates.map((t) => (
                    <li key={t.id}>
                      <button type="button" className="flex w-full items-center gap-2 rounded-md border border-zinc-200 bg-white px-2.5 py-1.5 text-left text-sm hover:border-brand-300 hover:bg-brand-50 disabled:cursor-not-allowed disabled:opacity-50"
                        disabled={t.merged_into_id != null} onClick={() => { setIds([...ids, t.id]); setQ('') }}>
                        <Plus size={14} className="shrink-0 text-zinc-400" />
                        <span className="font-mono text-xs text-zinc-500">#{t.id}</span>
                        <span className="min-w-0 flex-1 truncate">{t.subject || '(no subject)'}</span>
                        <span className="hidden truncate text-xs text-zinc-500 sm:inline">{t.requester_email}</span>
                        {t.merged_into_id != null ? <span className="text-xs text-zinc-500">merged</span> : <StatusPill s={t.status} name={t.status_name} color={t.status_color} />}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {term && found.isSuccess && candidates.length === 0 && <p className="mt-2 text-xs text-zinc-500">No other tickets match “{term}”.</p>}
            </div>
          )}
        </section>

        {primary && others.length > 0 && (
          <section className="card mt-4 space-y-3 p-4" aria-label="Merge summary">
            {['resolved', 'closed'].includes(primary.status) && (
              <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">You are keeping #{primary.id}, which is {primary.status_name || primary.status}. The merged conversation continues on a {primary.status} ticket; pick an open one to keep it in the queue.</p>
            )}
            {newPeople.length > 0 && (
              <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" className="mt-0.5" checked={addCc} onChange={(e) => setAddCc(e.target.checked)} />
                <span>Copy the other requesters on replies (Cc)
                  <span className="block text-xs text-zinc-500">{newPeople.join(', ')}</span>
                </span>
              </label>
            )}
            <ul className="list-disc space-y-1 pl-5 text-sm text-zinc-700">
              <li>{messageCount} message{messageCount === 1 ? '' : 's'} from {others.map((t) => `#${t.id}`).join(', ')} move{others.length === 1 ? 's' : ''} into <b>#{primary.id}</b>, in time order.</li>
              <li>{others.length === 1 ? 'That ticket closes' : 'Those tickets close'} without emailing anyone, and {others.length === 1 ? 'shows' : 'show'} “Merged into #{primary.id}”.</li>
              <li>Replies to the old emails thread into #{primary.id}.</li>
            </ul>
          </section>
        )}

        {failed.length > 0 && <p className="mt-3 text-sm text-amber-700">#{failed.join(', #')} could not be loaded and will be left out.</p>}
        {merge.error && <div className="mt-3"><FormError error={merge.error} /></div>}

        <div className="mt-5 flex items-center gap-2">
          <ConfirmButton className="btn-primary" disabled={!primary || others.length === 0 || loading || merge.isPending} onConfirm={() => merge.mutate()}
            confirmLabel={`Merge for good? Click again`}>
            <Merge size={14} />{merge.isPending ? 'Merging…' : primary && others.length > 0 ? `Merge ${others.length + 1} tickets into #${primary.id}` : 'Merge'}
          </ConfirmButton>
          <Link to={back} className="btn-ghost border border-zinc-200">Cancel</Link>
          {mergeable.length < 2 && !loading && <span className="text-xs text-zinc-500">Add at least one more ticket.</span>}
        </div>
      </div>
    </div>
  )
}

function RemoveBtn({ id, onClick }: { id: number; onClick: () => void }) {
  return (
    <button type="button" className="rounded p-1 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700" onClick={onClick} aria-label={`Remove #${id}`} title="Remove from this merge"><X size={14} /></button>
  )
}
