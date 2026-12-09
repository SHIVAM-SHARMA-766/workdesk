import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Check, ChevronDown, Clock, Copy, History, Info, Link2, Mail, UserPlus, UserRound } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { FormError } from '../../auth/AuthLayout'
import { LinkedItems } from '../../components/LinkedItems'
import { TimePanel } from '../../components/Timer'
import { get, post } from '../../lib/api'
import { fullTime, initials } from '../../lib/format'
import type { Ticket } from '../../lib/types'
import { STATUS_LABEL } from './shared'

const TAB_LABEL: Record<string, string> = { updates: 'Updates', promotions: 'Promotions', social: 'Social', forums: 'Forums' }

// A titled section that folds; the open/closed choice is remembered per section.
function Fold({ id, icon, title, extra, children, defaultOpen = true }: { id: string; icon: ReactNode; title: string; extra?: ReactNode; children: ReactNode; defaultOpen?: boolean }) {
  const key = `wd.ticket.fold.${id}`
  const [open, setOpen] = useState(() => { const v = localStorage.getItem(key); return v === null ? defaultOpen : v === '1' })
  const toggle = () => setOpen((o) => { localStorage.setItem(key, o ? '0' : '1'); return !o })
  return (
    <section className="border-b border-zinc-200 dark:border-zinc-800" aria-label={title}>
      <div className="flex items-center gap-2 px-4 py-3">
        <button className="flex min-w-0 flex-1 items-center gap-2 text-left text-sm font-medium" onClick={toggle} aria-expanded={open}>
          <span className="text-zinc-400">{icon}</span><span className="truncate">{title}</span>
        </button>
        {extra}
        <button className="p-0.5 text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200" onClick={toggle} aria-label={open ? `Fold ${title}` : `Open ${title}`}>
          <ChevronDown size={15} className={`transition-transform ${open ? 'rotate-180' : ''}`} />
        </button>
      </div>
      {open && <div className="px-4 pb-4">{children}</div>}
    </section>
  )
}

