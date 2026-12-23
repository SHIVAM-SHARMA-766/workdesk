import { useQuery } from '@tanstack/react-query'
import { get } from '../../../lib/api'

export interface ApiToken {
  id: number; name: string; prefix: string; write: boolean
  expires_at: string | null; last_used_at: string | null; last_used_ip: string; created_at: string
  user_id: number; owner: string
}

export const useTokens = (all = false, enabled = true) =>
  useQuery({ queryKey: ['api-tokens', all], queryFn: () => get<{ items: ApiToken[] }>(`/api/auth/tokens${all ? '?all=1' : ''}`), enabled })

export const EXPIRIES: [number, string][] = [[7, '7 days'], [30, '30 days'], [90, '90 days'], [365, 'A year'], [0, 'Never']]
