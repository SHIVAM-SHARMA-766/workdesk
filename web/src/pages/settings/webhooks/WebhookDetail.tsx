import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { Check, ChevronDown, ChevronRight, CircleCheck, CircleX, Clock, Copy, Eye, EyeOff, Pencil, RotateCw, Send, TriangleAlert, Webhook as WebhookIcon } from 'lucide-react'
import { useState } from 'react'
import { Link, useLocation, useParams } from 'react-router-dom'
import { FormError } from '../../../auth/AuthLayout'
import { ConfirmButton } from '../../../components/ConfirmButton'
import { EditorHeader } from '../../../components/EditorPage'
import { get, post } from '../../../lib/api'
import { ago, fmtDateTime, fullTime } from '../../../lib/format'
import { DELIVERY_LABEL, hookState, useWebhook, useWebhookEvents, type Delivery } from './shared'

const FILTERS: [string, string][] = [['', 'All'], ['failed', 'Failed'], ['pending', 'Waiting'], ['ok', 'Delivered']]

function StatusIcon({ s }: { s: Delivery['status'] }) {
  if (s === 'ok') return <CircleCheck size={16} className="shrink-0 text-emerald-600" aria-hidden />
  if (s === 'failed') return <CircleX size={16} className="shrink-0 text-red-600" aria-hidden />
  return <Clock size={16} className="shrink-0 text-amber-600" aria-hidden />
}

function CopyButton({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [done, setDone] = useState(false)
  return (
    <button type="button" className="btn-ghost border border-zinc-200" onClick={async () => { await navigator.clipboard.writeText(text); setDone(true); setTimeout(() => setDone(false), 2000) }}>
      {done ? <><Check size={15} />Copied</> : <><Copy size={15} />{label}</>}
    </button>
  )
}

function DeliveryRow({ d, hookId }: { d: Delivery; hookId: string }) {
  const [open, setOpen] = useState(false)
  const qc = useQueryClient()
  const resend = useMutation({
    mutationFn: () => post<Delivery>(`/api/webhooks/${hookId}/deliveries/${d.id}/resend`),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['webhook-deliveries', hookId] }); qc.invalidateQueries({ queryKey: ['webhook', hookId] }) },
  })
  const answer = d.response_code ? `${d.response_code}` : d.status === 'pending' && d.attempts === 0 ? '' : 'no answer'
  return (
    <li data-delivery={d.id}>
      <button type="button" className="flex w-full items-center gap-3 px-5 py-3 text-left hover:bg-zinc-50" aria-expanded={open} onClick={() => setOpen(!open)}>
        <StatusIcon s={d.status} />
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-baseline gap-x-2 text-sm">
            <code className="font-medium text-zinc-900">{d.event}</code>
            <span className="text-xs text-zinc-500">{DELIVERY_LABEL[d.status]}{answer && ` · ${answer}`}{d.duration_ms != null && ` · ${d.duration_ms} ms`}</span>
          </span>
          <span className="block text-xs text-zinc-500">
            <time dateTime={d.created_at} title={fullTime(d.created_at)}>{ago(d.created_at)}</time>
            {d.attempts > 1 && ` · ${d.attempts} tries`}
            {d.status === 'pending' && d.next_at && d.attempts > 0 && <> · next try <time dateTime={d.next_at} title={fullTime(d.next_at)}>{fmtDateTime(d.next_at, { timeStyle: 'short' })}</time></>}
          </span>
        </span>
        <span className="font-mono text-xs text-zinc-400">#{d.id}</span>
        {open ? <ChevronDown size={16} className="text-zinc-400" /> : <ChevronRight size={16} className="text-zinc-400" />}
      </button>
      {open && (
        <div className="space-y-3 border-t border-zinc-100 bg-zinc-50/60 px-5 py-4 text-sm">
          {d.error && <p className="flex items-start gap-2 text-red-700"><TriangleAlert size={15} className="mt-0.5 shrink-0" />{d.error}</p>}
          {d.response_body && (
            <div>
              <h4 className="mb-1 text-xs font-semibold uppercase tracking-wide text-zinc-500">Their answer</h4>
              <pre className="max-h-40 overflow-auto whitespace-pre-wrap rounded-lg border border-zinc-200 bg-white px-3 py-2 font-mono text-xs [overflow-wrap:anywhere]">{d.response_body}</pre>
            </div>
          )}
          <div>
            <h4 className="mb-1 text-xs font-semibold uppercase tracking-wide text-zinc-500">What was sent</h4>
            <pre className="max-h-80 overflow-auto rounded-lg bg-zinc-900 px-3 py-2 font-mono text-xs leading-5 text-zinc-100">{JSON.stringify({ ...(d.payload as object), delivery_id: d.id }, null, 2)}</pre>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {d.status !== 'pending' && <button type="button" className="btn-ghost border border-zinc-200" disabled={resend.isPending} onClick={() => resend.mutate()}><RotateCw size={15} />Send again</button>}
            {d.status === 'pending' && <span className="text-xs text-zinc-500">{d.attempts === 0 ? 'Going out in a few seconds.' : 'It is tried again by itself, up to 6 times over about 10 hours.'}</span>}
            <FormError error={resend.error} />
          </div>
        </div>
      )}
    </li>
  )
}

