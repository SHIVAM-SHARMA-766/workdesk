import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Archive, Check } from 'lucide-react'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { FormError } from '../../auth/AuthLayout'
import { get, patch } from '../../lib/api'

const CHOICES: [number, string][] = [[0, 'Never'], [30, 'After 30 days'], [60, 'After 60 days'], [90, 'After 90 days'], [180, 'After 6 months'], [365, 'After a year']]

// Settings › Archive: how long resolved and closed tickets stay in the live
// lists before they are put away on their own. Saves on pick.
export function ArchiveSection() {
  const qc = useQueryClient()
  const st = useQuery({ queryKey: ['settings'], queryFn: () => get<{ archive_after_days: number }>('/api/settings') })
  const counts = useQuery({ queryKey: ['ticket-counts'], queryFn: () => get<Record<string, number>>('/api/tickets/counts') })
  const saved = st.data?.archive_after_days ?? 0
  const [picked, setPicked] = useState<number | null>(null)
  const days = picked ?? saved
  const due = useQuery({
    queryKey: ['archive-due', days], enabled: days > 0,
    queryFn: () => get<{ tickets: number }>(`/api/tickets/archive-due?days=${days}`).then((r) => r.tickets),
  })
  const save = useMutation({
    mutationFn: (d: number) => patch('/api/settings', { archive_after_days: d }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['settings'] }); setPicked(null) },
    onError: () => setPicked(null),
  })
  const pick = (d: number) => { setPicked(d); save.mutate(d) }
  const inArchive = counts.data?.archive ?? 0
  const n = due.data ?? 0

  return (
    <section className="card p-6">
      <fieldset disabled={!st.isSuccess || save.isPending}>
        <legend className="text-sm font-semibold text-zinc-900">Archive resolved and closed tickets</legend>
        <p className="mt-1 text-sm text-zinc-500">Counted from when the ticket was resolved or closed.</p>
        <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3" role="radiogroup" aria-label="Archive resolved and closed tickets">
          {CHOICES.map(([d, label]) => (
            <button key={d} type="button" role="radio" aria-checked={days === d} onClick={() => d !== days && pick(d)}
              className={`flex items-center gap-2 rounded-lg border px-3 py-2 text-left text-sm ${days === d ? 'border-brand-500 bg-brand-50 font-medium text-brand-800' : 'border-zinc-200 text-zinc-700 hover:border-zinc-300'}`}>
              <span className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-full border ${days === d ? 'border-brand-600 bg-brand-600 text-white' : 'border-zinc-300'}`}>{days === d && <Check size={10} strokeWidth={3} />}</span>
              {label}
            </button>
          ))}
        </div>
      </fieldset>
      <div className="mt-4 rounded-lg bg-zinc-50 px-4 py-3 text-sm text-zinc-700" role="status" data-testid="archive-preview">
        {days === 0
          ? 'Nothing is archived on its own. Agents can still archive resolved and closed tickets from a ticket or the list.'
          : due.isSuccess
          ? n > 0
            ? <>{n} ticket{n === 1 ? ' has' : 's have'} been resolved or closed for longer than that; {n === 1 ? 'it goes' : 'they go'} to the Archive within a few minutes{picked === null ? '' : ' of saving'}.</>
            : 'No ticket is old enough yet. From now on, tickets go to the Archive as they pass this age.'
          : 'Counting…'}
        {save.isSuccess && picked === null && <span className="ml-1 inline-flex items-center gap-1 text-emerald-700"><Check size={13} />Saved</span>}
      </div>
      <FormError error={save.error} />
      <p className="mt-4 flex flex-wrap items-center gap-x-2 text-sm text-zinc-600">
        <Archive size={14} className="text-zinc-400" />
        {inArchive} ticket{inArchive === 1 ? ' is' : 's are'} in the Archive.
        <Link to="/tickets?view=archive" className="font-medium text-brand-600 hover:underline">Open the Archive</Link>
      </p>
    </section>
  )
}
