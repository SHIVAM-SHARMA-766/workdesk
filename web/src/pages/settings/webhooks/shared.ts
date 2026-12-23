import { useQuery } from '@tanstack/react-query'
import { get } from '../../../lib/api'

export interface WebhookEvent { name: string; group: string; label: string; about: string }

export interface Delivery {
  id: number; webhook_id: number; event: string; status: 'pending' | 'ok' | 'failed'; attempts: number
  next_at: string | null; response_code: number | null; response_body: string; error: string
  duration_ms: number | null; created_at: string; finished_at: string | null; payload?: unknown
}

export interface Webhook {
  id: number; name: string; url: string; events: string[]; active: boolean
  headers: { name: string; set: boolean }[]
  failing_since: string | null; disabled_at: string | null
  created_by: string; created_at: string; updated_at: string
  last_delivery: Delivery | null; pending: number; failed_7d: number
}

export const useWebhookEvents = () =>
  useQuery({ queryKey: ['webhook-events'], queryFn: () => get<WebhookEvent[]>('/api/webhooks/events'), staleTime: Infinity })

export const useWebhooks = () => useQuery({ queryKey: ['webhooks'], queryFn: () => get<Webhook[]>('/api/webhooks') })

export const useWebhook = (id: string | undefined) =>
  useQuery({ queryKey: ['webhook', id], queryFn: () => get<Webhook>(`/api/webhooks/${id}`), enabled: !!id })

// state of a webhook in words, with a colour, for badges.
export function hookState(w: Webhook): { text: string; cls: string } {
  if (w.disabled_at) return { text: 'Turned off: kept failing', cls: 'bg-red-50 text-red-700' }
  if (!w.active) return { text: 'Off', cls: 'bg-zinc-100 text-zinc-600' }
  if (w.failing_since) return { text: 'Failing', cls: 'bg-amber-50 text-amber-800' }
  return { text: 'On', cls: 'bg-emerald-50 text-emerald-700' }
}

export const DELIVERY_LABEL: Record<Delivery['status'], string> = { ok: 'Delivered', pending: 'Waiting', failed: 'Failed' }
