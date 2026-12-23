import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Check, Copy, KeySquare, TriangleAlert } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { EditorHeader, SaveBar } from '../../../components/EditorPage'
import { post } from '../../../lib/api'
import { useAccess } from '../../../lib/access'
import { EXPIRIES, useTokens, type ApiToken } from './shared'

const CRUMBS = [{ label: 'Settings', to: '/settings' }, { label: 'API tokens', to: '/settings/api-tokens' }]

// A new API token on its own page; once made, the page shows the secret
// once, with a copy button, instead of the form.
export function TokenNew() {
  const { user } = useAccess()
  const qc = useQueryClient()
  const mine = useTokens()
  const viewer = user?.role === 'viewer'
  const [name, setName] = useState('')
  const [write, setWrite] = useState(false)
  const [days, setDays] = useState(90)
  const [made, setMade] = useState<{ token: ApiToken; secret: string } | null>(null)
  const [copied, setCopied] = useState(false)
  const save = useMutation({
    mutationFn: () => post<{ token: ApiToken; secret: string }>('/api/auth/tokens', { name, write, expires_days: days }),
    onSuccess: (r) => { setMade(r); qc.invalidateQueries({ queryKey: ['api-tokens'] }) },
  })
  const taken = mine.data?.items.some((t) => t.name.toLowerCase() === name.trim().toLowerCase())
  const submit = (e: FormEvent) => { e.preventDefault(); if (name.trim()) save.mutate() }
  const copy = async () => { await navigator.clipboard.writeText(made!.secret); setCopied(true) }

  if (made) return (
    <div className="mx-auto max-w-3xl px-4 pt-5 md:px-8 md:pt-8">
      <EditorHeader crumbs={CRUMBS} current={made.token.name} icon={<KeySquare size={22} />} iconClass="bg-emerald-50 text-emerald-700" title="Token made" subtitle={`${made.token.name} · ${made.token.write ? 'read and write' : 'read only'}`} />
      <section className="card space-y-4 p-5" aria-label="Your new token">
        <p className="flex items-start gap-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900"><TriangleAlert size={16} className="mt-0.5 shrink-0" />Copy it now and keep it like a password. It is not shown again.</p>
        <div className="flex flex-wrap items-stretch gap-2">
          <code className="min-w-0 flex-1 select-all rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-2 font-mono text-sm text-zinc-900 [overflow-wrap:anywhere]" data-testid="token-secret">{made.secret}</code>
          <button type="button" className="btn-primary" onClick={copy}>{copied ? <><Check size={15} />Copied</> : <><Copy size={15} />Copy</>}</button>
        </div>
        <Link to="/settings/api-tokens" className="btn-ghost border border-zinc-200">Done</Link>
      </section>
    </div>
  )

  return (
    <div className="mx-auto max-w-3xl px-4 pt-5 md:px-8 md:pt-8">
      <EditorHeader crumbs={CRUMBS} current="New token" icon={<KeySquare size={22} />} title="New API token" subtitle="It acts as you: it sees what you see and can do what you can, no more." />
      <form id="token-form" onSubmit={submit} className="card space-y-6 p-5 md:p-6" aria-label="New token">
        <label className="block">
          <span className="text-sm font-medium">Name</span>
          <span className="block text-xs text-zinc-500">What will use it, so you know which to revoke later.</span>
          <input id="tk-name" className="input mt-1.5" value={name} maxLength={60} autoFocus placeholder="Nightly report script" onChange={(e) => setName(e.target.value)} />
          {taken && <span className="mt-1 block text-xs text-amber-700">You already have a token with this name.</span>}
        </label>
        <fieldset>
          <legend className="text-sm font-medium">What it can do</legend>
          <div className="mt-2 grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label="What it can do">
            {[{ w: false, label: 'Read only', hint: 'Look up tickets, contacts and the rest. Safest for reports and dashboards.' },
              { w: true, label: 'Read and write', hint: viewer ? 'Your role can only read.' : 'Also create and change things: reply, assign, add contacts.' }].map((o) => (
              <button key={o.label} type="button" role="radio" aria-checked={write === o.w} disabled={o.w && viewer} onClick={() => setWrite(o.w)}
                className={`rounded-lg border px-3 py-2.5 text-left disabled:opacity-50 ${write === o.w ? 'border-brand-500 bg-brand-50' : 'border-zinc-200 hover:border-zinc-300'}`}>
                <span className="block text-sm font-medium">{o.label}</span><span className="block text-xs text-zinc-500">{o.hint}</span>
              </button>
            ))}
          </div>
        </fieldset>
        <label className="block max-w-xs">
          <span className="text-sm font-medium">Expires</span>
          <select className="input mt-1.5" value={days} onChange={(e) => setDays(Number(e.target.value))}>
            {EXPIRIES.map(([d, l]) => <option key={d} value={d}>{l}</option>)}
          </select>
        </label>
      </form>
      <SaveBar form="token-form" label="Create token" isNew pending={save.isPending} disabled={!name.trim()} cancelTo="/settings/api-tokens" error={save.error} />
    </div>
  )
}
