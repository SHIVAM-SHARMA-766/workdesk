import { ChevronRight, Plus, UsersRound } from 'lucide-react'
import { Link, useNavigate } from 'react-router-dom'
import { FormError } from '../../../auth/AuthLayout'
import { personName, useTeam, useTeams } from '../../../lib/team'
import type { Team } from '../../../lib/types'
import { useGroups, useProjectCounts } from '../../tickets/shared'
import { Avatar } from './AgentsList'

// "Projects: Acme · Groups: Security" for a team card.
export function useCoverText() {
  const projects = useProjectCounts()
  const groups = useGroups()
  return (t: Team) => {
    const parts: string[] = []
    if (t.project_ids.length) parts.push(`Projects: ${t.project_ids.map((id) => projects.data?.items.find((p) => p.project_id === id)?.name ?? '…').join(', ')}`)
    if (t.group_ids.length) parts.push(`Groups: ${t.group_ids.map((id) => groups.data?.items.find((g) => g.id === id)?.name ?? '…').join(', ')}`)
    return parts.join(' · ') || 'Covers nothing yet: it gets no new-ticket alerts'
  }
}

export function TeamsList() {
  const nav = useNavigate()
  const teams = useTeams()
  const { people } = useTeam()
  const cover = useCoverText()
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-zinc-600">A team covers projects or groups. Its members hear about new tickets there, and rules can share those tickets out among members who are available.</p>
        <Link to="/settings/teams/new" className="btn-primary"><Plus size={15} />New team</Link>
      </div>
      {teams.isPending && <p className="text-sm text-zinc-500">Loading…</p>}
      <FormError error={teams.error} />
      {teams.data?.length === 0 && (
        <div className="card flex flex-col items-center gap-2 p-8 text-center">
          <UsersRound size={28} className="text-zinc-300" />
          <p className="text-sm font-medium">No teams yet</p>
          <p className="max-w-md text-xs text-zinc-500">Make one per kind of work, like L1 support, SOC or DevOps, and say which projects or groups it covers.</p>
          <Link to="/settings/teams/new" className="btn-primary mt-2"><Plus size={15} />New team</Link>
        </div>
      )}
      <ul className="space-y-3">
        {(teams.data ?? []).map((t) => {
          const members = t.members.map((id) => people.find((p) => p.id === id)).filter((p) => !!p)
          const lead = people.find((p) => p.id === t.lead_id)
          return (
            <li key={t.id} className="card" data-team={t.name}>
              <button className="flex w-full items-start gap-3 p-4 text-left" onClick={() => nav(`/settings/teams/${t.id}`)}>
                <span className="mt-1 h-3 w-3 shrink-0 rounded-full" style={{ background: t.color }} />
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-semibold text-zinc-900">{t.name}</span>
                  {t.description && <span className="mt-0.5 block text-xs text-zinc-600">{t.description}</span>}
                  <span className="mt-1 block text-xs text-zinc-500">{cover(t)}</span>
                  <span className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-zinc-500">
                    <span className="flex -space-x-1.5">{members.slice(0, 6).map((p) => <span key={p.id} title={`${personName(p)}${p.away ? ' (away)' : ''}`} className={`rounded-full ring-2 ring-white ${p.away ? 'opacity-40' : ''}`}><Avatar a={p} size="h-6 w-6" /></span>)}</span>
                    <span>{t.members.length} member{t.members.length === 1 ? '' : 's'} · {t.available} available</span>
                    {lead && <span>Lead: {personName(lead)}</span>}
                    <span>{t.open_tickets} open ticket{t.open_tickets === 1 ? '' : 's'}{t.unassigned ? ` · ${t.unassigned} unassigned` : ''}</span>
                  </span>
                </span>
                <ChevronRight size={16} className="mt-1 text-zinc-300" />
              </button>
            </li>
          )
        })}
      </ul>
    </div>
  )
}