// Right-hand column of the ticket page: who wrote in, their other tickets,
// time, links and where the mail came from.
export function TicketContext({ t, leave, onNavigate }: { t: Ticket; leave: (run: () => void) => void; onNavigate: (to: string) => void }) {
  const qc = useQueryClient()
  const [copied, setCopied] = useState(false)
  const contact = useQuery({
    queryKey: ['contact-by-email', t.requester_email],
    queryFn: () => get<{ contact: { id: number; name: string } | null }>(`/api/contacts/by-email?email=${encodeURIComponent(t.requester_email)}`).then((r) => r.contact),
    enabled: !!t.requester_email,
  })
  const toContact = useMutation({
    mutationFn: () => post<{ contact: { id: number } }>(`/api/tickets/${t.id}/contact`),
    onSuccess: (r) => { qc.invalidateQueries({ queryKey: ['contact-by-email'] }); onNavigate(`/contacts/people?contact=${r.contact.id}`) },
  })
  // Their other tickets, newest activity first.
  const history = useQuery({
    queryKey: ['tickets', 'requester', t.requester_email],
    queryFn: () => get<{ items: Ticket[]; next_cursor?: string }>(`/api/tickets?view=all&limit=6&q=${encodeURIComponent(t.requester_email)}`),
    enabled: !!t.requester_email,
  })
  const others = (history.data?.items ?? []).filter((x) => x.id !== t.id && x.requester_email.toLowerCase() === t.requester_email.toLowerCase()).slice(0, 5)
  const copy = async () => { await navigator.clipboard.writeText(t.requester_email); setCopied(true); setTimeout(() => setCopied(false), 1500) }

  return (
    <div className="text-sm">
      <Fold id="contact" icon={<UserRound size={15} />} title="Contact info">
        <div className="flex items-start gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-brand-50 text-xs font-semibold text-brand-700 dark:bg-brand-500/15 dark:text-brand-50">{initials(t.requester_name, t.requester_email)}</span>
          <div className="min-w-0">
            <p className="font-medium text-brand-700 dark:text-brand-50">{t.requester_name || t.requester_email.split('@')[0]}</p>
            <p className="text-xs text-zinc-500">{t.requester_email.split('@')[1]}</p>
          </div>
        </div>
        <p className="label mt-3">Email</p>
        <div className="flex items-start gap-1.5">
          <span className="min-w-0 flex-1 break-all font-medium">{t.requester_email}</span>
          <button className="shrink-0 rounded p-1 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 dark:hover:bg-zinc-800" onClick={copy} aria-label="Copy email address" title="Copy">
            {copied ? <Check size={13} className="text-emerald-600" /> : <Copy size={13} />}
          </button>
        </div>
        <div className="mt-3 flex flex-wrap gap-x-3 gap-y-1">
          {contact.data
            ? <button className="flex items-center gap-1 text-brand-600 hover:underline" onClick={() => leave(() => onNavigate(`/contacts/people?contact=${contact.data!.id}`))}><UserRound size={13} />Open contact</button>
            : <button className="flex items-center gap-1 text-brand-600 hover:underline disabled:opacity-50" disabled={toContact.isPending} onClick={() => leave(() => toContact.mutate())}><UserPlus size={13} />Save as contact</button>}
        </div>
        <FormError error={toContact.error} />
      </Fold>

      <Fold id="timeline" icon={<History size={15} />} title="Recent timeline">
        {history.isPending && <p className="text-xs text-zinc-500">Loading…</p>}
        {history.data && others.length === 0 && <p className="text-xs text-zinc-500">This is their first ticket.</p>}
        <ol className="space-y-3">
          {others.map((x) => (
            <li key={x.id} className="flex gap-2.5">
              <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-zinc-100 text-zinc-500 dark:bg-zinc-800"><Mail size={12} /></span>
              <div className="min-w-0">
                <button className="line-clamp-2 text-left hover:text-brand-600 hover:underline" onClick={() => leave(() => onNavigate(`/tickets/${x.id}`))}>{x.subject || '(no subject)'}</button>
                <p className="text-xs text-zinc-500">#{x.id} · {fullTime(x.created_at)}</p>
                <p className="text-xs text-zinc-500">Status: {STATUS_LABEL[x.status]}</p>
              </div>
            </li>
          ))}
        </ol>
        {others.length > 0 && (
          <button className="mt-3 text-xs text-brand-600 hover:underline" onClick={() => leave(() => onNavigate(`/tickets?view=all&q=${encodeURIComponent(t.requester_email)}`))}>
            View all their tickets
          </button>
        )}
      </Fold>

      <Fold id="time" icon={<Clock size={15} />} title="Time logs" defaultOpen={false}><TimePanel type="ticket" id={t.id} /></Fold>
      <Fold id="linked" icon={<Link2 size={15} />} title="Linked items" defaultOpen={false}><LinkedItems type="ticket" id={t.id} /></Fold>
      <Fold id="info" icon={<Info size={15} />} title="Ticket info" defaultOpen={false}>
        <dl className="space-y-1.5 text-xs">
          <div className="flex justify-between gap-2"><dt className="text-zinc-500">Received in</dt><dd className="truncate" style={{ color: t.mailbox_color }}>{t.mailbox_email}</dd></div>
          {t.category && <div className="flex justify-between gap-2"><dt className="text-zinc-500">Gmail tab</dt><dd>{TAB_LABEL[t.category] ?? t.category}</dd></div>}
          <div className="flex justify-between gap-2"><dt className="text-zinc-500">Created</dt><dd>{fullTime(t.created_at)}</dd></div>
          <div className="flex justify-between gap-2"><dt className="text-zinc-500">Last activity</dt><dd>{fullTime(t.last_message_at)}</dd></div>
          <div className="flex justify-between gap-2"><dt className="text-zinc-500">Messages</dt><dd>{t.message_count}</dd></div>
          <div className="flex justify-between gap-2"><dt className="text-zinc-500">Ticket</dt><dd><Link to={`/tickets/${t.id}`} className="font-mono">#{t.id}</Link></dd></div>
        </dl>
      </Fold>
    </div>
  )
}
