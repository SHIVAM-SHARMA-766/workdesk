import { ClearButton, Empty } from '../../../components/Empty'
import { Segmented } from '../../../components/Segmented'
import { useQuery } from '@tanstack/react-query'
import { ChevronRight, Search, ShieldAlert, ShieldCheck, UserPlus, UserRound, UserX } from 'lucide-react'
import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { get } from '../../../lib/api'
import { MODULES, roleLabel, useAccess } from '../../../lib/access'
import { ago, fmtDate, fullTime, initials } from '../../../lib/format'
import type { Agent } from '../../../lib/types'

const TABS = [
  { key: 'active', label: 'Active' },
  { key: 'invited', label: 'Invited' },
  { key: 'deactivated', label: 'Deactivated' },
] as const

const ROLE_STYLE: Record<string, string> = {
  owner: 'bg-zinc-900 text-white', admin: 'bg-brand-50 text-brand-700', agent: 'bg-sky-50 text-sky-800', viewer: 'bg-zinc-100 text-zinc-700',
}

export function RoleBadge({ a }: { a: Pick<Agent, 'role' | 'role_name'> }) {
  return <span className={`inline-block max-w-full truncate rounded px-1.5 py-0.5 align-middle text-[11px] font-medium ${ROLE_STYLE[a.role]}`} title={a.role_name ? `Your own role, ${a.role === 'viewer' ? 'read-only' : 'based on Agent'}` : undefined}>{roleLabel(a)}</span>
}

export function Avatar({ a, size = 'h-9 w-9' }: { a: Pick<Agent, 'name' | 'email'>; size?: string }) {
  return <span className={`flex ${size} shrink-0 items-center justify-center rounded-full bg-brand-50 text-xs font-semibold text-brand-700`}>{initials(a.name, a.email)}</span>
}

function Access({ a }: { a: Agent }) {
  if (a.role === 'owner' || a.role === 'admin') return <span className="text-xs text-zinc-500">All modules</span>
  return (
    <span className="flex flex-wrap gap-1">
      {MODULES.filter((m) => a.modules.includes(m.key)).map((m) => {
        const ids = a.scopes?.[m.key as 'tickets' | 'boards' | 'kb']
        const unit = m.key === 'tickets' ? 'client' : m.key === 'boards' ? 'board' : 'space'
        return (
          <span key={m.key} className="rounded bg-zinc-100 px-1.5 py-0.5 text-[11px] text-zinc-700" title={ids ? `Limited to ${ids.length} ${unit}${ids.length === 1 ? '' : 's'}` : undefined}>
            {m.label}{ids && <span className="text-zinc-500"> · {ids.length} {unit}{ids.length === 1 ? '' : 's'}</span>}
          </span>
        )
      })}
    </span>
  )
}

