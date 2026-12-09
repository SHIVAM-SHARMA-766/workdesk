import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Check, MailX } from 'lucide-react'
import { FormError } from '../../auth/AuthLayout'
import { del } from '../../lib/api'
import { ago } from '../../lib/format'
import type { BouncedAddress } from '../../lib/types'

// Marking an address fixed lifts the warning; a new bounce brings it back.
export function useClearBounce() {
  const qc = useQueryClient()
  return useMutation({
    mutationFn: (email: string) => del(`/api/bounces/${encodeURIComponent(email)}`),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['ticket'] }); qc.invalidateQueries({ queryKey: ['bounces'] }) },
  })
}

// The warning above Send when a recipient bounced before.
export function BouncedWarning({ list, armed }: { list: BouncedAddress[]; armed: boolean }) {
  const clear = useClearBounce()
  if (list.length === 0) return null
  return (
    <div role="alert" className="border-b border-red-200 bg-red-50 px-4 py-2.5 text-sm" data-testid="bounce-warning">
      <p className="flex items-center gap-1.5 font-medium text-red-800">
        <MailX size={14} />{list.length === 1 ? 'Earlier mail to this address could not be delivered' : 'Earlier mail to these addresses could not be delivered'}
      </p>
      <ul className="mt-1.5 space-y-1">
        {list.map((b) => (
          <li key={b.email} className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-xs">
            <b className="font-medium text-zinc-800">{b.email}</b>
            <span className="text-zinc-600">{b.reason || 'Delivery failed'}{b.status && ` (${b.status})`} · {ago(b.last_at)}{b.bounces > 1 && ` · ${b.bounces} times`}</span>
            <button type="button" className="ml-auto flex items-center gap-1 font-medium text-brand-700 hover:underline disabled:opacity-50" disabled={clear.isPending}
              onClick={() => clear.mutate(b.email)} title="The customer gave a working address or fixed their mailbox">
              <Check size={12} />Mark as fixed
            </button>
          </li>
        ))}
      </ul>
      <p className="mt-1.5 text-xs text-zinc-600">
        {armed ? 'Click Send anyway to send it regardless.' : 'Check the address with the customer another way, or mark it fixed. Sending will ask once more.'}
      </p>
      <FormError error={clear.error} />
    </div>
  )
}
