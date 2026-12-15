import { useMutation } from '@tanstack/react-query'
import { Archive, ChevronRight, FolderKanban, Mail, Plus, Settings2 } from 'lucide-react'
import { useEffect } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { FormError } from '../../../auth/AuthLayout'
import { patch } from '../../../lib/api'
import type { Mailbox, ProjectCount, TicketGroup } from '../../../lib/types'
import { useGroups, useProjectCounts } from '../../tickets/shared'
import { plural, useArchivedClients, useFeeds, useRefreshClients } from './clients'

// Clients and the ticket groups inside each one. Making and changing them
// happens on their own pages.
export function ClientsList() {
  const clients = useProjectCounts()
  const groups = useGroups()
  const feeds = useFeeds()
  const [params] = useSearchParams()
  const focus = Number(params.get('project')) || 0
  useEffect(() => { if (focus) document.getElementById(`client-${focus}`)?.scrollIntoView({ block: 'start' }) }, [focus, clients.data])
  const items = clients.data?.items ?? []
  return (
    <div className="space-y-4">
      {items.length > 0 && <div className="flex justify-end"><Link to="/settings/projects/new" className="btn-primary"><Plus size={15} />New client</Link></div>}
      {clients.isPending && <p className="text-sm text-zinc-500">Loading…</p>}
      <FormError error={clients.error || groups.error} />
      {clients.data && items.length === 0 && (
        <div className="card flex flex-col items-center gap-2 p-8 text-center">
          <FolderKanban size={28} className="text-zinc-300" />
          <p className="text-sm font-medium">No clients yet</p>
          <p className="max-w-md text-xs text-zinc-500">Connecting a mailbox makes one for you. Add more to keep tickets of different customers or departments apart.</p>
          <Link to="/settings/projects/new" className="btn-primary mt-2"><Plus size={15} />New client</Link>
        </div>
      )}
      {items.map((p) => (
        <ClientCard key={p.project_id} p={p} focus={focus === p.project_id} mailboxes={feeds(p.project_id)}
          groups={(groups.data?.items ?? []).filter((g) => g.project_id === p.project_id)} />
      ))}
      <Archived />
    </div>
  )
}

