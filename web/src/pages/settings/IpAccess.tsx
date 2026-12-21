import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Pencil, Plus, ShieldCheck, ShieldOff, Trash2 } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { FormError } from '../../auth/AuthLayout'
import { ConfirmButton } from '../../components/ConfirmButton'
import { del, get, patch, post, put } from '../../lib/api'
import { ago, fullTime } from '../../lib/format'

interface Network { id: number; network: string; label: string; yours: boolean }
interface State { on: boolean; networks: Network[]; your_ip: string; outside: { name: string; ip: string; seen_at: string }[] }

const URL = '/api/settings/ip-access'
// A single address reads better without its /32 or /128.
const short = (n: string) => n.replace(n.includes(':') ? /\/128$/ : /\/32$/, '')
// Home IPv6 addresses change within their /64, so offer the whole of it.
const suggest = (ip: string) => {
  if (!ip.includes(':')) return ip
  const [head, tail] = ip.split('::')
  const h = head ? head.split(':') : [], t = tail ? tail.split(':') : []
  const full = tail === undefined ? h : [...h, ...Array(8 - h.length - t.length).fill('0'), ...t]
  return `${full.slice(0, 4).join(':')}::/64`
}

function NetworkForm({ initial, submit, label, busy, onCancel }: {
  initial: { network: string; label: string }; submit: (v: { network: string; label: string }) => void; label: string; busy: boolean; onCancel?: () => void
}) {
  const [v, setV] = useState(initial)
  const save = (e: FormEvent) => { e.preventDefault(); if (v.network.trim()) submit(v) }
  return (
    <form onSubmit={save} className="flex flex-wrap items-end gap-3" aria-label={label}>
      <label className="block min-w-0 flex-1 basis-48 text-xs font-medium text-zinc-600">Address or range
        <input className="input mt-1 font-mono" value={v.network} maxLength={60} autoCapitalize="none" autoCorrect="off" spellCheck={false} placeholder="203.0.113.7 or 203.0.113.0/24" onChange={(e) => setV({ ...v, network: e.target.value })} />
      </label>
      <label className="block min-w-0 flex-1 basis-40 text-xs font-medium text-zinc-600">Name (optional)
        <input className="input mt-1" value={v.label} maxLength={60} placeholder="Head office" onChange={(e) => setV({ ...v, label: e.target.value })} />
      </label>
      <button className="btn-primary" disabled={busy || !v.network.trim()}>{onCancel ? 'Save' : <><Plus size={15} />Add</>}</button>
      {onCancel && <button type="button" className="btn-ghost" onClick={onCancel}>Cancel</button>}
    </form>
  )
}

