import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, KeyRound } from 'lucide-react'
import { useEffect, useState, type FormEvent } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { FormError } from '../../../auth/AuthLayout'
import { EditorHeader, SaveBar } from '../../../components/EditorPage'
import { del, get, patch, post } from '../../../lib/api'
import { MODULES } from '../../../lib/access'
import { defaultPermissions, MANAGE, WORK, type PermissionInfo } from '../../../lib/permissions'
import type { CustomRole, Permission } from '../../../lib/types'
import { RoleDiff } from './RolesList'

type Base = CustomRole['base']
const BASES: { key: Base; label: string; hint: string }[] = [
  { key: 'agent', label: 'Agent', hint: 'Works in their modules. Take things away, or add settings they look after.' },
  { key: 'viewer', label: 'Viewer', hint: 'Read-only. Choose whether they see reports and downloads.' },
]
const sorted = (xs: string[]) => [...xs].sort().join()

function PermissionRow({ p, on, onChange }: { p: PermissionInfo; on: boolean; onChange: () => void }) {
  return (
    <label className="flex cursor-pointer items-start gap-3 rounded-md px-2 py-1.5 hover:bg-zinc-50" data-permission={p.key}>
      <input type="checkbox" className="mt-0.5" checked={on} onChange={onChange} />
      <span><span className="block text-sm">{p.label}</span>{p.hint && <span className="block text-xs text-zinc-500">{p.hint}</span>}</span>
    </label>
  )
}

