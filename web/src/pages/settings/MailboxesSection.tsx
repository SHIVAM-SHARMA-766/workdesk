import { useQuery } from '@tanstack/react-query'
import { ChevronRight, Mail, Plus } from 'lucide-react'
import { Link } from 'react-router-dom'
import { get } from '../../lib/api'
import { ago, fullTime } from '../../lib/format'
import type { Mailbox } from '../../lib/types'
import { useProjectCounts } from '../tickets/shared'

// The connected mailboxes; each opens its own page (MailboxEditor).
export function MailboxesSection() {
  const mbs = useQuery({ queryKey: ['mailboxes'], queryFn: () => get<{ items: Mailbox[] }>('/api/mailboxes'), refetchInterval: 15_000 })
  const projects = useProjectCounts()
  const items = mbs.data?.items ?? []
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-sm font-semibold">Connected <span className="font-normal text-zinc-500">· {items.length}</span></h3>
        <Link to="/settings/mailboxes/new" className="btn-primary shrink-0"><Plus size={15} />Connect mailbox</Link>
      </div>
      {mbs.isPending && <p className="text-sm text-zinc-500">Loading…</p>}
      {mbs.data && items.length === 0 && (
        <div className="card flex flex-col items-center px-6 py-10 text-center">
          <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-brand-50 text-brand-600"><Mail size={22} /></span>
          <p className="mt-3 font-medium">No mailboxes yet</p>
          <p className="mt-1 max-w-sm text-sm text-zinc-500">Connect your support Gmail address: its mail becomes tickets and replies go out from it.</p>
          <Link to="/settings/mailboxes/new" className="btn-primary mt-4"><Plus size={15} />Connect mailbox</Link>
        </div>
      )}
      {items.length > 0 && (
        <ul className="card divide-y divide-zinc-100" aria-label="Mailboxes">
          {items.map((m) => {
            const project = projects.data?.items.find((p) => p.project_id === m.project_id)
            return (
              <li key={m.id}>
                <Link to={`/settings/mailboxes/${m.id}`} data-mailbox={m.id} className="flex items-center gap-3 px-4 py-3 hover:bg-zinc-50">
                  <span className="h-3 w-3 shrink-0 rounded-full" style={{ background: m.color }} />
                  <span className="min-w-0 flex-1">
                    <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="min-w-0 truncate font-medium text-zinc-900">{m.email}</span>
                      {m.last_error
                        ? <span className="rounded-full bg-red-100 px-2 py-0.5 text-[11px] font-medium text-red-700">Sync error</span>
                        : !m.enabled
                          ? <span className="rounded-full bg-zinc-200 px-2 py-0.5 text-[11px] font-medium text-zinc-600">Paused</span>
                          : <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-medium text-emerald-700">Connected</span>}
                    </span>
                    <span className="mt-0.5 flex flex-wrap gap-x-3 text-xs text-zinc-500">
                      {m.display_name && <span className="truncate">From “{m.display_name}”</span>}
                      <span>{project ? `Into ${project.name}` : 'No default project'}</span>
                      <span>{m.last_sync_at ? <span title={fullTime(m.last_sync_at)}>Synced {ago(m.last_sync_at)}</span> : 'Not synced yet'}</span>
                      {m.ai_enabled && <span>AI on</span>}
                    </span>
                  </span>
                  <ChevronRight size={16} className="shrink-0 text-zinc-300" />
                </Link>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
