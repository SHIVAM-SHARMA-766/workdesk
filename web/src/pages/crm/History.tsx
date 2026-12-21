import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowDownLeft, ArrowUpRight, ChevronDown, ChevronUp, MessageSquare, Phone, Search, StickyNote, Users, X } from 'lucide-react'
import { useDeferredValue, useState, type FormEvent } from 'react'
import { Link } from 'react-router-dom'
import { FormError } from '../../auth/AuthLayout'
import { ConfirmButton } from '../../components/ConfirmButton'
import { del, get, patch, post } from '../../lib/api'
import { useAccess } from '../../lib/access'
import { ago, fmtDate, fmtNum, fullTime } from '../../lib/format'
import type { HistoryItem, HistoryPage } from '../../lib/types'
import { MailFrame } from '../tickets/Conversation'
import { StatusPill } from '../tickets/shared'

const LOG_ICON = { note: StickyNote, call: Phone, meeting: Users, message: MessageSquare }
const LOG_LABEL = { note: 'Note', call: 'Call', meeting: 'Meeting', message: 'Message' }
type Tab = '' | 'in' | 'out' | 'log'

// Communication history of a contact or company: every email with them
// (on tickets you can open) and what was logged by hand, newest first.
export function History({ base, target }: { base: string; target: { contact_id?: number; company_id?: number } }) {
  const qc = useQueryClient()
  const { can } = useAccess()
  const [tab, setTab] = useState<Tab>('')
  const [q, setQ] = useState('')
  const term = useDeferredValue(q.trim())
  const key = ['history', base, tab, term]
  const list = useInfiniteQuery({
    queryKey: key,
    queryFn: ({ pageParam }) => {
      const sp = new URLSearchParams({ limit: '30' })
      if (tab) sp.set('type', tab)
      if (term) sp.set('q', term)
      if (pageParam) sp.set('before', pageParam)
      return get<HistoryPage>(`${base}/history?${sp}`)
    },
    initialPageParam: '',
    getNextPageParam: (last) => last.next || undefined,
    placeholderData: (prev) => prev,
  })
  const refresh = () => qc.invalidateQueries({ queryKey: ['history', base] })
  const first = list.data?.pages[0]
  const items = list.data?.pages.flatMap((p) => p.items) ?? []
  const mail = first?.mail
  const tabs: [Tab, string, number | undefined][] = [
    ['', 'All', undefined],
    ...(can('tickets') ? [['in', 'Received', mail?.received], ['out', 'Sent', mail?.sent]] as [Tab, string, number][] : []),
    ['log', 'Notes & calls', first?.logged],
  ]

  return (
    <div className="space-y-4">
      {mail && (mail.received > 0 || mail.sent > 0) && (
        <dl className="grid grid-cols-2 gap-3 rounded-lg bg-zinc-50 p-3 text-sm sm:grid-cols-4" aria-label="Email summary">
          <div><dt className="text-xs text-zinc-500">Emails</dt><dd className="font-medium">{fmtNum(mail.received)} in · {fmtNum(mail.sent)} out</dd></div>
          <div><dt className="text-xs text-zinc-500">Tickets</dt><dd className="font-medium">{fmtNum(mail.tickets)}</dd></div>
          <div><dt className="text-xs text-zinc-500">First email</dt><dd className="font-medium">{mail.first ? fmtDate(mail.first) : '—'}</dd></div>
          <div><dt className="text-xs text-zinc-500">Last email</dt><dd className="font-medium" title={mail.last ? fullTime(mail.last) : undefined}>{mail.last ? ago(mail.last) : '—'}</dd></div>
        </dl>
      )}
      <LogForm target={target} onAdded={refresh} />
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex rounded-md bg-zinc-100 p-0.5 text-xs" role="tablist" aria-label="Show">
          {tabs.map(([k, label, n]) => (
            <button key={k || 'all'} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)}
              className={`rounded px-2.5 py-1 ${tab === k ? 'bg-white font-medium shadow-sm' : 'text-zinc-600 hover:text-zinc-900'}`}>
              {label}{n !== undefined && <span className="ml-1 text-zinc-400">{fmtNum(n)}</span>}
            </button>
          ))}
        </div>
        <div className="relative w-full min-w-0 sm:w-auto sm:max-w-xs sm:flex-1">
          <Search size={14} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-zinc-400" />
          <input className="input py-1 pl-8 pr-8 text-sm" placeholder="Search history" aria-label="Search history" value={q}
            onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape') setQ('') }} />
          {q && <button type="button" className="absolute right-2 top-1/2 -translate-y-1/2 text-zinc-400 hover:text-zinc-700" aria-label="Clear search" onClick={() => setQ('')}><X size={14} /></button>}
        </div>
      </div>

      {list.isPending && <p className="text-sm text-zinc-500">Loading…</p>}
      <FormError error={list.error} />
      {list.data && items.length === 0 && (
        <p className="py-4 text-center text-sm text-zinc-500">
          {term ? `Nothing matches “${term}”.` : tab === 'log' ? 'Nothing logged yet. Add a note, call or meeting above.' : tab ? 'No emails here yet.' : 'Nothing yet. Emails with them show up here by themselves.'}
        </p>
      )}
      {items.length > 0 && (
        <ol className={`relative space-y-4 border-l border-zinc-200 pl-5 ${list.isPlaceholderData ? 'opacity-60' : ''}`} aria-label="Communication history">
          {items.map((it) => <Entry key={`${it.mail ? 'm' : 'i'}${it.id}`} it={it} onRemoved={refresh} />)}
        </ol>
      )}
      {list.hasNextPage && (
        <button type="button" className="btn-ghost w-full justify-center border border-zinc-200 text-sm" disabled={list.isFetchingNextPage} onClick={() => list.fetchNextPage()}>
          {list.isFetchingNextPage ? 'Loading…' : 'Show older'}
        </button>
      )}
      {first && first.emails.length === 0 && !first.logged && target.company_id && (
        <p className="text-xs text-zinc-500">Emails show here once the company has people with email addresses.</p>
      )}
    </div>
  )
}

