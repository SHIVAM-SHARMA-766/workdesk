import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Copy, Rss } from 'lucide-react'
import { useState } from 'react'
import { FormError } from '../../auth/AuthLayout'
import { ConfirmButton } from '../../components/ConfirmButton'
import { del, get, post } from '../../lib/api'
import { ago } from '../../lib/format'

// A private ICS link with task due dates.
export function FeedPanel({ bare = false }: { bare?: boolean }) {
  const qc = useQueryClient()
  const status = useQuery({ queryKey: ['cal-feed'], queryFn: () => get<{ active: boolean; created_at: string | null; last_used_at: string | null }>('/api/calendar/feed') })
  const [url, setUrl] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const rotate = useMutation({ mutationFn: () => post<{ url: string }>('/api/calendar/feed'), onSuccess: (r) => { setUrl(r.url); qc.invalidateQueries({ queryKey: ['cal-feed'] }) } })
  const revoke = useMutation({ mutationFn: () => del('/api/calendar/feed'), onSuccess: () => { setUrl(null); qc.invalidateQueries({ queryKey: ['cal-feed'] }) } })
  const s = status.data
  return (
    <aside className="card h-fit p-4 text-sm">
      {!bare && <>
        <h3 className="flex items-center gap-2 font-semibold"><Rss size={15} />Calendar feed</h3>
        <p className="mt-1 text-xs text-zinc-500">Subscribe in Google Calendar (Other calendars → From URL). Google refreshes every few hours.</p>
      </>}
      {s?.active && !url && <p className="mt-3 text-xs">Active since {new Date(s.created_at!).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}{s.last_used_at ? `, last fetched ${ago(s.last_used_at)}` : ', not fetched yet'}.</p>}
      {url && (
        <div className="mt-3 rounded-lg bg-emerald-50 p-2">
          <p className="mb-1 text-xs text-emerald-800">Copy it now; it won't be shown again. Anyone with it can read your schedule.</p>
          <input className="input font-mono text-[11px]" readOnly value={url} onFocus={(e) => e.target.select()} />
          <button className="btn-ghost mt-1 py-1 text-xs" onClick={() => { navigator.clipboard.writeText(url); setCopied(true) }}><Copy size={12} />{copied ? 'Copied' : 'Copy'}</button>
        </div>
      )}
      <div className="mt-3 flex gap-2">
        {s?.active
          ? <ConfirmButton className="btn-primary py-1.5" onConfirm={() => rotate.mutate()} confirmLabel="New link? The old one stops working">New link</ConfirmButton>
          : <button className="btn-primary py-1.5" onClick={() => rotate.mutate()}>Create link</button>}
        {s?.active && <ConfirmButton className="btn-ghost py-1.5 text-red-600" onConfirm={() => revoke.mutate()} confirmLabel="Turn off the feed?">Turn off</ConfirmButton>}
      </div>
      <FormError error={rotate.error || revoke.error} />
    </aside>
  )
}
