import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Ban, Check, Search, ShieldOff, Trash2 } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { FormError } from '../../auth/AuthLayout'
import { ConfirmButton } from '../../components/ConfirmButton'
import { del, get, patch, post } from '../../lib/api'
import { ago, fullTime } from '../../lib/format'
import { useAccess } from '../../lib/access'

interface BlockedSender { id: number; pattern: string; domain: boolean; note: string; created_by: string; created_at: string; hits: number; last_hit_at: string | null }

const CHOICES: [number, string][] = [[0, 'Keep it'], [7, 'After 7 days'], [14, 'After 14 days'], [30, 'After 30 days'], [60, 'After 60 days'], [90, 'After 90 days']]

// Settings › Spam: when old spam goes to Trash (admins), and the senders
// whose mail goes straight to spam (anyone working tickets).
export function SpamSection() {
  const { isAdmin } = useAccess()
  return (
    <div className="space-y-6">
      {isAdmin && <OldSpam />}
      <BlockedList />
    </div>
  )
}

function OldSpam() {
  const qc = useQueryClient()
  const st = useQuery({ queryKey: ['settings'], queryFn: () => get<{ spam_delete_days: number }>('/api/settings') })
  const counts = useQuery({ queryKey: ['ticket-counts'], queryFn: () => get<Record<string, number>>('/api/tickets/counts') })
  const saved = st.data?.spam_delete_days ?? 0
  const [picked, setPicked] = useState<number | null>(null)
  const days = picked ?? saved
  const due = useQuery({ queryKey: ['spam-due', days], enabled: days > 0, queryFn: () => get<{ count: number }>(`/api/tickets/spam-due?days=${days}`).then((r) => r.count) })
  const save = useMutation({
    mutationFn: (d: number) => patch('/api/settings', { spam_delete_days: d }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['settings'] }); setPicked(null) },
    onError: () => setPicked(null),
  })
  const pick = (d: number) => { setPicked(d); save.mutate(d) }
  const n = due.data ?? 0
  const inSpam = counts.data?.spam ?? 0
  return (
    <section className="card p-6">
      <fieldset disabled={!st.isSuccess || save.isPending}>
        <legend className="text-sm font-semibold text-zinc-900">Move old spam to Trash</legend>
        <p className="mt-1 text-sm text-zinc-500">Counted from when the ticket was marked as spam. Trash then deletes it for good after its own 30 days.</p>
        <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3" role="radiogroup" aria-label="Move old spam to Trash">
          {CHOICES.map(([d, label]) => (
            <button key={d} type="button" role="radio" aria-checked={days === d} onClick={() => d !== days && pick(d)}
              className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-left text-sm ${days === d ? 'border-brand-500 bg-brand-50 font-medium text-brand-800' : 'border-zinc-200 text-zinc-700 hover:border-zinc-300'}`}>
              <span className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${days === d ? 'border-brand-600 bg-brand-600 text-white' : 'border-zinc-300'}`}>{days === d && <Check size={10} strokeWidth={3} />}</span>
              {label}
            </button>
          ))}
        </div>
      </fieldset>
      <div className="mt-4 rounded-lg bg-zinc-50 px-4 py-3 text-sm text-zinc-700" role="status" data-testid="spam-preview">
        {days === 0
          ? 'Spam stays in the Spam view until someone deletes it.'
          : due.isSuccess
            ? n > 0 ? <>{n} spam ticket{n === 1 ? ' is' : 's are'} older than that; {n === 1 ? 'it goes' : 'they go'} to Trash within a few minutes{picked === null ? '' : ' of saving'}.</> : 'No spam is that old yet. From now on, spam goes to Trash as it passes this age.'
            : 'Counting…'}
        {save.isSuccess && picked === null && <span className="ml-1 inline-flex items-center gap-1 text-emerald-700"><Check size={13} />Saved</span>}
      </div>
      <FormError error={save.error} />
      <p className="mt-4 flex flex-wrap items-center gap-x-2 text-sm text-zinc-600">
        <ShieldOff size={14} className="text-zinc-400" />
        {inSpam} ticket{inSpam === 1 ? ' is' : 's are'} in Spam.
        <Link to="/tickets?view=spam" className="font-medium text-brand-600 hover:underline">Open Spam</Link>
      </p>
    </section>
  )
}

