import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Check, ChevronLeft, ChevronRight, MailCheck, RotateCcw } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Link, useParams } from 'react-router-dom'
import { FormError } from '../../../auth/AuthLayout'
import { patch } from '../../../lib/api'
import type { MailboxNotice } from '../../../lib/types'
import { NOTICE_WHEN, useNotices } from './NoticesList'

interface Draft { enabled: boolean; subject: string; body: string; mailboxes: MailboxNotice[] }

const SAMPLE = {
  '{{ticket.id}}': '1042', '{{ticket.subject}}': 'Cannot sign in to the portal', '{{requester.name}}': 'Ravi Kumar',
  '{{requester.first_name}}': 'Ravi', '{{requester.email}}': 'ravi@example.com', '{{org.name}}': 'Your company',
} as Record<string, string>

const fill = (t: string, vals: Record<string, string>) => t.replace(/\{\{\s*[\w.]+\s*\}\}/g, (m) => vals[m.replace(/\s+/g, '')] ?? m)
const unknownVars = (t: string, vars: Record<string, string>) =>
  [...new Set((t.match(/\{\{[^}]*\}\}/g) ?? []).map((m) => m.replace(/\s+/g, '')).filter((m) => !(m in vars)))]

function problemsOf(subject: string, body: string, vars: Record<string, string>, who = '') {
  const p: string[] = []
  const pre = who ? `${who}: ` : ''
  if (!subject.trim()) p.push(`${pre}Subject is empty.`)
  if (!body.trim()) p.push(`${pre}Email text is empty.`)
  const bad = unknownVars(subject + ' ' + body, vars)
  if (bad.length) p.push(`${pre}Unknown placeholder ${bad.join(', ')}.`)
  return p
}

function Section({ title, hint, children }: { title: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <section className="space-y-3">
      <div><h2 className="text-sm font-semibold">{title}</h2>{hint && <p className="mt-0.5 text-xs text-zinc-500">{hint}</p>}</div>
      {children}
    </section>
  )
}

type Field = HTMLInputElement | HTMLTextAreaElement

