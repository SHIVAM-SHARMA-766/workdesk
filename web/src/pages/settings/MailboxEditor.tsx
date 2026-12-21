import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertCircle, AtSign, Check, CheckCircle2, ChevronRight, KeyRound, LogIn, Mail, Plus, RefreshCw, Route, Trash2, X } from 'lucide-react'
import { useEffect, useState, type FormEvent } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { PALETTE } from '../../components/ColorPicker'
import { PasswordInput } from '../../components/PasswordInput'
import { FormError } from '../../auth/AuthLayout'
import { EditorHeader, SaveBar } from '../../components/EditorPage'
import { del, get, patch, post } from '../../lib/api'
import { ago, fullTime } from '../../lib/format'
import type { Mailbox, MailboxAlias, MailboxAuth, Routing } from '../../lib/types'
import { PROVIDER_LABEL, useOAuthApps } from './SignInApps'
import { useProjectCounts } from '../tickets/shared'
import { hasRouting, NO_ROUTING, RoutingFields, sameRouting, useRoutingText } from './RoutingFields'


interface Draft { email: string; display_name: string; color: string; signature: string; agent_signatures: boolean; project_id: number; enabled: boolean; ai_enabled: boolean; import_days: number; password: string; aliases: AliasRow[]; routing: Routing }
interface AliasRow { key: number; email: string; display_name: string; project_id: number; routing: Routing }

let rowKey = 0
const toRows = (list: MailboxAlias[] | undefined): AliasRow[] => (list ?? []).map((a) => ({ key: ++rowKey, email: a.email, display_name: a.display_name, project_id: a.project_id ?? 0, routing: a.routing }))
// What is saved: blank rows dropped, addresses trimmed and lower case.
const aliasBody = (rows: AliasRow[]) => rows.filter((r) => r.email.trim()).map((r) => ({ email: r.email.trim().toLowerCase(), display_name: r.display_name.trim(), project_id: r.project_id || null, routing: r.routing }))
const sameAliases = (rows: AliasRow[], list: MailboxAlias[] | undefined) =>
  JSON.stringify(aliasBody(rows)) === JSON.stringify((list ?? []).map((a) => ({ email: a.email, display_name: a.display_name, project_id: a.project_id ?? null, routing: a.routing })))

