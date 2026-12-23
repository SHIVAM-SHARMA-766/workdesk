import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Plus, Webhook as WebhookIcon, X } from 'lucide-react'
import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { FormError } from '../../../auth/AuthLayout'
import { EditorHeader, SaveBar } from '../../../components/EditorPage'
import { del, patch, post } from '../../../lib/api'
import { useWebhook, useWebhookEvents, type Webhook } from './shared'

interface HeaderRow { name: string; value: string; saved: boolean }
interface Draft { name: string; url: string; events: string[]; active: boolean; headers: HeaderRow[] }

const EMPTY: Draft = { name: '', url: 'https://', events: [], active: true, headers: [] }

// Create or change a webhook on its own page. A new one opens its page
// afterwards, which shows the signing secret.
export function WebhookEditor() {
  const { hookId } = useParams()
  const isNew = !hookId
  const nav = useNavigate()
  const qc = useQueryClient()
  const events = useWebhookEvents()
  const existing = useWebhook(hookId)
  const cur = existing.data
  const [d, setD] = useState<Draft>(EMPTY)
  useEffect(() => {
    if (cur) setD({ name: cur.name, url: cur.url, events: cur.events, active: cur.active, headers: cur.headers.map((h) => ({ name: h.name, value: '', saved: true })) })
  }, [cur?.id]) // eslint-disable-line react-hooks/exhaustive-deps
  const set = (p: Partial<Draft>) => setD((x) => ({ ...x, ...p }))

  const groups = useMemo(() => {
    const out: { group: string; items: NonNullable<typeof events.data> }[] = []
    for (const e of events.data ?? []) {
      let g = out.find((x) => x.group === e.group)
      if (!g) out.push(g = { group: e.group, items: [] })
      g.items.push(e)
    }
    return out
  }, [events.data])

  const flip = (name: string) => set({ events: d.events.includes(name) ? d.events.filter((x) => x !== name) : [...d.events, name] })
  const setGroup = (names: string[], on: boolean) => set({ events: on ? [...new Set([...d.events, ...names])] : d.events.filter((x) => !names.includes(x)) })
  const setHeader = (i: number, p: Partial<HeaderRow>) => set({ headers: d.headers.map((h, j) => (j === i ? { ...h, ...p } : h)) })

  const url = d.url.trim()
  const problems: string[] = []
  if (!d.name.trim()) problems.push('Give the webhook a name.')
  if (!/^https?:\/\/[^/\s]+/i.test(url)) problems.push('Enter the full address, starting with https://.')
  if (d.events.length === 0) problems.push('Choose at least one event.')
  const named = d.headers.filter((h) => h.name.trim())
  if (named.some((h) => !h.saved && !h.value)) problems.push('Give each header a value.')
  const lower = named.map((h) => h.name.trim().toLowerCase())
  if (new Set(lower).size !== lower.length) problems.push('A header is listed twice.')

  const sameHeaders = (w: Webhook) => named.length === w.headers.length && named.every((h, i) => h.saved && !h.value && h.name === w.headers[i].name)
  const dirty = cur
    ? d.name !== cur.name || url !== cur.url || d.active !== cur.active || [...d.events].sort().join() !== [...cur.events].sort().join() || !sameHeaders(cur)
    : !!d.name.trim() || url !== 'https://' || d.events.length > 0 || d.headers.length > 0

  const [saved, setSaved] = useState(false)
  const refresh = () => { qc.invalidateQueries({ queryKey: ['webhooks'] }); qc.invalidateQueries({ queryKey: ['webhook'] }) }
  type Made = { webhook: Webhook; secret: string }
  const save = useMutation<Webhook | Made>({
    mutationFn: () => {
      const body = { name: d.name.trim(), url, events: d.events, active: d.active, headers: named.map((h) => ({ name: h.name.trim(), value: h.value })) }
      return isNew ? post<Made>('/api/webhooks', body) : patch<Webhook>(`/api/webhooks/${hookId}`, body)
    },
    onSuccess: (r) => {
      refresh()
      if (isNew) {
        const made = r as Made
        nav(`/settings/webhooks/${made.webhook.id}`, { replace: true, state: { secret: made.secret } })
        return
      }
      const w = r as Webhook
      setD((x) => ({ ...x, headers: w.headers.map((h) => ({ name: h.name, value: '', saved: true })) }))
      setSaved(true)
      setTimeout(() => setSaved(false), 2500)
    },
  })
  const remove = useMutation({ mutationFn: () => del(`/api/webhooks/${hookId}`), onSuccess: () => { refresh(); nav('/settings/webhooks') } })
  const submit = (e: FormEvent) => { e.preventDefault(); if (problems.length === 0) save.mutate() }

  if (!isNew && existing.isError) return <div className="p-8"><FormError error={existing.error} /><Link to="/settings/webhooks" className="text-sm text-brand-600">Back to webhooks</Link></div>
  const crumbs = [{ label: 'Settings', to: '/settings' }, { label: 'Webhooks', to: '/settings/webhooks' }, ...(cur ? [{ label: cur.name, to: `/settings/webhooks/${cur.id}` }] : [])]

  return (
    <div className="mx-auto max-w-3xl px-4 pt-5 md:px-8 md:pt-8">
      <EditorHeader crumbs={crumbs} current={isNew ? 'New webhook' : 'Edit'} icon={<WebhookIcon size={22} />}
        title={isNew ? 'New webhook' : `Edit ${cur?.name ?? '…'}`}
        subtitle="workdesk sends a signed POST with JSON to this address each time one of the chosen events happens." />
      <form id="webhook-form" onSubmit={submit} className="space-y-6" aria-label="Webhook details">
        <section className="card space-y-5 p-5 md:p-6">
          <label className="block">
            <span className="text-sm font-medium">Name</span>
            <span className="block text-xs text-zinc-500">What receives it, so the log makes sense later.</span>
            <input id="wh-name" className="input mt-1.5" value={d.name} maxLength={100} autoFocus={isNew} placeholder="n8n: new tickets to Slack" onChange={(e) => set({ name: e.target.value })} />
          </label>
          <label className="block">
            <span className="text-sm font-medium">Address</span>
            <span className="block text-xs text-zinc-500">An https:// address on the internet.</span>
            <input id="wh-url" className="input mt-1.5 font-mono text-sm" value={d.url} maxLength={2000} inputMode="url" spellCheck={false} placeholder="https://hooks.example.com/workdesk" onChange={(e) => set({ url: e.target.value })} />
          </label>
          {!isNew && (
            <label className="flex items-start gap-2.5 text-sm">
              <input type="checkbox" className="mt-0.5" checked={d.active} onChange={(e) => set({ active: e.target.checked })} />
              <span><span className="font-medium">On</span><span className="block text-xs text-zinc-500">While off, nothing is queued for it. Turning it on again does not send what happened meanwhile.</span></span>
            </label>
          )}
        </section>

        <fieldset className="card space-y-5 p-5 md:p-6">
          <legend className="sr-only">Events</legend>
          <div>
            <h2 className="text-sm font-medium">Events</h2>
            <p className="text-xs text-zinc-500">Each one is sent as its own request.</p>
          </div>
          {events.isPending && <p className="text-sm text-zinc-500">Loading…</p>}
          {groups.map((g) => {
            const names = g.items.map((e) => e.name)
            const all = names.every((n) => d.events.includes(n))
            return (
              <div key={g.group} role="group" aria-label={g.group}>
                <div className="mb-2 flex items-center gap-3">
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-zinc-500">{g.group}</h3>
                  <button type="button" className="text-xs font-medium text-brand-600 hover:underline" onClick={() => setGroup(names, !all)}>{all ? 'Clear all' : 'Choose all'}</button>
                </div>
                <div className="grid gap-x-4 gap-y-2.5 sm:grid-cols-2">
                  {g.items.map((e) => (
                    <label key={e.name} className="flex items-start gap-2.5 text-sm">
                      <input type="checkbox" className="mt-0.5" checked={d.events.includes(e.name)} onChange={() => flip(e.name)} />
                      <span className="min-w-0">
                        <span className="font-medium">{e.label}</span> <code className="text-[11px] text-zinc-500">{e.name}</code>
                        {e.about && <span className="block text-xs text-zinc-500">{e.about}</span>}
                      </span>
                    </label>
                  ))}
                </div>
              </div>
            )
          })}
        </fieldset>

        <section className="card space-y-4 p-5 md:p-6" aria-labelledby="wh-headers">
          <div>
            <h2 id="wh-headers" className="text-sm font-medium">Extra headers <span className="font-normal text-zinc-500">(optional)</span></h2>
            <p className="text-xs text-zinc-500">For a receiver that wants its own key, such as an Authorization or X-Api-Key header. Values are stored encrypted and never shown again.</p>
          </div>
          {d.headers.map((h, i) => (
            <div key={i} className="flex flex-wrap items-center gap-2" data-header-row>
              <input className="input w-48 font-mono text-sm" aria-label={`Header ${i + 1} name`} value={h.name} maxLength={100} placeholder="Authorization" spellCheck={false}
                onChange={(e) => setHeader(i, { name: e.target.value, saved: false })} />
              <input className="input min-w-0 flex-1 font-mono text-sm" aria-label={`Header ${i + 1} value`} type="password" autoComplete="off" value={h.value} maxLength={2000}
                placeholder={h.saved ? 'Saved; type to replace' : 'Bearer …'} onChange={(e) => setHeader(i, { value: e.target.value })} />
              <button type="button" className="btn-ghost px-2" aria-label={`Remove header ${h.name || i + 1}`} onClick={() => set({ headers: d.headers.filter((_, j) => j !== i) })}><X size={15} /></button>
            </div>
          ))}
          {d.headers.length < 5 && <button type="button" className="btn-ghost border border-zinc-200" onClick={() => set({ headers: [...d.headers, { name: '', value: '', saved: false }] })}><Plus size={15} />Add header</button>}
        </section>
      </form>
      <SaveBar form="webhook-form" label={isNew ? 'Create webhook' : 'Save'} isNew={isNew} dirty={dirty} saved={saved} pending={save.isPending}
        disabled={problems.length > 0 || (!isNew && !dirty)} problem={dirty && problems.length ? problems[0] : null}
        cancelTo={isNew ? '/settings/webhooks' : `/settings/webhooks/${hookId}`} error={save.error ?? remove.error}
        onDelete={isNew ? undefined : () => remove.mutate()} deleteLabel="Delete webhook" deleteConfirm="Click again to delete it and its log" />
    </div>
  )
}
