import { useQuery, useQueryClient } from '@tanstack/react-query'
import { get } from '../lib/api'
import type { Me } from '../lib/types'

export function useMe() {
  return useQuery({ queryKey: ['me'], queryFn: () => get<Me>('/api/auth/me'), staleTime: 60_000 })
}

export function useRefreshMe() {
  const qc = useQueryClient()
  return () => qc.invalidateQueries({ queryKey: ['me'] })
}
