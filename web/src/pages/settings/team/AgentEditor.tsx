import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, Copy, History, Mail, MailWarning, RotateCcw, ShieldAlert, ShieldCheck, UserMinus, UserPlus, UserX } from 'lucide-react'
import { useEffect, useState, type FormEvent } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { AvailabilityPanel } from '../../../components/Availability'
import { FormError } from '../../../auth/AuthLayout'
import { ConfirmButton } from '../../../components/ConfirmButton'
import { EditorHeader, SaveBar } from '../../../components/EditorPage'
import { del, get, patch, post } from '../../../lib/api'
import { MODULES, ROLES, useAccess } from '../../../lib/access'
import { ago, fmtDate, fullTime } from '../../../lib/format'
import type { ActivityEvent, Agent, InviteResult, Module, Role, Scopes } from '../../../lib/types'
import { MANAGE } from '../../../lib/permissions'
import { Avatar, RoleBadge } from './AgentsList'
import { RoleDiff, useRoles } from './RolesList'
import { ScopePicker, useScopeItems, type ScopeModule } from './ScopePicker'

const ACTION_TEXT: Record<string, string> = {
  invited: 'Invited', invite_resent: 'Invitation sent again', joined: 'Joined', updated: 'Role or access changed',
  deactivated: 'Deactivated', reactivated: 'Reactivated', login_ok: 'Signed in', login_failed: 'Wrong password',
  mfa_failed: 'Wrong two-factor code', locked: 'Locked after failed attempts', totp_enabled: 'Two-factor turned on',
  password_reset: 'Password reset by email', password_reset_requested: 'Asked for a password reset', logout_all: 'Signed out everywhere',
  recovery_codes_regenerated: 'New recovery codes',
}

// Shown once the invitation is created: did the email go out, and the link
// as a fallback the admin can pass on another way.
function InviteOutcome({ res, onDone }: { res: InviteResult; onDone: () => void }) {
  const [copied, setCopied] = useState(false)
  const copy = async () => { await navigator.clipboard.writeText(res.invite_url); setCopied(true); setTimeout(() => setCopied(false), 1500) }
  return (
    <div className={`rounded-xl border p-4 ${res.mail_sent ? 'border-emerald-200 bg-emerald-50' : 'border-amber-200 bg-amber-50'}`} role="status">
      <p className={`flex items-center gap-2 text-sm font-medium ${res.mail_sent ? 'text-emerald-800' : 'text-amber-900'}`}>
        {res.mail_sent ? <Mail size={16} /> : <MailWarning size={16} />}
        {res.mail_sent ? `Invitation emailed to ${res.agent.email}` : 'The invitation was created, but the email did not go out'}
      </p>
      {res.mail_error && <p className="mt-1 text-xs text-amber-800">{res.mail_error}</p>}
      <p className="mt-2 text-xs text-zinc-600">{res.mail_sent ? 'You can also pass the link on yourself:' : 'Send them this link another way. It works once and expires in 7 days.'}</p>
      <div className="mt-1.5 flex gap-2">
        <input className="input bg-white py-1.5 font-mono text-xs" readOnly value={res.invite_url} aria-label="Invitation link" onFocus={(e) => e.target.select()} />
        <button className="btn-ghost shrink-0 border border-zinc-200 bg-white" onClick={copy}>{copied ? <Check size={14} className="text-emerald-600" /> : <Copy size={14} />}{copied ? 'Copied' : 'Copy'}</button>
      </div>
      <button className="mt-3 text-xs font-medium text-brand-700 hover:underline" onClick={onDone}>Done</button>
    </div>
  )
}