// Settings → Agents: everyone on the team, by status, each opening its own page.
export function AgentsList() {
  const nav = useNavigate()
  const { user } = useAccess()
  const list = useQuery({ queryKey: ['agents'], queryFn: () => get<{ items: Agent[] }>('/api/agents') })
  const [tab, setTab] = useState<(typeof TABS)[number]['key']>('active')
  const [q, setQ] = useState('')
  const all = list.data?.items ?? []
  const count = (k: string) => all.filter((a) => a.status === k).length
  const needle = q.trim().toLowerCase()
  const rows = all.filter((a) => a.status === tab && (!needle || `${a.name} ${a.email} ${roleLabel(a)}`.toLowerCase().includes(needle)))
  const no2fa = all.filter((a) => a.status === 'active' && !a.totp_enabled).length

  return (
    <div>
      <div className="flex flex-wrap items-center gap-3">
        <Segmented label="Agent status" value={tab} onChange={setTab} options={TABS.map((t) => ({ key: t.key, label: t.label, count: count(t.key) }))} />
        <div className="relative min-w-48 flex-1">
          <Search size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-zinc-400" />
          <input className="input py-1.5 pl-8" placeholder="Search by name, email or role" aria-label="Search agents" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <Link to="/settings/agents/new" className="btn-primary"><UserPlus size={15} />New agent</Link>
      </div>

      {no2fa > 0 && tab === 'active' && (
        <p className="mt-3 flex items-center gap-2 rounded-lg bg-amber-50 px-3 py-2 text-xs text-amber-800">
          <ShieldAlert size={14} />{no2fa} active {no2fa === 1 ? 'person has' : 'people have'} not finished two-factor setup; they are asked to on their next sign-in.
        </p>
      )}

      <div className="card mt-4 overflow-hidden">
        <div className={`hidden grid-cols-[minmax(0,2fr)_8rem_minmax(0,1.6fr)_minmax(0,1.2fr)_1.5rem] gap-4 border-b border-zinc-200 bg-zinc-50 px-4 py-2 text-[11px] font-semibold uppercase tracking-wide text-zinc-500 ${list.data && rows.length === 0 ? '' : 'md:grid'}`}>
          <span>Name</span><span>Role</span><span>Access</span><span>{tab === 'invited' ? 'Invitation' : 'Last sign-in'}</span><span />
        </div>
        {list.isPending && <p className="px-4 py-6 text-sm text-zinc-500">Loading…</p>}
        {list.data && rows.length === 0 && (
          needle
            ? <Empty card={false} icon={Search} title={`Nobody matches “${q.trim()}”`} action={<ClearButton onClick={() => setQ('')} />}>{`Only ${tab} people are searched here.`}</Empty>
            : tab === 'invited' ? <Empty card={false} icon={UserPlus} title="No pending invitations">People you invite wait here until they set a password.</Empty>
              : tab === 'deactivated' ? <Empty card={false} icon={UserX} title="Nobody is deactivated">People who left keep their history and show here.</Empty>
                : <Empty card={false} icon={UserRound} title="No agents yet" />
        )}
        <ul>
          {rows.map((a) => {
            const expired = a.invite_expires_at && new Date(a.invite_expires_at) < new Date()
            return (
              <li key={a.id} className="border-b border-zinc-100 last:border-0">
                <button onClick={() => nav(`/settings/agents/${a.id}`)} data-agent={a.id}
                  className="grid w-full grid-cols-[minmax(0,1fr)_1.5rem] items-center gap-4 px-4 py-3 text-left hover:bg-zinc-50 md:grid-cols-[minmax(0,2fr)_8rem_minmax(0,1.6fr)_minmax(0,1.2fr)_1.5rem]">
                  <span className="flex min-w-0 items-center gap-3">
                    <Avatar a={a} />
                    <span className="min-w-0 flex-1">
                      <span className="flex min-w-0 items-center gap-1.5 text-sm font-medium text-zinc-900">
                        <span className={`min-w-0 truncate ${a.name ? '' : 'font-normal italic text-zinc-500'}`} title={a.name || a.email}>{a.name || 'No name set'}</span>
                        {a.id === user?.id && <span className="shrink-0 text-xs font-normal text-zinc-500">(you)</span>}
                        {a.status === 'active' && (a.totp_enabled
                          ? <ShieldCheck size={13} className="shrink-0 text-emerald-600" aria-label="Two-factor on" />
                          : <ShieldAlert size={13} className="shrink-0 text-amber-600" aria-label="Two-factor not set up" />)}
                        {a.status === 'active' && a.away && <span className="shrink-0 rounded bg-amber-50 px-1.5 text-[10px] font-medium text-amber-700" title={a.away_until ? `Until ${fullTime(a.away_until)}` : 'Until they switch back'}>Away</span>}
                      </span>
                      <span className="block truncate text-xs text-zinc-500" title={a.email}>{a.email}</span>
                      <span className="mt-1 flex items-center gap-2 md:hidden"><RoleBadge a={a} /><Access a={a} /></span>
                    </span>
                  </span>
                  <span className="hidden min-w-0 md:block"><RoleBadge a={a} /></span>
                  <span className="hidden md:block"><Access a={a} /></span>
                  <span className="hidden text-xs text-zinc-500 md:block">
                    {a.status === 'invited'
                      ? (a.invite_expires_at
                        ? <span className={expired ? 'text-red-600' : ''} title={fullTime(a.invite_expires_at)}>{expired ? 'Expired — resend it' : `Expires ${fmtDate(a.invite_expires_at, { day: 'numeric', month: 'short' })}`}</span>
                        : 'Not sent')
                      : a.last_login_at ? <span title={fullTime(a.last_login_at)}>{ago(a.last_login_at)}</span> : 'Never'}
                  </span>
                  <ChevronRight size={15} className="text-zinc-300" />
                </button>
              </li>
            )
          })}
        </ul>
      </div>
    </div>
  )
}
