import { useMutation, useQueryClient } from '@tanstack/react-query'
import { KeySquare, Plus } from 'lucide-react'
import { Link } from 'react-router-dom'
import { FormError } from '../../../auth/AuthLayout'
import { ConfirmButton } from '../../../components/ConfirmButton'
import { del } from '../../../lib/api'
import { useAccess } from '../../../lib/access'
import { ago, fmtDate, fullTime } from '../../../lib/format'
import { useTokens, type ApiToken } from './shared'

function expiry(t: ApiToken) {
  if (!t.expires_at) return <span>Never expires</span>
  const left = new Date(t.expires_at).getTime() - Date.now()
  if (left <= 0) return <span className="font-medium text-red-700">Expired {fmtDate(t.expires_at)}</span>
  return <span className={left < 7 * 864e5 ? 'font-medium text-amber-700' : ''}>Expires {fmtDate(t.expires_at)}</span>
}

function TokenRow({ t, owner, onRevoke, busy }: { t: ApiToken; owner?: boolean; onRevoke: () => void; busy: boolean }) {
  return (
    <li className="flex items-start gap-3 px-5 py-3.5" data-token={t.name}>
      <KeySquare size={16} className="mt-0.5 shrink-0 text-zinc-400" />
      <div className="min-w-0 flex-1">
        <span className="flex flex-wrap items-baseline gap-x-2 text-sm">
          <span className="font-medium text-zinc-900 [overflow-wrap:anywhere]">{t.name}</span>
          <span className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${t.write ? 'bg-amber-50 text-amber-800' : 'bg-zinc-100 text-zinc-600'}`}>{t.write ? 'Read and write' : 'Read only'}</span>
          {owner && <span className="text-xs text-zinc-500">{t.owner}</span>}
        </span>
        <span className="mt-0.5 flex flex-wrap gap-x-3 text-xs text-zinc-500">
          <span className="font-mono">{t.prefix}…</span>
          {expiry(t)}
          <span>{t.last_used_at ? <>Used <time dateTime={t.last_used_at} title={fullTime(t.last_used_at)}>{ago(t.last_used_at)}</time> from <span className="font-mono">{t.last_used_ip || 'unknown'}</span></> : 'Never used'}</span>
        </span>
      </div>
      <ConfirmButton className="btn-ghost shrink-0 text-red-600" disabled={busy} ariaLabel={`Revoke ${t.name}`} confirmLabel="Click again to revoke" onConfirm={onRevoke}>Revoke</ConfirmButton>
    </li>
  )
}

// Settings › API tokens: your tokens, and for admins everyone else's.
export function TokensList() {
  const { isAdmin, user } = useAccess()
  const qc = useQueryClient()
  const mine = useTokens()
  const all = useTokens(true, isAdmin)
  const revoke = useMutation({ mutationFn: (id: number) => del(`/api/auth/tokens/${id}`), onSuccess: () => qc.invalidateQueries({ queryKey: ['api-tokens'] }) })
  const others = (all.data?.items ?? []).filter((t) => t.user_id !== user?.id)
  const origin = window.location.origin
  return (
    <div className="space-y-6">
      <section aria-labelledby="my-tokens">
        <div className="mb-3 flex items-center gap-3">
          <h2 id="my-tokens" className="text-sm font-semibold">Your tokens</h2>
          <Link to="/settings/api-tokens/new" className="btn-primary ml-auto"><Plus size={15} />New token</Link>
        </div>
        <FormError error={mine.error ?? revoke.error} />
        {mine.isPending && <p className="text-sm text-zinc-500">Loading…</p>}
        {mine.data?.items.length === 0 && <p className="rounded-xl border border-dashed border-zinc-300 px-4 py-5 text-sm text-zinc-500">None yet. Make one for each script or tool, so you can revoke one without breaking the others.</p>}
        {!!mine.data?.items.length && (
          <ul className="card divide-y divide-zinc-100" aria-label="Your tokens">
            {mine.data.items.map((t) => <TokenRow key={t.id} t={t} busy={revoke.isPending} onRevoke={() => revoke.mutate(t.id)} />)}
          </ul>
        )}
      </section>

      <section className="card space-y-2 p-5 text-sm text-zinc-700" aria-labelledby="api-use">
        <h2 id="api-use" className="font-semibold text-zinc-900">Using a token</h2>
        <p>Send it in the <code className="rounded bg-zinc-100 px-1">Authorization</code> header. The answers are JSON.</p>
        <pre className="overflow-x-auto rounded-lg bg-zinc-900 px-4 py-3 font-mono text-xs leading-5 text-zinc-100">{`curl -H "Authorization: Bearer wd_…" \\
  "${origin}/api/tickets?view=open&limit=20"`}</pre>
        <p className="text-xs text-zinc-500">Every endpoint, with examples, is in docs/API.md of the workdesk source. Up to 300 requests a minute per token.</p>
      </section>

      {isAdmin && others.length > 0 && (
        <section aria-labelledby="team-tokens">
          <h2 id="team-tokens" className="mb-1 text-sm font-semibold">Your team’s tokens</h2>
          <p className="mb-3 text-xs text-zinc-500">Revoke one that should no longer work. Deactivating someone stops all of theirs.</p>
          <ul className="card divide-y divide-zinc-100" aria-label="Your team’s tokens">
            {others.map((t) => <TokenRow key={t.id} t={t} owner busy={revoke.isPending} onRevoke={() => revoke.mutate(t.id)} />)}
          </ul>
        </section>
      )}
    </div>
  )
}
