import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronRight, MailCheck } from 'lucide-react'
import { Link, useNavigate } from 'react-router-dom'
import { FormError } from '../../../auth/AuthLayout'
import { get, patch } from '../../../lib/api'
import type { NoticeTemplate } from '../../../lib/types'

export const NOTICE_WHEN: Record<string, string> = {
  ack: 'When a customer’s email opens a new ticket',
  resolved: 'When an agent marks a ticket resolved',
  closed: 'When an agent closes a ticket (not sent if it was resolved first)',
}

export function useNotices() {
  return useQuery({
    queryKey: ['customer-notifications'],
    queryFn: () => get<{ items: NoticeTemplate[]; vars: Record<string, string> }>('/api/customer-notifications'),
  })
}

// "All mailboxes" or "2 use their own · 1 off".
export function mailboxSummary(n: NoticeTemplate) {
  const custom = n.mailboxes.filter((m) => m.mode === 'custom').length
  const off = n.mailboxes.filter((m) => m.mode === 'off').length
  if (!custom && !off) return n.mailboxes.length === 1 ? 'Your mailbox' : `All ${n.mailboxes.length} mailboxes`
  return [custom && `${custom} with their own email`, off && `${off} off`].filter(Boolean).join(' · ')
}

export function NoticesList() {
  const qc = useQueryClient()
  const nav = useNavigate()
  const q = useNotices()
  const toggle = useMutation({
    mutationFn: ({ event, enabled }: { event: string; enabled: boolean }) => patch(`/api/customer-notifications/${event}`, { enabled }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['customer-notifications'] }),
  })
  return (
    <div className="space-y-4">
      <p className="text-sm text-zinc-600">Emails workdesk sends to customers on its own, from the ticket’s mailbox and in the same thread. Each starts off; turn one on when its wording suits you.</p>
      {q.isPending && <p className="text-sm text-zinc-500">Loading…</p>}
      <FormError error={q.error} />
      <ul className="space-y-3">
        {(q.data?.items ?? []).map((n) => (
          <li key={n.event} className="card flex items-start gap-3 p-4" data-notice={n.event}>
            <span className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${n.enabled ? 'bg-emerald-50 text-emerald-600' : 'bg-zinc-100 text-zinc-400'}`}><MailCheck size={18} /></span>
            <button className="min-w-0 flex-1 text-left" onClick={() => nav(`/settings/customer-notifications/${n.event}`)}>
              <span className="flex flex-wrap items-center gap-2 text-sm font-semibold text-zinc-900">
                {n.label}
                <span className={`rounded px-1.5 text-[10px] font-medium ${n.enabled ? 'bg-emerald-50 text-emerald-700' : 'bg-zinc-100 text-zinc-500'}`}>{n.enabled ? 'On' : 'Off'}</span>
              </span>
              <span className="mt-0.5 block text-xs text-zinc-600">{NOTICE_WHEN[n.event]}</span>
              <span className="mt-1 block truncate text-xs text-zinc-500">Subject: {n.subject}</span>
              <span className="mt-1 flex flex-wrap gap-x-3 text-[11px] text-zinc-500">
                <span>{mailboxSummary(n)}</span>
                <span>{n.sent_30d} sent in the last 30 days</span>
              </span>
            </button>
            <label className="flex shrink-0 cursor-pointer items-center" title={n.enabled ? 'Turn off' : 'Turn on'}>
              <input type="checkbox" role="switch" className="peer sr-only" checked={n.enabled} disabled={toggle.isPending}
                onChange={(e) => toggle.mutate({ event: n.event, enabled: e.target.checked })} aria-label={`${n.label} on`} />
              <span className="relative h-5 w-9 rounded-full bg-zinc-300 transition-colors after:absolute after:left-0.5 after:top-0.5 after:h-4 after:w-4 after:rounded-full after:bg-white after:shadow after:transition-transform peer-checked:bg-brand-600 peer-checked:after:translate-x-4" />
            </label>
            <Link to={`/settings/customer-notifications/${n.event}`} className="text-zinc-300 hover:text-zinc-600" aria-label={`Edit ${n.label}`}><ChevronRight size={16} /></Link>
          </li>
        ))}
      </ul>
      <FormError error={toggle.error} />
    </div>
  )
}
