import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, Copy, KeyRound, Trash2 } from 'lucide-react'
import { useEffect, useState, type FormEvent } from 'react'
import { FormError } from '../../auth/AuthLayout'
import { ConfirmButton } from '../../components/ConfirmButton'
import { EditorHeader } from '../../components/EditorPage'
import { PasswordInput } from '../../components/PasswordInput'
import { del, get, put } from '../../lib/api'
import { fullTime } from '../../lib/format'
import type { OAuthApp } from '../../lib/types'

export const PROVIDER_LABEL = { google: 'Google', microsoft: 'Microsoft' } as const
export const useOAuthApps = () => useQuery({ queryKey: ['oauth-apps'], queryFn: () => get<{ items: OAuthApp[]; redirect_uri: string }>('/api/mailboxes/oauth-apps') })

const STEPS: Record<OAuthApp['provider'], React.ReactNode[]> = {
  google: [
    <>Open <b>Google Cloud Console</b> and turn on the <b>Gmail API</b>.</>,
    <>Under <b>Google Auth Platform</b>, set up the consent screen. For a Google Workspace domain choose <b>Internal</b>; for a gmail.com address choose External and add the address as a test user, then publish the app so the sign-in does not expire after 7 days.</>,
    <>Add the scope <code>https://mail.google.com/</code>.</>,
    <>Under <b>Clients</b>, create a <b>Web application</b> client with the redirect URI below, then paste its client ID and secret here.</>,
  ],
  microsoft: [
    <>In <b>Microsoft Entra admin center</b> → App registrations, register a new app.</>,
    <>Add a <b>Web</b> platform redirect URI: the one below.</>,
    <>Under API permissions, add the delegated permissions <b>IMAP.AccessAsUser.All</b> and <b>SMTP.Send</b> (Office 365 Exchange Online), plus offline_access, openid and email; grant admin consent.</>,
    <>Make a client secret under Certificates &amp; secrets; paste its <b>value</b> and the application (client) ID here. Check that SMTP AUTH is allowed for the mailbox in Exchange.</>,
  ],
}

// The workspace's own OAuth apps, so mailboxes can sign in with their
// Google or Microsoft account instead of an app password.
export function SignInApps() {
  const apps = useOAuthApps()
  return (
    <div className="mx-auto max-w-4xl px-4 pb-16 pt-5 md:px-8 md:pt-8">
      <EditorHeader crumbs={[{ label: 'Settings', to: '/settings' }, { label: 'Mailboxes', to: '/settings/mailboxes' }]} current="Sign-in apps"
        icon={<KeyRound size={22} />} title="Sign-in apps"
        subtitle="Let mailboxes sign in with their Google or Microsoft account instead of an app password. Each uses an app you register in your own console, so it costs nothing and nothing passes through anyone else." />
      {apps.isPending && <p className="text-sm text-zinc-500">Loading…</p>}
      <FormError error={apps.error} />
      {apps.data && (
        <div className="space-y-6">
          <RedirectURI uri={apps.data.redirect_uri} />
          {apps.data.items.map((a) => <AppCard key={a.provider} app={a} />)}
        </div>
      )}
    </div>
  )
}

function RedirectURI({ uri }: { uri: string }) {
  const [copied, setCopied] = useState(false)
  const copy = () => navigator.clipboard?.writeText(uri).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500) })
  const local = /^https?:\/\/(localhost|127\.)/.test(uri)
  return (
    <div className="card p-4">
      <p className="label">Redirect URI</p>
      <div className="flex items-center gap-2">
        <code className="min-w-0 flex-1 truncate rounded-md border border-zinc-200 bg-zinc-50 px-3 py-2 text-sm" data-testid="redirect-uri" title={uri}>{uri}</code>
        <button type="button" className="btn-ghost shrink-0 border border-zinc-200" onClick={copy} aria-label="Copy redirect URI">
          {copied ? <><Check size={14} className="text-emerald-600" />Copied</> : <><Copy size={14} />Copy</>}
        </button>
      </div>
      <p className="mt-1.5 text-xs text-zinc-500">Paste it exactly into the app's allowed redirect URIs. It comes from the server's address setting (WORKDESK_PUBLIC_URL).{local ? ' This server says it is on this computer only; Microsoft accepts that for testing, Google accepts http://localhost.' : ''}</p>
    </div>
  )
}

