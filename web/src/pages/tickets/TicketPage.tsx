import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Activity, ArrowLeft, Bell, BookOpen, Check, CheckCircle2, ChevronDown, ChevronLeft, ChevronRight, Clock, CornerUpLeft, KanbanSquare, Mail, MailMinus,
  MailOpen, MoreHorizontal, PanelRightClose, PanelRightOpen, RotateCcw, ShieldOff, StickyNote, Tag as TagIcon, UserPlus, UserRound, X, Zap,
} from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom'
import { FormError } from '../../auth/AuthLayout'
import { ConfirmButton } from '../../components/ConfirmButton'
import { LinkedItems } from '../../components/LinkedItems'
import { TimePanel } from '../../components/Timer'
import { del, get, patch, post, put } from '../../lib/api'
import { ago, fullTime, initials, slaClass, slaLabel } from '../../lib/format'
import type { KBSpace, Priority, Project, Tag, Ticket, TicketDetail, TicketStatus } from '../../lib/types'
import { Composer, loadDraft, type ComposeMode } from './Composer'
import { MessageCard, snoozeOptions } from './Conversation'
import { Popover, PRIORITIES, PRIORITY_DOT, PRIORITY_LABEL, ProjectChip, STATUS_LABEL, StatusPill, useGroups, useProjectCounts } from './shared'

const TAB_LABEL: Record<string, string> = { updates: 'Updates', promotions: 'Promotions', social: 'Social', forums: 'Forums' }

// The editable properties. Changes are staged in the panel and saved
// together with Update (Freshdesk-style), so a half-made change never
// reaches the ticket, its activity log or its SLA.
interface Props { status: TicketStatus; priority: Priority; project_id: number | null; group_id: number | null; tags: number[] }
const propsOf = (t: Ticket): Props => ({
  status: t.status, priority: t.priority, project_id: t.project_id, group_id: t.group_id, tags: t.tags.map((g) => g.id).sort((a, b) => a - b),
})
const sameTags = (a: number[], b: number[]) => a.length === b.length && a.every((x, i) => x === b[i])