// Settings › IP restrictions: the networks the team may work from, and the
// switch that enforces them.
export function IpAccess() {
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ['ip-access'], queryFn: () => get<State>(URL) })
  const [editing, setEditing] = useState<number | null>(null)
  const [form, setForm] = useState({ n: 0, network: '', label: '' }) // n remounts the add form
  const change = useMutation({
    mutationFn: (run: () => Promise<State>) => run(),
    onSuccess: (s) => qc.setQueryData(['ip-access'], s),
  })
  if (q.isPending) return <p className="text-sm text-zinc-500">Loading…</p>
  if (!q.data) return <FormError error={q.error} />
  const { on, networks, your_ip, outside } = q.data
  const covered = networks.some((n) => n.yours)
  const busy = change.isPending

  return (
    <div className="space-y-4">
      <section className="card flex flex-wrap items-center gap-4 p-5" aria-label="Restriction">
        <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-lg ${on ? 'bg-emerald-50 text-emerald-700' : 'bg-zinc-100 text-zinc-500'}`}>{on ? <ShieldCheck size={18} /> : <ShieldOff size={18} />}</span>
        <div className="min-w-0 flex-1 basis-56" role="status">
          <h2 className="text-sm font-semibold">{on ? 'Only the networks below can get in' : 'Off: your team can sign in from anywhere'}</h2>
          <p className="mt-0.5 text-sm text-zinc-600">You are on <span className="font-mono [overflow-wrap:anywhere]">{your_ip}</span>{covered ? ', which is on the list.' : ', which is not on the list. Add it before you turn this on.'}</p>
        </div>
        {on
          ? <ConfirmButton className="btn-ghost border border-zinc-200" disabled={busy} confirmLabel="Click again to open to all" onConfirm={() => change.mutate(() => patch<State>(URL, { on: false }))}>Turn off</ConfirmButton>
          : <button className="btn-primary" disabled={busy || !covered} onClick={() => change.mutate(() => patch<State>(URL, { on: true }))}>Turn on</button>}
      </section>

      <FormError error={change.error} />

      <section className="card overflow-hidden" aria-label="Allowed networks">
        <h2 className="px-5 pt-5 text-sm font-semibold">Allowed networks</h2>
        {networks.length === 0 && <p className="px-5 pt-1 text-sm text-zinc-500">None yet. Start with the network you are on.</p>}
        <ul className="mt-3 divide-y divide-zinc-100 border-y border-zinc-100 empty:hidden">
          {networks.map((n) => (
            <li key={n.id} data-network={n.network} className="px-5 py-3">
              {editing === n.id
                ? <NetworkForm label={`Change ${short(n.network)}`} initial={{ network: short(n.network), label: n.label }} busy={busy} onCancel={() => setEditing(null)}
                    submit={(v) => change.mutate(() => put<State>(`${URL}/networks/${n.id}`, v), { onSuccess: () => setEditing(null) })} />
                : <div className="flex items-center gap-2">
                    <div className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-center gap-x-2 text-sm"><span className="font-mono text-zinc-900 [overflow-wrap:anywhere]">{short(n.network)}</span>
                        {n.yours && <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[11px] font-medium text-emerald-700">You are here</span>}</span>
                      {n.label && <span className="block text-xs text-zinc-500 [overflow-wrap:anywhere]">{n.label}</span>}
                    </div>
                    <button className="btn-ghost px-2" aria-label={`Change ${short(n.network)}`} title="Change" onClick={() => { change.reset(); setEditing(n.id) }}><Pencil size={14} /></button>
                    <ConfirmButton className="btn-ghost px-2" title="Remove" ariaLabel={`Remove ${short(n.network)}`} disabled={busy} confirmLabel="Click again to remove" onConfirm={() => change.mutate(() => del<State>(`${URL}/networks/${n.id}`))}><Trash2 size={14} /></ConfirmButton>
                  </div>}
            </li>
          ))}
        </ul>
        <div className="space-y-3 p-5">
          <NetworkForm key={form.n} label="Add a network" initial={{ network: form.network, label: form.label }} busy={busy}
            submit={(v) => change.mutate(() => post<State>(`${URL}/networks`, v), { onSuccess: () => setForm({ n: form.n + 1, network: '', label: '' }) })} />
          {!covered && <button type="button" className="text-sm font-medium text-brand-700 hover:underline" onClick={() => setForm({ n: form.n + 1, network: suggest(your_ip), label: '' })}>Use the network I am on</button>}
        </div>
      </section>

      {networks.length > 0 && outside.length > 0 && (
        <section className="rounded-xl border border-amber-200 bg-amber-50 px-5 py-4 text-sm text-amber-900" aria-label="Left out">
          <h2 className="font-semibold">Signed in from outside these networks</h2>
          <p className="mt-0.5">{on ? 'They cannot work from there now.' : 'Turning this on stops them there.'} Add their network if they should get in.</p>
          <ul className="mt-2 space-y-1">
            {outside.slice(0, 10).map((o) => <li key={o.name + o.ip} className="[overflow-wrap:anywhere]">{o.name} · <span className="font-mono">{o.ip}</span> · <time dateTime={o.seen_at} title={fullTime(o.seen_at)}>last active {ago(o.seen_at)}</time></li>)}
            {outside.length > 10 && <li>and {outside.length - 10} more</li>}
          </ul>
        </section>
      )}
    </div>
  )
}