export function NoticeEditor() {
  const { event = '' } = useParams()
  const qc = useQueryClient()
  const q = useNotices()
  const existing = q.data?.items.find((n) => n.event === event)
  const vars = q.data?.vars ?? {}
  const [d, setD] = useState<Draft | null>(null)
  const [saved, setSaved] = useState(false)
  const [previewMb, setPreviewMb] = useState(0)
  // Placeholder chips insert into the field that last had focus.
  const target = useRef<{ el: Field; apply: (v: string) => void } | null>(null)

  useEffect(() => {
    if (existing && !d) setD({ enabled: existing.enabled, subject: existing.subject, body: existing.body, mailboxes: existing.mailboxes.map((m) => ({ ...m })) })
  }, [existing, d])

  const save = useMutation({
    mutationFn: (x: Draft) => patch(`/api/customer-notifications/${event}`, x),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ['customer-notifications'] }); setSaved(true); setTimeout(() => setSaved(false), 2500) },
  })

  if (q.isPending) return <div className="p-8 text-sm text-zinc-500">Loading…</div>
  if (!existing) return <div className="p-8 text-sm">There is no such notification. <Link to="/settings/customer-notifications" className="text-brand-600">Back to customer notifications</Link></div>
  if (!d) return null

  const set = (p: Partial<Draft>) => setD({ ...d, ...p })
  const setMb = (id: number, p: Partial<MailboxNotice>) => set({ mailboxes: d.mailboxes.map((m) => (m.mailbox_id === id ? { ...m, ...p } : m)) })
  const track = (apply: (v: string) => void) => ({ onFocus: (e: { currentTarget: Field }) => { target.current = { el: e.currentTarget, apply } } })
  const insert = (v: string) => {
    const t = target.current
    if (!t || !document.body.contains(t.el)) return
    const { el } = t
    const start = el.selectionStart ?? el.value.length
    const end = el.selectionEnd ?? start
    t.apply(el.value.slice(0, start) + v + el.value.slice(end))
    requestAnimationFrame(() => { el.focus(); el.setSelectionRange(start + v.length, start + v.length) })
  }

  const problems = [
    ...problemsOf(d.subject, d.body, vars),
    ...d.mailboxes.filter((m) => m.mode === 'custom').flatMap((m) => problemsOf(m.subject, m.body, vars, m.name || m.email)),
  ]
  const dirty = JSON.stringify(d) !== JSON.stringify({ enabled: existing.enabled, subject: existing.subject, body: existing.body, mailboxes: existing.mailboxes })
  const submit = (e: FormEvent) => { e.preventDefault(); if (!problems.length) save.mutate(d) }

  const pmb = d.mailboxes.find((m) => m.mailbox_id === previewMb) ?? d.mailboxes[0]
  const pmode = pmb?.mode ?? 'default'
  const psub = pmode === 'custom' ? pmb!.subject : d.subject
  const pbody = pmode === 'custom' ? pmb!.body : d.body
  const sample = { ...SAMPLE, '{{mailbox.name}}': pmb?.name || pmb?.email || 'Support', '{{mailbox.email}}': pmb?.email ?? 'support@example.com' }

  return (
    <div className="mx-auto max-w-5xl px-4 py-5 md:px-8 md:py-8">
      <nav className="mb-4 flex items-center gap-1 text-sm text-zinc-500" aria-label="Breadcrumb">
        <Link to="/settings" className="hover:text-zinc-900">Settings</Link><ChevronRight size={14} className="text-zinc-300" />
        <Link to="/settings/customer-notifications" className="flex items-center gap-0.5 hover:text-zinc-900"><ChevronLeft size={14} className="sm:hidden" />Customer notifications</Link>
        <ChevronRight size={14} className="hidden text-zinc-300 sm:block" /><span className="hidden truncate text-zinc-700 sm:inline">{existing.label}</span>
      </nav>
      <header className="mb-6 flex items-start gap-4">
        <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-brand-50 text-brand-600"><MailCheck size={22} /></span>
        <div className="min-w-0">
          <h1 className="flex flex-wrap items-center gap-2 text-xl font-semibold tracking-tight">{existing.label}
            <span className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${existing.enabled ? 'bg-emerald-50 text-emerald-700' : 'bg-zinc-100 text-zinc-500'}`}>{existing.enabled ? 'On' : 'Off'}</span></h1>
          <p className="mt-1 text-sm text-zinc-500">{NOTICE_WHEN[event]}. Sent from the ticket’s mailbox, in the same email thread, so the customer’s reply lands on the ticket.</p>
        </div>
      </header>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1fr)_19rem]">
        <form onSubmit={submit} className="card space-y-8 p-5 md:p-6" aria-label="Notification">
          <Section title="Default email" hint="Every mailbox sends this unless you give it its own below.">
            <div>
              <label className="label" htmlFor="nt-subject">Subject</label>
              <input id="nt-subject" className="input" maxLength={300} value={d.subject} onChange={(e) => set({ subject: e.target.value })} {...track((v) => set({ subject: v }))} />
            </div>
            <div>
              <label className="label" htmlFor="nt-body">Email text</label>
              <textarea id="nt-body" className="input min-h-56 font-[inherit] leading-relaxed" value={d.body} onChange={(e) => set({ body: e.target.value })} {...track((v) => set({ body: v }))} />
            </div>
            <div>
              <p className="label">Insert a placeholder <span className="font-normal text-zinc-400">(into the field you were last typing in)</span></p>
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="Placeholders">
                {Object.entries(vars).sort(([a], [b]) => a.localeCompare(b)).map(([k, label]) => (
                  <button key={k} type="button" className="rounded-full border border-zinc-200 bg-white px-2 py-0.5 text-xs text-zinc-700 hover:border-brand-300 hover:bg-brand-50"
                    onMouseDown={(e) => e.preventDefault()} onClick={() => insert(k)} title={k}>{label}</button>
                ))}
              </div>
            </div>
          </Section>

          <Section title="Mailboxes" hint="Each mailbox can send the default, its own wording (say, for one client) or nothing.">
            <ul className="divide-y divide-zinc-100 rounded-lg border border-zinc-200">
              {d.mailboxes.map((m) => {
                const who = m.name || m.email
                return (
                  <li key={m.mailbox_id} className="p-3" data-mailbox={m.email}>
                    <div className="flex flex-wrap items-center gap-3">
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium">{who}</p>
                        {m.name && <p className="truncate text-xs text-zinc-500">{m.email}</p>}
                      </div>
                      <div role="radiogroup" aria-label={`${who} sends`} className="flex rounded-lg border border-zinc-200 p-0.5 text-xs">
                        {(['default', 'custom', 'off'] as const).map((mode) => (
                          <button key={mode} type="button" role="radio" aria-checked={m.mode === mode}
                            className={`rounded-md px-2.5 py-1 ${m.mode === mode ? (mode === 'off' ? 'bg-zinc-700 text-white' : 'bg-brand-600 text-white') : 'text-zinc-600 hover:bg-zinc-100'}`}
                            onClick={() => setMb(m.mailbox_id, mode === 'custom' && !m.subject && !m.body ? { mode, subject: d.subject, body: d.body } : { mode })}>
                            {mode === 'default' ? 'Default' : mode === 'custom' ? 'Its own' : 'Off'}
                          </button>
                        ))}
                      </div>
                    </div>
                    {m.mode === 'custom' && (
                      <div className="mt-3 space-y-2 rounded-lg bg-zinc-50 p-3">
                        <div>
                          <label className="label" htmlFor={`nt-s-${m.mailbox_id}`}>Subject for {who}</label>
                          <input id={`nt-s-${m.mailbox_id}`} className="input bg-white" maxLength={300} value={m.subject}
                            onChange={(e) => setMb(m.mailbox_id, { subject: e.target.value })} {...track((v) => setMb(m.mailbox_id, { subject: v }))} />
                        </div>
                        <div>
                          <label className="label" htmlFor={`nt-b-${m.mailbox_id}`}>Email text for {who}</label>
                          <textarea id={`nt-b-${m.mailbox_id}`} className="input min-h-40 bg-white leading-relaxed" value={m.body}
                            onChange={(e) => setMb(m.mailbox_id, { body: e.target.value })} {...track((v) => setMb(m.mailbox_id, { body: v }))} />
                        </div>
                        <button type="button" className="flex items-center gap-1 text-xs text-zinc-600 hover:text-zinc-900" onClick={() => setMb(m.mailbox_id, { subject: d.subject, body: d.body })}>
                          <RotateCcw size={12} />Copy the default wording
                        </button>
                      </div>
                    )}
                    {m.mode === 'off' && <p className="mt-1.5 text-xs text-zinc-500">Customers writing to {m.email} get no {existing.label.toLowerCase()} email.</p>}
                  </li>
                )
              })}
              {d.mailboxes.length === 0 && <li className="p-3 text-sm text-zinc-500">No mailbox connected yet.</li>}
            </ul>
          </Section>

          {problems.length > 0 && <ul className="space-y-0.5 text-xs text-red-600" aria-label="Problems">{problems.map((p) => <li key={p}>{p}</li>)}</ul>}
          <FormError error={save.error} />
          <div className="flex flex-wrap items-center gap-3 border-t border-zinc-100 pt-4">
            <button className="btn-primary" disabled={problems.length > 0 || save.isPending || !dirty}>{save.isPending ? 'Saving…' : 'Save changes'}</button>
            <Link to="/settings/customer-notifications" className="btn-ghost">{dirty ? 'Cancel' : 'Back'}</Link>
            {saved && <span className="flex items-center gap-1 text-sm text-emerald-700" role="status"><Check size={14} />Saved</span>}
            {dirty && !saved && <span className="text-xs text-zinc-500">Unsaved changes</span>}
          </div>
        </form>

        <aside className="space-y-4">
          <section className="card p-4">
            <label className="flex cursor-pointer items-center justify-between gap-3 text-sm">
              <span><span className="block font-medium">Send this email</span><span className="block text-xs text-zinc-500">The master switch: off means no mailbox sends it.</span></span>
              <input type="checkbox" role="switch" className="peer sr-only" checked={d.enabled} onChange={(e) => set({ enabled: e.target.checked })} aria-label="Send this email" />
              <span className="relative h-5 w-9 shrink-0 rounded-full bg-zinc-300 transition-colors after:absolute after:left-0.5 after:top-0.5 after:h-4 after:w-4 after:rounded-full after:bg-white after:shadow after:transition-transform peer-checked:bg-brand-600 peer-checked:after:translate-x-4" />
            </label>
            {d.enabled !== existing.enabled && <p className="mt-2 text-xs text-amber-700">Save to {d.enabled ? 'turn it on' : 'turn it off'}.</p>}
            <p className="mt-3 border-t border-zinc-100 pt-3 text-xs text-zinc-500">{existing.sent_30d} sent in the last 30 days.</p>
          </section>

          <section className="card overflow-hidden" aria-label="Preview">
            <div className="flex items-center justify-between gap-2 border-b border-zinc-100 px-4 py-2.5">
              <h2 className="text-sm font-semibold">Preview</h2>
              {d.mailboxes.length > 1 && (
                <select className="input w-auto max-w-[10rem] py-1 text-xs" aria-label="Preview for mailbox" value={pmb?.mailbox_id} onChange={(e) => setPreviewMb(Number(e.target.value))}>
                  {d.mailboxes.map((m) => <option key={m.mailbox_id} value={m.mailbox_id}>{m.name || m.email}</option>)}
                </select>
              )}
            </div>
            {pmode === 'off' ? (
              <p className="px-4 py-4 text-xs text-zinc-500">{pmb?.email} sends nothing for this event.</p>
            ) : (
              <div className="space-y-2 px-4 py-3 text-xs">
                {!d.enabled && <p className="rounded bg-amber-50 px-2 py-1 text-amber-800">Not sent while the switch is off. This is how it will look.</p>}
                <p className="text-zinc-500">From <span className="text-zinc-800">{sample['{{mailbox.name}}']} &lt;{sample['{{mailbox.email}}']}&gt;</span></p>
                <p className="text-zinc-500">To <span className="text-zinc-800">Ravi Kumar &lt;ravi@example.com&gt;</span></p>
                <p className="font-medium text-zinc-900" data-testid="preview-subject">{fill(psub, sample)}</p>
                <p className="whitespace-pre-wrap leading-relaxed text-zinc-700" data-testid="preview-body">{fill(pbody, sample)}</p>
              </div>
            )}
          </section>

          <section className="rounded-xl bg-zinc-50 p-4 text-xs leading-relaxed text-zinc-600">
            <h2 className="mb-1.5 text-sm font-semibold text-zinc-800">Never sent</h2>
            <ul className="list-disc space-y-1 pl-4">
              <li>To an address that bounced, until someone marks it fixed.</li>
              <li>For spam, and for automated mail (newsletters, auto-replies, bounces).</li>
              {event === 'ack' && <li>For old mail brought in when a mailbox is first connected.</li>}
              {event !== 'ack' && <li>If the ticket was reopened before the email went out.</li>}
              {event !== 'ack' && <li>When a rule or group auto-resolve changes the status.</li>}
              <li>To one of your own mailboxes.</li>
            </ul>
            <p className="mt-2">It never counts as a first response for SLA.</p>
          </section>
        </aside>
      </div>
    </div>
  )
}