function BlockedList() {
  const qc = useQueryClient()
  const { readOnly } = useAccess()
  const [q, setQ] = useState('')
  const list = useQuery({ queryKey: ['blocked-senders', q], queryFn: () => get<{ items: BlockedSender[] }>(`/api/blocked-senders?q=${encodeURIComponent(q.trim())}`) })
  const [pattern, setPattern] = useState('')
  const [note, setNote] = useState('')
  const [added, setAdded] = useState('')
  const done = () => { qc.invalidateQueries({ queryKey: ['blocked-senders'] }); qc.invalidateQueries({ queryKey: ['sender-check'] }) }
  const add = useMutation({
    mutationFn: () => post<BlockedSender>('/api/blocked-senders', { pattern, note }),
    onSuccess: (b) => { setAdded(b.pattern); setPattern(''); setNote(''); done() },
  })
  const remove = useMutation({ mutationFn: (id: number) => del(`/api/blocked-senders/${id}`), onSuccess: done })
  const submit = (e: FormEvent) => { e.preventDefault(); setAdded(''); add.mutate() }
  const items = list.data?.items ?? []
  return (
    <section className="card p-6" aria-labelledby="blocked-h">
      <h2 id="blocked-h" className="text-sm font-semibold text-zinc-900">Blocked senders</h2>
      <p className="mt-1 text-sm text-zinc-500">New mail from these addresses and domains becomes a ticket already marked as spam, read, with no rules, SLA or notifications. A domain covers its subdomains too. Replies on tickets they already have come in as usual.</p>
      {!readOnly && (
        <form onSubmit={submit} className="mt-4 grid gap-2 sm:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_auto] sm:items-end" aria-label="Block a sender">
          <div>
            <label className="mb-1 block text-xs font-medium text-zinc-600" htmlFor="blk-pattern">Address or domain</label>
            <input id="blk-pattern" className="input" required maxLength={254} placeholder="offers@promo.io or promo.io" value={pattern} onChange={(e) => { setAdded(''); setPattern(e.target.value) }} />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-zinc-600" htmlFor="blk-note">Note <span className="font-normal text-zinc-400">(optional)</span></label>
            <input id="blk-note" className="input" maxLength={200} placeholder="Why" value={note} onChange={(e) => setNote(e.target.value)} />
          </div>
          <button className="btn-primary" disabled={add.isPending || !pattern.trim()}><Ban size={14} />{add.isPending ? 'Blocking…' : 'Block'}</button>
        </form>
      )}
      <FormError error={add.error || remove.error} />
      {added && <p className="mt-2 flex items-center gap-1 text-sm text-emerald-700" role="status"><Check size={14} />{added} is blocked.</p>}
      {(items.length > 0 || q) && (
        <div className="relative mt-5">
          <Search size={14} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-zinc-400" />
          <input className="input pl-8" type="search" aria-label="Search blocked senders" placeholder="Search blocked senders" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
      )}
      {list.isPending && <p className="mt-4 text-sm text-zinc-500">Loading…</p>}
      {list.isSuccess && items.length === 0 && <p className="mt-4 text-sm text-zinc-500">{q ? 'No blocked sender matches.' : 'No one is blocked. Block a sender here or from a spam ticket.'}</p>}
      {items.length > 0 && (
        <ul className="mt-3 divide-y divide-zinc-100 rounded-lg border border-zinc-200" aria-label="Blocked senders">
          {items.map((b) => (
            <li key={b.id} className="flex items-start gap-3 px-3 py-2.5" data-blocked={b.pattern}>
              <span className="min-w-0 flex-1">
                <span className="flex flex-wrap items-center gap-2">
                  <span className="break-all text-sm font-medium text-zinc-900">{b.pattern}</span>
                  {b.domain && <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-[11px] font-medium text-zinc-600">Whole domain</span>}
                </span>
                <span className="mt-0.5 flex flex-wrap gap-x-3 text-xs text-zinc-500">
                  {b.note && <span className="text-zinc-700">{b.note}</span>}
                  <span title={fullTime(b.created_at)}>Blocked {ago(b.created_at)}{b.created_by ? ` by ${b.created_by}` : ''}</span>
                  <span>{b.hits === 0 ? 'Nothing stopped yet' : <>{b.hits} email{b.hits === 1 ? '' : 's'} stopped{b.last_hit_at && <>, last <span title={fullTime(b.last_hit_at)}>{ago(b.last_hit_at)}</span></>}</>}</span>
                </span>
              </span>
              {!readOnly && (
                <ConfirmButton onConfirm={() => remove.mutate(b.id)} disabled={remove.isPending} className="btn-ghost shrink-0 px-2 py-1 text-xs text-zinc-600 hover:text-red-600" confirmLabel="Unblock?" ariaLabel={`Unblock ${b.pattern}`}>
                  <Trash2 size={13} />Unblock
                </ConfirmButton>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
