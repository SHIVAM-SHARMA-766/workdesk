import { ChevronRight, Plus, Webhook as WebhookIcon } from 'lucide-react'
import { Link } from 'react-router-dom'
import { FormError } from '../../../auth/AuthLayout'
import { ago, fullTime } from '../../../lib/format'
import { DELIVERY_LABEL, hookState, useWebhooks } from './shared'

// Settings › Webhooks: every webhook, with how its last delivery went.
export function WebhooksList() {
  const hooks = useWebhooks()
  return (
    <div className="space-y-6">
      <section aria-labelledby="hooks-head">
        <div className="mb-3 flex items-center gap-3">
          <h2 id="hooks-head" className="text-sm font-semibold">Webhooks</h2>
          <Link to="/settings/webhooks/new" className="btn-primary ml-auto"><Plus size={15} />New webhook</Link>
        </div>
        <FormError error={hooks.error} />
        {hooks.isPending && <p className="text-sm text-zinc-500">Loading…</p>}
        {hooks.data?.length === 0 && <p className="rounded-xl border border-dashed border-zinc-300 px-4 py-5 text-sm text-zinc-500">None yet. Add one per receiving tool, so each has its own secret and log.</p>}
        {!!hooks.data?.length && (
          <ul className="card divide-y divide-zinc-100" aria-label="Webhooks">
            {hooks.data.map((w) => {
              const st = hookState(w)
              const last = w.last_delivery
              return (
                <li key={w.id}>
                  <Link to={`/settings/webhooks/${w.id}`} className="flex items-start gap-3 px-5 py-3.5 hover:bg-zinc-50" data-webhook={w.name}>
                    <WebhookIcon size={16} className="mt-0.5 shrink-0 text-zinc-400" />
                    <span className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-baseline gap-x-2 text-sm">
                        <span className="font-medium text-zinc-900 [overflow-wrap:anywhere]">{w.name}</span>
                        <span className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${st.cls}`}>{st.text}</span>
                      </span>
                      <span className="mt-0.5 block truncate font-mono text-xs text-zinc-500">{w.url}</span>
                      <span className="mt-0.5 flex flex-wrap gap-x-3 text-xs text-zinc-500">
                        <span>{w.events.length} event{w.events.length === 1 ? '' : 's'}</span>
                        {last ? <span className={last.status === 'failed' ? 'text-red-700' : ''}>Last: {DELIVERY_LABEL[last.status].toLowerCase()} <time dateTime={last.created_at} title={fullTime(last.created_at)}>{ago(last.created_at)}</time></span> : <span>Nothing sent yet</span>}
                        {w.pending > 0 && <span>{w.pending} waiting</span>}
                        {w.failed_7d > 0 && <span className="text-red-700">{w.failed_7d} failed this week</span>}
                      </span>
                    </span>
                    <ChevronRight size={16} className="mt-0.5 shrink-0 text-zinc-400" />
                  </Link>
                </li>
              )
            })}
          </ul>
        )}
      </section>
    </div>
  )
}