// A ticket on its own page: header and action bar on top, the conversation
// with an inline reply editor in the middle, properties on the right.
export function TicketPage() {
  const id = Number(useParams().id)
  const location = useLocation()
  const nav = useNavigate()
  const qc = useQueryClient()
  const navState = (location.state as { back?: string; ids?: number[] } | null) ?? {}
  const back = `/tickets${navState.back ?? ''}`
  // Prev/next within the list the ticket was opened from.
  const ids = navState.ids ?? []
  const pos = ids.indexOf(id)
  const prevId = pos > 0 ? ids[pos - 1] : undefined
  const nextId = pos >= 0 && pos < ids.length - 1 ? ids[pos + 1] : undefined
  const go = (tid: number) => nav(`/tickets/${tid}`, { state: navState, replace: true })
  // Keys can arrive before React re-renders after a move, so neighbours are
  // worked out from the URL at the moment of the key press, not the closure.
  const currentId = () => Number(window.location.pathname.split('/').pop())
  const neighbour = (step: 1 | -1) => {
    const i = ids.indexOf(currentId())
    return i >= 0 ? ids[i + step] : undefined
  }
  const nextAfter = (tid: number) => { const i = ids.indexOf(tid); return i >= 0 ? ids[i + 1] : undefined }

  const detail = useQuery({ queryKey: ['ticket', id], queryFn: () => get<TicketDetail>(`/api/tickets/${id}`), enabled: id > 0 })
  const tags = useQuery({ queryKey: ['tags'], queryFn: () => get<{ items: Tag[] }>('/api/tags') })
  const projectCounts = useProjectCounts()
  const groups = useGroups()
  const activity = useQuery({
    queryKey: ['ticket-activity', id],
    queryFn: () => get<{ items: ActivityEvent[] }>(`/api/activity?entity_type=ticket&entity_id=${id}&limit=100`),
  })
  const refresh = () => ['ticket', 'tickets', 'tickets-fresh', 'ticket-counts', 'project-counts', 'ticket-groups', 'ticket-activity'].forEach((k) => qc.invalidateQueries({ queryKey: [k] }))
  useEffect(() => {
    if (detail.isSuccess) ['tickets', 'ticket-counts', 'project-counts'].forEach((k) => qc.invalidateQueries({ queryKey: [k] }))
  }, [detail.isSuccess, qc])

  // ---- staged properties ----
  // Edits are tagged with the ticket they belong to, so moving to another
  // ticket can never carry them over.
  const [edits, setEdits] = useState<{ id: number; v: Partial<Props> } | null>(null)
  const t = detail.data?.ticket
  const base = t ? propsOf(t) : null
  const eff: Props | null = base ? { ...base, ...(edits?.id === id ? edits.v : {}) } : null
  const changed = new Set<keyof Props>()
  if (base && eff) {
    for (const k of ['status', 'priority', 'project_id', 'group_id'] as const) if (eff[k] !== base[k]) changed.add(k)
    if (!sameTags(eff.tags, base.tags)) changed.add('tags')
  }
  const dirty = changed.size > 0
  const edit = (v: Partial<Props>) => setEdits((cur) => ({ id, v: { ...(cur?.id === id ? cur.v : {}), ...v } }))
  const discardEdits = () => setEdits(null)

  // Sends the staged changes (plus any extra fields) for the ticket on screen.
  const applyEdits = async (extra: Record<string, unknown> = {}) => {
    if (!base || !eff) return
    const body: Record<string, unknown> = {}
    if (changed.has('status')) body.status = eff.status
    if (changed.has('priority')) body.priority = eff.priority
    if (changed.has('project_id') || changed.has('group_id')) {
      if (eff.group_id) body.group_id = eff.group_id
      else { body.project_id = eff.project_id; body.group_id = 0 }
    }
    Object.assign(body, extra)
    if (Object.keys(body).length) await patch(`/api/tickets/${id}`, body)
    for (const tag of eff.tags) if (!base.tags.includes(tag)) await put(`/api/tickets/${id}/tags/${tag}`)
    for (const tag of base.tags) if (!eff.tags.includes(tag)) await del(`/api/tickets/${id}/tags/${tag}`)
  }
  const [savedAt, setSavedAt] = useState(0)
  useEffect(() => {
    if (!savedAt) return
    const tm = setTimeout(() => setSavedAt(0), 2500)
    return () => clearTimeout(tm)
  }, [savedAt])
  const save = useMutation({
    mutationFn: () => applyEdits(),
    onSuccess: () => { setEdits(null); setSavedAt(Date.now()); refresh() },
    onSettled: () => refresh(),
  })

  // ---- leaving with unsaved changes ----
  // Navigation started from this page waits for a decision shown in the
  // properties panel; closing or reloading the tab gets the browser's check.
  const [blocked, setBlocked] = useState<{ id: number; run: () => void } | null>(null)
  const pendingLeave = blocked?.id === id ? blocked : null
  const [tab, setTab] = useState<'conversation' | 'details'>('conversation')
  const [panel, setPanel] = useState(() => localStorage.getItem('wd.ticket.panel') !== '0')
  const togglePanel = () => setPanel((v) => { localStorage.setItem('wd.ticket.panel', v ? '0' : '1'); return !v })
  const leave = (run: () => void) => {
    if (!dirty) { run(); return }
    setBlocked({ id, run })
    setPanel(true); setTab('details')
  }
  useEffect(() => {
    if (!dirty) return
    const onUnload = (e: BeforeUnloadEvent) => { e.preventDefault() }
    window.addEventListener('beforeunload', onUnload)
    return () => window.removeEventListener('beforeunload', onUnload)
  }, [dirty])

  // ---- actions ----
  // Resolve/reopen/spam act on the ticket on screen at the moment of the
  // action (keys can fire before a re-render). Resolving also saves staged
  // property changes, then the next ticket in the list opens.
  const closeOut = useMutation({
    mutationFn: async ({ status, tid }: { status: 'resolved' | 'spam'; tid: number }) => {
      if (tid === id && status === 'resolved' && dirty) await applyEdits({ status })
      else await patch(`/api/tickets/${tid}`, { status })
      return tid
    },
    onSuccess: (tid) => {
      setEdits(null)
      refresh()
      const next = nextAfter(tid)
      if (next) go(next); else nav(back)
    },
  })
  const update = useMutation({ mutationFn: (body: Record<string, unknown>) => patch(`/api/tickets/${id}`, body), onSuccess: refresh })
  const markUnread = useMutation({
    mutationFn: () => patch(`/api/tickets/${id}`, { unread: true }),
    onSuccess: () => { setEdits(null); refresh(); nav(back) },
  })
  const [notice, setNotice] = useState<{ id: number; text: string } | null>(null)
  const unsubscribe = useMutation({
    mutationFn: async () => {
      // A "link" unsubscribe opens the sender's page; the tab is opened in
      // the click so the browser does not block it.
      const tabWin = detail.data?.unsubscribe === 'link' ? window.open('about:blank', '_blank') : null
      try {
        const r = await post<{ method: string; url?: string }>(`/api/tickets/${id}/unsubscribe`)
        if (r.url && tabWin) { tabWin.opener = null; tabWin.location.href = r.url } else tabWin?.close()
        return r
      } catch (e) { tabWin?.close(); throw e }
    },
    onSuccess: (r) => {
      setNotice({
        id,
        text: r.method === 'one-click' ? 'Unsubscribed. The sender confirmed the request.'
          : r.method === 'email' ? 'Unsubscribe email sent to the sender.'
            : 'The sender’s unsubscribe page opened in a new tab. Finish there.',
      })
      qc.invalidateQueries({ queryKey: ['ticket-activity', id] })
    },
  })
  const contact = useQuery({
    queryKey: ['contact-by-email', t?.requester_email],
    queryFn: () => get<{ contact: { id: number; name: string } | null }>(`/api/contacts/by-email?email=${encodeURIComponent(t!.requester_email)}`).then((r) => r.contact),
    enabled: !!t?.requester_email,
  })
  const toContact = useMutation({
    mutationFn: () => post<{ contact: { id: number } }>(`/api/tickets/${id}/contact`),
    onSuccess: (r) => { qc.invalidateQueries({ queryKey: ['contact-by-email'] }); nav(`/contacts/people?contact=${r.contact.id}`) },
  })
  const boards = useQuery({ queryKey: ['projects'], queryFn: () => get<{ items: Project[] }>('/api/projects') })
  const toIssue = useMutation({
    mutationFn: (projectId: number) => post<{ id: number; project_id: number }>(`/api/tickets/${id}/issue`, { project_id: projectId }),
    onSuccess: (is) => { qc.invalidateQueries({ queryKey: ['links'] }); nav(`/boards/${is.project_id}?issue=${is.id}`) },
  })
  const kbSpaces = useQuery({ queryKey: ['kb-spaces'], queryFn: () => get<{ items: KBSpace[] }>('/api/kb/spaces') })
  const toArticle = useMutation({
    mutationFn: (spaceId: number) => post<{ id: number }>(`/api/tickets/${id}/article`, { space_id: spaceId }),
    onSuccess: (p) => { qc.invalidateQueries({ queryKey: ['links'] }); nav(`/kb/${p.id}?edit=1`) },
  })

  // ---- reply editor ----
  // Opens by itself when this ticket has a saved draft.
  // compose.mode null = the user closed the editor on this ticket.
  const [compose, setCompose] = useState<{ id: number; mode: ComposeMode | null } | null>(null)
  const composeMode: ComposeMode | null = compose?.id === id ? compose.mode : (loadDraft(id)?.mode ?? null)
  const startCompose = (mode: ComposeMode) => { setCompose({ id, mode }); setTab('conversation') }
  const stopCompose = () => setCompose({ id, mode: null })

  const [showActivity, setShowActivity] = useState(() => localStorage.getItem('wd.ticket.activity') !== '0')
  const [expandAll, setExpandAll] = useState<number | null>(null)

  // Keys: r reply, n note, e resolve, j/k next/previous, Esc back,
  // Ctrl+S update properties.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault()
        if (dirty && !save.isPending) save.mutate()
        return
      }
      if ((e.target as HTMLElement).closest('input, textarea, select, [contenteditable]') || e.metaKey || e.ctrlKey || e.altKey) return
      if (e.key === 'r') { e.preventDefault(); startCompose('reply') }
      if (e.key === 'n') { e.preventDefault(); startCompose('note') }
      if (e.key === 'e') closeOut.mutate({ status: 'resolved', tid: currentId() })
      if (e.key === 'j') { const n = neighbour(1); if (n) leave(() => go(n)) }
      if (e.key === 'k') { const n = neighbour(-1); if (n) leave(() => go(n)) }
      if (e.key === 'Escape' && !document.querySelector('.card.absolute')) leave(() => nav(back))
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  if (detail.isPending) return <div className="p-8 text-sm text-zinc-500">Loading ticket…</div>
  if (detail.isError || !t || !eff || !base) return <div className="p-8"><FormError error={detail.error} /><Link to={back} className="mt-3 inline-block text-sm text-brand-600 hover:underline">Back to tickets</Link></div>
  const { messages, unsubscribe: unsubKind } = detail.data
  const inbound = messages.filter((m) => m.direction === 'in').length
  const lastUnsub = (activity.data?.items ?? []).find((ev) => ev.action === 'unsubscribed')
  const done = t.status === 'resolved' || t.status === 'closed'
  const projectGroups = (groups.data?.items ?? []).filter((g) => g.project_id === eff.project_id)
  const group = (groups.data?.items ?? []).find((g) => g.id === eff.group_id)
  const allTags = tags.data?.items ?? []

  // ---- properties panel ----
  const mark = (k: keyof Props) => changed.has(k)
  const properties = (
    <section className="card overflow-hidden" aria-label="Properties">
      <div className="flex items-center justify-between border-b border-zinc-100 px-4 py-2.5 dark:border-zinc-800">
        <h2 className="text-sm font-semibold">Properties</h2>
        {dirty
          ? <span className="text-xs font-medium text-amber-700 dark:text-amber-400">{changed.size} unsaved change{changed.size === 1 ? '' : 's'}</span>
          : savedAt ? <span className="flex items-center gap-1 text-xs font-medium text-emerald-700 dark:text-emerald-400" role="status"><Check size={12} />Updated</span> : null}
      </div>

      {pendingLeave && (
        <div className="space-y-2 border-b border-amber-200 bg-amber-50 px-4 py-3 text-sm dark:border-amber-900 dark:bg-amber-950/40" role="alert">
          <p className="font-medium text-amber-900 dark:text-amber-200">You have changes that are not saved yet.</p>
          <div className="flex flex-wrap gap-2">
            <button className="btn-primary py-1" disabled={save.isPending}
              onClick={() => { const run = pendingLeave.run; save.mutate(undefined, { onSuccess: () => { setBlocked(null); run() } }) }}>Update and continue</button>
            <button className="btn-ghost border border-zinc-300 py-1 dark:border-zinc-700" onClick={() => { const run = pendingLeave.run; setBlocked(null); discardEdits(); run() }}>Discard and continue</button>
            <button className="btn-ghost py-1" onClick={() => setBlocked(null)}>Stay</button>
          </div>
        </div>
      )}

      <div className="space-y-4 p-4 text-sm">
        {(t.sla_due_at || t.follow_up_at || t.snoozed_until) && (
          <div className="flex flex-wrap gap-1.5">
            {t.sla_due_at && (() => { const s = slaLabel(t.sla_due_at); return <span className={`rounded px-1.5 py-0.5 text-xs font-medium ${slaClass[s.level]}`} title={`First response due ${fullTime(t.sla_due_at)}`}>{s.text}</span> })()}
            {t.status === 'snoozed' && t.snoozed_until && <span className="rounded bg-violet-100 px-1.5 py-0.5 text-xs text-violet-800 dark:bg-violet-950 dark:text-violet-200">Snoozed until {fullTime(t.snoozed_until)}</span>}
            {t.follow_up_at && <span className="rounded bg-sky-100 px-1.5 py-0.5 text-xs text-sky-800 dark:bg-sky-950 dark:text-sky-200" title="Reopens if they have not replied">Follow up {fullTime(t.follow_up_at)}</span>}
          </div>
        )}

        <PropField label="Status" htmlFor="prop-status" changed={mark('status')}>
          <select id="prop-status" className={`input py-1.5 ${mark('status') ? 'border-amber-400' : ''}`} value={eff.status} onChange={(e) => edit({ status: e.target.value as TicketStatus })}>
            {base.status === 'new' && <option value="new">New</option>}
            <option value="open">Open</option>
            <option value="pending">Waiting on them</option>
            {base.status === 'snoozed' && <option value="snoozed">Snoozed</option>}
            <option value="resolved">Resolved</option>
            <option value="closed">Closed</option>
            <option value="spam">Spam</option>
          </select>
        </PropField>

        <PropField label="Priority" htmlFor="prop-priority" changed={mark('priority')}>
          <div className="relative">
            <span className={`pointer-events-none absolute left-2.5 top-1/2 h-2 w-2 -translate-y-1/2 rounded-full ${PRIORITY_DOT[eff.priority]}`} />
            <select id="prop-priority" className={`input py-1.5 pl-7 ${mark('priority') ? 'border-amber-400' : ''}`} value={eff.priority} onChange={(e) => edit({ priority: e.target.value as Priority })}>
              {PRIORITIES.map((p) => <option key={p} value={p}>{PRIORITY_LABEL[p]}</option>)}
            </select>
          </div>
        </PropField>

        <PropField label="Project" htmlFor="prop-project" changed={mark('project_id')}>
          <select id="prop-project" className={`input py-1.5 ${mark('project_id') ? 'border-amber-400' : ''}`} value={eff.project_id ?? ''}
            onChange={(e) => {
              const pid = Number(e.target.value)
              // A group belongs to one project: moving project clears it, unless
              // the user is just going back to where the ticket already is.
              edit({ project_id: pid, group_id: pid === base.project_id ? base.group_id : null })
            }}>
            {eff.project_id === null && <option value="">No project</option>}
            {projectCounts.data?.items.map((p) => <option key={p.project_id} value={p.project_id}>{p.name} ({p.key})</option>)}
          </select>
        </PropField>

        <PropField label="Group" htmlFor="prop-group" changed={mark('group_id')}>
          <select id="prop-group" className={`input py-1.5 ${mark('group_id') ? 'border-amber-400' : ''}`} value={eff.group_id ?? 0} disabled={eff.project_id === null}
            onChange={(e) => edit({ group_id: Number(e.target.value) || null })}>
            <option value={0}>Ungrouped</option>
            {projectGroups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
          </select>
          {group && (group.sla_hours || group.auto_resolve_days) && (
            <p className="mt-1 text-xs text-zinc-500">
              {[group.sla_hours && `Reply within ${group.sla_hours} h`, group.auto_resolve_days && `auto-resolves after ${group.auto_resolve_days} d quiet`].filter(Boolean).join(' · ')}
            </p>
          )}
          {projectGroups.length === 0 && eff.project_id !== null && <p className="mt-1 text-xs text-zinc-500">This project has no groups. <Link to="/settings/projects" className="text-brand-600 hover:underline">Add groups</Link></p>}
        </PropField>

        <PropField label="Tags" changed={mark('tags')}>
          <div className="flex flex-wrap items-center gap-1.5">
            {eff.tags.map((tid) => {
              const g = allTags.find((x) => x.id === tid) ?? t.tags.find((x) => x.id === tid)
              if (!g) return null
              const fresh = !base.tags.includes(tid)
              return (
                <span key={tid} className={`inline-flex items-center gap-1 rounded-full py-0.5 pl-2 pr-1 text-xs text-white ${fresh ? 'ring-2 ring-amber-400 ring-offset-1 dark:ring-offset-zinc-900' : ''}`} style={{ background: g.color }}>
                  {g.name}<button className="rounded-full px-1 hover:bg-black/20" onClick={() => edit({ tags: eff.tags.filter((x) => x !== tid) })} aria-label={`Remove tag ${g.name}`}>×</button>
                </span>
              )
            })}
            <Popover width="w-56" button={(open, toggle) => <button className={`btn-ghost px-2 py-0.5 text-xs ${open ? 'bg-zinc-200 dark:bg-zinc-800' : ''}`} onClick={toggle} aria-label="Add tags"><TagIcon size={12} />Add</button>}>
              {() => (
                <div className="max-h-64 overflow-y-auto">
                  {allTags.length === 0 && <Link to="/settings/tags" className="block p-2 text-xs text-brand-600">Create tags in Settings</Link>}
                  {allTags.map((g) => (
                    <label key={g.id} className="flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800">
                      <input type="checkbox" checked={eff.tags.includes(g.id)}
                        onChange={(e) => edit({ tags: (e.target.checked ? [...eff.tags, g.id] : eff.tags.filter((x) => x !== g.id)).sort((a, b) => a - b) })} />
                      <span className="h-2.5 w-2.5 rounded-full" style={{ background: g.color }} />{g.name}
                    </label>
                  ))}
                </div>
              )}
            </Popover>
          </div>
        </PropField>
      </div>

      <div className="flex items-center gap-2 border-t border-zinc-100 bg-zinc-50/60 px-4 py-2.5 dark:border-zinc-800 dark:bg-zinc-900/60">
        <button className="btn-primary flex-1 justify-center" disabled={!dirty || save.isPending} onClick={() => save.mutate()} title="Ctrl+S">
          {save.isPending ? 'Updating…' : 'Update'}
        </button>
        <button className="btn-ghost border border-zinc-200 dark:border-zinc-700" disabled={!dirty || save.isPending} onClick={discardEdits}>Discard</button>
      </div>
      {save.error && <div className="px-4 pb-3"><FormError error={save.error} /></div>}
    </section>
  )

  const sidebar = (
    <div className="space-y-4">
      {properties}

      <section className="card p-4 text-sm" aria-label="Requester">
        <div className="flex items-center gap-2.5">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-zinc-200 text-xs font-semibold dark:bg-zinc-700">{initials(t.requester_name, t.requester_email)}</span>
          <div className="min-w-0">
            <p className="truncate font-medium">{t.requester_name || t.requester_email}</p>
            <p className="truncate text-xs text-zinc-500">{t.requester_email}</p>
          </div>
        </div>
        <div className="mt-2.5 flex flex-wrap gap-1.5">
          {contact.data
            ? <button className="btn-ghost px-2 py-1 text-xs" onClick={() => leave(() => nav(`/contacts/people?contact=${contact.data!.id}`))}><UserRound size={13} />Open contact</button>
            : <button className="btn-ghost px-2 py-1 text-xs" onClick={() => leave(() => toContact.mutate())} disabled={toContact.isPending}><UserPlus size={13} />Save as contact</button>}
          <button className="btn-ghost px-2 py-1 text-xs" onClick={() => leave(() => nav(`/tickets?view=all&q=${encodeURIComponent(t.requester_email)}`))}><Mail size={13} />Their tickets</button>
        </div>
      </section>

      <section className="card p-4" aria-label="Time"><p className="label flex items-center gap-1"><Clock size={11} />Time</p><TimePanel type="ticket" id={id} /></section>
      <section className="card p-4" aria-label="Linked"><p className="label">Linked</p><LinkedItems type="ticket" id={id} /></section>
      <section className="space-y-0.5 px-1 text-xs text-zinc-500">
        <p>Received in <span style={{ color: t.mailbox_color }}>{t.mailbox_email}</span>{t.category && ` · Gmail ${TAB_LABEL[t.category] ?? t.category} tab`}</p>
        <p>Created {fullTime(t.created_at)}</p>
        <p>{t.message_count} message{t.message_count === 1 ? '' : 's'}, {inbound} from them</p>
      </section>
      <FormError error={toIssue.error || toArticle.error || toContact.error} />
    </div>
  )

  // ---- conversation with activity lines ----
  const folded = expandAll !== id && messages.length > 4 ? messages.slice(1, -2) : []
  const foldedIds = new Set(folded.map((m) => m.id))
  const thread: { at: string; node: ReactNode }[] = []
  messages.forEach((m) => {
    if (foldedIds.has(m.id)) {
      if (m.id === folded[0].id) thread.push({ at: m.sent_at, node: (
        <button key="fold" className="flex w-full items-center gap-3 text-xs text-zinc-500 hover:text-brand-600" onClick={() => setExpandAll(id)}>
          <span className="h-px flex-1 bg-zinc-200 dark:bg-zinc-800" />{folded.length} earlier message{folded.length === 1 ? '' : 's'}<span className="h-px flex-1 bg-zinc-200 dark:bg-zinc-800" />
        </button>) })
      return
    }
    thread.push({ at: m.sent_at, node: <MessageCard key={m.id} m={m} /> })
  })
  if (showActivity) {
    for (const ev of activity.data?.items ?? []) {
      const text = describeEvent(ev)
      if (text) thread.push({ at: ev.at, node: (
        <p key={`ev${ev.id}`} className="flex items-center justify-center gap-1.5 text-center text-xs text-zinc-500">
          {ev.action === 'automation_applied' ? <Zap size={12} className="text-amber-500" /> : <Activity size={12} />}
          <span>{text}</span><span className="text-zinc-400" title={fullTime(ev.at)}>· {ago(ev.at)}</span>
        </p>) })
    }
  }
  thread.sort((a, b) => a.at.localeCompare(b.at))

  const barBtn = 'btn-ghost shrink-0 border border-zinc-200 bg-white py-1.5 dark:border-zinc-700 dark:bg-zinc-900'

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* Header */}
      <header className="border-b border-zinc-200 bg-white px-3 pt-2.5 md:px-5 dark:border-zinc-800 dark:bg-zinc-900">
        <div className="flex items-start gap-2">
          <button className="btn-ghost -ml-1 mt-0.5 p-1.5" onClick={() => leave(() => nav(back))} aria-label="Back to tickets" title="Back to tickets (Esc)"><ArrowLeft size={18} /></button>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-xs text-zinc-400">#{t.id}</span>
              <StatusPill s={t.status} />
              <ProjectChip name={t.project_name} color={t.project_color} keyText={t.project_key} group={t.group_name} groupColor={t.group_color} />
              {t.category && <span className="rounded bg-zinc-100 px-1.5 py-0.5 text-[11px] text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300" title="Gmail sorted this mail into this tab">Gmail · {TAB_LABEL[t.category] ?? t.category}</span>}
            </div>
            <h1 className="mt-0.5 line-clamp-3 text-base font-semibold leading-snug sm:text-lg" title={t.subject}>{t.subject || '(no subject)'}</h1>
            <p className="truncate text-xs text-zinc-500">
              {t.requester_name ? <>{t.requester_name}<span className="hidden text-zinc-400 sm:inline"> &lt;{t.requester_email}&gt;</span></> : t.requester_email}
              <span className="hidden sm:inline">{' · '}via <span style={{ color: t.mailbox_color }}>{t.mailbox_email}</span></span>{' · '}updated {ago(t.last_message_at)}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {ids.length > 1 && pos >= 0 && (
              <div className="flex items-center rounded-md border border-zinc-200 dark:border-zinc-700">
                <button className="p-1.5 text-zinc-500 hover:text-zinc-900 disabled:opacity-30 dark:hover:text-zinc-100" disabled={!prevId} onClick={() => prevId && leave(() => go(prevId))} aria-label="Previous ticket" title="Previous (k)"><ChevronLeft size={15} /></button>
                <span className="px-1 text-xs tabular-nums text-zinc-500">{pos + 1}/{ids.length}</span>
                <button className="p-1.5 text-zinc-500 hover:text-zinc-900 disabled:opacity-30 dark:hover:text-zinc-100" disabled={!nextId} onClick={() => nextId && leave(() => go(nextId))} aria-label="Next ticket" title="Next (j)"><ChevronRight size={15} /></button>
              </div>
            )}
            <button className="btn-ghost hidden p-2 lg:flex" onClick={togglePanel} aria-label={panel ? 'Hide properties' : 'Show properties'} title={panel ? 'Hide properties' : 'Show properties'}>
              {panel ? <PanelRightClose size={16} /> : <PanelRightOpen size={16} />}
            </button>
          </div>
        </div>

        {/* Action bar */}
        <div className="-mx-3 mt-2 flex items-center gap-1.5 overflow-x-auto px-3 pb-2.5 md:-mx-5 md:px-5" role="toolbar" aria-label="Ticket actions">
          <button className={barBtn} onClick={() => startCompose('reply')} title="Reply (r)"><CornerUpLeft size={14} />Reply</button>
          <button className={barBtn} onClick={() => startCompose('note')} title="Add an internal note (n)"><StickyNote size={14} />Add note</button>
          <span className="mx-1 h-5 w-px shrink-0 bg-zinc-200 dark:bg-zinc-700" />
          {done
            ? <button className={barBtn} onClick={() => update.mutate({ status: 'open' })} disabled={update.isPending}><RotateCcw size={14} />Reopen</button>
            : <button className={`${barBtn} text-emerald-700 dark:text-emerald-400`} onClick={() => closeOut.mutate({ status: 'resolved', tid: id })} disabled={closeOut.isPending}
              title={dirty ? 'Save your changes, resolve and open the next ticket (e)' : nextId ? 'Resolve and open the next ticket (e)' : 'Resolve (e)'}><CheckCircle2 size={14} />Resolve</button>}
          <Popover width="w-64" button={(open, toggle) => <button className={`${barBtn} ${open ? 'bg-zinc-100 dark:bg-zinc-800' : ''}`} onClick={toggle} aria-haspopup="menu" aria-expanded={open}><Bell size={14} />Snooze<ChevronDown size={12} className="text-zinc-400" /></button>}>
            {(close) => <SnoozeMenu onPick={(at) => { close(); update.mutate({ status: 'snoozed', snoozed_until: at.toISOString() }) }} />}
          </Popover>
          {t.status !== 'spam' && (
            <ConfirmButton className={`${barBtn} text-red-600`} onConfirm={() => closeOut.mutate({ status: 'spam', tid: id })} confirmLabel="Mark as spam?" title="Mark as spam and open the next ticket" ariaLabel="Mark as spam">
              <ShieldOff size={14} />Spam
            </ConfirmButton>
          )}
          {unsubKind && (lastUnsub && lastUnsub.data?.method !== 'link'
            ? <span className="flex shrink-0 items-center gap-1 rounded-md bg-emerald-50 px-2 py-1.5 text-xs text-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-300" title={fullTime(lastUnsub.at)}><MailMinus size={13} />Unsubscribed {ago(lastUnsub.at)}</span>
            : <ConfirmButton className={barBtn} onConfirm={() => unsubscribe.mutate()} disabled={unsubscribe.isPending}
              confirmLabel={unsubKind === 'email' ? 'Send unsubscribe email?' : unsubKind === 'link' ? 'Open unsubscribe page?' : 'Unsubscribe?'}
              title={unsubKind === 'one-click' ? 'Ask the sender to stop this mail (one click, no email sent)' : unsubKind === 'email' ? 'Sends an unsubscribe email from this mailbox' : 'Opens the sender’s unsubscribe page'}
              ariaLabel="Unsubscribe from this sender"><MailMinus size={14} />{unsubscribe.isPending ? 'Unsubscribing…' : 'Unsubscribe'}</ConfirmButton>)}
          <Popover width="w-64" button={(open, toggle) => <button className={`${barBtn} ${open ? 'bg-zinc-100 dark:bg-zinc-800' : ''}`} onClick={toggle} aria-label="More actions" aria-haspopup="menu" aria-expanded={open}><MoreHorizontal size={14} />More</button>}>
            {(close) => (
              <div className="max-h-[70vh] overflow-y-auto text-sm" role="menu">
                <MenuItem icon={<MailOpen size={14} />} onClick={() => { close(); leave(() => markUnread.mutate()) }}>Mark as unread and go back</MenuItem>
                <p className="mt-1 border-t border-zinc-100 px-2 pb-1 pt-2 text-[11px] font-medium uppercase tracking-wide text-zinc-400 dark:border-zinc-800">Create board issue in</p>
                {boards.data?.items.filter((p) => !p.archived).map((p) => (
                  <MenuItem key={p.id} icon={<KanbanSquare size={14} />} disabled={toIssue.isPending} onClick={() => { close(); leave(() => toIssue.mutate(p.id)) }}>
                    <span className="rounded px-1 font-mono text-[10px] text-white" style={{ background: p.color }}>{p.key}</span>{p.name}
                  </MenuItem>
                ))}
                {boards.data?.items.length === 0 && <Link to="/boards" className="block px-2 py-1.5 text-xs text-brand-600">Create a board first</Link>}
                <p className="mt-1 border-t border-zinc-100 px-2 pb-1 pt-2 text-[11px] font-medium uppercase tracking-wide text-zinc-400 dark:border-zinc-800">Draft knowledge article in</p>
                {kbSpaces.data?.items.filter((s) => s.kind === 'normal').map((s) => (
                  <MenuItem key={s.id} icon={<BookOpen size={14} />} disabled={toArticle.isPending} onClick={() => { close(); leave(() => toArticle.mutate(s.id)) }}>
                    <span className="h-2 w-2 rounded-full" style={{ background: s.color }} />{s.name}
                  </MenuItem>
                ))}
              </div>
            )}
          </Popover>
        </div>

        {/* Phones: switch between the conversation and the properties */}
        <div className="-mx-3 flex border-t border-zinc-100 lg:hidden dark:border-zinc-800" role="tablist" aria-label="Ticket sections">
          {(['conversation', 'details'] as const).map((k) => (
            <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)}
              className={`flex-1 py-2 text-sm ${tab === k ? 'border-b-2 border-brand-600 font-medium text-zinc-900 dark:text-zinc-100' : 'text-zinc-500'}`}>
              {k === 'conversation' ? `Conversation (${messages.length})` : <>Properties{dirty && <span className="ml-1 text-amber-600">•</span>}</>}
            </button>
          ))}
        </div>
      </header>

      {notice?.id === id && (
        <div className="flex items-center gap-2 border-b border-emerald-200 bg-emerald-50 px-4 py-2 text-sm text-emerald-900 md:px-6 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200" role="status">
          <Check size={14} /><span className="flex-1">{notice.text}</span>
          {!done && <button className="text-xs font-medium underline" onClick={() => { setNotice(null); closeOut.mutate({ status: 'resolved', tid: id }) }}>Resolve this ticket</button>}
          <button className="p-1" onClick={() => setNotice(null)} aria-label="Dismiss"><X size={14} /></button>
        </div>
      )}
      {(update.error || closeOut.error || unsubscribe.error || markUnread.error) && (
        <div className="border-b border-red-200 px-4 py-2 md:px-6 dark:border-red-900"><FormError error={update.error || closeOut.error || unsubscribe.error || markUnread.error} /></div>
      )}

      <div className="flex min-h-0 flex-1">
        <div className={`${tab === 'conversation' ? 'flex' : 'hidden'} min-w-0 flex-1 flex-col lg:flex`}>
          <div className="flex-1 space-y-4 overflow-y-auto bg-zinc-50 px-3 py-4 md:px-6 md:py-5 dark:bg-zinc-950">
            <div className="flex justify-end">
              <label className="flex items-center gap-1.5 text-xs text-zinc-500">
                <input type="checkbox" checked={showActivity} onChange={(e) => { setShowActivity(e.target.checked); localStorage.setItem('wd.ticket.activity', e.target.checked ? '1' : '0') }} />
                <Activity size={12} />Show activity
              </label>
            </div>
            {thread.map((x) => x.node)}
            {composeMode
              ? <Composer key={id} ticket={t} mode={composeMode} onMode={(m) => setCompose({ id, mode: m })} onClose={stopCompose} onSent={refresh}
                onResolved={() => { const next = nextAfter(id); if (next) go(next); else nav(back) }} />
              : (
                <div className="flex flex-wrap items-center gap-2 rounded-xl border border-dashed border-zinc-300 bg-white px-4 py-3 dark:border-zinc-700 dark:bg-zinc-900">
                  <button className="btn-primary" onClick={() => startCompose('reply')}><CornerUpLeft size={14} />Reply</button>
                  <button className="btn-ghost border border-zinc-200 dark:border-zinc-700" onClick={() => startCompose('note')}><StickyNote size={14} />Add note</button>
                  <span className="ml-auto hidden text-xs text-zinc-400 sm:inline"><kbd className="kbd">r</kbd> reply · <kbd className="kbd">n</kbd> note · <kbd className="kbd">e</kbd> resolve</span>
                </div>
              )}
          </div>
        </div>
        <aside className={`${tab === 'details' ? 'block' : 'hidden'} ${panel ? 'lg:block' : 'lg:hidden'} w-full shrink-0 overflow-y-auto border-l border-zinc-200 bg-zinc-50 p-3 lg:w-80 lg:p-4 dark:border-zinc-800 dark:bg-zinc-950`} aria-label="Ticket properties">
          {sidebar}
        </aside>
      </div>
    </div>
  )
}