// Invite someone, or change an existing person, on a page of its own.
export function AgentEditor() {
  const { agentId } = useParams()
  const isNew = !agentId || agentId === 'new'
  const nav = useNavigate()
  const qc = useQueryClient()
  const { user } = useAccess()
  const isOwner = user?.role === 'owner'
  const agent = useQuery({ queryKey: ['agent', agentId], queryFn: () => get<Agent>(`/api/agents/${agentId}`), enabled: !isNew })
  const a = agent.data
  const history = useQuery({
    queryKey: ['activity', 'user', agentId],
    queryFn: () => get<{ items: ActivityEvent[] }>(`/api/activity?entity_type=user&entity_id=${agentId}&limit=30`),
    enabled: !isNew,
  })

  const [email, setEmail] = useState('')
  const [name, setName] = useState('')
  const [role, setRole] = useState<Exclude<Role, 'owner'>>('agent')
  const [roleId, setRoleId] = useState<number | null>(null) // custom role; role is then its base
  const roles = useRoles()
  const custom = roles.data?.items.find((r) => r.id === roleId)
  const [modules, setModules] = useState<Module[]>(['tickets'])
  const [scopes, setScopes] = useState<Scopes>({})
  const [notifyEmail, setNotifyEmail] = useState(true)
  const scopeItems = useScopeItems()
  const [result, setResult] = useState<InviteResult | null>(null)
  const [saved, setSaved] = useState(false)
  useEffect(() => {
    if (!a) return
    setName(a.name); setEmail(a.email); setModules(a.modules); setScopes(a.scopes ?? {}); setNotifyEmail(a.notify_email)
    if (a.role !== 'owner') setRole(a.role)
    setRoleId(a.role_id)
  }, [a?.id]) // eslint-disable-line react-hooks/exhaustive-deps

  const refresh = () => { qc.invalidateQueries({ queryKey: ['agents'] }); qc.invalidateQueries({ queryKey: ['agent', agentId] }); qc.invalidateQueries({ queryKey: ['activity', 'user', agentId] }) }
  // Only modules they have keep a scope; admins see everything.
  const sentScopes: Scopes = role === 'admin' ? {} : Object.fromEntries(Object.entries(scopes).filter(([m]) => modules.includes(m as Module)))
  const body = { name, role, role_id: roleId, modules: role === 'admin' ? [] : modules, scopes: sentScopes, notify_email: notifyEmail }
  const create = useMutation({
    mutationFn: () => post<InviteResult>('/api/agents', { ...body, email }),
    onSuccess: (r) => { qc.invalidateQueries({ queryKey: ['agents'] }); setResult(r) },
  })
  const save = useMutation({
    mutationFn: () => patch<Agent>(`/api/agents/${agentId}`, body),
    onSuccess: () => { refresh(); setSaved(true); setTimeout(() => setSaved(false), 2500) },
  })
  const resend = useMutation({ mutationFn: () => post<InviteResult>(`/api/agents/${agentId}/resend-invite`), onSuccess: (r) => { refresh(); setResult(r) } })
  const setActive = useMutation({ mutationFn: (on: boolean) => post<Agent>(`/api/agents/${agentId}/${on ? 'reactivate' : 'deactivate'}`), onSuccess: refresh })
  const cancel = useMutation({ mutationFn: () => del(`/api/agents/${agentId}`), onSuccess: () => { qc.invalidateQueries({ queryKey: ['agents'] }); nav('/settings/agents') } })

  const locked = !!a && (a.role === 'owner' || a.id === user?.id || (a.role === 'admin' && !isOwner))
  const lockReason = !a ? '' : a.id === user?.id ? 'This is you. Another admin can change your role and access.' : a.role === 'owner' ? 'The owner’s account cannot be changed by others.' : 'Only the owner can change another admin.'
  const scopeKey = (sc: Scopes) => JSON.stringify(Object.entries(sc).map(([k, v]) => [k, [...(v ?? [])].sort((x, y) => x - y)]).sort())
  const dirty = a ? (name !== a.name || role !== a.role || roleId !== a.role_id || notifyEmail !== a.notify_email || (role !== 'admin' && (modules.slice().sort().join() !== a.modules.slice().sort().join() || scopeKey(sentScopes) !== scopeKey(a.scopes ?? {}))))
    : isNew && !result && (!!name.trim() || !!email.trim() || role !== 'agent' || roleId !== null || !notifyEmail || modules.join() !== 'tickets' || Object.keys(scopes).length > 0)
  // Settings the role would add but this person's modules or limits turn off.
  const off = MANAGE.filter((p) => custom?.permissions.includes(p.key) && p.module && (!modules.includes(p.module) || (p.whole && p.module in sentScopes)))
  const offBecause = off.length > 0 && `Off for this person: ${off.map((p) => p.label).join(', ')}. ${off.some((p) => modules.includes(p.module!)) ? 'These reach every client or board, and access below is limited.' : 'The module they belong to is not ticked below.'}`
  const emptyScope = Object.values(sentScopes).some((v) => !v?.length)
  const problems: string[] = []
  if (name.trim() === '') problems.push('Give their full name.')
  if (isNew && !/\S+@\S+\.\S+/.test(email)) problems.push('Enter a valid work email.')
  if (role !== 'admin' && a?.role !== 'owner' && modules.length === 0) problems.push('Pick at least one module.')
  else if (role !== 'admin' && emptyScope) problems.push('Pick at least one item for each limited module, or allow all.')
  const valid = problems.length === 0
  const submit = (e: FormEvent) => { e.preventDefault(); if (isNew) create.mutate(); else save.mutate() }
  const flip = (m: Module) => setModules((cur) => cur.includes(m) ? cur.filter((x) => x !== m) : [...cur, m])

  if (!isNew && agent.isError) return <div className="p-8"><FormError error={agent.error} /><Link to="/settings/agents" className="mt-3 inline-block text-sm text-brand-600">Back to agents</Link></div>

  return (
    <div className="mx-auto max-w-5xl px-4 pt-5 md:px-8 md:pt-8">
      <EditorHeader crumbs={[{ label: 'Settings', to: '/settings' }, { label: 'Agents', to: '/settings/agents' }]} current={isNew ? 'New agent' : a?.name || a?.email}
        icon={a ? <Avatar a={a} size="h-11 w-11" /> : <UserPlus size={22} />} iconClass={a ? '' : undefined}
        title={<span className="min-w-0 max-w-full truncate">{isNew ? 'Invite an agent' : a?.name || a?.email || '…'}</span>}
        badges={<>
          {a && <RoleBadge a={a} />}
          {a?.status === 'invited' && <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-medium text-amber-800">Invitation pending</span>}
          {a?.status === 'deactivated' && <span className="rounded bg-red-100 px-1.5 py-0.5 text-[11px] font-medium text-red-800">Deactivated</span>}
        </>}
        subtitle={isNew ? 'They get an email with a link to choose a password and set up two-factor sign-in.' : a?.email} />

      {result && <div className="mb-6"><InviteOutcome res={result} onDone={() => { setResult(null); if (isNew) nav(`/settings/agents/${result.agent.id}`) }} /></div>}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_18rem]">
        <form id="agent-form" onSubmit={submit} className="card space-y-6 p-5 md:p-6" aria-label="Agent details">
          {locked && <p className="rounded-lg bg-zinc-50 px-3 py-2 text-sm text-zinc-600">{lockReason}</p>}
          <fieldset disabled={locked || (isNew && !!result)} className="space-y-6">
            <div className="grid gap-4 sm:grid-cols-2">
              <div>
                <label className="label" htmlFor="ag-name">Full name</label>
                <input id="ag-name" className="input" required maxLength={80} value={name} onChange={(e) => setName(e.target.value)} autoFocus={isNew} />
              </div>
              <div>
                <label className="label" htmlFor="ag-email">Work email</label>
                <input id="ag-email" className={`input ${isNew ? '' : 'bg-zinc-50 text-zinc-600'}`} type="email" required readOnly={!isNew} value={email} onChange={(e) => setEmail(e.target.value)} />
                {!isNew && <p className="mt-1 text-xs text-zinc-500">Email cannot be changed. Invite the new address instead.</p>}
              </div>
            </div>

            <div>
              <p className="label">Role</p>
              {a?.role === 'owner' ? (
                <div className="rounded-lg border border-brand-500 bg-brand-50/60 p-3 ring-1 ring-brand-500" data-role="owner">
                  <span className="flex items-center justify-between text-sm font-medium">Owner<Check size={14} className="text-brand-600" /></span>
                  <span className="mt-0.5 block text-xs leading-snug text-zinc-500">Created the workspace. Everything an admin can do, and the only one who can make or change admins. A workspace has one owner.</span>
                </div>
              ) : (
              <div className="grid gap-2 sm:grid-cols-3" role="radiogroup" aria-label="Role">
                {ROLES.map((r) => {
                  const on = role === r.key && roleId === null
                  const off = r.key === 'admin' && !isOwner
                  return (
                    <button type="button" key={r.key} role="radio" aria-checked={on} disabled={off} onClick={() => { setRole(r.key); setRoleId(null) }}
                      title={off ? 'Only the owner can make admins' : undefined}
                      className={`rounded-lg border p-3 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${on ? 'border-brand-500 bg-brand-50/60 ring-1 ring-brand-500' : 'border-zinc-200 hover:border-zinc-300'}`}>
                      <span className="flex items-center justify-between text-sm font-medium">{r.label}{on && <Check size={14} className="text-brand-600" />}</span>
                      <span className="mt-0.5 block text-xs leading-snug text-zinc-500">{r.hint}</span>
                    </button>
                  )
                })}
                {roles.data?.items.map((r) => {
                  const on = roleId === r.id
                  return (
                    <button type="button" key={`c${r.id}`} role="radio" aria-checked={on} data-custom-role={r.name} onClick={() => { setRole(r.base); setRoleId(r.id) }}
                      className={`rounded-lg border p-3 text-left transition-colors ${on ? 'border-brand-500 bg-brand-50/60 ring-1 ring-brand-500' : 'border-zinc-200 hover:border-zinc-300'}`}>
                      <span className="flex items-start justify-between gap-2 text-sm font-medium"><span className="min-w-0 break-words">{r.name}</span>{on && <Check size={14} className="mt-0.5 shrink-0 text-brand-600" />}</span>
                      <span className="mt-0.5 block text-xs leading-snug text-zinc-500">{r.description || (r.base === 'viewer' ? 'Your own role, read-only.' : 'Your own role, based on Agent.')}</span>
                    </button>
                  )
                })}
              </div>
              )}
              {custom && (
                <div className="mt-2 space-y-0.5 rounded-lg bg-zinc-50 px-3 py-2.5" data-testid="role-diff">
                  <RoleDiff role={custom} />
                  {offBecause && <p className="pt-1 text-xs text-amber-800">{offBecause}</p>}
                </div>
              )}
              {a?.role !== 'owner' && <p className="mt-1.5 text-xs text-zinc-500">Need something in between? <Link to="/settings/roles" className="text-brand-600 hover:underline">Make your own role</Link>.</p>}
            </div>

            <div>
              <p className="label">Access</p>
              {role === 'admin' || a?.role === 'owner'
                ? <p className="rounded-lg bg-zinc-50 px-3 py-2.5 text-sm text-zinc-600">{a?.role === 'owner' ? 'The owner' : 'Admins'} can open every module switched on for the workspace.</p>
                : (
                  <div className="grid gap-2 sm:grid-cols-2">
                    {MODULES.map((m) => {
                      const on = modules.includes(m.key)
                      const scopable = m.key === 'tickets' || m.key === 'boards' || m.key === 'kb'
                      return (
                        <div key={m.key} className={`rounded-lg border p-3 ${on ? 'border-brand-300 bg-brand-50/40' : 'border-zinc-200 hover:border-zinc-300'} ${on && scopable ? 'sm:col-span-2' : ''}`} data-module={m.key}>
                          <label className="flex cursor-pointer items-start gap-3">
                            <input type="checkbox" className="mt-0.5" checked={on} onChange={() => flip(m.key)} />
                            <span>
                              <span className="block text-sm font-medium">{m.label}</span>
                              <span className="block text-xs text-zinc-500">{m.hint}</span>
                            </span>
                          </label>
                          {on && scopable && (
                            <ScopePicker module={m.key as ScopeModule} items={scopeItems[m.key as ScopeModule]} value={scopes[m.key as ScopeModule]}
                              onChange={(v) => setScopes((cur) => { const next = { ...cur }; if (v === undefined) delete next[m.key as ScopeModule]; else next[m.key as ScopeModule] = v; return next })} />
                          )}
                        </div>
                      )
                    })}
                  </div>
                )}
              {role !== 'admin' && a?.role !== 'owner' && modules.length === 0 && <p className="mt-1.5 text-xs text-red-600">Pick at least one module.</p>}
              {role === 'viewer' && <p className="mt-1.5 text-xs text-zinc-500">Viewers can read these modules but not change anything.</p>}
            </div>
            <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-zinc-200 p-3">
              <input type="checkbox" className="mt-0.5" checked={notifyEmail} onChange={(e) => setNotifyEmail(e.target.checked)} />
              <span>
                <span className="block text-sm font-medium">Email notifications</span>
                <span className="block text-xs text-zinc-500">Email them when a ticket or task is assigned to them. They can change this in their profile.</span>
              </span>
            </label>
          </fieldset>

        </form>

        <aside className="space-y-4">
          {a && a.status === 'active' && a.role !== 'viewer' && (
            <section className="card p-4 text-sm" aria-label="Availability">
              <h2 className="mb-3 font-semibold">Availability</h2>
              <AvailabilityPanel away={a.away} until={a.away_until} note={a.away_note} agentId={a.id} who={a.name || a.email} narrow />
            </section>
          )}
          {a && (
            <section className="card p-4 text-sm" aria-label="Account">
              <h2 className="font-semibold">Account</h2>
              <dl className="mt-3 space-y-2 text-xs">
                <div className="flex justify-between gap-2"><dt className="text-zinc-500">Two-factor</dt>
                  <dd className={`flex items-center gap-1 ${a.totp_enabled ? 'text-emerald-700' : 'text-amber-700'}`}>{a.totp_enabled ? <><ShieldCheck size={12} />On</> : <><ShieldAlert size={12} />Not set up</>}</dd></div>
                <div className="flex justify-between gap-2"><dt className="text-zinc-500">Last sign-in</dt><dd title={a.last_login_at ? fullTime(a.last_login_at) : undefined}>{a.last_login_at ? ago(a.last_login_at) : 'Never'}</dd></div>
                {a.invited_by && <div className="flex justify-between gap-2"><dt className="text-zinc-500">Invited by</dt><dd className="truncate">{a.invited_by}</dd></div>}
                <div className="flex justify-between gap-2"><dt className="text-zinc-500">Added</dt><dd>{fmtDate(a.created_at, { day: 'numeric', month: 'short', year: 'numeric' })}</dd></div>
                {a.status === 'invited' && a.invite_expires_at && <div className="flex justify-between gap-2"><dt className="text-zinc-500">Link expires</dt><dd>{fullTime(a.invite_expires_at)}</dd></div>}
              </dl>

              {!locked && (
                <div className="mt-4 space-y-2 border-t border-zinc-100 pt-3">
                  {a.status === 'invited' && <>
                    <button className="btn-ghost w-full justify-start border border-zinc-200" disabled={resend.isPending} onClick={() => resend.mutate()}><RotateCcw size={14} />{resend.isPending ? 'Sending…' : 'Send the invitation again'}</button>
                  </>}
                  {a.status === 'active' && (
                    <ConfirmButton className="btn-ghost w-full justify-start text-red-600" onConfirm={() => setActive.mutate(false)} confirmLabel="Click again: signs them out now">
                      <UserMinus size={14} />Deactivate
                    </ConfirmButton>
                  )}
                  {a.status === 'deactivated' && <button className="btn-ghost w-full justify-start border border-zinc-200" onClick={() => setActive.mutate(true)}><RotateCcw size={14} />Reactivate</button>}
                  {a.status === 'active' && <p className="text-[11px] leading-snug text-zinc-500">Deactivating signs them out everywhere and blocks sign-in. Their tickets, notes and history stay.</p>}
                  <FormError error={resend.error ?? setActive.error} />
                </div>
              )}
            </section>
          )}

          {a && (
            <section className="card p-4 text-sm" aria-label="History">
              <h2 className="flex items-center gap-2 font-semibold"><History size={14} className="text-zinc-400" />History</h2>
              {history.data?.items.length === 0 && <p className="mt-2 text-xs text-zinc-500">Nothing yet.</p>}
              <ol className="mt-2 space-y-2">
                {history.data?.items.map((e) => (
                  <li key={e.id} className="text-xs">
                    <span className="text-zinc-800">{ACTION_TEXT[e.action] ?? e.action.replace(/_/g, ' ')}</span>
                    <span className="block text-zinc-500" title={fullTime(e.at)}>{ago(e.at)}{e.ip ? ` · ${e.ip}` : ''}</span>
                  </li>
                ))}
              </ol>
            </section>
          )}

          {isNew && (
            <section className="rounded-xl bg-zinc-50 p-4 text-xs leading-relaxed text-zinc-600">
              <h2 className="mb-1.5 text-sm font-semibold text-zinc-800">What happens next</h2>
              <ol className="list-decimal space-y-1 pl-4">
                <li>They get an email from your primary mailbox.</li>
                <li>The link lets them choose a name and password (valid 7 days, works once).</li>
                <li>They set up two-factor sign-in with an authenticator app.</li>
                <li>They see only the modules you picked. Change it any time here.</li>
              </ol>
            </section>
          )}
        </aside>
      </div>
      <SaveBar form="agent-form" label={isNew ? <><Mail size={14} />Send invitation</> : 'Save changes'} pending={create.isPending || save.isPending} pendingLabel={isNew ? 'Sending…' : 'Saving…'}
        disabled={!valid || locked || (isNew && !!result) || (!isNew && !dirty)} dirty={dirty} isNew={isNew} saved={saved}
        problem={!locked && !(isNew && result) && (dirty || create.isError || save.isError) && problems.length ? problems[0] : null} cancelTo="/settings/agents"
        onDelete={a && !locked && a.status === 'invited' ? () => cancel.mutate() : undefined} deleteLabel={<><UserX size={14} />Cancel invitation</>} deleteConfirm="Click again to cancel it"
        error={create.error ?? save.error ?? cancel.error} />
    </div>
  )
}