// Connect a Gmail mailbox, or change one, on its own page.
export function MailboxEditor() {
  const { mailboxId } = useParams()
  const isNew = !mailboxId || mailboxId === 'new'
  const nav = useNavigate()
  const qc = useQueryClient()
  const list = useQuery({ queryKey: ['mailboxes'], queryFn: () => get<{ items: Mailbox[] }>('/api/mailboxes') })
  const projects = useProjectCounts()
  const cur = list.data?.items.find((m) => String(m.id) === mailboxId)
  const blank: Draft = { email: '', display_name: '', color: PALETTE[(list.data?.items.length ?? 0) % PALETTE.length], signature: '', agent_signatures: true, project_id: 0, enabled: true, ai_enabled: false, import_days: 14, password: '', aliases: [], routing: NO_ROUTING }
  const [d, setD] = useState<Draft>(blank)
  const [saved, setSaved] = useState(false)
  const [params, setParams] = useSearchParams()
  const apps = useOAuthApps()
  const appOf = (p: string) => apps.data?.items.find((a) => a.provider === p)
  // New mailbox: how it will sign in. Existing OAuth mailbox: toPassword
  // switches it back to an app password.
  const [auth, setAuth] = useState<MailboxAuth>('password')
  const [toPassword, setToPassword] = useState(false)
  const oauthNew = isNew && auth !== 'password'
  const oauthCur = !isNew && !!cur && cur.auth_method !== 'password'
  // A password mailbox on Gmail or Outlook can move to that account's sign-in.
  const hostProvider = cur?.imap_host === 'imap.gmail.com' ? 'google' : cur?.imap_host === 'outlook.office365.com' ? 'microsoft' : null
  const start = useMutation({
    mutationFn: (provider: string) => post<{ url: string }>('/api/mailboxes/oauth/start', isNew
      ? { provider, options: { display_name: d.display_name, color: d.color, signature: d.signature, agent_signatures: d.agent_signatures, import_days: d.import_days, ai_enabled: d.ai_enabled, project_id: d.project_id || null, routing: d.routing } }
      : { provider, mailbox_id: Number(mailboxId) }),
    onSuccess: (r) => window.location.assign(r.url),
  })
  useEffect(() => {
    if (cur) setD({ email: cur.email, display_name: cur.display_name, color: cur.color, signature: cur.signature, agent_signatures: cur.agent_signatures, project_id: cur.project_id ?? 0, enabled: cur.enabled, ai_enabled: cur.ai_enabled, import_days: cur.import_days, password: '', aliases: toRows(cur.aliases), routing: cur.routing })
    else if (isNew && list.data) setD((x) => ({ ...x, color: blank.color }))
  }, [cur?.id, list.data?.items.length]) // eslint-disable-line react-hooks/exhaustive-deps
  const set = (p: Partial<Draft>) => { setSaved(false); setD((x) => ({ ...x, ...p })) }
  const after = () => ['mailboxes', 'project-counts', 'projects', 'tickets'].forEach((k) => qc.invalidateQueries({ queryKey: [k] }))

  const save = useMutation({
    mutationFn: () => isNew
      ? post<Mailbox>('/api/mailboxes', { email: d.email, display_name: d.display_name, color: d.color, signature: d.signature, agent_signatures: d.agent_signatures, password: d.password, import_days: d.import_days, ai_enabled: d.ai_enabled, project_id: d.project_id || null, routing: d.routing, aliases: aliasBody(d.aliases) })
      : patch<Mailbox>(`/api/mailboxes/${mailboxId}`, { display_name: d.display_name, color: d.color, signature: d.signature, agent_signatures: d.agent_signatures, enabled: d.enabled, ai_enabled: d.ai_enabled,
          ...(d.project_id && d.project_id !== cur?.project_id ? { project_id: d.project_id } : {}), ...(d.password ? { password: d.password, ...(toPassword ? { auth_method: 'password' } : {}) } : {}), ...(cur && sameRouting(d.routing, cur.routing) ? {} : { routing: d.routing }), ...(sameAliases(d.aliases, cur?.aliases) ? {} : { aliases: aliasBody(d.aliases) }) }),
    onSuccess: (m) => { after(); if (isNew) nav(`/settings/mailboxes/${m.id}`, { replace: true }); else { setSaved(true); setToPassword(false); setD((x) => ({ ...x, password: '', aliases: toRows(m.aliases), routing: m.routing })) } },
  })
  const [test, setTest] = useState<{ ok: boolean; error?: string; inbox_messages?: number } | null>(null)
  const doTest = useMutation({ mutationFn: () => post<typeof test>(`/api/mailboxes/${mailboxId}/test`), onSuccess: setTest })
  const sync = useMutation({ mutationFn: () => post(`/api/mailboxes/${mailboxId}/sync`), onSuccess: () => setTimeout(after, 3000) })
  const remove = useMutation({ mutationFn: () => del(`/api/mailboxes/${mailboxId}`), onSuccess: () => { after(); nav('/settings/mailboxes') } })

  const submit = (e: FormEvent) => { e.preventDefault(); if (oauthNew) start.mutate(auth); else save.mutate() }
  const moving = !isNew && cur && d.project_id && d.project_id !== (cur.project_id ?? 0)
  const moveName = projects.data?.items.find((p) => p.project_id === d.project_id)?.name
  const dirty = isNew
    ? !!(d.email.trim() || d.display_name.trim() || d.signature.trim() || !d.agent_signatures || d.password || d.project_id || d.ai_enabled || hasRouting(d.routing) || aliasBody(d.aliases).length > 0 || d.import_days !== blank.import_days || d.color !== blank.color)
    : !!cur && (d.display_name !== cur.display_name || d.color !== cur.color || d.signature !== cur.signature || d.agent_signatures !== cur.agent_signatures || d.enabled !== cur.enabled ||
      d.ai_enabled !== cur.ai_enabled || d.project_id !== (cur.project_id ?? 0) || d.password !== '' || toPassword || !sameRouting(d.routing, cur.routing) || !sameAliases(d.aliases, cur.aliases))

  if (!isNew && list.data && !cur) {
    return <div className="mx-auto max-w-5xl px-4 py-8 md:px-8"><p className="text-sm text-zinc-500">That mailbox does not exist. <Link className="text-brand-700 hover:underline" to="/settings/mailboxes">Back to mailboxes</Link></p></div>
  }
  return (
    <div className="mx-auto max-w-5xl px-4 pt-5 md:px-8 md:pt-8">
      <EditorHeader crumbs={[{ label: 'Settings', to: '/settings' }, { label: 'Mailboxes', to: '/settings/mailboxes' }]} current={isNew ? 'Connect mailbox' : cur?.email}
        icon={<span className="flex h-full w-full items-center justify-center rounded-xl" style={{ background: d.color }}><Mail size={22} /></span>} iconClass="text-white" title={isNew ? 'Connect a mailbox' : cur?.email ?? '…'}
        subtitle={isNew ? 'Mail to this address becomes tickets; replies go out from it.'
          : cur?.last_error ? 'Sync is failing: see below.' : cur?.last_sync_at ? <>Synced <span title={fullTime(cur.last_sync_at)}>{ago(cur.last_sync_at)}</span>{cur.enabled ? '' : ' · paused'}</> : 'Not synced yet'} />

      {cur?.last_error && (
        <div className="mb-6 flex gap-3 rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-800" role="alert">
          <AlertCircle size={16} className="mt-0.5 shrink-0" />
          <div className="min-w-0"><p className="font-medium">The last sync failed</p><p className="mt-0.5 break-words text-red-700">{cur.last_error}</p><p className="mt-1 text-xs text-red-700">{oauthCur ? `If the ${PROVIDER_LABEL[cur.auth_method as 'google']} sign-in expired or was revoked, sign in again below.` : 'If Google revoked the app password, paste a new one below and save.'}</p></div>
        </div>
      )}
      {params.get('signed_in') && cur && (
        <div className="mb-6 flex items-start gap-3 rounded-lg border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-900" role="status">
          <CheckCircle2 size={16} className="mt-0.5 shrink-0" />
          <p className="min-w-0 flex-1">Signed in with {PROVIDER_LABEL[cur.auth_method as 'google'] ?? 'the account'} as <b>{cur.email}</b>. New mail syncs within a minute.</p>
          <button type="button" className="shrink-0 text-emerald-700 hover:text-emerald-900" aria-label="Dismiss" onClick={() => setParams({}, { replace: true })}><X size={15} /></button>
        </div>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_18rem]">
        <form id="mailbox-form" onSubmit={submit} className="card space-y-6 p-5 md:p-6" aria-label="Mailbox">
          {isNew && (
            <fieldset>
              <legend className="label">Sign in with</legend>
              <div className="grid gap-2 sm:grid-cols-3" role="radiogroup" aria-label="Sign in with">
                {([['password', 'App password', 'Gmail or any IMAP/SMTP account'], ['google', 'Google account', 'Gmail and Google Workspace'], ['microsoft', 'Microsoft account', 'Microsoft 365 and Outlook']] as const).map(([v, label, hint]) => (
                  <button key={v} type="button" role="radio" aria-checked={auth === v} onClick={() => { setSaved(false); setAuth(v) }}
                    className={`rounded-lg border p-3 text-left transition-colors ${auth === v ? 'border-brand-500 bg-brand-50 ring-1 ring-brand-500' : 'border-zinc-200 hover:bg-zinc-50'}`}>
                    <span className="block text-sm font-medium text-zinc-900">{label}</span>
                    <span className="block text-xs text-zinc-500">{v !== 'password' && apps.data && !appOf(v)?.configured ? 'Needs setting up first' : hint}</span>
                  </button>
                ))}
              </div>
              {oauthNew && apps.data && !appOf(auth)?.configured && (
                <p className="mt-2 rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-900" role="status">
                  Sign-in with {PROVIDER_LABEL[auth as 'google']} needs your own OAuth app first. <Link className="font-medium underline" to="/settings/mailboxes/sign-in-apps">Set it up in Sign-in apps</Link>; it takes a few minutes and costs nothing.
                </p>
              )}
              {oauthNew && appOf(auth)?.configured && <p className="mt-2 text-xs text-zinc-500">You go to {PROVIDER_LABEL[auth as 'google']} to sign in; the address comes from the account you choose there. Nothing is stored until you come back.</p>}
            </fieldset>
          )}
          <div className="grid gap-4 sm:grid-cols-2">
            {!oauthNew && (
              <div className="sm:col-span-2">
                <label className="label" htmlFor="mb-email">Email address</label>
                <input id="mb-email" className="input disabled:bg-zinc-50 disabled:text-zinc-500" type="email" required disabled={!isNew} autoFocus={isNew}
                  value={d.email} onChange={(e) => set({ email: e.target.value })} placeholder="support@yourcompany.com" />
                {!isNew && <p className="mt-1 text-xs text-zinc-500">To use another address, connect it as a new mailbox.</p>}
              </div>
            )}
            <div>
              <label className="label" htmlFor="mb-name">Display name (From)</label>
              <input id="mb-name" className="input" maxLength={120} value={d.display_name} onChange={(e) => set({ display_name: e.target.value })} placeholder="Acme Support" />
            </div>
            <div>
              <span className="label" id="mb-color">Colour</span>
              <div className="flex flex-wrap gap-2 pt-1" role="radiogroup" aria-labelledby="mb-color">
                {PALETTE.map((c) => (
                  <button key={c} type="button" role="radio" aria-checked={d.color === c} aria-label={c} onClick={() => set({ color: c })}
                    className={`flex h-7 w-7 items-center justify-center rounded-full ring-offset-2 ${d.color === c ? 'ring-2 ring-zinc-900' : ''}`} style={{ background: c }}>
                    {d.color === c && <Check size={14} className="text-white" />}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div>
            <label className="label" htmlFor="mb-project">Default client</label>
            <select id="mb-project" className="input" value={d.project_id} onChange={(e) => set({ project_id: Number(e.target.value), routing: { ...d.routing, group_id: Number(e.target.value) === (cur?.project_id ?? 0) ? cur?.routing.group_id ?? null : null } })}>
              {isNew ? <option value={0}>New client named after this mailbox</option> : !cur?.project_id && <option value={0}>None</option>}
              {projects.data?.items.map((p) => <option key={p.project_id} value={p.project_id}>{p.name} ({p.key})</option>)}
            </select>
            {moving
              ? <p className="mt-1.5 rounded-md bg-amber-50 px-3 py-2 text-xs text-amber-900" role="status">On save, new mail goes to <b>{moveName}</b>, and this mailbox's tickets still in the old client move with it.</p>
              : <p className="mt-1 text-xs text-zinc-500">Every mail to this address becomes a ticket for this client. Rules can move tickets into other clients.</p>}
          </div>

          <fieldset data-testid="routing">
            <legend className="label flex items-center gap-1.5"><Route size={13} className="text-zinc-400" />Routing</legend>
            <p className="-mt-0.5 mb-3 text-xs text-zinc-500">
              Where new tickets from this address start. <Link to="/settings/rules" className="text-brand-700 hover:underline">Automation rules</Link> run after this and can decide otherwise. Newsletters are never given to anyone.
            </p>
            <RoutingFields id="route" value={d.routing} onChange={(routing) => set({ routing })} clientId={d.project_id} />
          </fieldset>

          {!oauthNew && <Aliases rows={d.aliases} onChange={(aliases) => set({ aliases })} mailbox={d.email || 'this mailbox'} clientId={d.project_id}
            projects={projects.data?.items.map((p) => ({ id: p.project_id, name: `${p.name} (${p.key})` })) ?? []} />}

          <div>
            <label className="label" htmlFor="mb-sig">Signature</label>
            <textarea id="mb-sig" className="input min-h-24" maxLength={2000} value={d.signature} onChange={(e) => set({ signature: e.target.value })} placeholder={'Acme Support\nhttps://acme.com/help'} />
            <p className="mt-1 text-xs text-zinc-500">Added under every email sent from this mailbox. <code className="rounded bg-zinc-100 px-1">{'{{agent.name}}'}</code> puts in the sender’s name, <code className="rounded bg-zinc-100 px-1">{'{{agent.signature}}'}</code> places their own signature; a line left empty is dropped in automatic emails.</p>
            <label className="mt-3 flex cursor-pointer items-start gap-2 text-sm">
              <input type="checkbox" className="mt-0.5" checked={d.agent_signatures} onChange={(e) => set({ agent_signatures: e.target.checked })} />
              <span>Add the sender’s own signature<span className="block text-xs text-zinc-500">Each agent sets theirs in Settings → Profile. It goes above this one unless placed with {'{{agent.signature}}'}. Turn off for one house signature.</span></span>
            </label>
          </div>

          {oauthCur && !toPassword && cur && (
            <div className="rounded-lg border border-zinc-200 p-4" data-testid="mailbox-signin">
              <p className="flex items-center gap-2 text-sm font-medium text-zinc-900"><KeyRound size={15} className="text-zinc-400" />Signs in with its {PROVIDER_LABEL[cur.auth_method as 'google']} account</p>
              <p className="mt-0.5 text-xs text-zinc-500">No password is stored: {PROVIDER_LABEL[cur.auth_method as 'google']} gave workdesk a token for {cur.email}, which you can revoke from the account’s security settings.</p>
              <div className="mt-3 flex flex-wrap gap-2">
                <button type="button" className="btn-ghost border border-zinc-200" onClick={() => start.mutate(cur.auth_method)} disabled={start.isPending}><LogIn size={14} />{start.isPending ? 'Opening…' : 'Sign in again'}</button>
                <button type="button" className="btn-ghost text-zinc-600" onClick={() => { setSaved(false); setToPassword(true) }}>Use an app password instead</button>
              </div>
              <FormError error={start.error} />
            </div>
          )}
          <div className="grid gap-4 sm:grid-cols-2">
            {!oauthNew && (!oauthCur || toPassword) && (
              <div>
                <label className="label" htmlFor="mb-pw">{isNew ? 'App password' : toPassword ? 'App password' : 'New app password'}</label>
                <PasswordInput id="mb-pw" what="app password" className="font-mono" required={isNew || toPassword} autoComplete="new-password" placeholder={isNew || toPassword ? 'abcd efgh ijkl mnop' : 'Leave empty to keep the current one'}
                  value={d.password} onChange={(e) => set({ password: e.target.value })} />
                <p className="mt-1 text-xs text-zinc-500">
                  {toPassword ? <>Replaces the account sign-in on save. <button type="button" className="text-brand-700 hover:underline" onClick={() => { setToPassword(false); set({ password: '' }) }}>Keep the sign-in</button></> : 'Google Account → Security → App passwords. Stored encrypted.'}
                </p>
                {!isNew && !oauthCur && hostProvider && appOf(hostProvider)?.configured && (
                  <p className="mt-2 text-xs text-zinc-600">
                    Or <button type="button" className="font-medium text-brand-700 hover:underline" onClick={() => start.mutate(hostProvider)} disabled={start.isPending}>sign in with {PROVIDER_LABEL[hostProvider]}</button> and drop the app password.
                  </p>
                )}
                {!isNew && !oauthCur && <FormError error={start.error} />}
              </div>
            )}
            {isNew && (
              <div>
                <label className="label" htmlFor="mb-days">Import history</label>
                <select id="mb-days" className="input" value={d.import_days} onChange={(e) => set({ import_days: Number(e.target.value) })}>
                  {[1, 7, 14, 30, 90, 365].map((n) => <option key={n} value={n}>Last {n === 1 ? 'day' : `${n} days`}</option>)}
                </select>
                <p className="mt-1 text-xs text-zinc-500">How far back the first sync reads.</p>
              </div>
            )}
          </div>

          <fieldset className="space-y-3">
            <legend className="label">Switches</legend>
            {!isNew && (
              <Toggle checked={d.enabled} onChange={(v) => set({ enabled: v })} label="Syncing" hint="Off pauses fetching new mail and sending from this mailbox." />
            )}
            <Toggle checked={d.ai_enabled} onChange={(v) => set({ ai_enabled: v })} label="AI features"
              hint="Uses the Gemini free tier, which may use content to improve Google's products." />
          </fieldset>
        </form>

        {!isNew && cur && (
          <aside className="space-y-4">
            <div className="card p-4">
              <h2 className="text-sm font-semibold">Connection</h2>
              <div className="mt-3 flex flex-wrap gap-2">
                <button className="btn-ghost border border-zinc-200" onClick={() => doTest.mutate()} disabled={doTest.isPending}>{doTest.isPending ? 'Testing…' : 'Test connection'}</button>
                <button className="btn-ghost border border-zinc-200" onClick={() => sync.mutate()} disabled={sync.isPending || !cur.enabled}><RefreshCw size={13} className={sync.isPending ? 'animate-spin' : ''} />Sync now</button>
              </div>
              {test && (
                <p className={`mt-2 flex items-start gap-1.5 text-xs ${test.ok ? 'text-emerald-700' : 'text-red-700'}`} role="status">
                  {test.ok ? <CheckCircle2 size={13} className="mt-px shrink-0" /> : <AlertCircle size={13} className="mt-px shrink-0" />}
                  <span className="break-words">{test.ok ? `Connected. ${test.inbox_messages} messages in the inbox.` : test.error}</span>
                </p>
              )}
              {sync.isSuccess && <p className="mt-2 text-xs text-zinc-500" role="status">Sync started.</p>}
              <FormError error={doTest.error || sync.error} />
            </div>
            <p className="px-1 text-[11px] leading-snug text-zinc-500">Disconnecting deletes this mailbox's tickets and messages from workdesk. Gmail is untouched.</p>
          </aside>
        )}
      </div>
      <SaveBar form="mailbox-form" label={oauthNew ? <><LogIn size={14} />Continue to {PROVIDER_LABEL[auth as 'google']}</> : isNew ? 'Connect mailbox' : 'Save changes'}
        pending={save.isPending || (oauthNew && start.isPending)} pendingLabel={oauthNew ? 'Opening…' : isNew ? 'Connecting…' : 'Saving…'} disabled={oauthNew ? !appOf(auth)?.configured : !dirty}
        dirty={dirty} isNew={isNew} saved={saved} cancelTo="/settings/mailboxes"
        onDelete={!isNew && cur ? () => remove.mutate() : undefined} deleteLabel={<><Trash2 size={14} />Disconnect</>} deleteConfirm="Disconnect and delete its tickets?" deleteAriaLabel="Disconnect mailbox"
        error={save.error || remove.error || (oauthNew ? start.error : null)} />
    </div>
  )
}

// Aliases: other addresses that deliver into this mailbox, each with the
// client its mail belongs to and the name replies go out under.
function Aliases({ rows, onChange, mailbox, clientId, projects }: { rows: AliasRow[]; onChange: (r: AliasRow[]) => void; mailbox: string; clientId: number; projects: { id: number; name: string }[] }) {
  const [open, setOpen] = useState<Set<number>>(new Set())
  const routeText = useRoutingText()
  const toggle = (k: number) => setOpen((s) => { const n = new Set(s); if (!n.delete(k)) n.add(k); return n })
  const put = (key: number, p: Partial<AliasRow>) => onChange(rows.map((r) => r.key === key ? { ...r, ...p } : r))
  const add = () => {
    const key = ++rowKey
    onChange([...rows, { key, email: '', display_name: '', project_id: 0, routing: NO_ROUTING }])
    setTimeout(() => document.getElementById(`alias-email-${key}`)?.focus())
  }
  return (
    <fieldset>
      <legend className="label flex items-center gap-1.5"><AtSign size={13} className="text-zinc-400" />Aliases</legend>
      <p className="-mt-0.5 mb-3 text-xs text-zinc-500">
        Other addresses that land in {mailbox}, such as billing@ or a client’s own support address. Mail to an alias goes to its client, and that ticket’s replies and automatic emails go out from the alias.
      </p>
      {rows.length > 0 && (
        <ul className="mb-3 divide-y divide-zinc-100 rounded-lg border border-zinc-200" aria-label="Aliases">
          {rows.map((r, i) => (
            <li key={r.key} className="grid gap-2 p-3 sm:grid-cols-2">
              <div className="flex items-end gap-2 sm:col-span-2">
                <div className="min-w-0 flex-1">
                  <label className="mb-1 block text-xs font-medium text-zinc-600" htmlFor={`alias-email-${r.key}`}>Address</label>
                  <input id={`alias-email-${r.key}`} className="input" type="email" required maxLength={254} placeholder="billing@yourcompany.com"
                    value={r.email} onChange={(e) => put(r.key, { email: e.target.value })} />
                </div>
                <button type="button" className="btn-ghost h-9 shrink-0 px-2 text-zinc-500 hover:text-red-600" onClick={() => onChange(rows.filter((x) => x.key !== r.key))}
                  aria-label={`Remove alias ${r.email || i + 1}`} title="Remove alias"><X size={15} /></button>
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-zinc-600" htmlFor={`alias-name-${r.key}`}>Name (From)</label>
                <input id={`alias-name-${r.key}`} className="input" maxLength={100} placeholder="Same as the mailbox"
                  value={r.display_name} onChange={(e) => put(r.key, { display_name: e.target.value })} />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-zinc-600" htmlFor={`alias-client-${r.key}`}>Client</label>
                <select id={`alias-client-${r.key}`} className="input" value={r.project_id} onChange={(e) => put(r.key, { project_id: Number(e.target.value), routing: { ...r.routing, group_id: null } })}>
                  <option value={0}>Same as the mailbox</option>
                  {projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              </div>
              <div className="sm:col-span-2">
                <button type="button" className="flex max-w-full items-center gap-1 rounded text-left text-xs text-zinc-600 hover:text-zinc-900" aria-expanded={open.has(r.key)} onClick={() => toggle(r.key)}>
                  <ChevronRight size={13} className={`shrink-0 transition-transform ${open.has(r.key) ? 'rotate-90' : ''}`} />
                  <span className="font-medium">Routing</span><span className="min-w-0 truncate text-zinc-500">{routeText(r.routing) || 'same as the mailbox'}</span>
                </button>
                {open.has(r.key) && (
                  <div className="mt-3">
                    <RoutingFields id={`alias-route-${r.key}`} value={r.routing} onChange={(routing) => put(r.key, { routing })} inherit
                      clientId={r.project_id || clientId} sameClient={!r.project_id || r.project_id === clientId} />
                  </div>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
      {rows.length < 50 && <button type="button" className="btn-ghost border border-zinc-200" onClick={add}><Plus size={14} />Add an alias</button>}
      {rows.length > 0 && (
        <p className="mt-3 rounded-md bg-zinc-50 px-3 py-2 text-xs text-zinc-600">
          In Gmail, add each alias under Settings → Accounts → <b>Send mail as</b>, or Gmail sends replies from {mailbox} instead. Changes apply to new mail and to replies from now on.
        </p>
      )}
    </fieldset>
  )
}

function Toggle({ checked, onChange, label, hint }: { checked: boolean; onChange: (v: boolean) => void; label: string; hint: string }) {
  return (
    <label className="flex cursor-pointer items-start gap-3">
      <button type="button" role="switch" aria-checked={checked} onClick={() => onChange(!checked)}
        className={`mt-0.5 flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 transition-colors ${checked ? 'bg-brand-600' : 'bg-zinc-300'}`}>
        <span className={`h-4 w-4 rounded-full bg-white shadow transition-transform ${checked ? 'translate-x-4' : ''}`} />
      </button>
      <span className="min-w-0"><span className="block text-sm font-medium text-zinc-900">{label}</span><span className="block text-xs text-zinc-500">{hint}</span></span>
    </label>
  )
}
