import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Activity, ArrowLeft, Bell, BookOpen, CheckCircle2, ChevronDown, ChevronLeft, ChevronRight, Clock, KanbanSquare, Zap, Mail, PanelRightClose, PanelRightOpen,
  ShieldOff, Tag as TagIcon, UserPlus, UserRound,
} from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom'
import { FormError } from '../../auth/AuthLayout'
import { LinkedItems } from '../../components/LinkedItems'
import { TimePanel } from '../../components/Timer'
import { del, get, patch, post, put } from '../../lib/api'
import { fullTime, initials, relTime, slaClass, slaLabel } from '../../lib/format'
import type { KBSpace, Project, Tag, TicketDetail } from '../../lib/types'
import { Composer, MessageCard, snoozeOptions } from './Conversation'
import { MovePicker, Popover, PRIORITIES, PRIORITY_DOT, PRIORITY_LABEL, ProjectChip, STATUS_LABEL, STATUSES, StatusPill } from './shared'

// A ticket on its own page: the conversation in the middle, properties on
// the right (Freshdesk-style), with transfer between projects and groups.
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
  const neighbour = (step: 1 | -1) => {
    const cur = Number(window.location.pathname.split('/').pop())
    const i = ids.indexOf(cur)
    return i >= 0 ? ids[i + step] : undefined
  }
  // After resolving or marking spam, move on to the next ticket (triage flow).
  const advance = () => (nextId ? go(nextId) : nav(back))
  const key = ['ticket', id]
  const detail = useQuery({ queryKey: key, queryFn: () => get<TicketDetail>(`/api/tickets/${id}`), enabled: id > 0 })
  const tags = useQuery({ queryKey: ['tags'], queryFn: () => get<{ items: Tag[] }>('/api/tags') })
  const refresh = () => ['ticket', 'tickets', 'tickets-fresh', 'ticket-counts', 'project-counts', 'ticket-groups', 'ticket-activity'].forEach((k) => qc.invalidateQueries({ queryKey: [k] }))
  useEffect(() => {
    if (detail.isSuccess) ['tickets', 'ticket-counts', 'project-counts'].forEach((k) => qc.invalidateQueries({ queryKey: [k] }))
  }, [detail.isSuccess, qc])

  const update = useMutation({ mutationFn: (body: Record<string, unknown>) => patch(`/api/tickets/${id}`, body), onSuccess: refresh })
  // Resolve/spam the ticket that is on screen at the moment of the action
  // (keys can fire before a re-render), then open its next neighbour.
  const closeOut = useMutation({
    mutationFn: async ({ status, tid }: { status: 'resolved' | 'spam'; tid: number }) => { await patch(`/api/tickets/${tid}`, { status }); return tid },
    onSuccess: (tid) => {
      refresh()
      const i = ids.indexOf(tid)
      const next = i >= 0 ? ids[i + 1] : undefined
      if (next) go(next); else nav(back)
    },
  })
  const activity = useQuery({
    queryKey: ['ticket-activity', id],
    queryFn: () => get<{ items: ActivityEvent[] }>(`/api/activity?entity_type=ticket&entity_id=${id}&limit=100`),
  })
  const [showActivity, setShowActivity] = useState(() => localStorage.getItem('wd.ticket.activity') !== '0')
  const [expandAll, setExpandAll] = useState(false)
  useEffect(() => setExpandAll(false), [id])
  const toggleTag = useMutation({
    mutationFn: ({ tag, on }: { tag: number; on: boolean }) => (on ? put(`/api/tickets/${id}/tags/${tag}`) : del(`/api/tickets/${id}/tags/${tag}`)),
    onSuccess: refresh,
  })
  const contact = useQuery({
    queryKey: ['contact-by-email', detail.data?.ticket.requester_email],
    queryFn: () => get<{ contact: { id: number; name: string } | null }>(`/api/contacts/by-email?email=${encodeURIComponent(detail.data!.ticket.requester_email)}`).then((r) => r.contact),
    enabled: !!detail.data?.ticket.requester_email,
  })
  const toContact = useMutation({
    mutationFn: () => post<{ contact: { id: number } }>(`/api/tickets/${id}/contact`),
    onSuccess: (r) => { qc.invalidateQueries({ queryKey: ['contact-by-email'] }); nav(`/contacts/people?contact=${r.contact.id}`) },
  })
  const projects = useQuery({ queryKey: ['projects'], queryFn: () => get<{ items: Project[] }>('/api/projects') })
  const toIssue = useMutation({
    mutationFn: (projectId: number) => post<{ id: number; project_id: number }>(`/api/tickets/${id}/issue`, { project_id: projectId }),
    onSuccess: (is) => { qc.invalidateQueries({ queryKey: ['links'] }); nav(`/boards/${is.project_id}?issue=${is.id}`) },
  })
  const kbSpaces = useQuery({ queryKey: ['kb-spaces'], queryFn: () => get<{ items: KBSpace[] }>('/api/kb/spaces') })
  const toArticle = useMutation({
    mutationFn: (spaceId: number) => post<{ id: number }>(`/api/tickets/${id}/article`, { space_id: spaceId }),
    onSuccess: (p) => { qc.invalidateQueries({ queryKey: ['links'] }); nav(`/kb/${p.id}?edit=1`) },
  })
  const [panel, setPanel] = useState(() => window.matchMedia('(min-width: 1024px)').matches && localStorage.getItem('wd.ticket.panel') !== '0')
  const togglePanel = () => setPanel((v) => { if (window.matchMedia('(min-width: 1024px)').matches) localStorage.setItem('wd.ticket.panel', v ? '0' : '1'); return !v })

  // e = resolve, Esc = back to the list
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('input, textarea, select, [contenteditable]') || e.metaKey || e.ctrlKey) return
      if (e.key === 'e') closeOut.mutate({ status: 'resolved', tid: Number(window.location.pathname.split('/').pop()) })
      if (e.key === 'j') { const n = neighbour(1); if (n) go(n) }
      if (e.key === 'k') { const n = neighbour(-1); if (n) go(n) }
      if (e.key === 'Escape' && !document.querySelector('[role=dialog], .card.absolute')) nav(back)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  if (detail.isPending) return <div className="p-8 text-sm text-zinc-500">Loading ticket…</div>
  if (detail.isError) return <div className="p-8"><FormError error={detail.error} /><Link to={back} className="mt-3 inline-block text-sm text-brand-600 hover:underline">Back to tickets</Link></div>
  const { ticket: t, messages } = detail.data
  const tagIds = new Set(t.tags.map((g) => g.id))
  const inbound = messages.filter((m) => m.direction === 'in').length

  const properties = (
    <div className="space-y-5 text-sm">
      <Field label="Status">
        <select className="input py-1.5" value={t.status === 'snoozed' ? 'open' : t.status} onChange={(e) => update.mutate({ status: e.target.value })} aria-label="Status">
          {STATUSES.filter((s) => s !== 'snoozed').map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
        </select>
        {t.status === 'snoozed' && t.snoozed_until && <p className="mt-1 text-xs text-violet-700 dark:text-violet-300">Snoozed until {fullTime(t.snoozed_until)}</p>}
      </Field>
      <Field label="Priority">
        <div className="grid grid-cols-4 gap-1" role="radiogroup" aria-label="Priority">
          {[...PRIORITIES].reverse().map((p) => (
            <button key={p} role="radio" aria-checked={t.priority === p} onClick={() => update.mutate({ priority: p })}
              className={`flex items-center justify-center gap-1 rounded-md border px-1 py-1.5 text-xs ${t.priority === p ? 'border-brand-500 bg-brand-50 font-medium dark:bg-brand-500/15' : 'border-zinc-200 hover:border-zinc-300 dark:border-zinc-700'}`}>
              <span className={`h-1.5 w-1.5 rounded-full ${PRIORITY_DOT[p]}`} />{PRIORITY_LABEL[p]}
            </button>
          ))}
        </div>
      </Field>
      <Field label="Project and group">
        <div className="flex items-center justify-between gap-2 rounded-md border border-zinc-200 px-2.5 py-2 dark:border-zinc-700">
          <ProjectChip name={t.project_name} color={t.project_color} keyText={t.project_key} group={t.group_name} groupColor={t.group_color} />
          <MovePicker compact label="Move" current={{ project_id: t.project_id, group_id: t.group_id }}
            onPick={(d) => update.mutate(d.group_id ? { group_id: d.group_id } : { project_id: d.project_id, group_id: 0 })} />
        </div>
      </Field>
      <Field label="Tags">
        <div className="flex flex-wrap items-center gap-1.5">
          {t.tags.map((g) => (
            <span key={g.id} className="inline-flex items-center gap-1 rounded-full py-0.5 pl-2 pr-1 text-xs text-white" style={{ background: g.color }}>
              {g.name}<button className="rounded-full px-1 hover:bg-black/20" onClick={() => toggleTag.mutate({ tag: g.id, on: false })} aria-label={`Remove ${g.name}`}>×</button>
            </span>
          ))}
          <Popover width="w-56" button={(open, toggle) => <button className={`btn-ghost px-2 py-0.5 text-xs ${open ? 'bg-zinc-200 dark:bg-zinc-800' : ''}`} onClick={toggle}><TagIcon size={12} />Add</button>}>
            {() => (
              <div className="max-h-64 overflow-y-auto">
                {tags.data?.items.length === 0 && <Link to="/settings/tags" className="block p-2 text-xs text-brand-600">Create tags in Settings</Link>}
                {tags.data?.items.map((g) => (
                  <label key={g.id} className="flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800">
                    <input type="checkbox" checked={tagIds.has(g.id)} onChange={(e) => toggleTag.mutate({ tag: g.id, on: e.target.checked })} />
                    <span className="h-2.5 w-2.5 rounded-full" style={{ background: g.color }} />{g.name}
                  </label>
                ))}
              </div>
            )}
          </Popover>
        </div>
      </Field>
      {(t.sla_due_at || t.follow_up_at) && (
        <Field label="Timers">
          <div className="flex flex-wrap gap-1.5">
            {t.sla_due_at && (() => { const s = slaLabel(t.sla_due_at); return <span className={`rounded px-1.5 py-0.5 text-xs font-medium ${slaClass[s.level]}`} title="First-response target for this priority">{s.text}</span> })()}
            {t.follow_up_at && <span className="rounded bg-sky-100 px-1.5 py-0.5 text-xs text-sky-800 dark:bg-sky-950 dark:text-sky-200" title="Reopens if they have not replied">Follow up {fullTime(t.follow_up_at)}</span>}
          </div>
        </Field>
      )}

      <section className="rounded-lg border border-zinc-200 p-3 dark:border-zinc-800">
        <div className="flex items-center gap-2.5">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-zinc-200 text-xs font-semibold dark:bg-zinc-700">{initials(t.requester_name, t.requester_email)}</span>
          <div className="min-w-0">
            <p className="truncate font-medium">{t.requester_name || t.requester_email}</p>
            <p className="truncate text-xs text-zinc-500">{t.requester_email}</p>
          </div>
        </div>
        <div className="mt-2.5 flex flex-wrap gap-1.5">
          {contact.data
            ? <button className="btn-ghost px-2 py-1 text-xs" onClick={() => nav(`/contacts/people?contact=${contact.data!.id}`)}><UserRound size={13} />Open contact</button>
            : <button className="btn-ghost px-2 py-1 text-xs" onClick={() => toContact.mutate()} disabled={toContact.isPending}><UserPlus size={13} />Save as contact</button>}
          <Link to={`/tickets?view=all&q=${encodeURIComponent(t.requester_email)}`} className="btn-ghost px-2 py-1 text-xs"><Mail size={13} />Their tickets</Link>
        </div>
      </section>

      <section className="space-y-1.5">
        <p className="label">Create from this ticket</p>
        <Popover width="w-64" button={(open, toggle) => <button className={`btn-ghost w-full justify-start py-1.5 ${open ? 'bg-zinc-200 dark:bg-zinc-800' : ''}`} onClick={toggle}><KanbanSquare size={14} />Board issue<ChevronDown size={12} className="ml-auto text-zinc-400" /></button>}>
          {() => (
            <div>
              <p className="px-2 py-1 text-xs text-zinc-500">Create an issue on a board, linked to this ticket:</p>
              {projects.data?.items.length === 0 && <Link to="/boards" className="block px-2 py-1.5 text-xs text-brand-600">Create a board first</Link>}
              {projects.data?.items.filter((p) => !p.archived).map((p) => (
                <button key={p.id} className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800" disabled={toIssue.isPending} onClick={() => toIssue.mutate(p.id)}>
                  <span className="rounded px-1 font-mono text-[10px] text-white" style={{ background: p.color }}>{p.key}</span>{p.name}
                </button>
              ))}
            </div>
          )}
        </Popover>
        <Popover width="w-60" button={(open, toggle) => <button className={`btn-ghost w-full justify-start py-1.5 ${open ? 'bg-zinc-200 dark:bg-zinc-800' : ''}`} onClick={toggle}><BookOpen size={14} />Knowledge article<ChevronDown size={12} className="ml-auto text-zinc-400" /></button>}>
          {() => (
            <div>
              {kbSpaces.data?.items.filter((s) => s.kind === 'normal').map((s) => (
                <button key={s.id} className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800" disabled={toArticle.isPending} onClick={() => toArticle.mutate(s.id)}>
                  <span className="h-2 w-2 rounded-full" style={{ background: s.color }} />{s.name}
                </button>
              ))}
            </div>
          )}
        </Popover>
      </section>

      <section><p className="label flex items-center gap-1"><Clock size={11} />Time</p><TimePanel type="ticket" id={id} /></section>
      <section><p className="label">Linked</p><LinkedItems type="ticket" id={id} /></section>
      <section className="text-xs text-zinc-500">
        <p>Received in <span style={{ color: t.mailbox_color }}>{t.mailbox_email}</span></p>
        <p>Created {fullTime(t.created_at)} · {t.message_count} message{t.message_count === 1 ? '' : 's'} ({inbound} from them)</p>
      </section>
      <FormError error={update.error || toIssue.error || toArticle.error || toContact.error || toggleTag.error} />
    </div>
  )

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* Top bar */}
      <div className="border-b border-zinc-200 bg-white px-3 py-2.5 md:px-5 dark:border-zinc-800 dark:bg-zinc-900">
        <div className="flex items-start gap-2">
          <Link to={back} className="btn-ghost -ml-1 mt-0.5 p-1.5" aria-label="Back to tickets" title="Back to tickets (Esc)"><ArrowLeft size={18} /></Link>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-xs text-zinc-400">#{t.id}</span>
              <StatusPill s={t.status} />
              <ProjectChip name={t.project_name} color={t.project_color} keyText={t.project_key} group={t.group_name} groupColor={t.group_color} />
            </div>
            <h1 className="mt-0.5 text-lg font-semibold leading-snug">{t.subject || '(no subject)'}</h1>
            <p className="text-xs text-zinc-500">{t.requester_name || t.requester_email} · updated {relTime(t.last_message_at)} ago</p>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <Popover align="right" width="w-48" button={(open, toggle) => <button className={`btn-ghost hidden py-1.5 sm:flex ${open ? 'bg-zinc-200 dark:bg-zinc-800' : ''}`} onClick={toggle}><Bell size={14} />Snooze</button>}>
              {(close) => snoozeOptions().map((o) => (
                <button key={o.label} className="block w-full rounded px-2 py-1.5 text-left text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800"
                  onClick={() => { close(); update.mutate({ status: 'snoozed', snoozed_until: o.at.toISOString() }) }}>{o.label}</button>
              ))}
            </Popover>
            <button className="btn-ghost hidden py-1.5 text-red-600 sm:flex" onClick={() => closeOut.mutate({ status: 'spam', tid: id })} title="Mark as spam and open the next ticket"><ShieldOff size={14} /></button>
            <button className="btn-primary py-1.5" onClick={() => closeOut.mutate({ status: 'resolved', tid: id })} title={nextId ? 'Resolve and open the next ticket (e)' : 'Resolve (e)'}><CheckCircle2 size={14} /><span className="hidden sm:inline">Resolve</span></button>
            {ids.length > 1 && pos >= 0 && (
              <div className="ml-1 hidden items-center rounded-md border border-zinc-200 md:flex dark:border-zinc-700">
                <button className="p-1.5 text-zinc-500 hover:text-zinc-900 disabled:opacity-30 dark:hover:text-zinc-100" disabled={!prevId} onClick={() => prevId && go(prevId)} aria-label="Previous ticket" title="Previous (k)"><ChevronLeft size={15} /></button>
                <span className="px-1 text-xs tabular-nums text-zinc-500">{pos + 1}/{ids.length}</span>
                <button className="p-1.5 text-zinc-500 hover:text-zinc-900 disabled:opacity-30 dark:hover:text-zinc-100" disabled={!nextId} onClick={() => nextId && go(nextId)} aria-label="Next ticket" title="Next (j)"><ChevronRight size={15} /></button>
              </div>
            )}
            <button className="btn-ghost p-2" onClick={togglePanel} aria-label={panel ? 'Hide details' : 'Show details'} title={panel ? 'Hide details' : 'Show details'}>
              {panel ? <PanelRightClose size={16} /> : <PanelRightOpen size={16} />}
            </button>
          </div>
        </div>
      </div>

      <div className="flex min-h-0 flex-1">
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex-1 space-y-4 overflow-y-auto bg-zinc-50 px-3 py-4 md:px-6 md:py-5 dark:bg-zinc-950">
            <div className="flex justify-end">
              <label className="flex items-center gap-1.5 text-xs text-zinc-500">
                <input type="checkbox" checked={showActivity} onChange={(e) => { setShowActivity(e.target.checked); localStorage.setItem('wd.ticket.activity', e.target.checked ? '1' : '0') }} />
                <Activity size={12} />Show activity
              </label>
            </div>
            {(() => {
              // Long threads: keep the first and the last two messages open.
              const folded = !expandAll && messages.length > 4 ? messages.slice(1, -2) : []
              const foldedIds = new Set(folded.map((m) => m.id))
              const items: { at: string; node: ReactNode }[] = []
              messages.forEach((m) => {
                if (foldedIds.has(m.id)) {
                  if (m.id === folded[0].id) items.push({ at: m.sent_at, node: (
                    <button key="fold" className="flex w-full items-center gap-3 text-xs text-zinc-500 hover:text-brand-600" onClick={() => setExpandAll(true)}>
                      <span className="h-px flex-1 bg-zinc-200 dark:bg-zinc-800" />{folded.length} earlier message{folded.length === 1 ? '' : 's'}<span className="h-px flex-1 bg-zinc-200 dark:bg-zinc-800" />
                    </button>) })
                  return
                }
                items.push({ at: m.sent_at, node: <MessageCard key={m.id} m={m} /> })
              })
              if (showActivity) {
                for (const ev of activity.data?.items ?? []) {
                  const text = describeEvent(ev)
                  if (text) items.push({ at: ev.at, node: (
                    <p key={`ev${ev.id}`} className="flex items-center justify-center gap-1.5 text-center text-xs text-zinc-500">
                      {ev.action === 'automation_applied' ? <Zap size={12} className="text-amber-500" /> : <Activity size={12} />}
                      <span>{text}</span><span className="text-zinc-400">· {relTime(ev.at)} ago</span>
                    </p>) })
                }
              }
              return items.sort((a, b) => a.at.localeCompare(b.at)).map((x) => x.node)
            })()}
          </div>
          <Composer ticket={t} onSent={refresh} onResolved={advance} />
        </div>
        {panel && (
          <aside className="fixed inset-y-0 right-0 z-40 w-80 max-w-[90vw] overflow-y-auto border-l border-zinc-200 bg-white p-4 shadow-2xl lg:static lg:z-auto lg:shadow-none dark:border-zinc-800 dark:bg-zinc-900" aria-label="Ticket details">
            <div className="mb-4 flex items-center justify-between lg:hidden">
              <h2 className="text-sm font-semibold">Details</h2>
              <button className="btn-ghost p-1" onClick={togglePanel} aria-label="Close details"><PanelRightClose size={16} /></button>
            </div>
            {properties}
          </aside>
        )}
      </div>
    </div>
  )
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <div><p className="label">{label}</p>{children}</div>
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
    case 'issue_created': return 'Board issue created from this ticket'
    case 'article_created': return 'Knowledge article drafted from this ticket'
    case 'follow_up_due': return 'Follow-up time reached; reopened'
    case 'snooze_ended': return 'Snooze ended; back in the queue'
    default: return null
  }
}
