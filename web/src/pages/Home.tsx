import { useQuery } from '@tanstack/react-query'
import { ArrowRight, Check, CircleAlert, Clock, Inbox, ShieldAlert, UserRound, UserX, X } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { useMe } from '../auth/useMe'
import { IssueTypeIcon } from '../components/IssueTypeIcon'
import { dueState, useNow } from '../components/Sla'
import { useAccess } from '../lib/access'
import { get } from '../lib/api'
import { ago, fmtTime } from '../lib/format'
import { personName, useTeam } from '../lib/team'
import type { Issue, Mailbox, NoticeTemplate, Ticket } from '../lib/types'
import { Page } from './Page'
import { DueTag, TaskStatus } from './tasks/colors'

function greeting() {
  const h = new Date().getHours()
  return h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening'
}

// The queue an agent works from: people's tickets that are theirs or nobody's.
const QUEUE = '?view=inbox&assignee=me,none&sort=due'

// Home: what needs me now (queue cards, my tickets with their SLA, my tasks);
// for admins also first-run setup and who is available.
export function Home() {
  const { data: me } = useMe()
  const { can, isAdmin } = useAccess()
  const counts = useQuery({ queryKey: ['ticket-counts'], queryFn: () => get<Record<string, number>>('/api/tickets/counts'), enabled: can('tickets'), refetchInterval: 60_000 })
  const myTickets = useQuery({ queryKey: ['tickets', 'mine-home'], queryFn: () => get<{ items: Ticket[]; total: number }>('/api/tickets?view=mine&sort=due&limit=8'), enabled: can('tickets') })
  const next = useQuery({ queryKey: ['tickets', 'next-home'], queryFn: () => get<{ items: Ticket[] }>(`/api/tickets${QUEUE}&limit=1`), enabled: can('tickets') })
  const myTasks = useQuery({ queryKey: ['issues-mine'], queryFn: () => get<{ items: Issue[] }>('/api/issues?assignee=me&open=1&limit=50'), enabled: can('boards') })
  const lowCodes = (me?.recovery_codes_remaining ?? 10) <= 3
  const first = me?.user?.name?.split(' ')[0]
  const nextId = next.data?.items[0]?.id
  const c = counts.data

  return (
    <Page title={first ? `${greeting()}, ${first}` : greeting()}
      actions={nextId && <Link to={`/tickets/${nextId}`} state={{ back: QUEUE }} className="btn-primary"><ArrowRight size={15} />Next ticket</Link>}>
      {lowCodes && (
        <Link to="/settings/security" className="mb-6 flex items-center gap-3 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          <ShieldAlert size={18} />
          Only {me?.recovery_codes_remaining} recovery codes left. Generate a new set in Settings.
        </Link>
      )}
      {isAdmin && <SetupChecklist />}

      {can('tickets') && (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Stat to={`/tickets${QUEUE}`} icon={<Inbox size={15} />} label="Needs a reply" value={c?.attention} hint="Yours or unassigned" />
          <Stat to="/tickets?view=overdue" icon={<CircleAlert size={15} />} label="Overdue" value={c?.overdue} hint="Past an SLA target" red={!!c?.overdue} />
          <Stat to="/tickets?view=mine" icon={<UserRound size={15} />} label="Assigned to me" value={c?.mine} hint="Open or waiting" />
          <Stat to="/tickets?view=unassigned" icon={<UserX size={15} />} label="Unassigned" value={c?.unassigned} hint="Nobody owns these" />
        </div>
      )}

      <div className="mt-8 grid gap-4 lg:grid-cols-2">
        {can('tickets') && (
          <section className="card overflow-hidden" aria-label="Assigned to me">
            <Head title={`My tickets · ${myTickets.data?.total ?? '…'}`} to="/tickets?view=mine" link="Open the view" />
            {myTickets.data?.items.length === 0 && <p className="px-4 py-4 text-sm text-zinc-500">No tickets on you. <Link to="/tickets?view=unassigned" className="text-brand-600 hover:underline">Pick one up</Link></p>}
            {myTickets.data?.items.map((t) => <TicketLine key={t.id} t={t} />)}
          </section>
        )}
        {can('boards') && (
          <section className="card overflow-hidden" aria-label="My tasks">
            <Head title={`My open tasks · ${myTasks.data?.items.length ?? '…'}`} to="/boards" link="Boards" />
            {myTasks.data?.items.length === 0 && <p className="px-4 py-4 text-sm text-zinc-500">No open tasks on you.</p>}
            {myTasks.data?.items.slice(0, 8).map((i) => (
              <Link key={i.id} to={`/tasks/${i.key}`} className="flex items-center gap-2 border-b border-zinc-50 px-4 py-2 text-sm last:border-0 hover:bg-zinc-50">
                <IssueTypeIcon type={i.type} />
                <span className="min-w-0 flex-1 truncate">{i.title}</span>
                {i.due_date && <DueTag due={i.due_date} done={false} />}
                <TaskStatus is={i} className="hidden max-w-28 shrink-0 sm:inline-flex" />
                <span className="shrink-0 font-mono text-[11px] text-zinc-400">{i.key}</span>
              </Link>
            ))}
          </section>
        )}
        {isAdmin && <TeamCard />}
      </div>
    </Page>
  )
}

function Stat({ to, icon, label, value, hint, red }: { to: string; icon: ReactNode; label: string; value?: number; hint: string; red?: boolean }) {
  return (
    <Link to={to} className="card p-4 transition-colors hover:border-brand-400">
      <p className="flex items-center gap-1.5 text-xs font-medium text-zinc-500">{icon}{label}</p>
      <p className={`mt-1.5 text-2xl font-semibold tabular-nums ${red ? 'text-red-600' : ''}`}>{value ?? '—'}</p>
      <p className="mt-0.5 text-xs text-zinc-400">{hint}</p>
    </Link>
  )
}

