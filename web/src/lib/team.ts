import { useQuery } from '@tanstack/react-query'
import { get } from './api'
import type { Teammate } from './types'

// People who can be given work: active, and not viewers. (The server still
// checks module and project/board access when assigning.)
export function useTeam() {
  const q = useQuery({ queryKey: ['agents'], queryFn: () => get<{ items: Teammate[] }>('/api/agents'), staleTime: 60_000 })
  const people = (q.data?.items ?? []).filter((p) => (p.status ?? 'active') === 'active' && p.role !== 'viewer')
  return { people, isPending: q.isPending }
}

export const personName = (p: Pick<Teammate, 'name' | 'email'>) => p.name || p.email