function LogForm({ target, onAdded }: { target: { contact_id?: number; company_id?: number }; onAdded: () => void }) {
  const [kind, setKind] = useState<keyof typeof LOG_LABEL>('note')
  const [body, setBody] = useState('')
  const add = useMutation({ mutationFn: () => post('/api/interactions', { ...target, kind, body }), onSuccess: () => { setBody(''); onAdded() } })
  const submit = (e: FormEvent) => { e.preventDefault(); if (body.trim()) add.mutate() }
  return (
    <form onSubmit={submit} aria-label="Log an entry">
      <div className="flex gap-2">
        <select className="input w-28 shrink-0 py-1.5" value={kind} onChange={(e) => setKind(e.target.value as typeof kind)} aria-label="Entry type">
          {Object.entries(LOG_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
        <input className="input min-w-0 py-1.5" placeholder="Log a call, meeting or note…" aria-label="What happened" value={body} onChange={(e) => setBody(e.target.value)} />
        <button className="btn-primary shrink-0 py-1.5" disabled={add.isPending || !body.trim()}>Add</button>
      </div>
      <FormError error={add.error} />
    </form>
  )
}

// A logged note, call, meeting or message: who logged it, edit in place.
function LogEntry({ it, onRemoved, remove }: { it: HistoryItem; onRemoved: () => void; remove: { mutate: () => void; error: unknown } }) {
  const [editing, setEditing] = useState(false)
  const [kind, setKind] = useState(it.kind as keyof typeof LOG_LABEL)
  const [body, setBody] = useState(it.body ?? '')
  const save = useMutation({
    mutationFn: () => patch(`/api/interactions/${it.id}`, { kind, body }),
    onSuccess: () => { setEditing(false); onRemoved() },
  })
  const start = () => { setKind(it.kind as keyof typeof LOG_LABEL); setBody(it.body ?? ''); save.reset(); setEditing(true) }
  const Icon = LOG_ICON[it.kind as keyof typeof LOG_ICON] ?? StickyNote
  const submit = (e: FormEvent) => { e.preventDefault(); if (body.trim()) save.mutate() }
  return (
    <li className="group relative" data-history="log">
      <span className="absolute -left-[29px] top-0 flex h-5 w-5 items-center justify-center rounded-full border border-zinc-200 bg-white text-zinc-500"><Icon size={11} /></span>
      <div className="flex items-start gap-2">
        <p className="min-w-0 flex-1 text-xs text-zinc-500">
          <span className="font-medium text-zinc-700">{LOG_LABEL[it.kind as keyof typeof LOG_LABEL] ?? it.kind}</span> · <span title={fullTime(it.at)}>{fmtDate(it.at)}</span>
          {it.by && <> · {it.by}</>}
          {it.edited && <span title={`Edited ${fullTime(it.edited)}`}> · edited</span>}
        </p>
        {it.editable && !editing && (
          <div className="-my-1 flex items-center opacity-100 lg:opacity-0 lg:group-hover:opacity-100 lg:focus-within:opacity-100">
            <button type="button" className="btn-ghost px-1.5 py-0.5 text-xs text-zinc-500" onClick={start} aria-label="Edit entry">Edit</button>
            <ConfirmButton className="btn-ghost px-1.5 py-0.5 text-xs text-zinc-500" confirmLabel="Delete entry?" ariaLabel="Delete entry" onConfirm={() => remove.mutate()}>Delete</ConfirmButton>
          </div>
        )}
      </div>
      {editing ? (
        <form className="mt-1 space-y-1.5" onSubmit={submit} aria-label="Edit entry">
          <select className="input w-28 py-1 text-sm" value={kind} onChange={(e) => setKind(e.target.value as typeof kind)} aria-label="Entry type">
            {Object.entries(LOG_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
          <textarea className="input min-h-20 py-1.5 text-sm" value={body} onChange={(e) => setBody(e.target.value)} aria-label="What happened" autoFocus
            onKeyDown={(e) => {
              if (e.key === 'Escape') { e.preventDefault(); setEditing(false) }
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); if (body.trim()) save.mutate() }
            }} />
          <div className="flex items-center gap-2">
            <button className="btn-primary py-1 text-xs" disabled={save.isPending || !body.trim()}>{save.isPending ? 'Saving…' : 'Save'}</button>
            <button type="button" className="btn-ghost py-1 text-xs" onClick={() => setEditing(false)}>Cancel</button>
          </div>
          <FormError error={save.error} />
        </form>
      ) : <p className="mt-0.5 whitespace-pre-wrap text-sm text-zinc-800">{it.body}</p>}
      <FormError error={remove.error} />
    </li>
  )
}

function Entry({ it, onRemoved }: { it: HistoryItem; onRemoved: () => void }) {
  const [open, setOpen] = useState(false)
  const remove = useMutation({ mutationFn: () => del(`/api/interactions/${it.id}`), onSuccess: onRemoved })
  const m = it.mail
  if (!m) return <LogEntry it={it} onRemoved={onRemoved} remove={remove} />
  const inbound = m.direction === 'in'
  const to = m.to.map((a) => a.name || a.email).join(', ')
  return (
    <li className="relative" data-history={inbound ? 'in' : 'out'}>
      <span className={`absolute -left-[29px] top-0 flex h-5 w-5 items-center justify-center rounded-full border bg-white ${inbound ? 'border-sky-200 text-sky-600' : 'border-emerald-200 text-emerald-600'}`}>
        {inbound ? <ArrowDownLeft size={11} /> : <ArrowUpRight size={11} />}
      </span>
      <p className="flex flex-wrap items-center gap-x-1.5 text-xs text-zinc-500">
        <span className="font-medium text-zinc-700">{inbound ? 'Received' : 'Sent'}</span>
        <span>·</span><span title={fullTime(it.at)}>{fmtDate(it.at)}</span>
        <span className="hidden sm:inline">· {inbound ? `${m.from_name || m.from_email} → ${m.mailbox}` : `${m.mailbox} → ${to}`}</span>
      </p>
      <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5">
        <Link to={`/tickets/${m.ticket_id}`} className="min-w-0 truncate text-sm font-medium text-zinc-900 hover:text-brand-700 hover:underline">{m.subject || m.ticket_subject}</Link>
        <span className="text-xs text-zinc-400">#{m.ticket_id}</span>
        <StatusPill s={m.ticket_status} />
      </div>
      {!open && m.snippet && <p className="mt-0.5 line-clamp-2 text-sm text-zinc-600">{m.snippet}</p>}
      <button type="button" className="mt-1 inline-flex items-center gap-1 text-xs font-medium text-brand-700 hover:underline" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? <><ChevronUp size={13} />Hide email</> : <><ChevronDown size={13} />Read email</>}
      </button>
      {open && <FullMail id={m.message_id} />}
    </li>
  )
}

function FullMail({ id }: { id: number }) {
  const q = useQuery({ queryKey: ['message-html', id], queryFn: () => get<{ html: string; text: string }>(`/api/messages/${id}/html`), staleTime: 300_000 })
  return (
    <div className="mt-2 overflow-hidden rounded-lg border border-zinc-200 bg-white" aria-label="Email">
      {q.isPending && <p className="px-3 py-4 text-sm text-zinc-500">Loading…</p>}
      <FormError error={q.error} />
      {q.data && (q.data.html ? <MailFrame html={q.data.html} /> : <p className="whitespace-pre-wrap px-4 py-3 text-sm">{q.data.text}</p>)}
    </div>
  )
}
