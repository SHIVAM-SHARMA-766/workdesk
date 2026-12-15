import { useMutation } from '@tanstack/react-query'
import { Archive, FolderKanban, Trash2 } from 'lucide-react'
import { useEffect, useState, type FormEvent } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { ColorPicker } from '../../../components/ColorPicker'
import { ConfirmButton } from '../../../components/ConfirmButton'
import { EditorHeader, SaveBar } from '../../../components/EditorPage'
import { del, patch, post } from '../../../lib/api'
import { suggestKey } from '../../../lib/projectKey'
import { useProjectCounts } from '../../tickets/shared'
import { COLORS, useArchivedClients, useFeeds, useRefreshClients } from './clients'

const BACK = '/settings/projects'

// /settings/projects/new and /settings/projects/:clientId.
export function ClientEditor() {
  const { clientId } = useParams()
  const id = Number(clientId) || 0
  const nav = useNavigate()
  const live = useProjectCounts()
  const archived = useArchivedClients()
  const isArchived = !!archived.data?.items.some((p) => p.project_id === id)
  const existing = [...(live.data?.items ?? []), ...(archived.data?.items ?? [])].find((p) => p.project_id === id)
  const feeds = useFeeds()(id)
  const refresh = useRefreshClients()
  const [d, setD] = useState<{ name: string; key: string | null; color: string } | null>(id ? null : { name: '', key: null, color: '#6366f1' })
  const [saved, setSaved] = useState(false)
  useEffect(() => { if (id && existing && !d) setD({ name: existing.name, key: existing.key, color: existing.color }) }, [id, existing, d])

  const taken = [...(live.data?.items ?? []), ...(archived.data?.items ?? [])].filter((p) => p.project_id !== id).map((p) => p.key)
  const key = d ? d.key ?? suggestKey(d.name, taken) : ''
  const save = useMutation({
    mutationFn: async () => {
      const body = { name: d!.name.trim(), key: key || undefined, color: d!.color }
      if (id) { await patch(`/api/ticket-projects/${id}`, body); return id }
      return (await post<{ id: number }>('/api/ticket-projects', body)).id
    },
    onSuccess: async (newId) => {
      await refresh()
      if (!id) { nav(`${BACK}?project=${newId}`); return }
      setD((x) => x && { ...x, name: x.name.trim(), key })
      setSaved(true)
      setTimeout(() => setSaved(false), 2500)
    },
  })
  const archive = useMutation({ mutationFn: (on: boolean) => patch(`/api/ticket-projects/${id}`, { archived: on }), onSuccess: async (_, on) => { await refresh(); if (on) nav(BACK) } })
  const remove = useMutation({ mutationFn: () => del(`/api/ticket-projects/${id}`), onSuccess: async () => { nav(BACK); await refresh() } })

  if (id && (live.isPending || archived.isPending)) return <p className="p-8 text-sm text-zinc-500">Loading…</p>
  if (clientId && !existing) return <p className="p-8 text-sm">This client no longer exists. <Link to={BACK} className="text-brand-600">Back to clients</Link></p>
  if (!d) return null
  const problem = !d.name.trim() ? 'Give the client a name.' : key && !/^[A-Z][A-Z0-9]{1,9}$/.test(key) ? 'The key needs 2–10 letters or digits, starting with a letter.' : taken.includes(key) ? 'Another client uses that key.' : null
  const dirty = existing ? d.name !== existing.name || key !== existing.key || d.color !== existing.color : !!d.name.trim() || d.key !== null || d.color !== '#6366f1'
  const submit = (e: FormEvent) => { e.preventDefault(); if (!problem) save.mutate() }
  return (
    <div className="mx-auto max-w-5xl px-4 pt-5 md:px-8 md:pt-8">
      <EditorHeader crumbs={[{ label: 'Settings', to: '/settings' }, { label: 'Clients & groups', to: BACK }]} current={existing?.name ?? 'New client'}
        icon={<span className="flex h-full w-full items-center justify-center rounded-xl" style={{ background: d.color }}><FolderKanban size={22} /></span>} iconClass="text-white"
        title={existing?.name ?? 'New client'} subtitle="A customer or department whose tickets stay together."
        badges={isArchived && <span className="rounded bg-zinc-200 px-1.5 py-0.5 text-xs font-medium text-zinc-700">Archived</span>} />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_17rem]">
        <form id="client-form" onSubmit={submit} className="card space-y-6 p-5 md:p-6" aria-label="Client">
          <div className="grid gap-4 sm:grid-cols-[minmax(0,1fr)_9rem]">
            <div><label className="label" htmlFor="cl-name">Name</label>
              <input id="cl-name" className="input" autoFocus={!id} maxLength={100} placeholder="e.g. Acme" value={d.name} onChange={(e) => setD({ ...d, name: e.target.value })} /></div>
            <div><label className="label" htmlFor="cl-key">Key</label>
              <input id="cl-key" className="input font-mono uppercase" maxLength={10} value={key} onChange={(e) => setD({ ...d, key: e.target.value.toUpperCase() })} aria-describedby="cl-key-help" /></div>
            <p id="cl-key-help" className="-mt-2 text-xs text-zinc-500 sm:col-span-2">The key is the short label on ticket lists.</p>
          </div>
          <div><p className="label">Colour</p><ColorPicker colors={['#6366f1', ...COLORS]} value={d.color} onChange={(color) => setD({ ...d, color })} /></div>
        </form>
        <aside className="space-y-4">
          <section className="card space-y-2 p-4 text-sm">
            <h2 className="font-semibold">New mail</h2>
            {feeds.length > 0 ? (
              <>
                <p className="text-xs text-zinc-500">Mail to these lands here unless a rule moves it:</p>
                <ul className="space-y-1 text-xs">{feeds.map((m) => <li key={m.id}><Link to={`/settings/mailboxes/${m.id}`} className="text-brand-600 hover:underline [overflow-wrap:anywhere]">{m.email}</Link></li>)}</ul>
              </>
            ) : <p className="text-xs text-zinc-500">A client does not need a mailbox. Point one at it in <Link to="/settings/mailboxes" className="text-brand-600 hover:underline">Mailboxes</Link>, or send tickets here with <Link to="/settings/rules" className="text-brand-600 hover:underline">rules</Link>.</p>}
          </section>
          {existing && (
            <section className="card space-y-2 p-4 text-sm">
              <h2 className="font-semibold">{isArchived ? 'Archived' : 'Archive'}</h2>
              <p className="text-xs text-zinc-500">{isArchived ? 'Hidden from lists and pickers. Its tickets and groups are kept.' : 'Hides it from lists and pickers. Its tickets and groups are kept, and you can restore it.'}</p>
              {!isArchived && feeds.length > 0 && <p className="text-xs text-amber-800">{feeds.length === 1 ? 'A mailbox' : `${feeds.length} mailboxes`} still {feeds.length === 1 ? 'sends' : 'send'} new mail here.</p>}
              {isArchived
                ? <button className="btn-ghost border border-zinc-200 py-1.5" disabled={archive.isPending} onClick={() => archive.mutate(false)}>Restore client</button>
                : <ConfirmButton className="btn-ghost border border-zinc-200 py-1.5" onConfirm={() => archive.mutate(true)} confirmLabel="Archive this client?"><Archive size={14} />Archive client</ConfirmButton>}
            </section>
          )}
        </aside>
      </div>
      <SaveBar form="client-form" label={id ? 'Save changes' : 'Create client'} pending={save.isPending} disabled={!!problem} dirty={dirty} isNew={!id} saved={saved}
        problem={dirty ? problem : null} cancelTo={BACK} onDelete={existing ? () => remove.mutate() : undefined} deleteLabel={<><Trash2 size={14} />Delete</>} deleteAriaLabel="Delete client"
        deleteConfirm="Delete client and its groups?" error={save.error || archive.error || remove.error} />
    </div>
  )
}