function PropField({ label, htmlFor, changed, children }: { label: string; htmlFor?: string; changed?: boolean; children: ReactNode }) {
  return (
    <div>
      <label htmlFor={htmlFor} className="label flex items-center gap-1">
        {label}{changed && <span className="h-1.5 w-1.5 rounded-full bg-amber-500" aria-label="changed" />}
      </label>
      {children}
    </div>
  )
}

function MenuItem({ icon, children, onClick, disabled }: { icon: ReactNode; children: ReactNode; onClick: () => void; disabled?: boolean }) {
  return (
    <button role="menuitem" disabled={disabled} onClick={onClick}
      className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-zinc-100 disabled:opacity-50 dark:hover:bg-zinc-800">
      <span className="shrink-0 text-zinc-400">{icon}</span>{children}
    </button>
  )
}

// Quick snooze times plus a custom date and time.
function SnoozeMenu({ onPick }: { onPick: (at: Date) => void }) {
  const [custom, setCustom] = useState('')
  const at = custom ? new Date(custom) : null
  const valid = !!at && !Number.isNaN(at.getTime()) && at.getTime() > Date.now()
  return (
    <div role="menu">
      {snoozeOptions().map((o) => (
        <button key={o.label} role="menuitem" className="flex w-full items-center justify-between rounded px-2 py-1.5 text-left text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800" onClick={() => onPick(o.at)}>
          {o.label}<span className="text-xs text-zinc-400">{o.at.toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' })}</span>
        </button>
      ))}
      <div className="mt-1 border-t border-zinc-100 px-2 pb-1 pt-2 dark:border-zinc-800">
        <label htmlFor="snooze-custom" className="label">Pick a date and time</label>
        <div className="flex gap-1.5">
          <input id="snooze-custom" type="datetime-local" className="input py-1 text-xs" value={custom} onChange={(e) => setCustom(e.target.value)} />
          <button className="btn-primary px-2 py-1 text-xs" disabled={!valid} onClick={() => at && onPick(at)}>Snooze</button>
        </div>
        {custom && !valid && <p className="mt-1 text-xs text-red-600">Pick a time in the future.</p>}
      </div>
    </div>
  )
}

interface ActivityEvent { id: number; action: string; data: Record<string, unknown>; at: string }

// Human wording for activity worth showing between messages; messages
// themselves (received, replied, notes) are already in the thread.
function describeEvent(ev: ActivityEvent): string | null {
  const d = ev.data ?? {}
  switch (ev.action) {
    case 'automation_applied': return `Rule “${String(d.rule ?? '')}” applied`
    case 'updated': {
      const parts: string[] = []
      if (d.status) parts.push(`status → ${STATUS_LABEL[d.status as keyof typeof STATUS_LABEL] ?? String(d.status)}`)
      if (d.priority) parts.push(`priority → ${PRIORITY_LABEL[d.priority as keyof typeof PRIORITY_LABEL] ?? String(d.priority)}`)
      if ('project' in d) parts.push(`moved to project ${String(d.project)}`)
      if ('group' in d) parts.push(d.group ? `moved to group ${String(d.group)}` : 'removed from its group')
      if (d.snoozed_until) parts.push(`snoozed until ${fullTime(String(d.snoozed_until))}`)
      return parts.length ? parts.join(', ').replace(/^./, (c) => c.toUpperCase()) : null
    }
    case 'tag_added': return `Tagged “${String(d.tag ?? '')}”`
    case 'tag_removed': return `Tag “${String(d.tag ?? '')}” removed`
    case 'unsubscribed': return d.method === 'link' ? 'Opened the sender’s unsubscribe page' : d.method === 'email' ? 'Unsubscribe email sent' : 'Unsubscribed from this sender'
    case 'issue_created': return 'Board issue created from this ticket'
    case 'article_created': return 'Knowledge article drafted from this ticket'
    case 'follow_up_due': return 'Follow-up time reached; reopened'
    case 'snooze_ended': return 'Snooze ended; back in the queue'
    default: return null
  }
}
