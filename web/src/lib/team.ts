import { useQuery } from '@tanstack/react-query'
import { get } from './api'
import type { Team, Teammate } from './types'

// People who can be given work: active, and not viewers. (The server still
// checks module and project/board access when assigning.)
export function useTeam() {
  const q = useQuery({ queryKey: ['agents'], queryFn: () => get<{ items: Teammate[] }>('/api/agents'), staleTime: 60_000 })
  const active = (q.data?.items ?? []).filter((p) => (p.status ?? 'active') === 'active' && p.role !== 'viewer')
  // Someone without a name goes by the part of their email before the @, so it
  // fits a picker; the whole address when two people share that part.
  const local = (p: Teammate) => p.email.split('@')[0]
  const people = active.map((p) => ({
    ...p, label: p.name || (active.some((x) => x.id !== p.id && !x.name && local(x) === local(p)) ? p.email : local(p)),
  }))
  return { people, isPending: q.isPending }
}

export const personName = (p: Pick<Teammate, 'name' | 'email'>) => p.name || p.email

// "Asha Rao (me) · away" for pickers.
export const optionLabel = (p: Teammate, meId?: number) =>
  `${p.label || personName(p)}${p.id === meId ? ' (me)' : ''}${p.away ? ' · away' : ''}`

// The chosen person in full, for a picker too narrow for the whole name.
export const personTitle = (people: Teammate[], id?: number | null) => {
  const p = people.find((x) => x.id === id)
  return p && (p.name ? `${p.name} (${p.email})` : p.email)
}

export function useTeams() {
  return useQuery({ queryKey: ['teams'], queryFn: () => get<{ items: Team[] }>('/api/teams').then((r) => r.items), staleTime: 60_000 })
}
