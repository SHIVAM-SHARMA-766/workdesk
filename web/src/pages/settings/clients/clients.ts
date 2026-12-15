import { useQuery, useQueryClient } from '@tanstack/react-query'
import { get } from '../../../lib/api'
import type { Mailbox, ProjectCount } from '../../../lib/types'

export const COLORS = ['#24292f', '#dc2626', '#ea580c', '#ca8a04', '#16a34a', '#0891b2', '#2563eb', '#7c3aed', '#db2777', '#64748b']

export const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`

export function useArchivedClients() {
  return useQuery({ queryKey: ['project-counts', 'archived'], queryFn: () => get<{ items: ProjectCount[] }>('/api/ticket-projects?archived=1') })
}

// The mailboxes whose new mail lands in a client.
export function useFeeds() {
  const q = useQuery({ queryKey: ['mailboxes'], queryFn: () => get<{ items: Mailbox[] }>('/api/mailboxes') })
  return (id: number) => (q.data?.items ?? []).filter((m) => m.project_id === id)
}

export function useRefreshClients() {
  const qc = useQueryClient()
  return () => Promise.all(['ticket-groups', 'project-counts', 'tickets', 'rules', 'teams'].map((k) => qc.invalidateQueries({ queryKey: [k] })))
}