function AppCard({ app }: { app: OAuthApp }) {
  const qc = useQueryClient()
  const name = PROVIDER_LABEL[app.provider]
  const [clientId, setClientId] = useState(app.client_id)
  const [secret, setSecret] = useState('')
  const [tenant, setTenant] = useState(app.tenant)
  const [saved, setSaved] = useState(false)
  useEffect(() => { setClientId(app.client_id); setTenant(app.tenant) }, [app.client_id, app.tenant])
  const done = () => { qc.invalidateQueries({ queryKey: ['oauth-apps'] }); qc.invalidateQueries({ queryKey: ['mailboxes'] }) }
  const save = useMutation({
    mutationFn: () => put(`/api/mailboxes/oauth-apps/${app.provider}`, { client_id: clientId, client_secret: secret, tenant }),
    onSuccess: () => { setSecret(''); setSaved(true); done() },
  })
  const remove = useMutation({ mutationFn: () => del(`/api/mailboxes/oauth-apps/${app.provider}`), onSuccess: () => { setClientId(''); setTenant(''); done() } })
  const dirty = clientId.trim() !== app.client_id || tenant.trim() !== app.tenant || secret !== ''
  const submit = (e: FormEvent) => { e.preventDefault(); setSaved(false); save.mutate() }
  const id = `oa-${app.provider}`
  return (
    <section className="card p-5 md:p-6" aria-labelledby={`${id}-h`}>
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <h2 id={`${id}-h`} className="text-base font-semibold">{name}</h2>
        {app.configured
          ? <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-medium text-emerald-700">Set up</span>
          : <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-[11px] font-medium text-zinc-600">Not set up</span>}
        {app.configured && <span className="text-xs text-zinc-500" title={fullTime(app.updated_at)}>{app.mailboxes === 0 ? 'No mailbox uses it yet' : `${app.mailboxes} mailbox${app.mailboxes === 1 ? '' : 'es'} sign${app.mailboxes === 1 ? 's' : ''} in with it`}</span>}
      </div>
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <ol className="list-decimal space-y-2 pl-5 text-sm text-zinc-600 marker:text-zinc-400">
          {STEPS[app.provider].map((s, i) => <li key={i}>{s}</li>)}
        </ol>
        <form onSubmit={submit} className="space-y-3" aria-label={`${name} app`}>
          <div>
            <label className="label" htmlFor={`${id}-client`}>Client ID</label>
            <input id={`${id}-client`} className="input font-mono text-sm" required maxLength={300} autoComplete="off" value={clientId} onChange={(e) => { setSaved(false); setClientId(e.target.value) }}
              placeholder={app.provider === 'google' ? '1234-abc.apps.googleusercontent.com' : '00000000-0000-0000-0000-000000000000'} />
          </div>
          <div>
            <label className="label" htmlFor={`${id}-secret`}>Client secret</label>
            <PasswordInput id={`${id}-secret`} what="client secret" className="font-mono text-sm" required={!app.configured} autoComplete="new-password" maxLength={500}
              value={secret} onChange={(e) => { setSaved(false); setSecret(e.target.value) }} placeholder={app.configured ? 'Leave empty to keep the current one' : ''} />
            <p className="mt-1 text-xs text-zinc-500">Stored encrypted; never shown again.</p>
          </div>
          {app.provider === 'microsoft' && (
            <div>
              <label className="label" htmlFor={`${id}-tenant`}>Tenant <span className="font-normal text-zinc-500">(optional)</span></label>
              <input id={`${id}-tenant`} className="input font-mono text-sm" maxLength={100} value={tenant} onChange={(e) => { setSaved(false); setTenant(e.target.value) }} placeholder="contoso.onmicrosoft.com" />
              <p className="mt-1 text-xs text-zinc-500">Your directory (tenant) ID or domain, for an app that only your organisation can use. Empty accepts any work account.</p>
            </div>
          )}
          <FormError error={save.error || remove.error} />
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button className="btn-primary" disabled={!dirty || save.isPending}>{save.isPending ? 'Saving…' : app.configured ? 'Save changes' : `Set up ${name} sign-in`}</button>
            {saved && !dirty && <span className="flex items-center gap-1 text-sm text-emerald-700" role="status"><Check size={14} />Saved</span>}
            {app.configured && (
              <span className="ml-auto">
                <ConfirmButton onConfirm={() => remove.mutate()} disabled={remove.isPending} className="btn-ghost text-red-600" confirmLabel={`Remove ${name} sign-in?`} ariaLabel={`Remove ${name} app`}>
                  <Trash2 size={14} />Remove
                </ConfirmButton>
              </span>
            )}
          </div>
        </form>
      </div>
    </section>
  )
}