function Head({ title, to, link }: { title: string; to: string; link: string }) {
  return (
    <div className="flex items-center justify-between border-b border-zinc-100 px-4 py-2.5">
      <h2 className="text-sm font-semibold">{title}</h2>
      <Link to={to} className="text-xs text-brand-600 hover:underline">{link}</Link>
    </div>
  )
}

// One of my tickets: subject, who, and the response due time when one runs.
function TicketLine({ t }: { t: Ticket }) {
  const now = useNow()
  const due = t.sla_due_at && ['new', 'open'].includes(t.status) ? dueState(t.sla_due_at, now) : null
  return (
    <Link to={`/tickets/${t.id}`} className="flex items-center gap-3 border-b border-zinc-50 px-4 py-2 text-sm last:border-0 hover:bg-zinc-50">
      <span className="min-w-0 flex-1">
        <span className={`block truncate ${t.unread ? 'font-semibold' : ''}`}>{t.subject || '(no subject)'}</span>
        <span className="block truncate text-xs text-zinc-500">{t.requester_name || t.requester_email} · {ago(t.last_message_at)}</span>
      </span>
      {due && <span className={`flex shrink-0 items-center gap-1 text-xs ${due.level === 'overdue' ? 'font-medium text-red-600' : due.level === 'soon' ? 'font-medium text-amber-600' : 'text-zinc-500'}`}><Clock size={12} />{due.text}</span>}
    </Link>
  )
}

// Who is on: agents with their availability (admins plan the day from it).
function TeamCard() {
  const { people } = useTeam()
  if (people.length < 2) return null
  return (
    <section className="card overflow-hidden" aria-label="Team">
      <Head title={`Team · ${people.filter((p) => !p.away).length} of ${people.length} available`} to="/settings/agents" link="Agents" />
      {people.slice(0, 8).map((p) => (
        <div key={p.id} className="flex items-center gap-2 border-b border-zinc-50 px-4 py-2 text-sm last:border-0">
          <span className={`h-2 w-2 shrink-0 rounded-full ${p.away ? 'bg-amber-400' : 'bg-emerald-500'}`} aria-hidden />
          <span className="min-w-0 flex-1 truncate">{personName(p)}</span>
          <span className="shrink-0 text-xs text-zinc-500">{p.away ? (p.away_until ? `Away until ${fmtTime(p.away_until, { hour: 'numeric', minute: '2-digit' })}` : 'Away') : 'Available'}</span>
        </div>
      ))}
    </section>
  )
}

// First-run setup for admins: shown until every step is done or it is
// dismissed. Each step reads the real state, so it ticks itself.
function SetupChecklist() {
  const { data: me } = useMe()
  const [hidden, setHidden] = useState(() => localStorage.getItem('wd.setup.hidden') === '1')
  const st = useQuery({ queryKey: ['settings'], queryFn: () => get<{ org_name: string }>('/api/settings') })
  const mbs = useQuery({ queryKey: ['mailboxes'], queryFn: () => get<{ items: Mailbox[] }>('/api/mailboxes') })
  const agents = useQuery({ queryKey: ['agents'], queryFn: () => get<{ items: { status?: string }[] }>('/api/agents') })
  const notices = useQuery({ queryKey: ['customer-notifications'], queryFn: () => get<{ items: NoticeTemplate[] }>('/api/customer-notifications') })
  if (hidden || !st.data || !mbs.data || !agents.data || !notices.data) return null
  const steps = [
    { done: !!st.data.org_name, text: 'Name your workspace', to: '/settings/organisation' },
    { done: !!me?.user?.name, text: 'Add your name, so teammates and customers see who replied', to: '/settings/profile' },
    { done: mbs.data.items.length > 0, text: 'Connect your support mailbox', to: '/settings/mailboxes/new' },
    { done: agents.data.items.length > 1, text: 'Invite your agents', to: '/settings/agents/new' },
    { done: notices.data.items.some((n) => n.event === 'ack' && n.enabled), text: 'Turn on the “we got your message” email', to: '/settings/customer-notifications/ack' },
  ]
  const done = steps.filter((s) => s.done).length
  if (done === steps.length) return null
  return (
    <section className="card mb-6 p-5" aria-label="Get set up">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="font-semibold">Get set up</h2>
          <p className="text-sm text-zinc-500">{done} of {steps.length} done. Each step ticks itself once it is done.</p>
        </div>
        <button className="btn-ghost p-1.5 text-zinc-400" onClick={() => { localStorage.setItem('wd.setup.hidden', '1'); setHidden(true) }} aria-label="Hide the setup list" title="Hide the setup list"><X size={15} /></button>
      </div>
      <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-zinc-100"><div className="h-full rounded-full bg-brand-500 transition-[width]" style={{ width: `${(done / steps.length) * 100}%` }} /></div>
      <ol className="mt-3 space-y-1">
        {steps.map((s) => (
          <li key={s.text}>
            {s.done
              ? <p className="flex items-center gap-2.5 py-1 text-sm text-zinc-400 line-through"><span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-emerald-500 text-white"><Check size={12} /></span>{s.text}</p>
              : <Link to={s.to} className="flex items-center gap-2.5 rounded-md py-1 text-sm hover:text-brand-700"><span className="h-5 w-5 shrink-0 rounded-full border-2 border-zinc-300" />{s.text}<ArrowRight size={13} className="shrink-0 text-zinc-400" /></Link>}
          </li>
        ))}
      </ol>
    </section>
  )
}
