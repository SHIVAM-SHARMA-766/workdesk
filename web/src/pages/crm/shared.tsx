import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Mail, MessageSquare, Phone, StickyNote, Users, X, Calendar as CalIcon } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { FormError } from '../../auth/AuthLayout'
import { del, post } from '../../lib/api'
import { fullTime } from '../../lib/format'
import type { AppStatus, TimelineItem } from '../../lib/types'

export const STATUS_LABEL: Record<AppStatus, string> = {
  wishlist: 'Wishlist', applied: 'Applied', screening: 'Screening', interviewing: 'Interviewing', offer: 'Offer',
  accepted: 'Accepted', rejected: 'Rejected', withdrawn: 'Withdrawn',
}
export const STATUS_CLASS: Record<AppStatus, string> = {
  wishlist: 'bg-zinc-100 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300',
  applied: 'bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-200',
  screening: 'bg-indigo-100 text-indigo-800 dark:bg-indigo-950 dark:text-indigo-200',
  interviewing: 'bg-violet-100 text-violet-800 dark:bg-violet-950 dark:text-violet-200',
  offer: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200',
  accepted: 'bg-emerald-600 text-white',
  rejected: 'bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300',
  withdrawn: 'bg-zinc-200 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400',
}

export function StatusBadge({ s }: { s: AppStatus }) {
  return <span className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${STATUS_CLASS[s]}`}>{STATUS_LABEL[s]}</span>
}

export function Drawer({ title, onClose, children, actions }: { title: React.ReactNode; onClose: () => void; children: React.ReactNode; actions?: React.ReactNode }) {
  return (
    <div className="fixed inset-0 z-40 flex justify-end bg-black/20" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <aside className="flex h-full w-full max-w-2xl flex-col bg-white shadow-2xl dark:bg-zinc-950">
        <div className="flex items-center gap-2 border-b border-zinc-200 px-5 py-3 dark:border-zinc-800">
          <div className="min-w-0 flex-1">{title}</div>
          {actions}
          <button className="btn-ghost p-1.5" onClick={onClose} aria-label="Close"><X size={16} /></button>
        </div>
        <div className="flex-1 overflow-y-auto px-5 py-4">{children}</div>
      </aside>
    </div>
  )
}

export function Section({ title, children, right }: { title: string; children: React.ReactNode; right?: React.ReactNode }) {
  return (
    <section className="mt-6">
      <div className="mb-2 flex items-center justify-between">
        <h3 className="text-xs font-semibold uppercase tracking-wide text-zinc-500">{title}</h3>
        {right}
      </div>
      {children}
    </section>
  )
}

// Text input that saves on blur when the value changed.
export function Field({ label, value, onSave, type = 'text', placeholder, multiline, list }: {
  label: string; value: string; onSave: (v: string) => void; type?: string; placeholder?: string; multiline?: boolean; list?: string
}) {
  const common = {
    className: `input py-1.5 ${multiline ? 'min-h-24' : ''}`, defaultValue: value, placeholder,
    onBlur: (e: React.FocusEvent<HTMLInputElement | HTMLTextAreaElement>) => { if (e.target.value !== value) onSave(e.target.value) },
  }
  return (
    <label className="block">
      <span className="label">{label}</span>
      {multiline ? <textarea key={value} {...common} /> : <input key={value} type={type} list={list} {...common}
        onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }} />}
    </label>
  )
}

const KIND_ICON = { note: StickyNote, call: Phone, meeting: Users, message: MessageSquare, email_in: Mail, email_out: Mail, round: CalIcon }
const KIND_LABEL = { note: 'Note', call: 'Call', meeting: 'Meeting', message: 'Message', email_in: 'Email received', email_out: 'Email sent', round: 'Interview' }

export function Timeline({ items, target, onChange }: {
  items: TimelineItem[]; target: { contact_id?: number; company_id?: number; application_id?: number }; onChange: () => void
}) {
  const qc = useQueryClient()
  const [kind, setKind] = useState<'note' | 'call' | 'meeting' | 'message'>('note')
  const [body, setBody] = useState('')
  const add = useMutation({ mutationFn: () => post('/api/interactions', { ...target, kind, body }), onSuccess: () => { setBody(''); onChange() } })
  const remove = useMutation({ mutationFn: (id: number) => del(`/api/interactions/${id}`), onSuccess: () => { onChange(); qc.invalidateQueries({ queryKey: ['crm-upcoming'] }) } })
  const submit = (e: FormEvent) => { e.preventDefault(); if (body.trim()) add.mutate() }
  return (
    <div>
      <form onSubmit={submit} className="mb-3 flex gap-2">
        <select className="input w-28 py-1.5" value={kind} onChange={(e) => setKind(e.target.value as typeof kind)} aria-label="Entry type">
          <option value="note">Note</option><option value="call">Call</option><option value="meeting">Meeting</option><option value="message">Message</option>
        </select>
        <input className="input py-1.5" placeholder="What happened?" value={body} onChange={(e) => setBody(e.target.value)} />
        <button className="btn-primary py-1.5" disabled={add.isPending || !body.trim()}>Add</button>
      </form>
      <FormError error={add.error} />
      {items.length === 0 && <p className="text-sm text-zinc-400">Nothing yet. Emails with this person appear here automatically.</p>}
      <ol className="relative space-y-3 border-l border-zinc-200 pl-4 dark:border-zinc-800">
        {items.map((t, i) => {
          const Icon = KIND_ICON[t.kind]
          return (
            <li key={`${t.kind}-${t.ref_id}-${i}`} className="group relative">
              <span className="absolute -left-[25px] top-0.5 flex h-4 w-4 items-center justify-center rounded-full bg-white text-zinc-400 dark:bg-zinc-950"><Icon size={12} /></span>
              <p className="text-xs text-zinc-500">{KIND_LABEL[t.kind]} · {fullTime(t.at)}
                {t.editable && t.ref_id && <button className="ml-2 hidden text-red-600 group-hover:inline" onClick={() => remove.mutate(t.ref_id!)}>delete</button>}
              </p>
              {t.title && (t.href ? <Link to={t.href} className="text-sm font-medium text-brand-600 hover:underline">{t.title}</Link> : <p className="text-sm font-medium">{t.title}</p>)}
              {t.body && <p className="whitespace-pre-wrap text-sm text-zinc-700 dark:text-zinc-300">{t.body}</p>}
            </li>
          )
        })}
      </ol>
    </div>
  )
}

export const money = (n: number, cur = 'INR') =>
  new Intl.NumberFormat(cur === 'INR' ? 'en-IN' : undefined, { style: 'currency', currency: cur, maximumFractionDigits: 0 }).format(n)

export const toLocalInput = (iso: string | null) => {
  if (!iso) return ''
  const d = new Date(iso)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`
}
