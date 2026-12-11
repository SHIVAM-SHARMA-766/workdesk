import { useQueryClient } from '@tanstack/react-query'
import { Eye, PenLine } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { put } from '../../lib/api'
import { ago, fullTime, initials } from '../../lib/format'
import type { Present } from '../../lib/types'

export type PresenceState = Present['state']

const BEAT_MS = 15_000

const VERB: Record<PresenceState, string> = {
  viewing: 'is viewing', replying: 'is replying', noting: 'is adding a note', forwarding: 'is forwarding',
}
const writing = (p: Present) => p.state !== 'viewing'

// Tells the server who is on this ticket and in what state, every 15
// seconds and at once when the state changes or the tab comes back; leaves
// when the page closes or moves to another ticket. When the ticket moved
// on since it was loaded (new message, someone's change), it reloads.
export function usePresence(id: number, state: PresenceState, lastMessageId: number | null) {
  const qc = useQueryClient()
  const [others, setOthers] = useState<Present[]>([])
  const knownRef = useRef(lastMessageId)
  knownRef.current = lastMessageId
  const stateRef = useRef(state)
  stateRef.current = state

  useEffect(() => {
    if (!id) return
    let alive = true
    let version = ''
    const beat = async () => {
      try {
        const r = await put<{ others: Present[]; last_message_id: number; updated_at: string }>(`/api/tickets/${id}/presence`, { state: stateRef.current })
        if (!alive) return
        setOthers(r.others)
        const k = knownRef.current
        const moved = (version !== '' && version !== r.updated_at) || (k !== null && r.last_message_id !== k)
        version = r.updated_at
        if (moved) {
          qc.invalidateQueries({ queryKey: ['ticket', id] })
          qc.invalidateQueries({ queryKey: ['ticket-activity', id] })
        }
      } catch { /* a missed beat is fine; the next one tries again */ }
    }
    beat()
    const timer = setInterval(() => { if (document.visibilityState === 'visible') beat() }, BEAT_MS)
    const onVisible = () => { if (document.visibilityState === 'visible') beat() }
    document.addEventListener('visibilitychange', onVisible)
    const leave = () => {
      // keepalive lets the request finish while the page unloads.
      fetch(`/api/tickets/${id}/presence`, { method: 'DELETE', headers: { 'X-Workdesk': '1' }, credentials: 'same-origin', keepalive: true }).catch(() => {})
    }
    window.addEventListener('pagehide', leave)
    return () => {
      alive = false
      clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('pagehide', leave)
      leave()
      setOthers([])
    }
  }, [id, qc])

  // A new state is told at once, not at the next beat.
  const first = useRef(true)
  useEffect(() => {
    if (first.current) { first.current = false; return }
    if (id) put(`/api/tickets/${id}/presence`, { state }).then((r) => setOthers((r as { others: Present[] }).others)).catch(() => {})
  }, [id, state])

  return others
}

function Face({ p, size = 'h-6 w-6 text-[10px]' }: { p: Present; size?: string }) {
  return (
    <span className={`relative flex ${size} shrink-0 items-center justify-center rounded-full font-semibold ring-2 ring-white ${writing(p) ? 'bg-amber-500 text-white' : 'bg-zinc-200 text-zinc-700'}`}>
      {initials(p.name, '')}
    </span>
  )
}

const sentence = (ps: Present[]) => {
  const names = (list: Present[]) => list.length <= 2 ? list.map((p) => p.name).join(' and ') : `${list[0].name} and ${list.length - 1} others`
  const w = ps.filter(writing)
  const v = ps.filter((p) => !writing(p))
  const parts: string[] = []
  if (w.length === 1) parts.push(`${w[0].name} ${VERB[w[0].state]}`)
  else if (w.length > 1) parts.push(`${names(w)} are writing`)
  if (v.length) parts.push(`${names(v)} ${v.length === 1 ? 'is' : 'are'} viewing`)
  return parts.join(' · ')
}

// The strip under the ticket toolbar: who else is here and what they do.
export function PresenceBar({ others }: { others: Present[] }) {
  if (!others.length) return null
  const busy = others.some(writing)
  return (
    <div role="status" aria-label="Others on this ticket"
      className={`flex items-center gap-2.5 border-b px-4 py-1.5 text-sm md:px-6 ${busy ? 'border-amber-200 bg-amber-50 text-amber-900' : 'border-zinc-200 bg-zinc-50 text-zinc-700'}`}>
      <span className="flex -space-x-1.5">
        {others.slice(0, 4).map((p) => (
          <span key={p.user_id} title={`${p.name} ${VERB[p.state]} · since ${fullTime(p.since)}`}><Face p={p} /></span>
        ))}
      </span>
      {busy ? <PenLine size={14} className="shrink-0" /> : <Eye size={14} className="shrink-0 text-zinc-500" />}
      <span className="min-w-0 flex-1 truncate">{sentence(others)}</span>
      {busy && <span className="hidden shrink-0 text-xs text-amber-800 sm:inline">Check with them before you answer</span>}
    </div>
  )
}

// Small faces on a list row: who has the ticket open right now.
export function PresenceDots({ others }: { others?: Present[] }) {
  if (!others?.length) return null
  const label = others.map((p) => `${p.name} ${VERB[p.state]} (${ago(p.since)})`).join(', ')
  return (
    <span className="flex shrink-0 items-center -space-x-1" title={label} aria-label={label}>
      {others.some(writing) ? <PenLine size={11} className="mr-1.5 text-amber-600" /> : <Eye size={11} className="mr-1.5 text-zinc-400" />}
      {others.slice(0, 3).map((p) => <Face key={p.user_id} p={p} size="h-4 w-4 text-[8px]" />)}
    </span>
  )
}
