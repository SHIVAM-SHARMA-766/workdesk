import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Check, Moon } from 'lucide-react'
import { useState } from 'react'
import { FormError } from '../auth/AuthLayout'
import { useRefreshMe } from '../auth/useMe'
import { put } from '../lib/api'
import { fullTime, ymd } from '../lib/format'
import { DateTimeInput } from './DateInput'

export interface AwayChoice { label: string; until: Date | null }

// Common away lengths, worked out from now.
export function awayChoices(): AwayChoice[] {
  const now = new Date()
  const at9 = (d: Date) => { const x = new Date(d); x.setHours(9, 0, 0, 0); return x }
  const tomorrow = new Date(now); tomorrow.setDate(now.getDate() + 1)
  const monday = new Date(now); monday.setDate(now.getDate() + ((8 - now.getDay()) % 7 || 7))
  const endOfDay = new Date(now); endOfDay.setHours(18, 0, 0, 0)
  const list: AwayChoice[] = [{ label: 'For 1 hour', until: new Date(now.getTime() + 3600_000) }]
  if (endOfDay.getTime() - now.getTime() > 3600_000) list.push({ label: 'Until 6 PM today', until: endOfDay })
  list.push({ label: 'Until tomorrow 9 AM', until: at9(tomorrow) }, { label: 'Until Monday 9 AM', until: at9(monday) }, { label: 'Until I switch back', until: null })
  return list
}

// Saving your own availability (or, with agentId, an admin setting someone's).
export function useSetAvailability(agentId?: number) {
  const qc = useQueryClient()
  const refreshMe = useRefreshMe()
  return useMutation({
    mutationFn: (v: { away: boolean; until?: Date | null; note?: string }) =>
      put(agentId ? `/api/agents/${agentId}/availability` : '/api/auth/availability', { away: v.away, until: v.until ? v.until.toISOString() : null, note: v.note ?? '' }),
    onSuccess: () => {
      refreshMe()
      ;['agents', 'teams', 'agent'].forEach((k) => qc.invalidateQueries({ queryKey: [k] }))
    },
  })
}

export function awayText(until: string | null | undefined) {
  return until ? `Away until ${fullTime(until)}` : 'Away until they switch back'
}

// The full control: status, quick lengths, a custom time and a note.
export function AvailabilityPanel({ away, until, note, agentId, who = 'you', narrow }: { away: boolean; until: string | null; note: string; agentId?: number; who?: string; narrow?: boolean }) {
  const set = useSetAvailability(agentId)
  const [custom, setCustom] = useState('')
  const [text, setText] = useState(note)
  const self = who === 'you'
  return (
    <div className="space-y-4">
      <div className={`flex items-start gap-3 rounded-lg px-3 py-2.5 text-sm ${away ? 'bg-amber-50 text-amber-900' : 'bg-emerald-50 text-emerald-900'}`} role="status">
        {away ? <Moon size={16} className="mt-0.5" /> : <Check size={16} className="mt-0.5" />}
        <div className="min-w-0 flex-1">
          <p className="font-medium">{away ? (until ? `Away until ${fullTime(until)}` : 'Away until switched back') : 'Available'}</p>
          <p className="text-xs opacity-80">{away ? `${self ? 'You are' : `${who} is`} skipped by round-robin and team alerts.${note ? ` Note: ${note}` : ''}` : `${self ? 'You get' : `${who} gets`} new tickets by round-robin and team alerts.`}</p>
        </div>
        {away && <button type="button" className="btn-primary py-1 text-xs" disabled={set.isPending} onClick={() => set.mutate({ away: false })}>{self ? 'I’m back' : 'Mark available'}</button>}
      </div>
      <div>
        <p className="label">{away ? 'Change the away time' : 'Go away'}</p>
        <div className="flex flex-wrap gap-1.5">
          {awayChoices().map((c) => (
            <button key={c.label} type="button" className="rounded-full border border-zinc-200 bg-white px-2.5 py-1 text-xs hover:border-amber-300 hover:bg-amber-50 disabled:opacity-50"
              disabled={set.isPending} onClick={() => set.mutate({ away: true, until: c.until, note: text })}>{c.label}</button>
          ))}
        </div>
      </div>
      <div className={`grid gap-3 ${narrow ? '' : 'sm:grid-cols-2'}`}>
        <div className="min-w-0">
          <label className="label" htmlFor={`aw-until-${agentId ?? 'me'}`}>Or until</label>
          <div className="flex gap-2">
            <div className="min-w-0 flex-1"><DateTimeInput id={`aw-until-${agentId ?? 'me'}`} ariaLabel="Away until" min={ymd()} value={custom} onChange={setCustom} /></div>
            <button type="button" className="btn-ghost border border-zinc-200" disabled={!custom || set.isPending} onClick={() => set.mutate({ away: true, until: new Date(custom), note: text })}>Set</button>
          </div>
        </div>
        <div className="min-w-0">
          <label className="label" htmlFor={`aw-note-${agentId ?? 'me'}`}>Note <span className="font-normal text-zinc-400">(shown next to {self ? 'your' : 'their'} name while away)</span></label>
          <div className="flex gap-2">
            <input id={`aw-note-${agentId ?? 'me'}`} className="input min-w-0 py-1.5" maxLength={120} placeholder="e.g. On leave, back Monday" value={text} onChange={(e) => setText(e.target.value)} />
            {away && text !== note && <button type="button" className="btn-ghost border border-zinc-200" disabled={set.isPending} onClick={() => set.mutate({ away: true, until: until ? new Date(until) : null, note: text })}>Save</button>}
          </div>
        </div>
      </div>
      <FormError error={set.error} />
    </div>
  )
}

// A small dot on an avatar: green available, amber away.
export function StatusDot({ away }: { away: boolean }) {
  return <span className={`absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full ring-2 ring-zinc-50 ${away ? 'bg-amber-400' : 'bg-emerald-500'}`} aria-hidden />
}

// The quick chooser that opens inline in the sidebar footer.
export function StatusChooser({ away, until, onDone }: { away: boolean; until: string | null; onDone: () => void }) {
  const set = useSetAvailability()
  const pick = (v: { away: boolean; until?: Date | null }) => set.mutate(v, { onSuccess: onDone })
  return (
    <div className="mb-1 rounded-lg border border-zinc-200 bg-white p-1.5 text-xs shadow-sm" role="group" aria-label="Availability">
      {away && <p className="px-2 py-1 text-[11px] text-amber-700">{until ? `Away until ${fullTime(until)}` : 'Away until you switch back'}</p>}
      <button className={`flex w-full items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-zinc-100 ${!away ? 'font-medium' : ''}`} disabled={set.isPending} onClick={() => pick({ away: false })}>
        <span className="h-2 w-2 rounded-full bg-emerald-500" />Available{!away && <Check size={12} className="ml-auto" />}
      </button>
      <p className="mt-1 px-2 text-[10px] font-semibold uppercase tracking-wide text-zinc-400">Away</p>
      {awayChoices().map((c) => (
        <button key={c.label} className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-zinc-100" disabled={set.isPending} onClick={() => pick({ away: true, until: c.until })}>
          <span className="h-2 w-2 rounded-full bg-amber-400" />{c.label}
        </button>
      ))}
      <FormError error={set.error} />
    </div>
  )
}
