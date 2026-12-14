import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Check, ChevronLeft, ChevronRight, Search, Trash2, UsersRound } from 'lucide-react'
import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { FormError } from '../../../auth/AuthLayout'
import { ConfirmButton } from '../../../components/ConfirmButton'
import { del, patch, post } from '../../../lib/api'
import { personName, useTeam, useTeams } from '../../../lib/team'
import type { Team } from '../../../lib/types'
import { useGroups, useProjectCounts } from '../../tickets/shared'
import { Avatar } from './AgentsList'

const COLORS = ['#6366f1', '#0ea5e9', '#10b981', '#f59e0b', '#ef4444', '#ec4899', '#8b5cf6', '#64748b']

interface Draft { name: string; description: string; color: string; lead: number; members: number[]; projects: number[]; groups: number[]; auto: boolean }
const blank: Draft = { name: '', description: '', color: COLORS[0], lead: 0, members: [], projects: [], groups: [], auto: false }

function Section({ title, hint, children }: { title: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <section className="space-y-3">
      <div><h2 className="text-sm font-semibold">{title}</h2>{hint && <p className="mt-0.5 text-xs text-zinc-500">{hint}</p>}</div>
      {children}
    </section>
  )
}

const toggle = (list: number[], id: number) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id])

export function TeamEditor() {
  const { teamId } = useParams()
  const isNew = teamId === 'new'
  const nav = useNavigate()
  const qc = useQueryClient()
  const teams = useTeams()
  const existing = teams.data?.find((t) => String(t.id) === teamId)
  const { people } = useTeam()
  const projects = useProjectCounts()
  const groups = useGroups()
  const [d, setD] = useState<Draft | null>(isNew ? blank : null)
  const [q, setQ] = useState('')
  const [saved, setSaved] = useState(false)

  useEffect(() => {
    if (!isNew && existing && !d) setD({ name: existing.name, description: existing.description, color: existing.color, lead: existing.lead_id ?? 0, members: existing.members, projects: existing.project_ids, groups: existing.group_ids, auto: existing.auto_assign })
  }, [existing, d, isNew])

  const refresh = () => { qc.invalidateQueries({ queryKey: ['teams'] }) }
  const save = useMutation({
    mutationFn: (x: Draft) => {
      const body = { name: x.name, description: x.description, color: x.color, lead_id: x.lead, members: x.members, project_ids: x.projects, group_ids: x.groups, auto_assign: x.auto }
      return isNew ? post<Team>('/api/teams', body) : patch<Team>(`/api/teams/${teamId}`, body)
    },
    onSuccess: (t) => { refresh(); if (isNew) nav(`/settings/teams/${t.id}`, { replace: true }); setSaved(true); setTimeout(() => setSaved(false), 2500) },
  })
  const remove = useMutation({ mutationFn: () => del(`/api/teams/${teamId}`), onSuccess: () => { refresh(); nav('/settings/teams') } })

  if (!isNew && teams.isPending) return <div className="p-8 text-sm text-zinc-500">Loading…</div>
  if (!isNew && !existing) return <div className="p-8 text-sm">This team no longer exists. <Link to="/settings/teams" className="text-brand-600">Back to teams</Link></div>
  if (!d) return null
  const set = (p: Partial<Draft>) => setD({ ...d, ...p })
  const candidates = people.filter((p) => !q.trim() || `${p.name} ${p.email}`.toLowerCase().includes(q.trim().toLowerCase()))
  const problems = [
    !d.name.trim() && 'Give the team a name.',
    d.lead && !d.members.includes(d.lead) && 'The lead must be a member.',
  ].filter(Boolean) as string[]
  const submit = (e: FormEvent) => { e.preventDefault(); if (!problems.length) save.mutate(d) }
  const projectName = (id: number) => projects.data?.items.find((p) => p.project_id === id)?.name ?? '…'

  return (
    <div className="mx-auto max-w-5xl px-4 py-5 md:px-8 md:py-8">
      <nav className="mb-4 flex items-center gap-1 text-sm text-zinc-500" aria-label="Breadcrumb">
        <Link to="/settings" className="hover:text-zinc-900">Settings</Link><ChevronRight size={14} className="text-zinc-300" />
        <Link to="/settings/teams" className="flex items-center gap-0.5 hover:text-zinc-900"><ChevronLeft size={14} className="sm:hidden" />Teams</Link>
        <ChevronRight size={14} className="hidden text-zinc-300 sm:block" /><span className="hidden truncate text-zinc-700 sm:inline">{isNew ? 'New team' : existing?.name}</span>
      </nav>
      <header className="mb-6 flex items-start gap-4">
        <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-white" style={{ background: d.color }}><UsersRound size={22} /></span>
        <div>
          <h1 className="text-xl font-semibold tracking-tight">{isNew ? 'New team' : existing?.name}</h1>
          <p className="mt-1 text-sm text-zinc-500">Who is on it, and which tickets it looks after.</p>
        </div>
      </header>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_17rem]">
        <form onSubmit={submit} className="card space-y-8 p-5 md:p-6" aria-label="Team">
          <div className="grid gap-4 sm:grid-cols-2">
            <div><label className="label" htmlFor="tm-name">Name</label><input id="tm-name" className="input" maxLength={60} value={d.name} onChange={(e) => set({ name: e.target.value })} autoFocus={isNew} placeholder="e.g. L1 support" /></div>
            <div><label className="label" htmlFor="tm-desc">Description <span className="font-normal text-zinc-400">(optional)</span></label><input id="tm-desc" className="input" maxLength={300} value={d.description} onChange={(e) => set({ description: e.target.value })} /></div>
          </div>
          <div>
            <p className="label">Colour</p>
            <div className="flex gap-2" role="radiogroup" aria-label="Colour">
              {COLORS.map((c) => (
                <button key={c} type="button" role="radio" aria-checked={d.color === c} aria-label={c} onClick={() => set({ color: c })}
                  className={`flex h-7 w-7 items-center justify-center rounded-full ${d.color === c ? 'ring-2 ring-zinc-900 ring-offset-2' : ''}`} style={{ background: c }}>
                  {d.color === c && <Check size={13} className="text-white" />}
                </button>
              ))}
            </div>
          </div>

          <Section title="Members" hint={`${d.members.length} picked. Viewers cannot take tickets and are not listed.`}>
            <div className="relative">
              <Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-zinc-400" />
              <input className="input pl-8" placeholder="Find a person" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Find a person" />
            </div>
            <ul className="max-h-72 divide-y divide-zinc-100 overflow-y-auto rounded-lg border border-zinc-200" aria-label="People">
              {candidates.map((p) => {
                const on = d.members.includes(p.id)
                return (
                  <li key={p.id} className="flex items-center gap-3 px-3 py-2">
                    <input type="checkbox" checked={on} aria-label={`Member: ${personName(p)}`}
                      onChange={() => set({ members: toggle(d.members, p.id), lead: on && d.lead === p.id ? 0 : d.lead })} />
                    <Avatar a={p} size="h-7 w-7" />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm">{personName(p)}</span>
                      <span className="block truncate text-xs text-zinc-500">{p.email}</span>
                    </span>
                    {p.away && <span className="rounded bg-amber-50 px-1.5 text-[10px] font-medium text-amber-700">Away</span>}
                    {on && (
                      <label className="flex cursor-pointer items-center gap-1 text-xs text-zinc-600">
                        <input type="radio" name="lead" checked={d.lead === p.id} onChange={() => set({ lead: p.id })} aria-label={`Lead: ${personName(p)}`} />Lead
                      </label>
                    )}
                  </li>
                )
              })}
              {candidates.length === 0 && <li className="px-3 py-3 text-sm text-zinc-500">Nobody matches.</li>}
            </ul>
            {d.lead !== 0 && <button type="button" className="text-xs text-zinc-500 hover:text-zinc-800" onClick={() => set({ lead: 0 })}>Remove the lead</button>}
          </Section>

          <Section title="Covers" hint="Tickets for any picked client, or in any picked group, belong to this team. Pick groups to narrow a team to one queue inside a client.">
            <div className="grid gap-4 md:grid-cols-2">
              <div>
                <p className="label">Clients</p>
                <div className="max-h-64 space-y-0.5 overflow-y-auto rounded-lg border border-zinc-200 p-2" role="group" aria-label="Clients">
                  {(projects.data?.items ?? []).map((p) => (
                    <label key={p.project_id} className="flex cursor-pointer items-center gap-2 rounded px-1.5 py-1 text-sm hover:bg-zinc-50">
                      <input type="checkbox" checked={d.projects.includes(p.project_id)} onChange={() => set({ projects: toggle(d.projects, p.project_id) })} aria-label={`Project: ${p.name}`} />
                      <span className="h-2.5 w-2.5 rounded-sm" style={{ background: p.color }} /><span className="truncate">{p.name}</span>
                    </label>
                  ))}
                </div>
              </div>
              <div>
                <p className="label">Groups</p>
                <div className="max-h-64 space-y-0.5 overflow-y-auto rounded-lg border border-zinc-200 p-2" role="group" aria-label="Groups">
                  {(groups.data?.items ?? []).map((g) => (
                    <label key={g.id} className="flex cursor-pointer items-center gap-2 rounded px-1.5 py-1 text-sm hover:bg-zinc-50">
                      <input type="checkbox" checked={d.groups.includes(g.id)} onChange={() => set({ groups: toggle(d.groups, g.id) })} aria-label={`Group: ${g.name}`} />
                      <span className="h-2.5 w-2.5 rounded-sm" style={{ background: g.color }} /><span className="truncate">{g.name}</span>
                      <span className="ml-auto shrink-0 text-[10px] text-zinc-400">{projectName(g.project_id)}</span>
                    </label>
                  ))}
                  {groups.data?.items.length === 0 && <p className="px-1.5 py-1 text-xs text-zinc-500">No groups yet.</p>}
                </div>
              </div>
            </div>
          </Section>

          <Section title="New tickets">
            <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-zinc-200 p-3 text-sm hover:bg-zinc-50">
              <input type="checkbox" className="mt-0.5" checked={d.auto} onChange={() => set({ auto: !d.auto })} />
              <span>
                <span className="font-medium">Share new tickets in turn</span>
                <span className="mt-0.5 block text-xs text-zinc-500">Each new customer email this team covers goes to the next member who is not away. Off: the team is told and someone picks it up.</span>
              </span>
            </label>
          </Section>

          {problems.length > 0 && d.name && <ul className="space-y-0.5 text-xs text-red-600">{problems.map((p) => <li key={p}>{p}</li>)}</ul>}
          <FormError error={save.error} />
          <div className="flex items-center gap-3 border-t border-zinc-100 pt-4">
            <button className="btn-primary" disabled={problems.length > 0 || save.isPending}>{save.isPending ? 'Saving…' : isNew ? 'Create team' : 'Save changes'}</button>
            <Link to="/settings/teams" className="btn-ghost">Cancel</Link>
            {saved && <span className="flex items-center gap-1 text-sm text-emerald-700" role="status"><Check size={14} />Saved</span>}
          </div>
        </form>

        <aside className="space-y-4">
          {existing && (
            <section className="card space-y-2 p-4 text-sm">
              <p className="text-xs text-zinc-500">{existing.open_tickets} open ticket{existing.open_tickets === 1 ? '' : 's'}, {existing.unassigned} unassigned. {existing.available} of {existing.members.length} members available.</p>
              <Link to={`/tickets?view=all&team=${existing.id}&status=new,open,pending`} className="block text-xs font-medium text-brand-600 hover:underline">See its open tickets</Link>
              <ConfirmButton className="btn-ghost w-full justify-start text-red-600" onConfirm={() => remove.mutate()} confirmLabel="Click again: rules sharing tickets through it turn off">
                <Trash2 size={14} />Delete team
              </ConfirmButton>
              <FormError error={remove.error} />
            </section>
          )}
          <section className="rounded-xl bg-zinc-50 p-4 text-xs leading-relaxed text-zinc-600">
            <h2 className="mb-1.5 text-sm font-semibold text-zinc-800">What a team does</h2>
            <ul className="list-disc space-y-1 pl-4">
              <li>Members are told about new tickets it covers, unless a rule already gave the ticket to someone.</li>
              <li>A customer reply on a ticket nobody owns goes to the team.</li>
              <li>With “Share new tickets in turn” on, new tickets go to members one by one, skipping anyone away. A rule can do the same for a narrower set of tickets (Automation rules → “Share among a team”).</li>
              <li>Members show first in a ticket's agent list, and “My teams” filters the ticket list.</li>
            </ul>
          </section>
        </aside>
      </div>
    </div>
  )
}
