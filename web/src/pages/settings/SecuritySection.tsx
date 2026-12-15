import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Monitor, ShieldCheck, Smartphone, TriangleAlert } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { FormError } from '../../auth/AuthLayout'
import { RecoveryCodes } from '../../auth/RecoveryCodes'
import { useMe } from '../../auth/useMe'
import { ConfirmButton } from '../../components/ConfirmButton'
import { del, get, post } from '../../lib/api'
import { deviceName, isMobile } from '../../lib/device'
import { ago, fullTime } from '../../lib/format'

interface Device { id: number; user_agent: string; ip: string; created_at: string; last_seen_at: string; current: boolean }

export function SecuritySection() {
  return (
    <div className="space-y-6">
      <TwoFactor />
      <Devices />
    </div>
  )
}

function TwoFactor() {
  const { data: me } = useMe()
  const qc = useQueryClient()
  const [code, setCode] = useState('')
  const [codes, setCodes] = useState<string[] | null>(null)
  const regen = useMutation({
    mutationFn: () => post<{ recovery_codes: string[] }>('/api/auth/recovery-codes', { code }),
    onSuccess: (r) => {
      setCodes(r.recovery_codes)
      setCode('')
      qc.invalidateQueries({ queryKey: ['me'] })
    },
  })
  const left = me?.recovery_codes_remaining ?? 0
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (code.length === 6) regen.mutate()
  }
  return (
    <section className="card p-5 md:p-6" aria-labelledby="sec-2fa">
      <div className="flex items-start gap-3">
        <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-emerald-50 text-emerald-700"><ShieldCheck size={18} /></span>
        <div className="min-w-0">
          <h2 id="sec-2fa" className="text-sm font-semibold">Two-factor sign-in is on</h2>
          <p className="mt-0.5 text-sm text-zinc-600 [overflow-wrap:anywhere]">{me?.user?.email} needs a code from the authenticator app at every sign-in.</p>
        </div>
      </div>
      <div className="mt-5 border-t border-zinc-100 pt-5">
        <h3 className="text-sm font-semibold">Recovery codes</h3>
        {codes ? (
          <div className="mt-2 max-w-md">
            <p className="mb-3 text-sm text-amber-800" role="status">Save these now: they are not shown again, and the old ones no longer work.</p>
            <RecoveryCodes codes={codes} />
            <button className="btn-primary mt-3" onClick={() => setCodes(null)}>I have saved them</button>
          </div>
        ) : (
          <>
            <p className="mt-0.5 text-sm text-zinc-600">Each one signs you in once if you lose your phone. <b className="font-semibold text-zinc-900">{left} of 10 left.</b></p>
            {me && left < 3 && <p className="mt-2 flex items-center gap-1.5 text-sm text-amber-800"><TriangleAlert size={15} className="shrink-0" />{left === 0 ? 'None left: make new ones now.' : 'Running low: make new ones.'}</p>}
            <form onSubmit={submit} className="mt-3">
              <label className="label" htmlFor="rc-code">To make new codes, enter the 6 digits in your authenticator app</label>
              <div className="flex flex-wrap gap-2">
                <input id="rc-code" className="input w-32 font-mono tracking-widest" placeholder="000000" inputMode="numeric" autoComplete="one-time-code" maxLength={7}
                  value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, '').slice(0, 6))} />
                <button className="btn-ghost border border-zinc-300" disabled={code.length !== 6 || regen.isPending}>Make new codes</button>
              </div>
            </form>
            <FormError error={regen.error} />
          </>
        )}
      </div>
    </section>
  )
}

const SHORT = 5

function Devices() {
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ['devices'], queryFn: () => get<{ items: Device[] }>('/api/auth/devices'), refetchInterval: 60_000 })
  const [all, setAll] = useState(false)
  const refresh = () => qc.invalidateQueries({ queryKey: ['devices'] })
  const one = useMutation({ mutationFn: (id: number) => del(`/api/auth/devices/${id}`), onSettled: refresh })
  const others = useMutation({ mutationFn: () => post('/api/auth/logout-others'), onSuccess: refresh })
  const everywhere = useMutation({ mutationFn: () => post('/api/auth/logout-all'), onSuccess: () => qc.invalidateQueries({ queryKey: ['me'] }) })
  const items = q.data?.items ?? []
  const shown = all ? items : items.slice(0, SHORT)
  return (
    <section className="card overflow-hidden" aria-labelledby="sec-devices">
      <div className="p-5 pb-4 md:px-6">
        <h2 id="sec-devices" className="text-sm font-semibold">Signed-in devices{items.length > 1 && <span className="ml-1.5 font-normal text-zinc-500">{items.length}</span>}</h2>
        <p className="mt-0.5 text-sm text-zinc-600">Browsers that can open workdesk as you. Sign out any you don’t recognise.</p>
      </div>
      {q.isPending && <p className="px-5 pb-5 text-sm text-zinc-500 md:px-6">Loading…</p>}
      {q.error && <div className="px-5 pb-5 md:px-6"><FormError error={q.error} /></div>}
      <ul className="divide-y divide-zinc-100 border-t border-zinc-100" aria-label="Signed-in devices">
        {shown.map((d) => {
          const name = deviceName(d.user_agent)
          const Icon = isMobile(d.user_agent) ? Smartphone : Monitor
          return (
            <li key={d.id} data-device={d.id} className="flex items-center gap-3 px-5 py-3 text-sm md:px-6">
              <Icon size={18} className="shrink-0 text-zinc-500" />
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-center gap-x-2" title={d.user_agent}>
                  <span className="font-medium">{name}</span>
                  {d.current && <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[11px] font-medium text-emerald-800">This device</span>}
                </p>
                <p className="text-xs text-zinc-500 [overflow-wrap:anywhere]">
                  {d.current ? 'Active now' : <span title={fullTime(d.last_seen_at)}>Last used {ago(d.last_seen_at)}</span>}{d.ip && ` · ${d.ip}`} · signed in {fullTime(d.created_at)}
                </p>
              </div>
              {!d.current && (
                <ConfirmButton className="btn-ghost shrink-0 border border-zinc-200 px-2.5 py-1.5 text-xs" disabled={one.isPending} ariaLabel={`Sign out ${name}, last used ${ago(d.last_seen_at)}`}
                  onConfirm={() => one.mutate(d.id)} confirmLabel="Sign it out?">Sign out</ConfirmButton>
              )}
            </li>
          )
        })}
      </ul>
      {items.length > SHORT && (
        <button className="w-full border-t border-zinc-100 px-5 py-2.5 text-left text-sm font-medium text-brand-700 hover:bg-zinc-50 md:px-6" onClick={() => setAll(!all)} aria-expanded={all}>
          {all ? 'Show fewer' : `Show all ${items.length}`}
        </button>
      )}
      <div className="border-t border-zinc-100 px-5 py-4 md:px-6">
        <div className="flex flex-wrap gap-2">
          {items.length > 1 && <ConfirmButton className="btn-ghost border border-zinc-200" disabled={others.isPending} onConfirm={() => others.mutate()} confirmLabel={`Sign out ${items.length - 1} other device${items.length === 2 ? '' : 's'}?`}>Sign out all others</ConfirmButton>}
          <ConfirmButton className="btn-ghost text-red-700" disabled={everywhere.isPending} onConfirm={() => everywhere.mutate()} confirmLabel="Sign out here too?">Sign out everywhere</ConfirmButton>
        </div>
        <FormError error={one.error || others.error || everywhere.error} />
      </div>
    </section>
  )
}
