import { useQuery } from '@tanstack/react-query'
import { ChevronRight, Copy, Plus } from 'lucide-react'
import { Link, useNavigate } from 'react-router-dom'
import { FormError } from '../../../auth/AuthLayout'
import { get } from '../../../lib/api'
import { ROLES } from '../../../lib/access'
import { roleSummary } from '../../../lib/permissions'
import type { Agent, CustomRole, Role } from '../../../lib/types'

export const useRoles = (enabled = true) => useQuery({ queryKey: ['roles'], queryFn: () => get<{ items: CustomRole[] }>('/api/roles'), enabled })

export const people = (n: number) => n === 0 ? 'Nobody yet' : n === 1 ? '1 person' : `${n} people`

const BUILT_IN: { key: Role; label: string; hint: string }[] = [
  { key: 'owner', label: 'Owner', hint: 'Everything an admin can do, and the only one who can make or change admins.' }, ...ROLES,
]

export function RoleDiff({ role }: { role: Pick<CustomRole, 'base' | 'permissions'> }) {
  const { cannot, can } = roleSummary(role.base, role.permissions)
  return (
    <>
      {can.length > 0 && <span className="block text-xs text-zinc-600"><span className="font-medium text-emerald-700">Can also change:</span> {can.join(', ')}</span>}
      {cannot.length > 0 && <span className="block text-xs text-zinc-600"><span className="font-medium text-red-700">Cannot:</span> {cannot.join(', ')}</span>}
      {!can.length && !cannot.length && <span className="block text-xs text-zinc-500">The same as {role.base === 'viewer' ? 'Viewer' : 'Agent'} for now.</span>}
    </>
  )
}

// Settings → Roles: the four built-in ones and your own.
export function RolesList() {
  const nav = useNavigate()
  const roles = useRoles()
  const agents = useQuery({ queryKey: ['agents'], queryFn: () => get<{ items: Agent[] }>('/api/agents') })
  const count = (r: Role) => (agents.data?.items ?? []).filter((a) => a.role === r && a.role_id === null).length
  return (
    <div className="space-y-6">
      <section aria-labelledby="own-roles">
        <div className="mb-3 flex items-center gap-3">
          <h2 id="own-roles" className="text-sm font-semibold">Your own roles</h2>
          <Link to="/settings/roles/new" className="btn-primary ml-auto"><Plus size={15} />New role</Link>
        </div>
        {roles.isPending && <p className="text-sm text-zinc-500">Loading…</p>}
        <FormError error={roles.error} />
        {roles.data?.items.length === 0 && (
          <p className="rounded-xl border border-dashed border-zinc-300 px-4 py-5 text-sm text-zinc-500">
            None yet. Make one when Agent gives too much or too little: say, an L1 role that cannot delete, or a lead who looks after the rules.
          </p>
        )}
        <ul className="space-y-2">
          {roles.data?.items.map((r) => (
            <li key={r.id} className="card flex items-start" data-role-row={r.name}>
              <button className="flex min-w-0 flex-1 items-start gap-3 p-4 text-left" onClick={() => nav(`/settings/roles/${r.id}`)}>
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-baseline gap-x-2 text-sm font-semibold text-zinc-900"><span className="break-words">{r.name}</span>
                    <span className="text-xs font-normal text-zinc-500">{r.base === 'viewer' ? 'Read-only' : 'Starts from Agent'} · {people(r.people.length)}</span></span>
                  {r.description && <span className="mt-0.5 block text-xs text-zinc-600">{r.description}</span>}
                  <span className="mt-1.5 block space-y-0.5"><RoleDiff role={r} /></span>
                </span>
                <ChevronRight size={16} className="mt-0.5 shrink-0 text-zinc-300" />
              </button>
              <Link to={`/settings/roles/new?from=${r.id}`} className="btn-ghost m-2.5 p-1.5 text-zinc-500" aria-label={`Copy ${r.name} to a new role`} title="Copy to a new role"><Copy size={14} /></Link>
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="built-in-roles">
        <h2 id="built-in-roles" className="mb-3 text-sm font-semibold">Built in <span className="font-normal text-zinc-500">· always there, cannot be changed</span></h2>
        <ul className="card divide-y divide-zinc-100">
          {BUILT_IN.map((r) => (
            <li key={r.key} className="flex items-start gap-4 px-4 py-3">
              <span className="min-w-0 flex-1"><span className="block text-sm font-medium">{r.label}</span><span className="block text-xs text-zinc-500">{r.hint}</span></span>
              {agents.data && <span className="shrink-0 text-xs text-zinc-500">{people(count(r.key))}</span>}
            </li>
          ))}
        </ul>
      </section>
    </div>
  )
}
