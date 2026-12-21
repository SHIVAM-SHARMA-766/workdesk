import { useQuery } from '@tanstack/react-query'
import { ChevronRight, KeyRound, Mail, Plus } from 'lucide-react'
import { Link } from 'react-router-dom'
import { Empty } from '../../components/Empty'
import { get } from '../../lib/api'
import { ago, fullTime } from '../../lib/format'
import type { Mailbox } from '../../lib/types'
import { useProjectCounts } from '../tickets/shared'
import { useRoutingText } from './RoutingFields'

// The connected mailboxes; each opens its own page (MailboxEditor).
export function MailboxesSection() {
  const mbs = useQuery({ queryKey: ['mailboxes'], queryFn: () => get<{ items: Mailbox[] }>('/api/mailboxes'), refetchInterval: 15_000 })
  const projects = useProjectCounts()
  const routeText = useRoutingText()
  const items = mbs.data?.items ?? []
  return (
    <div className="space-y-4">
      {items.length > 0 && <div className="flex items-center justify-between gap-3">
        <h3 className="text-sm font-semibold">Connected <span className="font-normal text-zinc-500">· {items.length}</span></h3>
        <span className="flex shrink-0 items-center gap-2">
          <Link to="/settings/mailboxes/sign-in-apps" className="btn-ghost border border-zinc-200"><KeyRound size={14} />Sign-in apps</Link>
          <Link to="/settings/mailboxes/new" className="btn-primary"><Plus size={15} />Connect mailbox</Link>
        </span>
      </div>}
      {mbs.isPending && <p className="text-sm text-zinc-500">Loading…</p>}
      {mbs.data && items.length === 0 && (
        <Empty icon={Mail} title="No mailboxes yet" action={<Link to="/settings/mailboxes/new" className="btn-primary"><Plus size={15} />Connect mailbox</Link>}>
          Connect your support Gmail address: its mail becomes tickets and replies go out from it.
        </Empty>
      )}
      {items.length > 0 && (
        <ul className="card divide-y divide-zinc-100" aria-label="Mailboxes">
          {items.map((m) => {
            const project = projects.data?.items.find((p) => p.project_id === m.project_id)
            const route = routeText(m.routing)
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
                      {m.auth_method !== 'password' && <span>{m.auth_method === 'google' ? 'Google' : 'Microsoft'} sign-in</span>}
                      <span>{project ? `Into ${project.name}` : 'No default client'}{route && `: ${route}`}</span>
                      {m.aliases?.length > 0 && <span title={m.aliases.map((x) => x.email).join(', ')}>{m.aliases.length === 1 ? `Alias ${m.aliases[0].email}` : `${m.aliases.length} aliases`}</span>}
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