function ClientCard({ p, groups, mailboxes, focus }: { p: ProjectCount; groups: TicketGroup[]; mailboxes: Mailbox[]; focus: boolean }) {
  const tickets = `/tickets?view=active&project=${p.project_id}`
  return (
    <section id={`client-${p.project_id}`} data-client={p.project_id} aria-label={p.name} className={`card scroll-mt-6 overflow-hidden ${focus ? 'ring-2 ring-brand-500' : ''}`}>
      <header className="flex items-start gap-3 px-4 py-3.5 md:px-5">
        <div className="min-w-0 flex-1">
          <h3 className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
            <span className="rounded px-1.5 py-0.5 font-mono text-xs font-semibold text-white" style={{ background: p.color }}>{p.key}</span>
            <Link to={`/settings/projects/${p.project_id}`} className="min-w-0 font-semibold hover:underline [overflow-wrap:anywhere]">{p.name}</Link>
          </h3>
          <p className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-zinc-500">
            <Link to={tickets} className="font-medium text-brand-600 hover:underline">{plural(p.open, 'open ticket')}</Link>
            {mailboxes.length
              ? <span className="flex min-w-0 items-center gap-1.5"><Mail size={13} className="shrink-0" /><span className="[overflow-wrap:anywhere]">{mailboxes.map((m) => m.email).join(', ')}</span></span>
              : <span>No mailbox feeds it: tickets come by rules or by hand</span>}
          </p>
        </div>
        <Link to={`/settings/projects/${p.project_id}`} className="btn-ghost shrink-0 border border-zinc-200 px-2.5 py-1.5" aria-label={`Edit ${p.name}`}><Settings2 size={15} />Edit</Link>
      </header>
      <ul className="divide-y divide-zinc-100 border-t border-zinc-100" aria-label={`Groups in ${p.name}`}>
        {groups.map((g) => (
          <li key={g.id} data-group={g.id} className="relative flex items-center gap-3 px-4 py-2.5 text-sm hover:bg-zinc-50 md:px-5">
            <span className="h-3 w-3 shrink-0 rounded-full" style={{ background: g.color }} />
            <span className="min-w-0 flex-1">
              {/* The whole row opens the group; its ticket count is a link of its own. */}
              <Link to={`/settings/projects/${p.project_id}/groups/${g.id}`} className="font-medium text-zinc-900 after:absolute after:inset-0 [overflow-wrap:anywhere]">{g.name}</Link>
              {(g.description || g.auto_resolve_days) && (
                <span className="block text-xs text-zinc-500">{[g.description, g.auto_resolve_days && `Resolves after ${plural(g.auto_resolve_days, 'quiet day')}`].filter(Boolean).join(' · ')}</span>
              )}
            </span>
            <Link to={`${tickets}&group=${g.id}`} className="relative z-10 shrink-0 rounded px-1.5 py-1 text-xs text-zinc-600 hover:bg-white hover:text-brand-700 hover:underline" title={`${g.total} in all`} aria-label={`${g.open} open in ${g.name}, ${g.total} in all`}>{g.open} open</Link>
            <ChevronRight size={16} className="shrink-0 text-zinc-400" aria-hidden />
          </li>
        ))}
        <li className="flex items-center gap-3 px-4 py-2.5 text-sm text-zinc-500 md:px-5">
          <span className="h-3 w-3 shrink-0 rounded-full border border-dashed border-zinc-400" />
          <span className="min-w-0 flex-1">Ungrouped <span className="text-xs">(no rule matched)</span></span>
          <Link to={`${tickets}&group=none`} className="shrink-0 rounded px-1.5 py-1 text-xs text-zinc-600 hover:text-brand-700 hover:underline">{p.ungrouped} open</Link>
          <span className="w-4 shrink-0" />
        </li>
      </ul>
      <div className="border-t border-zinc-100 px-2.5 py-2 md:px-3.5">
        <Link to={`/settings/projects/${p.project_id}/groups/new`} className="btn-ghost px-2 py-1.5 text-brand-700" aria-label={`New group in ${p.name}`}><Plus size={15} />New group</Link>
      </div>
    </section>
  )
}

function Archived() {
  const archived = useArchivedClients()
  const refresh = useRefreshClients()
  const restore = useMutation({ mutationFn: (id: number) => patch(`/api/ticket-projects/${id}`, { archived: false }), onSuccess: refresh })
  if (!archived.data?.items.length) return <FormError error={archived.error} />
  return (
    <section className="card overflow-hidden" aria-label="Archived clients">
      <h3 className="flex items-center gap-2 px-4 py-3 text-sm font-semibold text-zinc-700 md:px-5"><Archive size={15} className="text-zinc-400" />Archived</h3>
      <ul className="divide-y divide-zinc-100 border-t border-zinc-100">
        {archived.data.items.map((p) => (
          <li key={p.project_id} className="flex items-center gap-3 px-4 py-2.5 text-sm md:px-5">
            <span className="rounded bg-zinc-200 px-1.5 py-0.5 font-mono text-xs font-semibold text-zinc-600">{p.key}</span>
            <Link to={`/settings/projects/${p.project_id}`} className="min-w-0 flex-1 text-zinc-700 hover:underline [overflow-wrap:anywhere]">{p.name}</Link>
            <button className="btn-ghost border border-zinc-200 px-2.5 py-1.5 text-xs" disabled={restore.isPending} onClick={() => restore.mutate(p.project_id)} aria-label={`Restore ${p.name}`}>Restore</button>
          </li>
        ))}
      </ul>
      <FormError error={restore.error} />
    </section>
  )
}
