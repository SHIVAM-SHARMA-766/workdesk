import { useQuery } from '@tanstack/react-query'
import { ShieldAlert } from 'lucide-react'
import { Link } from 'react-router-dom'
import { useMe } from '../auth/useMe'
import { get } from '../lib/api'
import type { ActivityEvent } from '../lib/types'
import { Page } from './Page'

function greeting() {
  const h = new Date().getHours()
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'
}

export function Home() {
  const { data: me } = useMe()
  const activity = useQuery({
    queryKey: ['activity', 'recent'],
    queryFn: () => get<{ items: ActivityEvent[] }>('/api/activity?limit=15'),
  })
  const counts = useQuery({ queryKey: ['ticket-counts'], queryFn: () => get<Record<string, number>>('/api/tickets/counts') })
  const lowCodes = (me?.recovery_codes_remaining ?? 10) <= 3

  return (
    <Page title={greeting()}>
      {lowCodes && (
        <Link to="/settings" className="mb-6 flex items-center gap-3 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200">
          <ShieldAlert size={18} />
          Only {me?.recovery_codes_remaining} recovery codes left. Generate a new set in Settings.
        </Link>
      )}
      <div className="grid gap-4 md:grid-cols-3">
        <Link to="/inbox" className="card p-4 hover:border-brand-500">
          <p className="text-xs font-medium uppercase tracking-wide text-zinc-500">Open conversations</p>
          <p className="mt-2 text-2xl font-semibold">{counts.data?.inbox ?? '—'}</p>
          <p className="mt-1 text-xs text-zinc-500">{counts.data ? `${counts.data.pending} waiting on them · ${counts.data.snoozed} snoozed` : 'Loading…'}</p>
        </Link>
        {[
          ['Due today', 'Boards arrive in phase 2'],
          ['Upcoming interviews', 'CRM arrives in phase 5'],
        ].map(([t, s]) => (
          <div key={t} className="card p-4">
            <p className="text-xs font-medium uppercase tracking-wide text-zinc-500">{t}</p>
            <p className="mt-2 text-2xl font-semibold">—</p>
            <p className="mt-1 text-xs text-zinc-500">{s}</p>
          </div>
        ))}
      </div>
      <h2 className="mb-3 mt-8 text-sm font-semibold">Recent activity</h2>
      <div className="card divide-y divide-zinc-100 dark:divide-zinc-800">
        {activity.data?.items.length === 0 && <p className="p-4 text-sm text-zinc-500">Nothing yet.</p>}
        {activity.data?.items.map((e) => (
          <div key={e.id} className="flex items-center justify-between px-4 py-2.5 text-sm">
            <span><span className="text-zinc-500">{e.entity_type}</span> · {e.action.replaceAll('_', ' ')}</span>
            <time className="text-xs text-zinc-500" dateTime={e.at}>{new Date(e.at).toLocaleString()}</time>
          </div>
        ))}
      </div>
    </Page>
  )
}
