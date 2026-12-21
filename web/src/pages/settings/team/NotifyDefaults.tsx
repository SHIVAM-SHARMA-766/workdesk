import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, Lock, RotateCcw } from 'lucide-react'
import { Link } from 'react-router-dom'
import { FormError } from '../../../auth/AuthLayout'
import { ConfirmButton } from '../../../components/ConfirmButton'
import { del, get, patch } from '../../../lib/api'
import type { NotifyRule } from '../../../lib/types'

interface Answer { items: NotifyRule[]; email_off: string[] }
type Channel = 'app' | 'email'
const CHANNELS: { key: Channel; label: string }[] = [{ key: 'app', label: 'In-app' }, { key: 'email', label: 'Email' }]

// on/off and whether people may change it, as one pick.
const CHOICES: { value: string; label: string; on: boolean; locked: boolean }[] = [
  { value: 'on', label: 'On by default', on: true, locked: false },
  { value: 'off', label: 'Off by default', on: false, locked: false },
  { value: 'always', label: 'Always on', on: true, locked: true },
  { value: 'never', label: 'Always off', on: false, locked: true },
]
const valueOf = (r: NotifyRule, ch: Channel) => CHOICES.find((c) => c.on === r[ch] && c.locked === r[`${ch}_locked`])!.value

// "Asha, Ravi and 3 more"
const names = (list: string[]) => list.length <= 3 ? list.join(', ') : `${list.slice(0, 3).join(', ')} and ${list.length - 3} more`

// Settings › Team notifications: per event, what people get unless they chose
// otherwise, or what everyone gets. Saves on pick.
export function NotifyDefaults() {
  const qc = useQueryClient()
  const q = useQuery({ queryKey: ['notify-rules'], queryFn: () => get<Answer>('/api/settings/notifications') })
  const done = (a: Answer) => {
    qc.setQueryData(['notify-rules'], a)
    qc.invalidateQueries({ queryKey: ['notify-events'] })
  }
  const save = useMutation({
    mutationFn: ({ rule, ch, value }: { rule: NotifyRule; ch: Channel; value: string }) => {
      const c = CHOICES.find((x) => x.value === value)!
      return patch<Answer>(`/api/settings/notifications/${rule.key}`, { [ch]: c.on, [`${ch}_locked`]: c.locked })
    },
    onSuccess: done,
  })
  const reset = useMutation({ mutationFn: () => del<Answer>('/api/settings/notifications'), onSuccess: done })
  if (q.isPending) return <p className="text-sm text-zinc-500">Loading…</p>
  if (!q.data) return <FormError error={q.error} />
  const { items, email_off } = q.data
  const busy = save.isPending || reset.isPending
  const changed = items.some((r) => r.app !== r.builtin.app || r.email !== r.builtin.email || r.app_locked || r.email_locked)
  const saving = (r: NotifyRule, ch: Channel) => save.isPending && save.variables.rule.key === r.key && save.variables.ch === ch

  return (
    <div className="space-y-4">
      <section className="card overflow-hidden" aria-label="Notifications by event">
        <div className="hidden grid-cols-[minmax(0,1fr)_10.5rem_10.5rem] gap-3 bg-zinc-50 px-5 py-2 text-[11px] font-semibold uppercase tracking-wide text-zinc-500 md:grid" aria-hidden>
          <span>Event</span>{CHANNELS.map((c) => <span key={c.key}>{c.label}</span>)}
        </div>
        <ul>
          {items.map((r) => (
            <li key={r.key} data-event={r.key} className="grid grid-cols-2 gap-3 border-t border-zinc-100 px-5 py-3 first:border-t-0 md:grid-cols-[minmax(0,1fr)_10.5rem_10.5rem] md:items-center md:first:border-t">
              <div className="col-span-2 min-w-0 md:col-span-1">
                <span className="block text-sm font-medium text-zinc-800">{r.label}</span>
                <span className="block text-xs text-zinc-500">{r.hint}</span>
                {r.own.length > 0 && <span className="mt-0.5 block text-xs text-zinc-600" data-own title={r.own.join(', ')}>Chose differently: {names(r.own)}</span>}
              </div>
              {CHANNELS.map((c) => {
                const locked = r[`${c.key}_locked`]
                return (
                  <label key={c.key} className="block min-w-0">
                    <span className="mb-1 flex items-center gap-1 text-xs text-zinc-500 md:hidden">{c.label}</span>
                    <span className="relative block">
                      {locked && <Lock size={12} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-brand-700" />}
                      <select className={`input w-full ${locked ? 'border-brand-200 bg-brand-50 pl-7 font-medium text-brand-800' : ''}`} aria-label={`${r.label}: ${c.label.toLowerCase()}`} disabled={busy}
                        value={saving(r, c.key) ? save.variables!.value : valueOf(r, c.key)} onChange={(e) => save.mutate({ rule: r, ch: c.key, value: e.target.value })}>
                        {CHOICES.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                      </select>
                    </span>
                  </label>
                )
              })}
            </li>
          ))}
        </ul>
        <div className="flex min-h-12 flex-wrap items-center gap-3 border-t border-zinc-100 px-5 py-2.5 text-sm">
          <span role="status" className="text-zinc-500">
            {busy ? 'Saving…' : save.isSuccess || reset.isSuccess ? <span className="inline-flex items-center gap-1 text-emerald-700"><Check size={13} />Saved</span> : 'Changes save as you pick them.'}
          </span>
          {changed && <ConfirmButton className="btn-ghost ml-auto" disabled={busy} confirmLabel="Click again to go back" onConfirm={() => reset.mutate()}><RotateCcw size={14} />Original defaults</ConfirmButton>}
        </div>
      </section>
      <FormError error={save.error ?? reset.error} />
      {email_off.length > 0 && (
        <p className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900" data-testid="email-off">
          No event emails {names(email_off)}: all notification email is switched off for {email_off.length === 1 ? 'that person' : 'those people'}. Change it under <Link to="/settings/agents" className="font-medium underline">Agents</Link>.
        </p>
      )}
    </div>
  )
}
