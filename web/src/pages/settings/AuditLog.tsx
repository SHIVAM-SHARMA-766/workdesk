import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { ChevronDown, Download, ExternalLink, Filter, ScrollText, Search, X, Zap } from 'lucide-react'
import { Fragment, useEffect, useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { ClearButton, Empty } from '../../components/Empty'
import { FormError } from '../../auth/AuthLayout'
import { get } from '../../lib/api'
import { dayZone, fmtDate, fmtTime, fullTime, initials, ymd } from '../../lib/format'
import type { ActivityEvent } from '../../lib/types'
import { DateInput } from '../../components/DateInput'

interface AuditEvent extends ActivityEvent { entity_label: string }
interface Facets {
  actors: { id: number; name: string; count: number }[]
  actions: { type: string; action: string; count: number }[]
}

// Areas group the kinds of item the log records.
const AREAS: { key: string; label: string; types: string[] }[] = [
  { key: 'people', label: 'People and sign-ins', types: ['user', 'role', 'team'] },
  { key: 'tickets', label: 'Tickets', types: ['ticket', 'bounce'] },
  { key: 'setup', label: 'Ticket setup', types: ['ticket_project', 'ticket_group', 'ticket_status', 'ticket_field', 'mailbox', 'tag', 'saved_view', 'reply_template', 'settings'] },
  { key: 'automation', label: 'Automation and SLA', types: ['automation_rule', 'scenario', 'sla_policy', 'business_calendar'] },
  { key: 'boards', label: 'Boards', types: ['project', 'sprint', 'issue'] },
  { key: 'kb', label: 'Knowledge', types: ['page', 'space'] },
  { key: 'canvas', label: 'Canvas', types: ['drawing'] },
  { key: 'contacts', label: 'Contacts', types: ['contact', 'company'] },
  { key: 'export', label: 'Data export', types: ['data_export'] },
  { key: 'integrations', label: 'Webhooks', types: ['webhook'] },
]
const areaOf = (type: string) => AREAS.find((a) => a.types.includes(type))

const NOUN: Record<string, string> = {
  ticket: 'ticket', user: 'person', issue: 'task', project: 'board', sprint: 'sprint', page: 'page', space: 'space', drawing: 'drawing',
  contact: 'contact', company: 'company', tag: 'tag', team: 'team', role: 'role', mailbox: 'mailbox', saved_view: 'view',
  sla_policy: 'SLA policy', business_calendar: 'business hours', ticket_field: 'ticket field', ticket_project: 'client',
  ticket_group: 'group', ticket_status: 'status', automation_rule: 'rule', scenario: 'scenario', reply_template: 'reply template', settings: 'settings', bounce: 'bounced address', data_export: 'data export', webhook: 'webhook',
}

// What happened, as a verb phrase. Unknown actions read as their name.
const VERB: Record<string, string> = {
  created: 'created', updated: 'changed', deleted: 'deleted', renamed: 'renamed', restored: 'restored a version of', shared: 'shared', unshared: 'stopped sharing', made_public: 'made public', public_updated: 'updated the public page of', made_private: 'took off the help centre:',
  cleared: 'cleared', moved: 'moved', commented: 'commented on', comment_edited: 'edited a comment on', comment_deleted: 'deleted a comment on',
  attached: 'attached a file to', attachment_removed: 'removed a file from', time_logged: 'logged time on', timer_started: 'started a timer on',
  login_ok: 'signed in', login_password_ok: 'passed the password step', login_failed: 'entered a wrong password', mfa_failed: 'entered a wrong two-factor code',
  locked: 'was locked out after failed sign-ins', logout_all: 'signed out everywhere', logout_others: 'signed out their other devices', device_signed_out: 'signed out one of their devices', joined: 'joined', invited: 'invited', invite_resent: 'sent the invitation again to',
  invite_cancelled: 'cancelled the invitation of', deactivated: 'deactivated', reactivated: 'reactivated', totp_enabled: 'turned on two-factor sign-in',
  totp_setup_failed: 'failed to set up two-factor sign-in', recovery_codes_regenerated: 'made new recovery codes', password_reset: 'reset their password',
  password_reset_requested: 'asked for a password reset', password_reset_cli: 'had their password reset from the server', availability: 'changed availability',
  notify_email: 'changed email notifications', api_token_created: 'made an API token', api_token_revoked: 'revoked an API token of', signature: 'changed their email signature', tickets_exported: 'downloaded tickets as CSV', audit_exported: 'downloaded the audit log',
  notification_updated: 'changed a customer notification', replied: 'replied on', composed: 'emailed out as', logged: 'logged a call or visit as', note_added: 'added a note to',
  forwarded: 'forwarded an email of', tag_added: 'tagged', tag_removed: 'untagged', merged: 'merged tickets into', merged_into: 'merged',
  automation_applied: 'ran a rule on', routed: 'routed', scenario_applied: 'ran a scenario on', issue_created: 'made a board task from', article_created: 'drafted an article from',
  watcher_added: 'added a watcher to', watcher_removed: 'removed a watcher from', notice_sent: 'emailed the customer of', delivery_failed: 'saw mail bounce on',
  follow_up_due: 'reopened for follow-up', snooze_ended: 'woke up', auto_resolved: 'auto-resolved', unsubscribed: 'unsubscribed from the sender of',
  status: 'changed the status of', checklist_added: 'added a checklist item to', checklist_removed: 'removed a checklist item from',
  started: 'started', downloaded: 'downloaded', expired: 'expired', failed: 'failed to make',
  subtask_added: 'added a subtask to', subtask_deleted: 'deleted a subtask of', forward_replied: 'got a forward answer on',
  ticket_linked: 'linked another ticket to', ticket_unlinked: 'unlinked another ticket from',
  secret_rotated: 'made a new signing secret for', disabled_automatically: 'turned off after failed deliveries:',
  trashed: 'moved to Trash', archived: 'archived', unarchived: 'unarchived', restored_from_trash: 'restored from Trash', deleted_forever: 'deleted for good',
}
// Actions about the person themselves read without an item.
const SELF = new Set(['login_ok', 'login_password_ok', 'login_failed', 'mfa_failed', 'locked', 'logout_all', 'logout_others', 'device_signed_out', 'joined', 'totp_enabled', 'totp_setup_failed',
  'recovery_codes_regenerated', 'password_reset', 'password_reset_requested', 'availability', 'notify_email', 'api_token_created', 'signature', 'tickets_exported', 'audit_exported'])
const RISKY = new Set(['deleted', 'trashed', 'deleted_forever', 'deactivated', 'locked', 'login_failed', 'mfa_failed', 'totp_setup_failed', 'logout_all', 'password_reset_cli', 'tickets_exported', 'audit_exported', 'downloaded'])

const actionLabel = (a: string) => (VERB[a] ?? a.replaceAll('_', ' ')).replace(/^./, (c) => c.toUpperCase())

// Where the item lives, when it still exists and has a page.
function hrefOf(e: AuditEvent): string | null {
  const id = e.entity_id
  switch (e.entity_type) {
    case 'ticket': return `/tickets/${id}`
    case 'user': return `/settings/agents/${id}`
    case 'issue': { const key = e.entity_label.split(' ')[0]; return /^[A-Z][A-Z0-9]*-\d+$/.test(key) ? `/tasks/${key}` : null }
    case 'project': return `/boards/${id}`
    case 'page': return `/kb/${id}`
    case 'drawing': return `/canvas/${id}`
    case 'automation_rule': return `/settings/rules/${id}`
    case 'scenario': return `/settings/scenarios/${id}`
    case 'sla_policy': return `/settings/sla-policies/${id}`
    case 'business_calendar': return `/settings/business-hours/${id}`
    case 'ticket_field': return `/settings/ticket-fields/${id}`
    case 'ticket_status': return `/settings/ticket-statuses/${id}`
    case 'role': return `/settings/roles/${id}`
    case 'team': return `/settings/teams/${id}`
    case 'saved_view': return `/tickets/views/${id}`
    case 'data_export': return '/settings/data-export'
    default: return null
  }
}

const dayLabel = (iso: string) => {
  const d = new Date(iso), today = new Date()
  const y = new Date(); y.setDate(today.getDate() - 1)
  if (ymd(d) === ymd(today)) return 'Today'
  if (ymd(d) === ymd(y)) return 'Yesterday'
  return fmtDate(d, { weekday: 'short', day: 'numeric', month: 'short', year: d.getFullYear() === today.getFullYear() ? undefined : 'numeric' })
}

const show = (v: unknown): string => typeof v === 'string' ? v : v === null || v === undefined ? '—' : typeof v === 'object' ? JSON.stringify(v) : String(v)

export function AuditLog() {
  const [sp, setSp] = useSearchParams()
  const set = (k: string, v: string) => setSp((cur) => { const n = new URLSearchParams(cur); if (v) n.set(k, v); else n.delete(k); if (k === 'area') n.delete('action'); return n }, { replace: true })
  const [text, setText] = useState(sp.get('q') ?? '')
  useEffect(() => {
    const t = setTimeout(() => { if (text !== (sp.get('q') ?? '')) set('q', text.trim()) }, 300)
    return () => clearTimeout(t)
  }, [text]) // eslint-disable-line react-hooks/exhaustive-deps

  const actor = sp.get('actor') ?? '', areaKey = sp.get('area') ?? '', action = sp.get('action') ?? ''
  const from = sp.get('from') ?? '', to = sp.get('to') ?? '', q = sp.get('q') ?? ''
  const area = AREAS.find((a) => a.key === areaKey)
  const query = useMemo(() => {
    const p = new URLSearchParams()
    if (actor) p.set('actor', actor)
    if (area) p.set('area', area.types.join(','))
    if (action) p.set('action', action)
    if (from) p.set('from', from)
    if (to) p.set('to', to)
    if (q) p.set('q', q)
    p.set('tz', dayZone())
    return p.toString()
  }, [actor, area, action, from, to, q])
  // Phones fold the filters behind one button that counts the ones on.
  const [showFilters, setShowFilters] = useState(false)
  const on = [actor, area, action, from, to].filter(Boolean).length
  const filtered = !!(actor || area || action || from || to || q)
  const clear = () => { setText(''); setSp(new URLSearchParams(), { replace: true }) }

  const facets = useQuery({ queryKey: ['audit-facets'], queryFn: () => get<Facets>('/api/audit/facets') })
  const log = useInfiniteQuery({
    queryKey: ['audit', query],
    queryFn: ({ pageParam }) => get<{ items: AuditEvent[]; next_before?: number }>(`/api/audit?${query}&limit=100${pageParam ? `&before=${pageParam}` : ''}`),
    initialPageParam: 0,
    getNextPageParam: (last) => last.next_before,
  })
  const items = log.data?.pages.flatMap((p) => p.items) ?? []
  const actions = useMemo(() => {
    const m = new Map<string, number>()
    for (const a of facets.data?.actions ?? []) if (!area || area.types.includes(a.type)) m.set(a.action, (m.get(a.action) ?? 0) + a.count)
    return [...m].sort((a, b) => actionLabel(a[0]).localeCompare(actionLabel(b[0])))
  }, [facets.data, area])
  const [open, setOpen] = useState<number | null>(null)

  // Day headings between rows.
  const rows: ({ day: string } | AuditEvent)[] = []
  let last = ''
  for (const e of items) {
    const d = dayLabel(e.at)
    if (d !== last) { rows.push({ day: d }); last = d }
    rows.push(e)
  }

  return (
    <div className="space-y-4">
      <div className="card space-y-3 p-3" role="search" aria-label="Filter the audit log">
        <div className="flex gap-2">
          <label className="relative min-w-0 flex-1">
            <Search size={15} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-zinc-400" />
            <input className="input pl-8" aria-label="Search items, details, people or IP addresses" placeholder="Search items, people or IP addresses" value={text} onChange={(e) => setText(e.target.value)} />
          </label>
          <button className={`btn-ghost shrink-0 border px-2.5 md:hidden ${showFilters || on ? 'border-brand-200 bg-brand-50 text-brand-700' : 'border-zinc-200'}`} onClick={() => setShowFilters(!showFilters)}
            aria-expanded={showFilters} aria-controls="audit-filters" aria-label={on ? `Filters, ${on} on` : 'Filters'}>
            <Filter size={14} />{on > 0 && <span className="rounded-full bg-brand-600 px-1.5 text-[11px] font-semibold tabular-nums text-white">{on}</span>}
          </button>
          <a className="btn-ghost shrink-0 border border-zinc-200 px-2.5 md:px-3" aria-label="Export CSV" href={`/api/audit/export?${query}`} download title="Download everything these filters match (up to 50,000 events) as CSV">
            <Download size={14} /><span className="hidden md:inline">Export CSV</span>
          </a>
        </div>
        <div id="audit-filters" className={`${showFilters ? 'grid' : 'hidden'} grid-cols-2 gap-2 md:grid lg:grid-cols-[repeat(3,minmax(0,1fr))_auto_auto]`}>
          <select className="input col-span-2 md:col-span-1" aria-label="Person" value={actor} onChange={(e) => set('actor', e.target.value)}>
            <option value="">Everyone</option>
            <option value="system">workdesk (automatic)</option>
            {facets.data?.actors.filter((a) => a.id > 0).map((a) => <option key={a.id} value={a.id}>{a.name || `Person #${a.id}`} ({a.count})</option>)}
          </select>
          <select className="input" aria-label="Area" value={areaKey} onChange={(e) => set('area', e.target.value)}>
            <option value="">All areas</option>
            {AREAS.map((a) => <option key={a.key} value={a.key}>{a.label}</option>)}
          </select>
          <select className="input" aria-label="Action" value={action} onChange={(e) => set('action', e.target.value)}>
            <option value="">Any action</option>
            {actions.map(([a, n]) => <option key={a} value={a}>{actionLabel(a)} ({n})</option>)}
          </select>
          <div className="min-w-0 items-center gap-2 text-xs text-zinc-500 md:flex"><span className="mb-1 block shrink-0 md:mb-0 md:w-8 lg:w-auto">From</span><DateInput className="min-w-0 flex-1 lg:w-40 lg:flex-none" value={from} max={to || undefined} onChange={(v) => set('from', v)} ariaLabel="From date" placeholder="Any" /></div>
          <div className="min-w-0 items-center gap-2 text-xs text-zinc-500 md:flex"><span className="mb-1 block shrink-0 md:mb-0 md:w-8 lg:w-auto">To</span><DateInput className="min-w-0 flex-1 lg:w-40 lg:flex-none" value={to} min={from || undefined} onChange={(v) => set('to', v)} ariaLabel="To date" placeholder="Any" /></div>
        </div>
        {filtered && (
          <button className="flex items-center gap-1 text-xs font-medium text-brand-700 hover:underline" onClick={clear}>
            <X size={12} />Clear filters
          </button>
        )}
      </div>

      {(log.error || facets.error) && <FormError error={log.error || facets.error} />}
      {log.isPending && <p className="text-sm text-zinc-500">Loading…</p>}
      {log.data && items.length === 0 && (
        filtered ? <Empty icon={Search} title="Nothing matches these filters" action={<ClearButton onClick={clear}>Clear filters</ClearButton>} />
          : <Empty icon={ScrollText} title="Nothing recorded yet">Sign-ins and every change people make show up here.</Empty>
      )}

      {items.length > 0 && (
        <ol className="card divide-y divide-zinc-100" aria-label="Audit log">
          {rows.map((r) => 'day' in r ? (
            <li key={`d${r.day}`} className="sticky top-0 z-10 first:rounded-t-xl bg-zinc-50/95 px-4 py-1.5 text-xs font-semibold uppercase tracking-wide text-zinc-500 backdrop-blur">{r.day}</li>
          ) : (
            <Row key={r.id} e={r} open={open === r.id} onToggle={() => setOpen(open === r.id ? null : r.id)} onPerson={(id) => set('actor', id)} />
          ))}
        </ol>
      )}
      {log.hasNextPage && (
        <button className="btn-ghost mx-auto flex border border-zinc-200" disabled={log.isFetchingNextPage} onClick={() => log.fetchNextPage()}>
          {log.isFetchingNextPage ? 'Loading…' : 'Show older events'}
        </button>
      )}
    </div>
  )
}

function Row({ e, open, onToggle, onPerson }: { e: AuditEvent; open: boolean; onToggle: () => void; onPerson: (id: string) => void }) {
  // Sign-in steps happen before there is a session: the person is the subject.
  const signer = e.actor_id == null && SELF.has(e.action) && e.entity_type === 'user'
  const auto = e.actor_id == null && !signer
  const self = SELF.has(e.action) || (e.entity_type === 'user' && e.entity_id === e.actor_id)
  const href = hrefOf(e)
  const who = signer ? e.entity_label || 'Someone' : auto ? 'workdesk' : e.actor_name || 'Someone'
  const noun = NOUN[e.entity_type] ?? e.entity_type.replaceAll('_', ' ')
  const item = e.entity_label || (e.entity_id ? `${noun} #${e.entity_id}` : noun)
  const details = Object.entries(e.data ?? {}).filter(([k]) => k !== 'name' && k !== 'title')
  const time = fmtTime(e.at, { hour: '2-digit', minute: '2-digit' })
  return (
    <li data-audit={e.id}>
      <button className="flex w-full items-start gap-3 px-4 py-2.5 text-left text-sm hover:bg-zinc-50" onClick={onToggle} aria-expanded={open}>
        <time className="w-16 shrink-0 whitespace-nowrap pt-0.5 text-xs tabular-nums text-zinc-400" dateTime={e.at} title={fullTime(e.at)}>{time}</time>
        {auto
          ? <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-amber-100 text-amber-700" title="Done by workdesk itself (rules, timers, sync)"><Zap size={12} /></span>
          : <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-brand-50 text-[10px] font-semibold text-brand-700">{initials((signer ? e.entity_label : e.actor_name) ?? '', '')}</span>}
        <span className="min-w-0 flex-1">
          <span className={`[overflow-wrap:anywhere] ${RISKY.has(e.action) ? 'text-red-700' : 'text-zinc-800'}`}>
            <b className="font-medium text-zinc-900">{who}</b> {VERB[e.action] ?? e.action.replaceAll('_', ' ')}
            {!self && <> {!['ticket', 'settings'].includes(e.entity_type) && !VERB[e.action]?.endsWith(' of') ? <span className="text-zinc-500">{noun} </span> : ' '}<span className="font-medium text-zinc-900">{item}</span></>}
          </span>
          {details.length > 0 && !open && <span className="block truncate text-xs text-zinc-500">{details.map(([k, v]) => `${k.replaceAll('_', ' ')}: ${show(v)}`).join(' · ')}</span>}
        </span>
        <span className="hidden w-32 shrink-0 pt-0.5 sm:block"><span className="rounded bg-zinc-100 px-1.5 py-0.5 text-[11px] text-zinc-600" data-area>{areaOf(e.entity_type)?.label ?? noun}</span></span>
        <span className="hidden w-28 shrink-0 truncate pt-0.5 text-right font-mono text-[11px] text-zinc-500 md:block" title={e.ip ? `IP address ${e.ip}` : undefined}>{e.ip}</span>
        <ChevronDown size={14} className={`mt-0.5 shrink-0 text-zinc-400 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && (
        <div className="space-y-2 bg-zinc-50/70 px-4 pb-3 pl-4 sm:pl-[7.25rem] text-sm" aria-label="Event details">
          <dl className="grid grid-cols-[6.5rem_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
            <dt className="text-zinc-500">When</dt><dd>{fullTime(e.at)}</dd>
            <dt className="text-zinc-500">Who</dt>
            <dd>{signer ? who : auto ? 'workdesk itself (a rule, timer or mail sync)' : <button className="text-brand-700 hover:underline" onClick={() => onPerson(String(e.actor_id))}>{who}: show only their events</button>}</dd>
            {e.ip && <><dt className="text-zinc-500">IP address</dt><dd className="font-mono">{e.ip}</dd></>}
            <dt className="text-zinc-500">Item</dt><dd>{noun}{e.entity_id ? ` #${e.entity_id}` : ''}{e.entity_label ? ` · ${e.entity_label}` : ''}</dd>
            <dt className="text-zinc-500">Action</dt><dd className="font-mono">{e.action}</dd>
            {details.map(([k, v]) => <Fragment key={k}><dt className="text-zinc-500">{k.replaceAll('_', ' ')}</dt><dd className="whitespace-pre-wrap break-words">{show(v)}</dd></Fragment>)}
            <dt className="text-zinc-500">Event</dt><dd className="text-zinc-400">#{e.id}</dd>
          </dl>
          {href && <Link to={href} className="inline-flex items-center gap-1 text-xs font-medium text-brand-700 hover:underline"><ExternalLink size={12} />Open the {noun}</Link>}
        </div>
      )}
    </li>
  )
}
