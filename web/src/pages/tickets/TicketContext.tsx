import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Building2, Check, ChevronDown, Clock, Copy, History, Info, Link2, Mail, MailX, MoreHorizontal, StickyNote, UserPlus, UserRound, X } from 'lucide-react'
import { useAccess } from '../../lib/access'
import { useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { FormError } from '../../auth/AuthLayout'
import { LinkedItems } from '../../components/LinkedItems'
import { TimePanel } from '../../components/Timer'
import { get, patch, post } from '../../lib/api'
import { ago, fullTime, initials } from '../../lib/format'
import type { BouncedAddress, CompanyDetail, Contact, LinkItem, Ticket } from '../../lib/types'
import { NoteBox } from '../crm/NoteBox'
import { useClearBounce } from './Bounced'
import { STATUS_LABEL, STATUS_STYLE } from './shared'

const TAB_LABEL: Record<string, string> = { updates: 'Updates', promotions: 'Promotions', social: 'Social', forums: 'Forums' }

type SectionId = 'contact' | 'notes' | 'timeline' | 'time' | 'linked' | 'info'
// `short` labels the rail button under its icon.
const SECTIONS: { id: SectionId; title: string; short: string; icon: typeof Info }[] = [
  { id: 'contact', title: 'Contact info', short: 'Contact', icon: UserRound },
  { id: 'notes', title: 'Customer notes', short: 'Notes', icon: StickyNote },
  { id: 'timeline', title: 'Recent timeline', short: 'History', icon: History },
  { id: 'time', title: 'Time logs', short: 'Time', icon: Clock },
  { id: 'linked', title: 'Linked items', short: 'Links', icon: Link2 },
  { id: 'info', title: 'Ticket info', short: 'Info', icon: Info },
]
const ACTIVE_KEY = 'wd.ticket.ctx'
const hm = (mins: number) => (mins < 60 ? `${mins}m` : `${Math.floor(mins / 60)}h${mins % 60 ? ` ${mins % 60}m` : ''}`)

// One context section. On phones every header shows (an accordion); from lg
// only the section picked on the rail shows. `summary` sits in the header.
function Fold({ id, icon, title, summary, open, onToggle, children }: { id: SectionId; icon: ReactNode; title: string; summary?: ReactNode; open: boolean; onToggle: () => void; children: ReactNode }) {
  return (
    <section id={`ctx-${id}`} className={`border-b border-zinc-200 ${open ? '' : 'lg:hidden'}`} aria-label={title}>
      {/* Phones: an accordion header. Wide screens: the open section's title bar, with X to fold back to the rail. */}
      <button className="flex w-full items-center gap-2 px-4 py-3 text-left hover:bg-zinc-50 lg:border-b lg:border-zinc-100 lg:py-2.5" onClick={onToggle} aria-expanded={open}>
        <span className={open ? 'text-brand-600' : 'text-zinc-400'}>{icon}</span>
        <span className="min-w-0 flex-1 truncate text-sm font-semibold">{title}</span>
        {summary != null && <span className="shrink-0 rounded-full bg-zinc-100 px-1.5 text-[11px] font-medium text-zinc-600">{summary}</span>}
        <ChevronDown size={15} className={`shrink-0 text-zinc-400 transition-transform lg:hidden ${open ? 'rotate-180' : ''}`} />
        <X size={15} className="hidden shrink-0 text-zinc-400 hover:text-zinc-700 lg:block" aria-hidden />
      </button>
      {open && <div className="px-4 pb-4 lg:pt-3">{children}</div>}
    </section>
  )
}

// Right-hand column of the ticket page: who wrote in, their other tickets,
// time, links and where the mail came from. One section is open at a time:
// tap a rail icon to show it, tap it again to fold the column to the rail.
export function TicketContext({ t, bounced = [], leave, onNavigate }: { t: Ticket; bounced?: BouncedAddress[]; leave: (run: () => void) => void; onNavigate: (to: string) => void }) {
  const { can } = useAccess()
  const qc = useQueryClient()
  const clearBounce = useClearBounce()
  const flag = bounced.find((b) => b.email === t.requester_email.toLowerCase())
  const [copied, setCopied] = useState(false)
  const [picked, setActive] = useState<SectionId | null>(() => {
    const v = localStorage.getItem(ACTIVE_KEY)
    // Unset: open on phones (an accordion) and on wide screens; between, start
    // folded to the rail so the conversation keeps its room.
    if (v === null) return window.matchMedia('(min-width: 1536px), (max-width: 1023px)').matches ? 'contact' : null
    return (SECTIONS.some((x) => x.id === v) ? v as SectionId : null)
  })
  const pick = (id: SectionId) => setActive((cur) => { const next = cur === id ? null : id; localStorage.setItem(ACTIVE_KEY, next ?? ''); return next })

  const contact = useQuery({
    queryKey: ['contact-by-email', t.requester_email],
    queryFn: () => get<{ contact: Contact | null }>(`/api/contacts/by-email?email=${encodeURIComponent(t.requester_email)}`).then((r) => r.contact),
    enabled: !!t.requester_email,
  })
  // Customer notes: the requester's and their company's standing notes.
  const crm = can('contacts')
  const company = useQuery({
    queryKey: ['company', t.company_id],
    queryFn: () => get<CompanyDetail>(`/api/companies/${t.company_id}`).then((r) => r.company),
    enabled: crm && !!t.company_id,
  })
  const notesChanged = () => {
    qc.invalidateQueries({ queryKey: ['contact-by-email'] }); qc.invalidateQueries({ queryKey: ['contact'] })
    qc.invalidateQueries({ queryKey: ['company'] }); qc.invalidateQueries({ queryKey: ['contacts'] }); qc.invalidateQueries({ queryKey: ['companies'] })
  }
  // A requester who is not a contact yet becomes one with their first note.
  const saveContactNotes = async (notes: string) => {
    const id = contact.data?.id ?? (await post<{ contact: { id: number } }>(`/api/tickets/${t.id}/contact`)).contact.id
    await patch(`/api/contacts/${id}`, { notes })
    notesChanged()
  }
  const saveCompanyNotes = async (notes: string) => { await patch(`/api/companies/${t.company_id}`, { notes }); notesChanged() }
  const nNotes = (contact.data?.notes ? 1 : 0) + (t.company_id && company.data?.notes ? 1 : 0)
  const toContact = useMutation({
    mutationFn: () => post<{ contact: { id: number } }>(`/api/tickets/${t.id}/contact`),
    onSuccess: (r) => { qc.invalidateQueries({ queryKey: ['contact-by-email'] }); onNavigate(`/contacts/people/${r.contact.id}`) },
  })
  // Their other tickets, newest activity first.
  const history = useQuery({
    queryKey: ['tickets', 'requester', t.requester_email],
    queryFn: () => get<{ items: Ticket[]; next_cursor?: string; total: number }>(`/api/tickets?view=all&limit=6&q=${encodeURIComponent(t.requester_email)}`),
    enabled: !!t.requester_email,
  })
  const time = useQuery({ queryKey: ['time', 'ticket', t.id], queryFn: () => get<{ items: unknown[]; total_minutes: number }>(`/api/time?entity_type=ticket&entity_id=${t.id}`) })
  const links = useQuery({ queryKey: ['links', 'ticket', t.id], queryFn: () => get<{ items: LinkItem[] }>(`/api/links?type=ticket&id=${t.id}`) })
  const others = (history.data?.items ?? []).filter((x) => x.id !== t.id && x.requester_email.toLowerCase() === t.requester_email.toLowerCase()).slice(0, 5)
  const totalTheirs = history.data ? Math.max(history.data.total, others.length + 1) : undefined
  const copy = async () => { await navigator.clipboard.writeText(t.requester_email); setCopied(true); setTimeout(() => setCopied(false), 1500) }
  const nLinks = links.data?.items.length ?? 0
  const mins = time.data?.total_minutes ?? 0

  const summary: Partial<Record<SectionId, ReactNode>> = {
    notes: contact.isSuccess && (!t.company_id || company.isSuccess) ? (nNotes ? `${nNotes} note${nNotes === 1 ? '' : 's'}` : 'None') : undefined,
    timeline: totalTheirs !== undefined ? `${totalTheirs} ticket${totalTheirs === 1 ? '' : 's'}` : undefined,
    time: time.data ? (mins ? hm(mins) : 'None') : undefined,
    linked: links.data ? (nLinks ? `${nLinks}` : 'None') : undefined,
    info: `#${t.id}`,
  }

  const sections = SECTIONS.filter((x) => x.id !== 'notes' || crm)
  // A remembered section this person cannot see folds the column.
  const active = sections.some((x) => x.id === picked) ? picked : null
  const body: Record<SectionId, ReactNode> = {
    contact: (
      <>
        <div className="flex items-center gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-brand-50 text-xs font-semibold text-brand-700">{initials(t.requester_name, t.requester_email)}</span>
          <div className="min-w-0">
            <p className="truncate font-medium text-zinc-900">{t.requester_name || t.requester_email.split('@')[0]}</p>
            <p className="truncate text-xs text-zinc-500">{t.requester_email.split('@')[1]}{totalTheirs !== undefined && ` · ${totalTheirs} ticket${totalTheirs === 1 ? '' : 's'}`}</p>
          </div>
        </div>
        <dl className="mt-3 space-y-2 rounded-lg bg-zinc-50 p-3 text-xs">
          <div>
            <dt className="text-zinc-500">Email</dt>
            <dd className="mt-0.5 flex items-start gap-1.5">
              <a href={`mailto:${t.requester_email}`} className="min-w-0 flex-1 break-all font-medium text-zinc-800 hover:text-brand-600">{t.requester_email}</a>
              <button className="shrink-0 rounded p-0.5 text-zinc-400 hover:bg-zinc-200 hover:text-zinc-700" onClick={copy} aria-label="Copy email address" title="Copy">
                {copied ? <Check size={13} className="text-emerald-600" /> : <Copy size={13} />}
              </button>
            </dd>
            {flag && (
              <dd className="mt-1.5 rounded-md bg-red-50 px-2 py-1.5 ring-1 ring-red-200" data-testid="contact-bounced">
                <span className="flex items-center gap-1 font-medium text-red-700"><MailX size={12} />Mail to this address bounced</span>
                <span className="mt-0.5 block text-zinc-600">{flag.reason || 'Delivery failed'} · {ago(flag.last_at)}</span>
                <button className="mt-1 flex items-center gap-1 font-medium text-brand-700 hover:underline disabled:opacity-50" disabled={clearBounce.isPending} onClick={() => clearBounce.mutate(flag.email)}>
                  <Check size={12} />Mark as fixed
                </button>
              </dd>
            )}
          </div>
          <div data-testid="ticket-company">
            <dt className="text-zinc-500">Company</dt>
            {t.company_id ? (
              <dd className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                {can('contacts')
                  ? <button className="flex min-w-0 items-center gap-1 font-medium text-zinc-800 hover:text-brand-600" onClick={() => leave(() => onNavigate(`/contacts/companies/${t.company_id}`))}><Building2 size={12} className="shrink-0 text-zinc-400" /><span className="truncate">{t.company_name}</span></button>
                  : <span className="flex min-w-0 items-center gap-1 font-medium text-zinc-800"><Building2 size={12} className="shrink-0 text-zinc-400" /><span className="truncate">{t.company_name}</span></span>}
                <button className="text-brand-700 hover:underline" onClick={() => leave(() => onNavigate(`/tickets?view=all&company=${t.company_id}`))}>All their tickets</button>
              </dd>
            ) : (
              <dd className="mt-0.5 text-zinc-500">
                None{can('contacts') && <> · <button className="text-brand-700 hover:underline" onClick={() => leave(() => onNavigate('/contacts/companies'))}>add @{t.requester_email.split('@')[1]} to a company</button></>}
              </dd>
            )}
          </div>
          <div><dt className="text-zinc-500">Wrote to</dt><dd className="mt-0.5 truncate font-medium" style={{ color: t.mailbox_color }}>{t.mailbox_email}</dd></div>
        </dl>
        <div className="mt-3">
          {contact.data
            ? <button className="flex items-center gap-1 text-xs font-medium text-brand-600 hover:underline" onClick={() => leave(() => onNavigate(`/contacts/people/${contact.data!.id}`))}><UserRound size={13} />Open contact</button>
            : <button className="flex items-center gap-1 text-xs font-medium text-brand-600 hover:underline disabled:opacity-50" disabled={toContact.isPending} onClick={() => leave(() => toContact.mutate())}><UserPlus size={13} />Save as contact</button>}
        </div>
        <FormError error={toContact.error} />
      </>
    ),
    notes: (
      <div className="space-y-4">
        <NoteBox label={`About ${contact.data?.name || t.requester_name || t.requester_email}`} testId="ticket-contact-notes"
          value={contact.data?.notes ?? ''} at={contact.data?.notes_updated_at ?? null} by={contact.data?.notes_updated_by ?? ''} onSave={saveContactNotes}
          placeholder="How they like to be reached, past problems, anything the next agent should know."
          empty={contact.data ? 'Nothing noted yet.' : 'Nothing noted yet. Adding a note saves them as a contact.'} />
        {t.company_id && company.data && (
          <NoteBox label={`About ${company.data.name}`} testId="ticket-company-notes"
            value={company.data.notes} at={company.data.notes_updated_at} by={company.data.notes_updated_by} onSave={saveCompanyNotes}
            placeholder="Plan, renewal, key people, special handling." empty="Nothing noted yet." />
        )}
        <p className="text-[11px] text-zinc-400">Only your team sees these. They show on every ticket from {t.company_id && company.data ? 'this person and company' : 'this person'}.</p>
      </div>
    ),
    timeline: (
      <>
        {history.isPending && <p className="text-xs text-zinc-500">Loading…</p>}
        {history.data && others.length === 0 && <p className="text-xs text-zinc-500">This is their first ticket.</p>}
        <ol className="relative">
          {others.map((x, i) => (
            <li key={x.id} className="relative flex gap-3 pb-4">
              {i < others.length - 1 && <span className="absolute left-3 top-7 bottom-0 w-px bg-zinc-200" aria-hidden />}
              <span className="relative z-10 flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-zinc-200 bg-white text-zinc-500"><Mail size={11} /></span>
              <div className="min-w-0 flex-1">
                <button className="line-clamp-2 text-left text-[13px] leading-snug text-zinc-800 hover:text-brand-600 hover:underline" onClick={() => leave(() => onNavigate(`/tickets/${x.id}`))}>{x.subject || '(no subject)'}</button>
                <p className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[11px] text-zinc-500">
                  <span className="font-mono">#{x.id}</span><span>·</span><span>{fullTime(x.created_at)}</span>
                </p>
                {x.status_name
                  ? <span className="mt-1 inline-flex items-center gap-1 rounded bg-zinc-100 px-1.5 py-px text-[10px] font-medium text-zinc-700"><span className="h-1.5 w-1.5 rounded-full" style={{ background: x.status_color }} />{x.status_name}</span>
                  : <span className={`mt-1 inline-block rounded px-1.5 py-px text-[10px] font-medium ${STATUS_STYLE[x.status]}`}>{STATUS_LABEL[x.status]}</span>}
              </div>
            </li>
          ))}
        </ol>
        {others.length > 0 && (
          <button className="flex items-center gap-2 text-xs font-medium text-brand-600 hover:underline" onClick={() => leave(() => onNavigate(`/tickets?view=all&q=${encodeURIComponent(t.requester_email)}`))}>
            <span className="flex h-6 w-6 items-center justify-center rounded-full bg-brand-50"><MoreHorizontal size={12} /></span>View all their tickets
          </button>
        )}
      </>
    ),
    time: <TimePanel type="ticket" id={t.id} />,
    linked: nLinks
      ? <LinkedItems type="ticket" id={t.id} />
      : <p className="text-xs text-zinc-500">Nothing linked yet. Related tickets and board tasks show here and in the ticket fields.</p>,
    info: (
      <dl className="space-y-1.5 text-xs">
        <div className="flex justify-between gap-2"><dt className="shrink-0 text-zinc-500">Received in</dt><dd className="min-w-0 truncate" style={{ color: t.mailbox_color }}>{t.mailbox_email}</dd></div>
        {t.category && <div className="flex justify-between gap-2"><dt className="text-zinc-500">Gmail tab</dt><dd>{TAB_LABEL[t.category] ?? t.category}</dd></div>}
        <div className="flex justify-between gap-2"><dt className="text-zinc-500">Created</dt><dd>{fullTime(t.created_at)}</dd></div>
        <div className="flex justify-between gap-2"><dt className="text-zinc-500">Last activity</dt><dd>{fullTime(t.last_message_at)}</dd></div>
        <div className="flex justify-between gap-2"><dt className="text-zinc-500">Messages</dt><dd>{t.message_count}</dd></div>
        <div className="flex justify-between gap-2"><dt className="text-zinc-500">Ticket</dt><dd><Link to={`/tickets/${t.id}`} className="font-mono">#{t.id}</Link></dd></div>
      </dl>
    ),
  }

  return (
    <div className="flex h-full text-sm">
      <div className={`min-w-0 flex-1 lg:w-72 lg:flex-none lg:overflow-y-auto ${active ? '' : 'lg:hidden'}`}>
        {sections.map((x) => (
          <Fold key={x.id} id={x.id} icon={<x.icon size={15} />} title={x.title} summary={summary[x.id]} open={active === x.id} onToggle={() => pick(x.id)}>
            {body[x.id]}
          </Fold>
        ))}
      </div>
      {/* The rail: each section as an icon with a short label; the contact
          shows as the customer's initials. Counts and dots say what is inside. */}
      <nav aria-label="Ticket sidebar" className={`hidden w-[3.75rem] shrink-0 flex-col items-center gap-0.5 bg-zinc-50 py-2 lg:flex ${active ? 'border-l border-zinc-200' : ''}`}>
        {sections.map((x) => {
          const on = active === x.id
          const count = x.id === 'linked' ? nLinks : x.id === 'timeline' ? others.length : 0
          return (
            <button key={x.id} onClick={() => pick(x.id)} aria-label={x.title} aria-pressed={on} title={on ? `Hide ${x.title.toLowerCase()}` : x.title}
              className={`group relative flex w-[3.25rem] flex-col items-center gap-0.5 rounded-lg px-1 pb-1 pt-1.5 transition-colors ${on ? 'bg-white text-brand-700 shadow-sm ring-1 ring-zinc-200' : 'text-zinc-500 hover:bg-white hover:text-zinc-800'}`}>
              {on && <span className="absolute -left-1 inset-y-2 w-0.5 rounded-full bg-brand-600" aria-hidden />}
              {x.id === 'contact'
                ? <span className={`flex h-[18px] w-[18px] items-center justify-center rounded-full text-[8px] font-bold ${on ? 'bg-brand-600 text-white' : 'bg-zinc-200 text-zinc-700 group-hover:bg-brand-100 group-hover:text-brand-700'}`} aria-hidden>{initials(t.requester_name, t.requester_email)}</span>
                : <x.icon size={17} aria-hidden />}
              <span className="text-[10px] font-medium leading-tight">{x.short}</span>
              {x.id === 'notes' && nNotes > 0 && <span data-testid="notes-dot" className="absolute right-2 top-1 h-2 w-2 rounded-full bg-amber-500 ring-2 ring-zinc-50" aria-label={`${nNotes} customer note${nNotes === 1 ? '' : 's'}`} />}
              {x.id === 'time' && mins > 0 && <span className="absolute right-2 top-1 h-2 w-2 rounded-full bg-emerald-500 ring-2 ring-zinc-50" aria-label={`${hm(mins)} logged`} />}
              {count > 0 && <span className="absolute right-0.5 top-0.5 min-w-3.5 rounded-full bg-brand-600 px-1 text-center text-[9px] font-semibold leading-3.5 text-white" aria-hidden>{count}</span>}
            </button>
          )
        })}
      </nav>
    </div>
  )
}