// One webhook: where it goes, its signing secret, a test, and its log.
export function WebhookDetail() {
  const { hookId } = useParams()
  const loc = useLocation()
  const fresh = (loc.state as { secret?: string } | null)?.secret
  const qc = useQueryClient()
  const hook = useWebhook(hookId)
  const events = useWebhookEvents()
  const [filter, setFilter] = useState('')
  const [secret, setSecret] = useState<string | null>(null)
  const [shown, setShown] = useState(false)

  const log = useInfiniteQuery({
    queryKey: ['webhook-deliveries', hookId, filter],
    queryFn: ({ pageParam }) => get<Delivery[]>(`/api/webhooks/${hookId}/deliveries?limit=30${filter ? `&status=${filter}` : ''}${pageParam ? `&before=${pageParam}` : ''}`),
    initialPageParam: 0,
    getNextPageParam: (last) => (last.length === 30 ? last[last.length - 1].id : undefined),
    refetchInterval: (q) => (q.state.data?.pages.some((p) => p.some((d) => d.status === 'pending')) ? 3000 : false),
  })
  const reveal = useMutation({ mutationFn: () => get<{ secret: string }>(`/api/webhooks/${hookId}/secret`), onSuccess: (r) => { setSecret(r.secret); setShown(true) } })
  const rotate = useMutation({ mutationFn: () => post<{ secret: string }>(`/api/webhooks/${hookId}/secret`), onSuccess: (r) => { setSecret(r.secret); setShown(true) } })
  const test = useMutation({
    mutationFn: () => post<Delivery>(`/api/webhooks/${hookId}/test`),
    onSuccess: () => { setFilter(''); qc.invalidateQueries({ queryKey: ['webhook-deliveries', hookId] }) },
  })

  if (hook.isError) return <div className="p-8"><FormError error={hook.error} /><Link to="/settings/webhooks" className="text-sm text-brand-600">Back to webhooks</Link></div>
  const w = hook.data
  const st = w ? hookState(w) : null
  const labels = new Map((events.data ?? []).map((e) => [e.name, e.label]))
  const items = log.data?.pages.flat() ?? []
  const sec = secret ?? fresh ?? null
  const actions = (id: number) => <>
    <button type="button" className="btn-ghost border border-zinc-200" disabled={test.isPending} onClick={() => test.mutate()}><Send size={15} />{test.isPending ? 'Sending…' : 'Send test'}</button>
    <Link to={`/settings/webhooks/${id}/edit`} className="btn-primary"><Pencil size={15} />Edit</Link>
  </>

  return (
    <div className="mx-auto max-w-4xl px-4 pb-10 pt-5 md:px-8 md:pt-8">
      <EditorHeader crumbs={[{ label: 'Settings', to: '/settings' }, { label: 'Webhooks', to: '/settings/webhooks' }]} current={w?.name}
        icon={<WebhookIcon size={22} />} title={w?.name ?? '…'} badges={st && <span className={`rounded px-1.5 py-0.5 text-xs font-medium ${st.cls}`}>{st.text}</span>}
        subtitle={w && <span className="font-mono [overflow-wrap:anywhere]">{w.url}</span>}
        actions={w && <span className="hidden gap-2 md:flex">{actions(w.id)}</span>} />
      {w && <div className="-mt-3 mb-5 flex gap-2 md:hidden">{actions(w.id)}</div>}
      <FormError error={test.error} />

      {fresh && (
        <section className="card mb-6 space-y-3 border-emerald-200 p-5" aria-label="Webhook created">
          <p className="text-sm font-medium text-emerald-800">Webhook created. Give its signing secret to the receiver so it can check each request came from here.</p>
          <div className="flex flex-wrap items-stretch gap-2">
            <code className="min-w-0 flex-1 select-all rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-2 font-mono text-sm [overflow-wrap:anywhere]" data-testid="webhook-secret">{fresh}</code>
            <CopyButton text={fresh} />
          </div>
        </section>
      )}

      {w?.disabled_at && (
        <p className="mb-6 flex items-start gap-2 rounded-lg bg-red-50 px-4 py-3 text-sm text-red-800" role="status">
          <TriangleAlert size={16} className="mt-0.5 shrink-0" />
          <span>Turned off on {fmtDateTime(w.disabled_at)} because every delivery failed for 3 days. Fix the receiver, then turn it on in <Link className="font-medium underline" to={`/settings/webhooks/${w.id}/edit`}>Edit</Link>.</span>
        </p>
      )}
      {w && !w.disabled_at && w.failing_since && (
        <p className="mb-6 flex items-start gap-2 rounded-lg bg-amber-50 px-4 py-3 text-sm text-amber-900" role="status">
          <TriangleAlert size={16} className="mt-0.5 shrink-0" />
          <span>Deliveries have been failing since {fmtDateTime(w.failing_since)}. If none gets through for 3 days, it is turned off.</span>
        </p>
      )}

      {w && (
        <div className="mb-6 grid gap-6 md:grid-cols-2">
          <section className="card space-y-2 p-5 text-sm" aria-labelledby="wh-events">
            <h2 id="wh-events" className="font-semibold">Sends</h2>
            <ul className="space-y-1">
              {w.events.map((e) => <li key={e}>{labels.get(e) ?? e} <code className="text-[11px] text-zinc-500">{e}</code></li>)}
            </ul>
            {w.headers.length > 0 && <p className="pt-1 text-xs text-zinc-500">Extra headers: {w.headers.map((h) => h.name).join(', ')}</p>}
            <p className="pt-1 text-xs text-zinc-500">Added by {w.created_by || 'someone no longer here'} on {fmtDateTime(w.created_at, { dateStyle: 'medium' })}.</p>
          </section>

          <section className="card space-y-3 p-5 text-sm" aria-labelledby="wh-secret">
            <h2 id="wh-secret" className="font-semibold">Signing secret</h2>
            <div className="flex flex-wrap items-stretch gap-2">
              <code className="min-w-0 flex-1 rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-2 font-mono text-xs [overflow-wrap:anywhere]" data-testid="secret-value">{shown && sec ? sec : 'whsec_••••••••••••••••'}</code>
              {shown && sec
                ? <><CopyButton text={sec} /><button type="button" className="btn-ghost border border-zinc-200" onClick={() => setShown(false)} aria-label="Hide secret"><EyeOff size={15} /></button></>
                : <button type="button" className="btn-ghost border border-zinc-200" disabled={reveal.isPending} onClick={() => (sec ? setShown(true) : reveal.mutate())}><Eye size={15} />Show</button>}
            </div>
            <p className="text-xs text-zinc-500">
              Each request has <code>X-Workdesk-Timestamp</code> and <code>X-Workdesk-Signature: sha256=…</code>, the HMAC-SHA256 of <code>timestamp.body</code> with this secret. Refuse requests that do not match or are more than five minutes old.
            </p>
            <ConfirmButton className="btn-ghost border border-zinc-200" disabled={rotate.isPending} confirmLabel="Click again: the old secret stops working" onConfirm={() => rotate.mutate()}><RotateCw size={15} />Make a new secret</ConfirmButton>
            <FormError error={reveal.error ?? rotate.error} />
          </section>
        </div>
      )}

      <section aria-labelledby="wh-log">
        <div className="mb-3 flex flex-wrap items-center gap-3">
          <h2 id="wh-log" className="text-sm font-semibold">Deliveries</h2>
          <div className="ml-auto flex gap-1" role="tablist" aria-label="Show deliveries">
            {FILTERS.map(([v, l]) => (
              <button key={v} type="button" role="tab" aria-selected={filter === v} onClick={() => setFilter(v)}
                className={`rounded-md px-2.5 py-1 text-xs font-medium ${filter === v ? 'bg-zinc-900 text-white' : 'text-zinc-600 hover:bg-zinc-100'}`}>{l}</button>
            ))}
          </div>
        </div>
        <FormError error={log.error} />
        {log.isPending && <p className="text-sm text-zinc-500">Loading…</p>}
        {!log.isPending && items.length === 0 && (
          <p className="rounded-xl border border-dashed border-zinc-300 px-4 py-5 text-sm text-zinc-500">
            {filter ? 'Nothing here.' : 'Nothing sent yet. Use Send test to check the receiver.'}
          </p>
        )}
        {items.length > 0 && (
          <ul className="card divide-y divide-zinc-100 overflow-hidden" aria-label="Deliveries">
            {items.map((d) => <DeliveryRow key={d.id} d={d} hookId={hookId!} />)}
          </ul>
        )}
        {log.hasNextPage && <button type="button" className="btn-ghost mt-3 border border-zinc-200" disabled={log.isFetchingNextPage} onClick={() => log.fetchNextPage()}>{log.isFetchingNextPage ? 'Loading…' : 'Show older'}</button>}
        <p className="mt-3 text-xs text-zinc-500">Kept for 30 days. A failed delivery is tried again after 1 minute, 5 minutes, 30 minutes, 2 hours and 8 hours.</p>
      </section>
    </div>
  )
}
