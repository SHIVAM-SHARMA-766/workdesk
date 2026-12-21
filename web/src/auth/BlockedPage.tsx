import { useMe } from './useMe'
import { AuthLayout } from './AuthLayout'

// Shown instead of everything else on a network the IP restrictions leave out.
export function BlockedPage() {
  const me = useMe()
  return (
    <AuthLayout title="You cannot sign in from this network" subtitle="This workspace only opens from networks its admins have allowed.">
      <div className="space-y-4 text-sm text-zinc-700">
        <p>Switch to your office network or VPN and try again, or send an admin this address:</p>
        <p className="select-all rounded-md bg-zinc-100 px-3 py-2 text-center font-mono text-zinc-900 [overflow-wrap:anywhere]" data-testid="blocked-ip">{me.data?.ip}</p>
        <button className="btn-primary w-full justify-center" disabled={me.isFetching} onClick={() => me.refetch()}>{me.isFetching ? 'Checking…' : 'Try again'}</button>
      </div>
    </AuthLayout>
  )
}
