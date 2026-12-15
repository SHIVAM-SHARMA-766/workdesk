import { useMutation } from '@tanstack/react-query'
import { Layers, Trash2 } from 'lucide-react'
import { useEffect, useState, type FormEvent } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { ColorPicker } from '../../../components/ColorPicker'
import { EditorHeader, SaveBar } from '../../../components/EditorPage'
import { del, patch, post } from '../../../lib/api'
import { useGroups, useProjectCounts } from '../../tickets/shared'
import { COLORS, plural, useArchivedClients, useRefreshClients } from './clients'

interface Draft { name: string; description: string; color: string; auto: boolean; days: string }

// /settings/projects/:clientId/groups/new and /:groupId.
export function GroupEditor() {
  const { clientId, groupId } = useParams()
  const isNew = groupId === 'new'
  const nav = useNavigate()
  const live = useProjectCounts()
  const archived = useArchivedClients()
  const groups = useGroups()
  const refresh = useRefreshClients()
  const client = [...(live.data?.items ?? []), ...(archived.data?.items ?? [])].find((p) => String(p.project_id) === clientId)
  const siblings = (groups.data?.items ?? []).filter((g) => String(g.project_id) === clientId)
  const existing = siblings.find((g) => String(g.id) === groupId)
  const back = `/settings/projects?project=${clientId}`
  const [d, setD] = useState<Draft | null>(null)
  const [saved, setSaved] = useState(false)
  // A new group starts in a colour its client does not use yet.
  const firstColor = COLORS.find((c) => !siblings.some((g) => g.color === c)) ?? COLORS[0]
  useEffect(() => {
    if (d || !groups.data) return
    if (isNew) setD({ name: '', description: '', color: firstColor, auto: false, days: '7' })
    else if (existing) setD({ name: existing.name, description: existing.description, color: existing.color, auto: existing.auto_resolve_days !== null, days: String(existing.auto_resolve_days ?? 7) })
  }, [d, groups.data, isNew, existing, firstColor])

  const save = useMutation({
    mutationFn: (x: Draft) => {
      const body = { name: x.name.trim(), description: x.description.trim(), color: x.color, auto_resolve_days: x.auto ? Number(x.days) : -1 }
      return isNew ? post('/api/ticket-groups', { ...body, project_id: Number(clientId) }) : patch(`/api/ticket-groups/${groupId}`, body)
    },
    onSuccess: async () => {
      await refresh()
      if (isNew) { nav(back); return }
      setD((x) => x && { ...x, name: x.name.trim(), description: x.description.trim() })
      setSaved(true)
      setTimeout(() => setSaved(false), 2500)
    },
  })
  const remove = useMutation({ mutationFn: () => del(`/api/ticket-groups/${groupId}`), onSuccess: async () => { nav(back); await refresh() } })

  if (live.isPending || archived.isPending || groups.isPending) return <p className="p-8 text-sm text-zinc-500">Loading…</p>
  if (!client || (!isNew && !existing)) return <p className="p-8 text-sm">This {client ? 'group' : 'client'} no longer exists. <Link to="/settings/projects" className="text-brand-600">Back to clients</Link></p>
  if (!d) return null
  const set = (p: Partial<Draft>) => setD({ ...d, ...p })
  const days = Number(d.days)
  const problem = !d.name.trim() ? 'Give the group a name.'
    : siblings.some((g) => g.id !== existing?.id && g.name.toLowerCase() === d.name.trim().toLowerCase()) ? `${client.name} already has a group with that name.`
      : d.auto && !(Number.isInteger(days) && days >= 1 && days <= 365) ? 'Auto-resolve takes 1–365 days.' : null
  const dirty = existing
    ? d.name !== existing.name || d.description !== existing.description || d.color !== existing.color || (d.auto ? days : null) !== existing.auto_resolve_days
    : !!d.name.trim() || !!d.description.trim() || d.auto
  const submit = (e: FormEvent) => { e.preventDefault(); if (!problem) save.mutate(d) }
  return (
    <div className="mx-auto max-w-5xl px-4 pt-5 md:px-8 md:pt-8">
      <EditorHeader crumbs={[{ label: 'Settings', to: '/settings' }, { label: 'Clients & groups', to: back }]} current={existing?.name ?? 'New group'}
        icon={<span className="flex h-full w-full items-center justify-center rounded-xl" style={{ background: d.color }}><Layers size={22} /></span>} iconClass="text-white"
        title={existing?.name ?? 'New group'} subtitle={`Sorts tickets inside ${client.name}.`} />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_17rem]">
        <form id="group-form" onSubmit={submit} className="card space-y-6 p-5 md:p-6" aria-label="Group">
          <div><label className="label" htmlFor="gr-name">Name</label>
            <input id="gr-name" className="input" autoFocus={isNew} maxLength={60} placeholder="e.g. Billing" value={d.name} onChange={(e) => set({ name: e.target.value })} /></div>
          <div><label className="label" htmlFor="gr-desc">What goes here <span className="font-normal text-zinc-500">(optional)</span></label>
            <input id="gr-desc" className="input" maxLength={300} value={d.description} onChange={(e) => set({ description: e.target.value })} /></div>
          <div><p className="label">Colour</p><ColorPicker colors={COLORS} value={d.color} onChange={(color) => set({ color })} /></div>
          <div className="rounded-lg border border-zinc-200 p-3 text-sm">
            <label className="flex cursor-pointer items-start gap-3">
              <input type="checkbox" className="mt-0.5" checked={d.auto} onChange={() => set({ auto: !d.auto })} />
              <span><span className="font-medium">Resolve quiet tickets automatically</span>
                <span className="mt-0.5 block text-xs text-zinc-500">For mail nobody needs to answer, like newsletters or alerts. Applies to every new, open or pending ticket in the group, answered or not.</span></span>
            </label>
            {d.auto && (
              <label className="ml-7 mt-3 flex flex-wrap items-center gap-2">After
                <input type="number" inputMode="numeric" min={1} max={365} className="input w-20 py-1" value={d.days} onChange={(e) => set({ days: e.target.value })} aria-label="Days without a message" />
                days without a message</label>
            )}
          </div>
        </form>
        <aside className="space-y-4">
          {existing && (
            <section className="card space-y-2 p-4 text-sm">
              <p className="text-xs text-zinc-500">{plural(existing.open, 'open ticket')}, {existing.total} in all.</p>
              <Link to={`/tickets?view=active&project=${client.project_id}&group=${existing.id}`} className="block text-xs font-medium text-brand-600 hover:underline">See its tickets</Link>
            </section>
          )}
          <section className="rounded-xl bg-zinc-50 p-4 text-xs leading-relaxed text-zinc-600">
            <h2 className="mb-1.5 text-sm font-semibold text-zinc-800">How tickets get here</h2>
            <p>A <Link to="/settings/rules" className="text-brand-600 hover:underline">rule</Link> moves them as mail arrives, or someone picks the group on the ticket.</p>
          </section>
        </aside>
      </div>
      <SaveBar form="group-form" label={isNew ? 'Create group' : 'Save changes'} pending={save.isPending} disabled={!!problem} dirty={dirty} isNew={isNew} saved={saved}
        problem={dirty ? problem : null} cancelTo={back} onDelete={existing ? () => remove.mutate() : undefined} deleteLabel={<><Trash2 size={14} />Delete</>} deleteAriaLabel="Delete group"
        deleteConfirm={existing?.total ? `Delete? ${plural(existing.total, 'ticket')} become${existing.total === 1 ? 's' : ''} ungrouped` : 'Delete group?'} error={save.error || remove.error} />
    </div>
  )
}