// One custom role on its own page: what it starts from, what it takes away
// and which settings it adds.
export function RoleEditor() {
  const { roleId } = useParams()
  const [params] = useSearchParams()
  const isNew = !roleId
  const source = roleId ?? params.get('from')
  const nav = useNavigate()
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ['role', source], queryFn: () => get<CustomRole>(`/api/roles/${source}`), enabled: !!source })
  const r = isNew ? undefined : q.data

  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [base, setBase] = useState<Base>('agent')
  const [perms, setPerms] = useState<Permission[]>(defaultPermissions('agent'))
  const [saved, setSaved] = useState(false)
  useEffect(() => {
    if (!q.data) return
    setName(isNew ? `${q.data.name} copy`.slice(0, 40) : q.data.name)
    setDescription(q.data.description); setBase(q.data.base); setPerms(q.data.permissions)
  }, [q.data?.id, isNew]) // eslint-disable-line react-hooks/exhaustive-deps

  // A viewer role keeps only what a read-only person can use; the rest stays
  // ticked here in case they switch back.
  const usable = (p: PermissionInfo) => base === 'agent' || !!p.read
  const sent = [...WORK, ...MANAGE].filter((p) => usable(p) && perms.includes(p.key)).map((p) => p.key)
  const body = { name, description, base, permissions: sent }
  const refresh = () => { for (const k of ['roles', 'role', 'agents', 'agent', 'me']) qc.invalidateQueries({ queryKey: [k] }) }
  const save = useMutation({
    mutationFn: () => isNew ? post<CustomRole>('/api/roles', body) : patch<CustomRole>(`/api/roles/${roleId}`, body),
    onSuccess: (x) => {
      refresh()
      if (isNew) { nav(`/settings/roles/${x.id}`, { replace: true }); return }
      setName(x.name); setDescription(x.description); setSaved(true); setTimeout(() => setSaved(false), 2500)
    },
  })
  const remove = useMutation({ mutationFn: () => del(`/api/roles/${roleId}`), onSuccess: () => { nav('/settings/roles'); refresh() } })

  if (source && q.isError) return <div className="p-8"><FormError error={q.error} /><Link to="/settings/roles" className="mt-3 inline-block text-sm text-brand-600">Back to roles</Link></div>
  if (source && q.isPending) return <p className="p-8 text-sm text-zinc-500">Loading…</p>

  const dirty = r ? name !== r.name || description !== r.description || base !== r.base || sorted(sent) !== sorted(r.permissions)
    : !!name.trim() || !!description.trim() || base !== 'agent' || sorted(sent) !== sorted(defaultPermissions('agent'))
  const problem = !name.trim() ? 'Give the role a name.' : null
  const flip = (k: Permission) => setPerms((cur) => cur.includes(k) ? cur.filter((x) => x !== k) : [...cur, k])
  const submit = (e: FormEvent) => { e.preventDefault(); if (!problem) save.mutate() }
  const inUse = r?.people.length ?? 0

  return (
    <div className="mx-auto max-w-5xl px-4 pt-5 md:px-8 md:pt-8">
      <EditorHeader crumbs={[{ label: 'Settings', to: '/settings' }, { label: 'Roles', to: '/settings/roles' }]} current={isNew ? 'New role' : r?.name}
        icon={<KeyRound size={22} />} title={<span className="min-w-0 max-w-full break-words">{isNew ? 'New role' : r?.name}</span>}
        subtitle="What people with this role may do. Which modules and clients they open stays on each person’s page." />
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_18rem]">
        <form id="role-form" onSubmit={submit} className="space-y-6" aria-label="Role">
          <section className="card space-y-4 p-5 md:p-6">
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label className="label" htmlFor="ro-name">Name</label>
                <input id="ro-name" className="input" maxLength={40} placeholder="e.g. L1 support" value={name} onChange={(e) => setName(e.target.value)} autoFocus={isNew} />
              </div>
              <div>
                <label className="label" htmlFor="ro-desc">Description <span className="font-normal text-zinc-400">(optional)</span></label>
                <input id="ro-desc" className="input" maxLength={200} placeholder="Who it is for" value={description} onChange={(e) => setDescription(e.target.value)} />
              </div>
            </div>
            <div>
              <p className="label">Starts from</p>
              <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label="Starts from">
                {BASES.map((b) => (
                  <button type="button" key={b.key} role="radio" aria-checked={base === b.key} onClick={() => setBase(b.key)}
                    className={`rounded-lg border p-3 text-left transition-colors ${base === b.key ? 'border-brand-500 bg-brand-50/60 ring-1 ring-brand-500' : 'border-zinc-200 hover:border-zinc-300'}`}>
                    <span className="flex items-center justify-between text-sm font-medium">{b.label}{base === b.key && <Check size={14} className="text-brand-600" />}</span>
                    <span className="mt-0.5 block text-xs leading-snug text-zinc-500">{b.hint}</span>
                  </button>
                ))}
              </div>
            </div>
          </section>

          <section className="card p-5 md:p-6" aria-labelledby="ro-work">
            <h2 id="ro-work" className="text-sm font-semibold">Everyday work</h2>
            <p className="mt-0.5 text-xs text-zinc-500">{base === 'agent' ? 'Every agent can do these. Untick what this role should not.' : 'Every viewer can do these. Untick what this role should not.'}</p>
            <div className="mt-3 grid gap-x-6 gap-y-4 sm:grid-cols-2">
              {MODULES.map((m) => {
                const list = WORK.filter((p) => p.module === m.key && usable(p))
                return list.length > 0 && (
                  <fieldset key={m.key} className={m.key === 'tickets' ? 'sm:row-span-3' : ''}>
                    <legend className="mb-1 px-2 text-[11px] font-semibold uppercase tracking-wide text-zinc-500">{m.label}</legend>
                    {list.map((p) => <PermissionRow key={p.key} p={p} on={perms.includes(p.key)} onChange={() => flip(p.key)} />)}
                  </fieldset>
                )
              })}
            </div>
          </section>

          {base === 'agent' && (
            <section className="card p-5 md:p-6" aria-labelledby="ro-manage">
              <h2 id="ro-manage" className="text-sm font-semibold">Settings they look after</h2>
              <p className="mt-0.5 text-xs text-zinc-500">Only admins change these otherwise. Most reach every client, so they are off for someone limited to some clients or boards.</p>
              <div className="mt-3 grid gap-x-6 sm:grid-cols-2">
                {MANAGE.map((p) => <PermissionRow key={p.key} p={p} on={perms.includes(p.key)} onChange={() => flip(p.key)} />)}
              </div>
            </section>
          )}
        </form>

        <aside className="space-y-4">
          <section className="card p-4 text-sm" aria-label="In short">
            <h2 className="mb-2 font-semibold">In short</h2>
            <div className="space-y-1.5"><RoleDiff role={{ base, permissions: sent }} /></div>
          </section>
          {r && (
            <section className="card p-4 text-sm" aria-label="People with this role">
              <h2 className="font-semibold">People with this role</h2>
              {inUse === 0 && <p className="mt-2 text-xs text-zinc-500">Nobody yet. Pick it on someone’s page in <Link to="/settings/agents" className="text-brand-600 hover:underline">Agents</Link>.</p>}
              <ul className="mt-2 max-h-64 space-y-1 overflow-y-auto">
                {r.people.map((p) => (
                  <li key={p.id}><Link to={`/settings/agents/${p.id}`} className="block truncate text-sm text-brand-700 hover:underline">{p.name}{p.status !== 'active' && <span className="text-xs text-zinc-500"> ({p.status})</span>}</Link></li>
                ))}
              </ul>
              {inUse > 0 && <p className="mt-3 text-xs text-zinc-500">A change here reaches them right away. To delete the role, give them another one first.</p>}
            </section>
          )}
          <section className="rounded-xl bg-zinc-50 p-4 text-xs leading-relaxed text-zinc-600">
            <h2 className="mb-1 text-sm font-semibold text-zinc-800">Always with admins</h2>
            People, roles and teams, mailboxes, workspace settings, the audit log and data exports. No role can open these, so nobody can raise their own access.
          </section>
        </aside>
      </div>
      <SaveBar form="role-form" label={isNew ? 'Create role' : 'Save changes'} pending={save.isPending} disabled={!!problem || (!isNew && !dirty)} dirty={dirty} isNew={isNew} saved={saved}
        problem={dirty ? problem : null} cancelTo="/settings/roles" onDelete={r && inUse === 0 ? () => remove.mutate() : undefined} deleteLabel="Delete role" deleteConfirm="Click again to delete it"
        error={save.error ?? remove.error} />
    </div>
  )
}
