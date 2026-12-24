import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Bookmark, Globe, Lock, Trash2, Users } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { FormError } from '../../auth/AuthLayout'
import { EditorHeader, SaveBar } from '../../components/EditorPage'
import { del, get, patch } from '../../lib/api'
import { useAccess } from '../../lib/access'
import { useTeams } from '../../lib/team'
import type { SavedView } from '../../lib/types'
import { VIEW_LABEL } from './shared'

type Visibility = SavedView['visibility']

// What each saved filter key means, for the summary.
const PARAM_LABEL: Record<string, string> = {
  view: 'View', q: 'Keywords', status: 'Status', priority: 'Priority', assignee: 'Agent', projects: 'Clients', project: 'Client',
  groups: 'Groups', group: 'Group', tag: 'Tag', mailbox: 'Received in', from: 'Created from', to: 'Created until', unread: 'Unread only',
  sort: 'Sort', category: 'Gmail tab', due: 'SLA', team: 'Team',
}

// A saved view's name and who sees it, on a page of its own. Filters are
// changed in the list (open the view, adjust, press ✓), so they are only
// summarised here.
export function ViewEditor() {
  const id = Number(useParams().viewId)
  const nav = useNavigate()
  const qc = useQueryClient()
  const { user: me, readOnly } = useAccess()
  const admin = me?.role === 'owner' || me?.role === 'admin'
  const teams = useTeams()
  const view = useQuery({ queryKey: ['saved-view', id], queryFn: () => get<SavedView>(`/api/saved-views/${id}`), enabled: id > 0 })
  const [name, setName] = useState('')
  const [visibility, setVisibility] = useState<Visibility>('me')
  const [teamIds, setTeamIds] = useState<number[]>([])
  useEffect(() => {
    if (!view.data) return
    setName(view.data.name); setVisibility(view.data.visibility); setTeamIds(view.data.team_ids)
  }, [view.data])
  useEffect(() => { document.title = 'Edit view · workdesk' }, [])

  const done = () => { qc.invalidateQueries({ queryKey: ['saved-views'] }); qc.invalidateQueries({ queryKey: ['saved-view', id] }) }
  const save = useMutation({
    mutationFn: () => patch<SavedView>(`/api/saved-views/${id}`, { name: name.trim(), visibility, team_ids: visibility === 'teams' ? teamIds : [] }),
    onSuccess: (v) => { done(); nav(`/tickets?sv=${v.id}`) },
  })
  const remove = useMutation({ mutationFn: () => del(`/api/saved-views/${id}`), onSuccess: () => { done(); nav('/tickets') } })

  // A bad id (or /views/new) never loads: say so instead of "Loading…" for ever.
  const missing = !(id > 0) || (view.error as { status?: number } | null)?.status === 404
  if (missing) return (
    <div className="p-8" data-testid="view-missing">
      <h1 className="text-lg font-semibold">No such view</h1>
      <p className="mt-1 max-w-prose text-sm text-zinc-600">It may have been deleted. To make a view, filter the ticket list, then press + next to My views.</p>
      <Link to="/tickets" className="mt-3 inline-block text-sm font-medium text-brand-600 hover:underline">Back to tickets</Link>
    </div>
  )
  if (view.isPending) return <p className="p-8 text-sm text-zinc-500">Loading view…</p>
  if (view.isError || !view.data) return <div className="p-8"><FormError error={view.error} /><Link to="/tickets" className="mt-3 inline-block text-sm text-brand-600 hover:underline">Back to tickets</Link></div>
  const v = view.data
  const locked = !v.can_edit || readOnly
  // Agents share with their own teams; admins with any.
  const pickable = (teams.data ?? []).filter((t) => admin || (me && t.members.includes(me.id)) || teamIds.includes(t.id))
  const filters = Object.entries(v.params).sort(([a], [b]) => (a === 'view' ? -1 : b === 'view' ? 1 : a.localeCompare(b)))
  const dirty = name.trim() !== v.name || visibility !== v.visibility || (visibility === 'teams' && [...teamIds].sort().join() !== [...v.team_ids].sort().join())
  const valid = !!name.trim() && (visibility !== 'teams' || teamIds.length > 0)

  return (
    <div className="h-full overflow-y-auto bg-zinc-50">
      <div className="mx-auto max-w-2xl px-4 pt-6 md:px-8 md:pt-8">
        <EditorHeader crumbs={[{ label: 'Tickets', to: '/tickets' }, { label: v.name, to: `/tickets?sv=${v.id}` }]} current={locked ? undefined : 'Edit view'}
          icon={<Bookmark size={22} />} title={locked ? v.name : 'Edit view'}
          subtitle={<>{v.mine ? 'Your view.' : `Shared by ${v.owner_name}.`} It shows {v.count} ticket{v.count === 1 ? '' : 's'} for you now; everyone sees the tickets they can open, and “me” means them.</>} />
        {locked && <p className="-mt-3 mb-6 rounded-md bg-zinc-100 px-3 py-2 text-sm text-zinc-600">Only {v.owner_name} or an admin can change this view.</p>}

        <form id="view-form" className="card space-y-6 p-5" onSubmit={(e) => { e.preventDefault(); if (valid && dirty) save.mutate() }}>
          <fieldset disabled={locked} className="space-y-6">
            <div>
              <label htmlFor="view-name" className="label">Name</label>
              <input id="view-name" className="input" maxLength={60} value={name} onChange={(e) => setName(e.target.value)} required />
            </div>

            <div role="radiogroup" aria-labelledby="vis-label">
              <p id="vis-label" className="label">Visible to</p>
              <div className="grid gap-2 sm:grid-cols-3">
                <VisOption value="me" current={visibility} onPick={setVisibility} icon={<Lock size={15} />} title="Only me" hint="In your My views" />
                <VisOption value="teams" current={visibility} onPick={setVisibility} icon={<Users size={15} />} title="Teams" hint={admin ? 'Members of the teams you pick' : 'Teams you are in'}
                  disabled={pickable.length === 0} disabledHint="You are not in a team yet" />
                <VisOption value="everyone" current={visibility} onPick={setVisibility} icon={<Globe size={15} />} title="Everyone" hint="Every teammate, viewers too"
                  disabled={!admin} disabledHint="Admins only" />
              </div>
              {visibility === 'teams' && (
                <fieldset className="mt-3 rounded-lg border border-zinc-200 p-3" aria-label="Teams">
                  {pickable.length === 0 && <p className="text-sm text-zinc-500">No teams to pick.</p>}
                  <div className="grid gap-1.5 sm:grid-cols-2">
                    {pickable.map((t) => (
                      <label key={t.id} className="flex items-center gap-2 text-sm">
                        <input type="checkbox" checked={teamIds.includes(t.id)}
                          onChange={(e) => setTeamIds((cur) => e.target.checked ? [...cur, t.id] : cur.filter((x) => x !== t.id))} />
                        <span className="h-2.5 w-2.5 rounded-full" style={{ background: t.color }} />{t.name}
                        <span className="text-xs text-zinc-500">{t.members.length} member{t.members.length === 1 ? '' : 's'}</span>
                      </label>
                    ))}
                  </div>
                  {teamIds.length === 0 && <p className="mt-2 text-xs text-red-600">Pick at least one team.</p>}
                </fieldset>
              )}
            </div>
          </fieldset>

          <div>
            <p className="label">Filters</p>
            {filters.length === 0
              ? <p className="text-sm text-zinc-500">None: the view shows New and open.</p>
              : (
                <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
                  {filters.map(([k, val]) => (
                    <div key={k} className="contents">
                      <dt className="text-zinc-500">{PARAM_LABEL[k] ?? (k.startsWith('f') ? 'Field' : k)}</dt>
                      <dd className="min-w-0 break-words">{k === 'view' ? VIEW_LABEL[val] ?? val : val.split(',').map((x) => (x === 'me' ? 'me (whoever opens it)' : x)).join(', ')}</dd>
                    </div>
                  ))}
                </dl>
              )}
            {!locked && <p className="mt-2 text-xs text-zinc-500">To change them, open the view, adjust the filters in the list and press ✓ beside its name.</p>}
          </div>
        </form>
        {!locked && (
          <SaveBar form="view-form" label="Save" pending={save.isPending} disabled={!valid || !dirty} dirty={dirty} cancelTo={`/tickets?sv=${v.id}`}
            onDelete={() => remove.mutate()} deleteLabel={<><Trash2 size={14} />Delete</>}
            deleteAriaLabel="Delete view" deleteConfirm={v.visibility === 'me' ? 'Delete view?' : 'Delete for everyone?'} error={save.error || remove.error} />
        )}
      </div>
    </div>
  )
}

function VisOption({ value, current, onPick, icon, title, hint, disabled, disabledHint }: {
  value: Visibility; current: Visibility; onPick: (v: Visibility) => void; icon: ReactNode; title: string; hint: string; disabled?: boolean; disabledHint?: string
}) {
  const on = current === value
  return (
    <button type="button" role="radio" aria-checked={on} disabled={disabled} onClick={() => onPick(value)}
      className={`flex flex-col items-start gap-0.5 rounded-lg border p-3 text-left disabled:cursor-not-allowed disabled:opacity-50 ${on ? 'border-brand-400 bg-brand-50 ring-1 ring-brand-300' : 'border-zinc-200 bg-white hover:border-zinc-300'}`}>
      <span className="flex items-center gap-1.5 text-sm font-medium">{icon}{title}</span>
      <span className="text-xs text-zinc-500">{disabled ? disabledHint : hint}</span>
    </button>
  )
}
