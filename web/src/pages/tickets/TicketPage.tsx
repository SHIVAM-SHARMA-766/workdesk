import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Activity, Archive, ArchiveRestore, ArrowLeft, AtSign, Bell, BookOpen, Check, CheckCircle2, ChevronDown, ChevronLeft, ChevronRight, CornerUpLeft, Eye, Forward, KanbanSquare, MailMinus,
  Merge, MailOpen, MoreVertical, Search, User, PanelLeftOpen, PanelRightClose, PanelRightOpen, RotateCcw, ShieldOff, StickyNote, Trash2, Wand2, X, Zap,
} from 'lucide-react'
import { useCallback, useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react'
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { FormError } from '../../auth/AuthLayout'
import { ConfirmButton } from '../../components/ConfirmButton'
import { HelpTip } from '../../components/HelpTip'
import { ApiError, del, get, patch, post, put } from '../../lib/api'
import { ago, daysLeft, fmtDate, fmtDateTime, fullTime, ymd } from '../../lib/format'
import { dueState, SlaBlock, useNow } from '../../components/Sla'
import type { KBSpace, Mailbox, Priority, Project, Scenario, Tag, Teammate, Ticket, TicketDetail, TicketField, TicketSource, TicketStatus, Watcher } from '../../lib/types'
import { Composer, loadDraft, type ComposeMode } from './Composer'
import { PresenceBar, usePresence, type PresenceState } from './Presence'
import { MessageCard, snoozeOptions } from './Conversation'
import { Popover, PRIORITIES, PRIORITY_DOT, PRIORITY_LABEL, ProjectChip, SOURCE_LABEL, SOURCES, SourceIcon, STATUS_DOT, STATUS_LABEL, statusChoices, statusKeyOf, useCustomStatuses, useGroups, useProjectCounts, useSingleProject, VIEW_LABEL } from './shared'
import { TicketContext } from './TicketContext'
import { SpamBanner } from './SpamBanner'
import { TicketTasks, useTicketTasks } from './TicketTasks'
import { RelatedTickets } from './RelatedTickets'
import { CopiesBanner } from './Mailboxes'
import { clickedTask, drawerMode, TaskDrawers, useWidth } from '../tasks/TaskDrawers'
import { TagPicker } from './TagPicker'
import { FieldInput } from './FieldInput'
import { appliesTo, fieldText, isEmpty, sameValue, useFields } from '../../lib/fields'
import { optionLabel, personName, useTeam, useTeams } from '../../lib/team'
import { useAccess } from '../../lib/access'
import { TicketListPane } from './TicketListPane'
import { ScenarioMenu } from './Scenarios'
import { DateTimeInput } from '../../components/DateInput'

const TAB_LABEL: Record<string, string> = { updates: 'Updates', promotions: 'Promotions', social: 'Social', forums: 'Forums' }

// The editable properties. Each change saves by itself a moment after it is
// made (a quick run of edits goes out as one request), like the list rows.
interface Props { status: string; // a built-in status or s<id> for a custom one
  priority: Priority; project_id: number | null; group_id: number | null; tags: number[]; assignee_id: number | null; fields: Record<string, unknown>
  due_at: string // local "YYYY-MM-DDTHH:MM", '' for none
  source: TicketSource
  reply_from: string }
const propsOf = (t: Ticket): Props => ({
  status: statusKeyOf(t), priority: t.priority, project_id: t.project_id, group_id: t.group_id, tags: t.tags.map((g) => g.id).sort((a, b) => a - b),
  assignee_id: t.assignee_id, fields: t.fields ?? {}, due_at: t.due_at ? localStamp(new Date(t.due_at)) : '', source: t.source, reply_from: t.reply_from ?? '',
})
// "YYYY-MM-DDTHH:MM" in the browser's time, as DateTimeInput takes it.
const localStamp = (d: Date) => `${ymd(d)}T${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
// Quick due dates: end of the working day (17:00) today, tomorrow, in a week.
const dueAt = (days: number) => { const d = new Date(); d.setDate(d.getDate() + days); d.setHours(17, 0, 0, 0); return localStamp(d) }
const sameTags = (a: number[], b: number[]) => a.length === b.length && a.every((x, i) => x === b[i])
// Field ids whose value differs between two field maps.
const changedFields = (a: Record<string, unknown>, b: Record<string, unknown>) =>
  [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => !sameValue(a[k], b[k]))

// A ticket on its own page: header and action bar on top, the conversation
// with an inline reply editor in the middle, properties on the right.
export function TicketPage() {
  const { people } = useTeam()
  const { user: me, readOnly, can, allows } = useAccess()
  const canReply = allows('reply') // without it: notes only
  const allTeams = useTeams()
  const fieldsQ = useFields()
  const customStatuses = useCustomStatuses()
  // Set when resolving was refused for empty required fields: they turn red.
  const [needFields, setNeedFields] = useState(false)
  const id = Number(useParams().id)
  const location = useLocation()
  const nav = useNavigate()
  const qc = useQueryClient()
  const navState = (location.state as { back?: string; ids?: number[] } | null) ?? {}
  const back = `/tickets${navState.back ?? ''}`
  // ?task=WD-12 shows that task beside the conversation, where the ticket's
  // fields are. Opening adds a history entry (Back closes it). The list the
  // ticket came from travels along in the history state.
  const [params, setParams] = useSearchParams()
  const task = (params.get('task') ?? '').toUpperCase()
  const [row, rowWidth] = useWidth()
  const taskMode = drawerMode(rowWidth - 80)
  const covered = !!task && rowWidth > 0 && taskMode === 'cover'
  const ticketTasks = useTicketTasks(id)
  const openTask = (key: string) => setParams((p) => { const next = new URLSearchParams(p); next.set('task', key); return next }, { replace: !!task, state: location.state })
  const closeTask = useCallback(() => setParams((p) => { const next = new URLSearchParams(p); next.delete('task'); return next }, { replace: true, state: location.state }), [setParams, location.state])
  // Closing the task puts the keyboard back on its row.
  const lastTask = useRef('')
  useEffect(() => {
    if (!task && lastTask.current) document.querySelector<HTMLElement>(`[data-ticket-task="${CSS.escape(lastTask.current)}"] a`)?.focus()
    lastTask.current = task
  }, [task])
  // Prev/next within the list the ticket was opened from. With the list
  // pane open its live order wins, unless this ticket has dropped out of it
  // (e.g. just resolved in an "open" view).
  const [paneIds, setPaneIds] = useState<number[]>([])
  const [listOpen, setListOpen] = useState(() => { const v = localStorage.getItem('wd.ticket.list'); return v === null ? window.innerWidth >= 1600 : v === '1' })
  const toggleList = () => setListOpen((v) => { localStorage.setItem('wd.ticket.list', v ? '0' : '1'); return !v })
  const ids = listOpen && paneIds.includes(id) ? paneIds : (navState.ids?.length ? navState.ids : paneIds)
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
  const mailboxes = useQuery({ queryKey: ['mailboxes'], queryFn: () => get<{ items: Mailbox[] }>('/api/mailboxes') })
  const projectCounts = useProjectCounts()
  const singleProject = useSingleProject()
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
  const now = useNow()
  const base = t ? propsOf(t) : null
  const eff: Props | null = base ? { ...base, ...(edits?.id === id ? edits.v : {}) } : null
  const changed = new Set<keyof Props>()
  if (base && eff) {
    for (const k of ['status', 'priority', 'project_id', 'group_id', 'assignee_id', 'due_at', 'source', 'reply_from'] as const) if (eff[k] !== base[k]) changed.add(k)
    if (!sameTags(eff.tags, base.tags)) changed.add('tags')
    if (changedFields(base.fields, eff.fields).length) changed.add('fields')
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
    if (changed.has('assignee_id')) body.assignee_id = eff.assignee_id ?? 0
    if (changed.has('source')) body.source = eff.source
    if (changed.has('reply_from')) body.reply_from = eff.reply_from
    if (changed.has('due_at')) body.due_at = eff.due_at ? new Date(eff.due_at).toISOString() : null
    if (changed.has('fields')) body.fields = Object.fromEntries(changedFields(base.fields, eff.fields).map((k) => [k, isEmpty(eff.fields[k]) ? null : eff.fields[k]]))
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
  // The edits a save sent: only those are cleared when it succeeds, so a
  // change made while it was in flight goes out next.
  const save = useMutation({
    mutationFn: async () => { const sent = edits; await applyEdits(); return sent },
    onSuccess: (sent) => { setEdits((cur) => (cur === sent ? null : cur)); setSavedAt(Date.now()); setNeedFields(false); refresh() },
    onError: (e) => { if (e instanceof ApiError && e.code === 'required_fields') setNeedFields(true) },
    onSettled: () => refresh(),
  })
  // Autosave. A failed save is not retried until something changes again.
  const attempted = useRef<typeof edits>(null)
  useEffect(() => {
    if (!dirty || save.isPending || (save.isError && attempted.current === edits)) return
    const tm = setTimeout(() => { attempted.current = edits; save.mutate() }, 400)
    return () => clearTimeout(tm)
  }, [edits, dirty, save.isPending]) // eslint-disable-line react-hooks/exhaustive-deps

  // ---- leaving while a change is still being saved ----
  // Navigation started from this page saves first; if that fails the page
  // stays with the error shown. Closing the tab gets the browser's check.
  const [tab, setTab] = useState<'conversation' | 'details'>('conversation')
  const [panel, setPanel] = useState(() => localStorage.getItem('wd.ticket.panel') !== '0')
  const togglePanel = () => setPanel((v) => { localStorage.setItem('wd.ticket.panel', v ? '0' : '1'); return !v })
  const leave = (run: () => void) => {
    if (!dirty) { run(); return }
    save.mutate(undefined, { onSuccess: run, onError: () => { setPanel(true); setTab('details') } })
  }
  // Links to tasks (Board tasks, linked items, messages) open beside the ticket.
  const onTaskLink = (e: MouseEvent) => {
    const t = clickedTask(e)
    if (!t || (t.fullPage && !dirty)) return
    e.preventDefault()
    e.stopPropagation()
    if (t.fullPage) leave(() => nav(t.href))
    else openTask(t.key)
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
      setNeedFields(false)
      refresh()
      const next = nextAfter(tid)
      if (next) go(next); else nav(back)
    },
    // Required fields empty: show the fields panel with them marked.
    onError: (e) => {
      if (e instanceof ApiError && e.code === 'required_fields') { setNeedFields(true); if (!panel) togglePanel(); setTab('details') }
    },
  })
  const update = useMutation({ mutationFn: (body: Record<string, unknown>) => patch(`/api/tickets/${id}`, body), onSuccess: refresh })
  const markUnread = useMutation({
    mutationFn: () => patch(`/api/tickets/${id}`, { unread: true }),
    onSuccess: () => { setEdits(null); refresh(); nav(back) },
  })
  // Trash: moving there opens the next ticket, as spam does; restoring stays.
  const trash = useMutation({
    mutationFn: (tid: number) => post('/api/tickets/trash', { ids: [tid] }).then(() => tid),
    onSuccess: (tid) => { setEdits(null); refresh(); const next = nextAfter(tid); if (next) go(next); else nav(back) },
  })
  const restore = useMutation({ mutationFn: () => post('/api/tickets/restore', { ids: [id] }), onSuccess: refresh })
  // Archiving stays on the ticket (the banner offers Unarchive).
  const archive = useMutation({ mutationFn: () => post('/api/tickets/archive', { ids: [id] }), onSuccess: () => { setEdits(null); refresh() } })
  const unarchive = useMutation({ mutationFn: () => post('/api/tickets/unarchive', { ids: [id] }), onSuccess: refresh })
  const purge = useMutation({
    mutationFn: () => post('/api/tickets/purge', { ids: [id] }),
    onSuccess: () => { ['tickets', 'tickets-fresh', 'ticket-counts', 'project-counts'].forEach((k) => qc.invalidateQueries({ queryKey: [k] })); qc.removeQueries({ queryKey: ['ticket', id] }); nav(back) },
  })
  const [notice, setNotice] = useState<{ id: number; text: string } | null>(null)
  const [ran, setRan] = useState<{ id: number; name: string } | null>(null)
  const runScenario = useMutation({
    mutationFn: (s: Scenario) => post(`/api/tickets/${id}/scenarios/${s.id}`).then(() => s),
    onSuccess: (s) => { refresh(); qc.invalidateQueries({ queryKey: ['scenarios'] }); setRan({ id, name: s.name }) },
  })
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
  const boards = useQuery({ queryKey: ['projects'], queryFn: () => get<{ items: Project[] }>('/api/projects') })
  const toIssue = useMutation({
    mutationFn: (projectId: number) => post<{ id: number; project_id: number }>(`/api/tickets/${id}/issue`, { project_id: projectId }),
    // Stay on the ticket: the new task shows under Board tasks in the fields.
    onSuccess: () => { for (const k of ['links', 'ticket-tasks']) qc.invalidateQueries({ queryKey: [k] }); if (!panel) togglePanel(); setTab('details') },
  })
  const kbSpaces = useQuery({ queryKey: ['kb-spaces'], queryFn: () => get<{ items: KBSpace[] }>('/api/kb/spaces') })
  const toArticle = useMutation({
    mutationFn: (spaceId: number) => post<{ id: number }>(`/api/tickets/${id}/article`, { space_id: spaceId }),
    onSuccess: (p) => { qc.invalidateQueries({ queryKey: ['links'] }); nav(`/kb/${p.id}?edit=1`) },
  })

  // ---- reply editor ----
  // Opens by itself when this ticket has a saved draft.
  // compose.mode null = the user closed the editor on this ticket.
  const [compose, setCompose] = useState<{ id: number; mode: ComposeMode | null; fwd?: number } | null>(null)
  const wantedMode: ComposeMode | null = compose?.id === id ? compose.mode : (loadDraft(id)?.mode ?? null)
  const mayCompose = (mode: ComposeMode) => mode === 'note' ? !readOnly : canReply
  const composeMode = wantedMode && mayCompose(wantedMode) ? wantedMode : null
  // Watching: the toolbar button is for yourself; the panel adds others.
  const watchers = detail.data?.watchers ?? []
  const watching = !!me && watchers.some((w) => w.id === me.id)
  const setWatch = useMutation({
    mutationFn: (v: { on: boolean; uid?: number }) => {
      const url = v.uid && v.uid !== me?.id ? `/api/tickets/${id}/watchers/${v.uid}` : `/api/tickets/${id}/watch`
      return v.on ? put(url) : del(url)
    },
    onSuccess: () => ['ticket', 'ticket-activity', 'ticket-counts'].forEach((k) => qc.invalidateQueries({ queryKey: [k] })),
  })
  // Collision detection: tell the others what we do here, hear what they do.
  const presenceState: PresenceState = readOnly || !composeMode ? 'viewing' : composeMode === 'note' ? 'noting' : composeMode === 'forward' ? 'forwarding' : 'replying'
  const loadedMessages = detail.data?.messages
  const others = usePresence(id, presenceState, loadedMessages ? loadedMessages.reduce((n, m) => Math.max(n, m.id), 0) : null)
  const startCompose = (mode: ComposeMode, fwd?: number) => { if (!mayCompose(mode)) return; setCompose({ id, mode, fwd }); setTab('conversation') }
  const stopCompose = () => setCompose({ id, mode: null })

  // Changes between messages are off until someone turns them on (Activities).
  const [showActivity, setShowActivity] = useState(() => localStorage.getItem('wd.ticket.activity') === '1')
  const [openRuns, setOpenRuns] = useState<Set<number>>(new Set())
  const [expandAll, setExpandAll] = useState<number | null>(null)

  // Keys: r reply, n note, e resolve, j/k next/previous, Esc back,
  // Ctrl+S saves a pending property change now.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault()
        if (dirty && !save.isPending) save.mutate()
        return
      }
      if ((e.target as HTMLElement).closest('input, textarea, select, [contenteditable], [data-drawer]') || e.metaKey || e.ctrlKey || e.altKey) return
      // Merged or in Trash: read only.
      const isMerged = detail.data?.ticket.merged_into_id != null || detail.data?.ticket.deleted_at != null
      if (e.key === 'r' && !isMerged) { e.preventDefault(); startCompose('reply') }
      if (e.key === 'n' && !isMerged) { e.preventDefault(); startCompose('note') }
      if (e.key === 'f' && !isMerged) { e.preventDefault(); startCompose('forward') }
      if (e.key === 'e' && !isMerged) closeOut.mutate({ status: 'resolved', tid: currentId() })
      if (e.key === 'w' && !isMerged && !setWatch.isPending) setWatch.mutate({ on: !watching })
      if (e.key === 'j') { const n = neighbour(1); if (n) leave(() => go(n)) }
      if (e.key === 'k') { const n = neighbour(-1); if (n) leave(() => go(n)) }
      if (e.key === 'Escape' && !task && !e.defaultPrevented && !document.querySelector('[data-popover]')) leave(() => nav(back))
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  if (detail.isPending) return <div className="p-8 text-sm text-zinc-500">Loading ticket…</div>
  if (detail.isError || !t || !eff || !base) return <div className="p-8"><FormError error={detail.error} /><Link to={back} className="mt-3 inline-block text-sm text-brand-600 hover:underline">Back to tickets</Link></div>
  const { messages, unsubscribe: unsubKind } = detail.data
  const ticketTeams = detail.data.teams ?? []
  // Members of the teams covering this ticket come first in the agent list.
  const suggested = people.filter((p) => (allTeams.data ?? []).some((tm) => ticketTeams.some((x) => x.id === tm.id) && tm.members.includes(p.id)))
  const assigneeAway = people.find((p) => p.id === eff.assignee_id && p.away)
  const lastUnsub = (activity.data?.items ?? []).find((ev) => ev.action === 'unsubscribed')
  const done = t.status === 'resolved' || t.status === 'closed'
  // A merged ticket is a pointer: read it, but the work happens in the other.
  const mergedInto = t.merged_into_id
  // In Trash: read it, restore it, or (admins) delete it for good.
  const trashed = t.deleted_at != null
  // In the Archive: read it, or unarchive it to work on it again.
  const archived = t.archived_at != null && !trashed
  const frozen = mergedInto != null || trashed || archived
  const projectGroups = (groups.data?.items ?? []).filter((g) => g.project_id === eff.project_id)
  const group = (groups.data?.items ?? []).find((g) => g.id === eff.group_id)
  const allTags = tags.data?.items ?? []
  const mailbox = mailboxes.data?.items.find((m) => m.id === t.mailbox_id)
  // The addresses this ticket can be answered from: the mailbox and its
  // aliases (plus one removed since, so the field still says what it is).
  const fromChoices = mailbox ? [{ v: '', label: mailbox.email }, ...mailbox.aliases.map((a) => ({ v: a.email, label: a.email }))] : []
  if (mailbox && eff.reply_from && !fromChoices.some((c) => c.v === eff.reply_from)) fromChoices.push({ v: eff.reply_from, label: `${eff.reply_from} (removed, sends from ${mailbox.email})` })

  // ---- properties column ----
  // Only a change that failed to save is marked; others are on their way.
  const mark = (k: keyof Props) => save.isError && changed.has(k)
  const allFields = fieldsQ.data ?? []
  const typeField = allFields.find((f) => f.system_key === 'type')
  const customStatus = customStatuses.data?.items.find((c) => `s${c.id}` === eff.status)
  const statusDot = customStatus ? { cls: '', style: { background: customStatus.color || '#64748b' } } : { cls: STATUS_DOT[eff.status as TicketStatus] ?? 'bg-zinc-400', style: undefined }
  const customFields = allFields.filter((f) => !f.system_key && appliesTo(f, eff.project_id))
  const resolving = needFields || eff.status === 'resolved' || eff.status === 'closed'
  const missing = allFields.filter((f) => f.required_on_resolve && appliesTo(f, eff.project_id) && isEmpty(eff.fields[String(f.id)]))
  const fieldRow = (f: TicketField) => {
    const k = String(f.id)
    const red = resolving && f.required_on_resolve && isEmpty(eff.fields[k])
    const fieldChanged = !sameValue(base.fields[k], eff.fields[k])
    return (
      <div key={f.id} data-ticket-field={f.id} className="relative">
        <label htmlFor={`field-${f.id}`} className="label flex items-center gap-1">
          {f.label}{f.required_on_resolve && <span className="text-red-500" title="Required when resolving" aria-label="required when resolving">*</span>}
          {fieldChanged && <span className="h-1.5 w-1.5 rounded-full bg-amber-500" aria-label="changed" />}
          {f.help && <HelpTip label={f.label}>{f.help}</HelpTip>}
        </label>
        <FieldInput f={f} value={eff.fields[k]} disabled={readOnly} invalid={red} changed={fieldChanged}
          onChange={(v) => edit({ fields: { ...eff.fields, [k]: v } })} />
        {red && <p className="mt-1 text-xs text-red-600">Required to resolve this ticket.</p>}
      </div>
    )
  }
  const properties = (
    <section className="flex flex-col xl:h-full" aria-label="Properties">
      <fieldset disabled={frozen} className="min-w-0 flex-1 xl:overflow-y-auto">
        <div className="border-b border-zinc-200 px-4 py-2.5">
          <div className="flex items-center justify-between gap-2">
            <p className="text-sm font-semibold">Ticket details</p>
            <span className="ml-auto" />
            <span className="text-xs font-medium" role="status">
              {save.isError && dirty ? <span className="text-red-700">Not saved</span>
                : dirty || save.isPending ? <span className="text-zinc-500">Saving…</span>
                : savedAt ? <span className="flex items-center gap-1 text-emerald-700"><Check size={12} />Saved</span> : null}
            </span>
            <button className="btn-ghost hidden p-1 lg:flex" onClick={togglePanel} aria-label="Hide ticket fields" title="Hide ticket fields"><PanelRightClose size={15} /></button>
          </div>
          <div className="space-y-1.5 text-xs empty:hidden [&:has(*)]:mt-2">
            <SlaBlock t={t} />
            {t.status === 'snoozed' && t.snoozed_until && <p className="text-violet-700">Snoozed until {fullTime(t.snoozed_until)}</p>}
            {t.follow_up_at && <p className="text-sky-700" title="Reopens if they have not replied">Follow up {fullTime(t.follow_up_at)}</p>}
          </div>
        </div>


        <div className="space-y-3.5 p-4 text-sm">
          <PropField label="Status" htmlFor="prop-status" changed={mark('status')} required>
            <div className="relative">
              <span className={`pointer-events-none absolute left-2.5 top-1/2 h-2 w-2 -translate-y-1/2 rounded-full ${statusDot.cls}`} style={statusDot.style} aria-hidden />
              <select id="prop-status" className={`input py-1.5 pl-7 ${mark('status') ? 'border-amber-400' : ''}`} value={eff.status} onChange={(e) => edit({ status: e.target.value })}>
                {statusChoices(customStatuses.data?.items, [...(base.status === 'new' ? ['new' as const] : []), 'open', 'pending', ...(base.status === 'snoozed' ? ['snoozed' as const] : []), 'resolved', 'closed', 'spam'])
                  .map(([v, l]) => <option key={v} value={v}>{/^s\d+$/.test(v) ? `\u2003${l}` : l}</option>)}
              </select>
            </div>
          </PropField>

          <PropField label="Priority" htmlFor="prop-priority" changed={mark('priority')}>
            <div className="relative">
              <span className={`pointer-events-none absolute left-2.5 top-1/2 h-2 w-2 -translate-y-1/2 rounded-sm ${PRIORITY_DOT[eff.priority]}`} />
              <select id="prop-priority" className={`input py-1.5 pl-7 ${mark('priority') ? 'border-amber-400' : ''}`} value={eff.priority} onChange={(e) => edit({ priority: e.target.value as Priority })}>
                {PRIORITIES.map((p) => <option key={p} value={p}>{PRIORITY_LABEL[p]}</option>)}
              </select>
            </div>
          </PropField>

          <PropField label="Agent" htmlFor="prop-agent" changed={mark('assignee_id')}>
            <select id="prop-agent" className={`input py-1.5 ${mark('assignee_id') ? 'border-amber-400' : ''}`} value={eff.assignee_id ?? 0}
              onChange={(e) => edit({ assignee_id: Number(e.target.value) || null })} disabled={readOnly}>
              <option value={0}>Unassigned</option>
              {eff.assignee_id && !people.some((p) => p.id === eff.assignee_id) && <option value={eff.assignee_id}>{t.assignee_name || 'Someone'}</option>}
              {suggested.length > 0 ? (
                <>
                  <optgroup label={`${ticketTeams.map((x) => x.name).join(', ')} team`}>
                    {suggested.map((p) => <option key={p.id} value={p.id}>{optionLabel(p, me?.id)}</option>)}
                  </optgroup>
                  <optgroup label="Everyone else">
                    {people.filter((p) => !suggested.includes(p)).map((p) => <option key={p.id} value={p.id}>{optionLabel(p, me?.id)}</option>)}
                  </optgroup>
                </>
              ) : people.map((p) => <option key={p.id} value={p.id}>{optionLabel(p, me?.id)}</option>)}
            </select>
            {assigneeAway && <p className="mt-1 text-xs text-amber-700">{personName(assigneeAway)} is away{assigneeAway.away_until ? ` until ${fullTime(assigneeAway.away_until)}` : ''}{assigneeAway.away_note ? ` · ${assigneeAway.away_note}` : ''}.</p>}
            {!readOnly && mergedInto == null && me && eff.assignee_id !== me.id && (
              <button type="button" className="mt-1 text-xs text-brand-600 hover:underline" onClick={() => edit({ assignee_id: me.id })}>Assign to me</button>
            )}
          </PropField>

          {typeField && appliesTo(typeField, eff.project_id) && fieldRow(typeField)}

          {(!singleProject || eff.project_id === null) && <PropField label="Client" htmlFor="prop-project" changed={mark('project_id')}>
            <select id="prop-project" className={`input py-1.5 ${mark('project_id') ? 'border-amber-400' : ''}`} value={eff.project_id ?? ''}
              onChange={(e) => {
                const pid = Number(e.target.value)
                // A group belongs to one project: moving project clears it, unless
                // the user is just going back to where the ticket already is.
                edit({ project_id: pid, group_id: pid === base.project_id ? base.group_id : null })
              }}>
              {eff.project_id === null && <option value="">No client</option>}
              {projectCounts.data?.items.map((p) => <option key={p.project_id} value={p.project_id}>{p.name} ({p.key})</option>)}
            </select>
          </PropField>}

          <PropField label="Group" htmlFor="prop-group" changed={mark('group_id')} help={<>
            A group is a queue inside the client, such as Billing or Technical.
            {group?.auto_resolve_days ? <> This one resolves a ticket after {group.auto_resolve_days} quiet days waiting on them.</> : null}
            {projectGroups.length === 0 && eff.project_id !== null && <> {singleProject ? 'There are no groups yet.' : 'This client has no groups yet.'} <Link to="/settings/projects">Add groups</Link></>}
          </>}>
            <select id="prop-group" className={`input py-1.5 ${mark('group_id') ? 'border-amber-400' : ''}`} value={eff.group_id ?? 0} disabled={eff.project_id === null}
              onChange={(e) => edit({ group_id: Number(e.target.value) || null })}>
              <option value={0}>Ungrouped</option>
              {projectGroups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
            </select>
          </PropField>
          <div aria-label="Teams" className="relative">
            <p className="label flex items-center gap-1">Team
              <HelpTip label="Team">The team that covers this client or group; its people are suggested first under Agent.
                {ticketTeams.length === 0 && (me?.role === 'owner' || me?.role === 'admin') && <> <Link to="/settings/teams">Set up teams</Link></>}</HelpTip>
            </p>
            {ticketTeams.length > 0
              ? <div className="flex flex-wrap gap-1.5">{ticketTeams.map((x) => <span key={x.id} className="inline-flex items-center gap-1.5 rounded-full border border-zinc-200 px-2 py-0.5 text-xs"><span className="h-2 w-2 rounded-full" style={{ background: x.color }} />{x.name}</span>)}</div>
              : <p className="text-sm text-zinc-400">None</p>}
          </div>
          <div className="space-y-3.5 border-t border-zinc-100 pt-3.5" aria-label="More details">
          <PropField label="Tags" changed={mark('tags')}>
            <div className="flex flex-wrap items-center gap-1.5">
              {eff.tags.map((tid) => {
                const g = allTags.find((x) => x.id === tid) ?? t.tags.find((x) => x.id === tid)
                if (!g) return null
                const fresh = !base.tags.includes(tid)
                return (
                  <span key={tid} className={`inline-flex items-center gap-1 rounded-full py-0.5 pl-2 pr-1 text-xs text-white ${fresh ? 'ring-2 ring-amber-400 ring-offset-1' : ''}`} style={{ background: g.color }}>
                    {g.name}<button className="rounded-full px-1 hover:bg-black/20" onClick={() => edit({ tags: eff.tags.filter((x) => x !== tid) })} aria-label={`Remove tag ${g.name}`}>×</button>
                  </span>
                )
              })}
              <TagPicker all={allTags} picked={eff.tags} onChange={(tags) => edit({ tags })} />
            </div>
          </PropField>

          <PropField label="Source" htmlFor="prop-source" changed={mark('source')}>
            <div className="relative">
              <SourceIcon source={eff.source} className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
              <select id="prop-source" className={`input py-1.5 pl-8 ${mark('source') ? 'border-amber-400' : ''}`} value={eff.source} onChange={(e) => edit({ source: e.target.value as TicketSource })} disabled={readOnly}>
                {SOURCES.map((v) => <option key={v} value={v}>{SOURCE_LABEL[v]}</option>)}
              </select>
            </div>
          </PropField>

          {fromChoices.length > 1 && (
            <PropField label="Reply from" htmlFor="prop-from" changed={mark('reply_from')}>
              <div className="relative">
                <AtSign className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-zinc-500" />
                <select id="prop-from" className={`input py-1.5 pl-8 ${mark('reply_from') ? 'border-amber-400' : ''}`} value={eff.reply_from} onChange={(e) => edit({ reply_from: e.target.value })} disabled={readOnly}>
                  {fromChoices.map((c) => <option key={c.v} value={c.v}>{c.label}</option>)}
                </select>
              </div>
            </PropField>
          )}

          <PropField label="Due by" htmlFor="prop-due" changed={mark('due_at')} help="Your own deadline for this ticket. Today, Tomorrow and In a week set 5 pm. SLA targets run on their own, apart from this date.">
            <DateTimeInput id="prop-due" ariaLabel="Due by" value={eff.due_at} onChange={(v) => edit({ due_at: v })} />
            {eff.due_at ? (() => {
              const st = dueState(new Date(eff.due_at).toISOString(), now)
              const open = !['resolved', 'closed'].includes(t.status)
              return (
                <div className="mt-1 flex items-center justify-between gap-2 text-xs" data-testid="due-state">
                  <span className={open && st.level === 'overdue' ? 'font-medium text-red-600' : open && st.level === 'soon' ? 'font-medium text-amber-600' : 'text-zinc-500'}>
                    {open ? st.text.replace(/^./, (c) => c.toUpperCase()) : fmtDateTime(new Date(eff.due_at).toISOString())}
                  </span>
                  <button type="button" className="text-zinc-500 hover:text-red-600" onClick={() => edit({ due_at: '' })}>Clear</button>
                </div>
              )
            })() : (
              <div className="mt-1 flex flex-wrap items-center gap-1 text-xs">
                {([['Today', 0], ['Tomorrow', 1], ['In a week', 7]] as const).map(([l, d]) => (
                  <button key={l} type="button" className="rounded border border-zinc-200 px-1.5 py-0.5 text-zinc-600 hover:border-brand-300 hover:text-brand-700" onClick={() => edit({ due_at: dueAt(d) })}>{l}</button>
                ))}
              </div>
            )}
          </PropField>

          </div>
          {customFields.length > 0 && (
            <div className="space-y-4 border-t border-zinc-100 pt-4" aria-label="Ticket fields">
              {customFields.map(fieldRow)}
            </div>
          )}
          <div className="space-y-5 border-y border-zinc-100 py-4">
            {can('boards') && <TicketTasks ticketId={t.id} />}
            <RelatedTickets t={t} />
          </div>
          <CcField t={t} locked={readOnly || frozen} onSaved={refresh} />
          <WatchersField watchers={watchers} meId={me?.id} locked={readOnly || frozen} busy={setWatch.isPending}
            onSet={(uid, on) => setWatch.mutate({ uid, on })} error={setWatch.error} />
        </div>
      </fieldset>

      {resolving && missing.length > 0 && (
        <p className="border-t border-red-100 bg-red-50 px-4 py-2 text-xs text-red-700" role="alert">
          Fill in {missing.map((f) => f.label).join(', ')} to resolve this ticket.
        </p>
      )}
      {save.isError && dirty && (
        <div className="space-y-2 border-t border-zinc-200 px-4 py-3">
          <FormError error={save.error} />
          <div className="flex gap-2">
            <button className="btn-primary py-1" onClick={() => save.mutate()}>Try again</button>
            <button className="btn-ghost border border-zinc-200 py-1" onClick={() => { discardEdits(); save.reset(); setNeedFields(false) }}>Undo the change</button>
          </div>
        </div>
      )}
    </section>
  )

  // ---- conversation with activity lines ----
  const folded = expandAll !== id && messages.length > 4 ? messages.slice(1, -2) : []
  const foldedIds = new Set(folded.map((m) => m.id))
  const firstInbound = messages.find((m) => m.direction === 'in')?.id
  const thread: { at: string; node: ReactNode; ev?: number }[] = []
  messages.forEach((m) => {
    if (foldedIds.has(m.id)) {
      if (m.id === folded[0].id) thread.push({ at: m.sent_at, node: (
        <button key="fold" className="flex w-full items-center gap-3 text-xs text-zinc-500 hover:text-brand-600" onClick={() => setExpandAll(id)}>
          <span className="h-px flex-1 bg-zinc-200" />{folded.length} earlier message{folded.length === 1 ? '' : 's'}<span className="h-px flex-1 bg-zinc-200" />
        </button>) })
      return
    }
    thread.push({ at: m.sent_at, node: <div key={m.id} data-message={m.id} className="scroll-mt-24"><MessageCard m={m} source={t.source} first={m.id === firstInbound} onForward={!frozen && canReply ? (mid) => startCompose('forward', mid) : undefined} /></div> })
  })
  if (showActivity) {
    for (const ev of activity.data?.items ?? []) {
      const text = describeEvent(ev)
      if (text) thread.push({ at: ev.at, ev: ev.id, node: (
        <p key={`ev${ev.id}`} className="flex items-center justify-center gap-1.5 text-center text-xs text-zinc-500">
          {ev.action === 'automation_applied' ? <Zap size={12} className="text-amber-500" /> : ev.action === 'scenario_applied' ? <Wand2 size={12} className="text-violet-500" /> : <Activity size={12} />}
          <span>{text}</span><span className="text-zinc-400" title={fullTime(ev.at)}>· {ago(ev.at)}</span>
        </p>) })
    }
  }
  thread.sort((a, b) => a.at.localeCompare(b.at))
  // Two or more changes in a row (rules, assignment, status…) fold into one
  // line, so the messages stay readable, most of all on a phone.
  const shown: ReactNode[] = []
  for (let i = 0; i < thread.length;) {
    if (!thread[i].ev) { shown.push(thread[i].node); i++; continue }
    let j = i
    while (j < thread.length && thread[j].ev) j++
    const run = thread.slice(i, j)
    const key = run[0].ev!
    if (run.length < 2 || openRuns.has(key)) {
      shown.push(...run.map((x) => x.node))
      if (run.length >= 2) shown.push(
        <button key={`fold${key}`} className="mx-auto block text-xs text-zinc-400 hover:text-zinc-700" onClick={() => setOpenRuns((o) => { const n = new Set(o); n.delete(key); return n })}>Hide changes</button>)
    } else {
      shown.push(
        <button key={`run${key}`} className="flex w-full items-center gap-2 text-xs text-zinc-500 hover:text-zinc-800" aria-expanded={false}
          onClick={() => setOpenRuns((o) => new Set(o).add(key))}>
          <span className="h-px flex-1 bg-zinc-200" /><Activity size={12} />{run.length} changes · {ago(run[run.length - 1].at)} · Show<span className="h-px flex-1 bg-zinc-200" />
        </button>)
    }
    i = j
  }

  const barBtn = 'btn-ghost shrink-0 border border-zinc-200 bg-white py-1.5'
  const scenarioBlocked = dirty ? (save.isError ? 'Fix or undo the property change that did not save first.' : 'Saving your property change…') : undefined
  // Secondary labels give way to icons as the toolbar narrows (container
  // widths), so nothing is ever cut off at the right edge.
  const lbl1 = 'hidden @5xl:inline'
  const lbl2 = 'hidden @7xl:inline'
  const backView = new URLSearchParams(navState.back ?? '').get('view') ?? 'inbox'

  return (
    <div className="flex h-full min-h-0">
      {/* The list pane needs room: below 1400px the conversation would be squeezed. */}
      {listOpen && (
        <div className="hidden min-[1400px]:flex">
          <TicketListPane search={navState.back ?? ''} currentId={id} onIds={setPaneIds} onCollapse={toggleList}
            onOpen={(tid) => tid !== id && leave(() => go(tid))} />
        </div>
      )}
      <div className="relative flex min-w-0 flex-1 flex-col">
        {/* Toolbar */}
        <header className={`@container border-b border-zinc-200 bg-white ${covered ? 'invisible' : ''}`}>
          <div className="flex items-center gap-1.5 overflow-x-auto px-3 py-2 md:px-4" role="toolbar" aria-label="Ticket actions">
            {!listOpen && <button className="btn-ghost hidden shrink-0 p-1.5 min-[1400px]:flex" onClick={toggleList} aria-label="Show ticket list" title="Show ticket list"><PanelLeftOpen size={16} /></button>}
            <button className="btn-ghost shrink-0 p-1.5" onClick={() => leave(() => nav(back))} aria-label="Back to tickets" title="Back to tickets (Esc)"><ArrowLeft size={17} /></button>
            <span className="mx-0.5 h-5 w-px shrink-0 bg-zinc-200" />
            {!frozen && <>
            {/* One way in to the editor from the top; notes and forwarding are in
                the editor's tabs, the box under the conversation and More. */}
            {canReply
              ? <button className="btn-primary shrink-0 py-1.5" onClick={() => startCompose('reply')} title="Reply (r)"><CornerUpLeft size={14} />Reply</button>
              : !readOnly && <button className={barBtn} onClick={() => startCompose('note')} title="Add an internal note (n)" aria-label="Note"><StickyNote size={14} />Note</button>}
            {done
              ? <button className={barBtn} onClick={() => update.mutate({ status: 'open' })} disabled={update.isPending}><RotateCcw size={14} />Reopen</button>
              : <button className={`${barBtn} text-emerald-700`} onClick={() => closeOut.mutate({ status: 'resolved', tid: id })} disabled={closeOut.isPending}
                title={dirty ? 'Save your changes, resolve and open the next ticket (e)' : nextId ? 'Resolve and open the next ticket (e)' : 'Resolve (e)'}><CheckCircle2 size={14} />Resolve</button>}
            <div className="hidden md:block"><Popover width="w-64" button={(open, toggle) => <button className={`${barBtn} ${open ? 'bg-zinc-100' : ''}`} onClick={toggle} aria-haspopup="menu" aria-expanded={open} aria-label="Snooze" title="Snooze until later"><Bell size={14} /><span className={lbl1}>Snooze</span><ChevronDown size={12} className="hidden text-zinc-400 @xl:block" /></button>}>
              {(close) => <SnoozeMenu onPick={(at) => { close(); update.mutate({ status: 'snoozed', snoozed_until: at.toISOString() }) }} />}
            </Popover></div>
            <button className={`${barBtn} hidden md:flex ${watching ? 'border-brand-300 bg-brand-50 text-brand-700' : ''}`} aria-pressed={watching} disabled={setWatch.isPending} aria-label={watching ? 'Watching' : 'Watch'}
              onClick={() => setWatch.mutate({ on: !watching })}
              title={watching ? 'Stop getting notified about this ticket (w)' : 'Get notified of replies, notes, status and owner changes (w)'}>
              <Eye size={14} /><span className={lbl1}>{watching ? 'Watching' : 'Watch'}</span>
              {watchers.length > 0 && <span className="rounded-full bg-zinc-100 px-1.5 text-[11px] tabular-nums text-zinc-600" aria-label={`${watchers.length} watching`}>{watchers.length}</span>}
            </button>
            {!readOnly && (
              <div className="hidden md:block"><Popover width="w-72" button={(open, toggle) => <button className={`${barBtn} ${open ? 'bg-zinc-100' : ''}`} onClick={toggle} aria-haspopup="menu" aria-expanded={open} disabled={runScenario.isPending} aria-label="Scenarios" title="Run a scenario"><Wand2 size={14} /><span className={lbl1}>{runScenario.isPending ? 'Running…' : 'Scenarios'}</span><ChevronDown size={12} className="hidden text-zinc-400 @xl:block" /></button>}>
                {(close) => <ScenarioMenu blocked={scenarioBlocked} onPick={(s) => { close(); setRan(null); runScenario.mutate(s) }} />}
              </Popover></div>
            )}
            {unsubKind && (lastUnsub && lastUnsub.data?.method !== 'link'
              ? <span className="hidden shrink-0 items-center gap-1 rounded-md bg-emerald-50 px-2 py-1.5 text-xs text-emerald-800 md:flex" title={`Unsubscribed ${fullTime(lastUnsub.at)}`}><MailMinus size={13} /><span className={lbl2}>Unsubscribed {ago(lastUnsub.at)}</span></span>
              : <ConfirmButton className={`${barBtn} hidden md:flex`} onConfirm={() => unsubscribe.mutate()} disabled={unsubscribe.isPending}
                confirmLabel={unsubKind === 'email' ? 'Send unsubscribe email?' : unsubKind === 'link' ? 'Open unsubscribe page?' : 'Unsubscribe?'}
                title={unsubKind === 'one-click' ? 'Ask the sender to stop this mail (one click, no email sent)' : unsubKind === 'email' ? 'Sends an unsubscribe email from this mailbox' : 'Opens the sender’s unsubscribe page'}
                ariaLabel="Unsubscribe from this sender"><MailMinus size={14} /><span className={lbl2}>{unsubscribe.isPending ? 'Unsubscribing…' : 'Unsubscribe'}</span></ConfirmButton>)}
            </>}
            <Popover width="w-64" button={(open, toggle) => <button className={`${barBtn} px-2 ${open ? 'bg-zinc-100' : ''}`} onClick={toggle} aria-label="More actions" title="More actions" aria-haspopup="menu" aria-expanded={open}><MoreVertical size={14} /></button>}>
              {(close) => <Stepped>{(view, go) => view === 'snooze' ? (
                <div className="text-sm">
                  <button className="mb-1 flex items-center gap-1 px-1 py-1 text-xs font-medium text-zinc-500 hover:text-zinc-900" onClick={() => go(null)}><ChevronLeft size={13} />Snooze until</button>
                  <SnoozeMenu onPick={(at) => { close(); update.mutate({ status: 'snoozed', snoozed_until: at.toISOString() }) }} />
                </div>
              ) : view === 'scenarios' ? (
                <div className="text-sm">
                  <button className="mb-1 flex items-center gap-1 px-1 py-1 text-xs font-medium text-zinc-500 hover:text-zinc-900" onClick={() => go(null)}><ChevronLeft size={13} />Scenarios</button>
                  <ScenarioMenu blocked={scenarioBlocked} onPick={(s) => { close(); setRan(null); runScenario.mutate(s) }} />
                </div>
              ) : (
                <div className="max-h-[70vh] overflow-y-auto text-sm" role="menu">
                  {!frozen && (canReply || !readOnly) && (
                    <div className="border-b border-zinc-100 pb-1">
                      {!readOnly && canReply && <MenuItem icon={<StickyNote size={14} />} onClick={() => { close(); startCompose('note') }}>Add a note<kbd className="kbd ml-auto">n</kbd></MenuItem>}
                      {canReply && <MenuItem icon={<Forward size={14} />} onClick={() => { close(); startCompose('forward') }}>Forward an email<kbd className="kbd ml-auto">f</kbd></MenuItem>}
                    </div>
                  )}
                  {!frozen && (
                    <div className="border-b border-zinc-100 pb-1 md:hidden">
                      <MenuItem icon={<Bell size={14} />} onClick={() => go('snooze')}>Snooze…</MenuItem>
                      {!readOnly && <MenuItem icon={<Wand2 size={14} />} disabled={runScenario.isPending} onClick={() => go('scenarios')}>{runScenario.isPending ? 'Running scenario…' : 'Run a scenario…'}</MenuItem>}
                      <MenuItem icon={<Eye size={14} />} disabled={setWatch.isPending} onClick={() => { close(); setWatch.mutate({ on: !watching }) }}>{watching ? 'Stop watching' : 'Watch'}{watchers.length > 0 && <span className="ml-auto text-xs text-zinc-400">{watchers.length} watching</span>}</MenuItem>
                      {unsubKind && !(lastUnsub && lastUnsub.data?.method !== 'link') && (
                        <MenuConfirm icon={<MailMinus size={14} />} confirm={unsubKind === 'email' ? 'Tap again to send the unsubscribe email' : 'Tap again to unsubscribe'} onConfirm={() => { close(); unsubscribe.mutate() }}>Unsubscribe from this sender</MenuConfirm>
                      )}
                    </div>
                  )}
                  {!frozen && t.status !== 'spam' && <MenuConfirm icon={<ShieldOff size={14} />} danger confirm="Click again: mark as spam and open the next ticket" onConfirm={() => { close(); closeOut.mutate({ status: 'spam', tid: id }) }}>Mark as spam</MenuConfirm>}
                  <MenuItem icon={<MailOpen size={14} />} onClick={() => { close(); leave(() => markUnread.mutate()) }}>Mark as unread and go back</MenuItem>
                  {allows('merge') && !frozen && t.status !== 'spam' && (
                    <MenuItem icon={<Merge size={14} />} onClick={() => { close(); leave(() => nav(`/tickets/merge?ids=${t.id}`, { state: { back: `/tickets/${t.id}` } })) }}>Merge with other tickets…</MenuItem>
                  )}
                  {!readOnly && !frozen && (t.status === 'resolved' || t.status === 'closed') && (
                    <MenuItem icon={<Archive size={14} />} onClick={() => { close(); archive.mutate() }}>Archive</MenuItem>
                  )}
                  {allows('delete_tickets') && !trashed && <MenuConfirm icon={<Trash2 size={14} />} danger confirm="Click again: move to Trash and open the next ticket" onConfirm={() => { close(); trash.mutate(id) }}>Delete</MenuConfirm>}
                  {!trashed && !archived && <>
                  <PickSection label="Create board task in" find="Find a board" empty={<Link to="/boards" className="block px-2 py-1.5 text-xs text-brand-600">Create a board first</Link>}
                    items={(boards.data?.items ?? []).filter((p) => !p.archived).map((p) => ({ key: p.id, text: `${p.key} ${p.name}`, node: (
                      <MenuItem key={p.id} icon={<KanbanSquare size={14} />} disabled={toIssue.isPending} onClick={() => { close(); leave(() => toIssue.mutate(p.id)) }}>
                        <span className="shrink-0 rounded px-1 font-mono text-[10px] text-white" style={{ background: p.color }}>{p.key}</span><span className="truncate">{p.name}</span>
                      </MenuItem>
                    ) }))} />
                  <PickSection label="Draft knowledge article in" find="Find a space"
                    items={(kbSpaces.data?.items ?? []).filter((s) => s.kind === 'normal').map((s) => ({ key: s.id, text: s.name, node: (
                      <MenuItem key={s.id} icon={<BookOpen size={14} />} disabled={toArticle.isPending} onClick={() => { close(); leave(() => toArticle.mutate(s.id)) }}>
                        <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: s.color }} /><span className="truncate">{s.name}</span>
                      </MenuItem>
                    ) }))} />
                  </>}
                </div>
              )}</Stepped>}
            </Popover>

            <div className="ml-auto flex shrink-0 items-center gap-1.5 pl-2">
              <button className={`${barBtn} hidden sm:flex ${showActivity ? 'border-brand-300 bg-brand-50 text-brand-700' : ''}`} aria-pressed={showActivity}
                onClick={() => { setShowActivity(!showActivity); localStorage.setItem('wd.ticket.activity', showActivity ? '0' : '1') }} title="Show changes and rules between messages" aria-label="Activities">
                <Activity size={14} /><span className={lbl2}>Activities</span>
              </button>
              {ids.length > 1 && pos >= 0 && (
                <div className="flex items-center rounded-md border border-zinc-200 bg-white">
                  <button className="p-1.5 text-zinc-500 hover:text-zinc-900 disabled:opacity-30" disabled={!prevId} onClick={() => prevId && leave(() => go(prevId))} aria-label="Previous ticket" title="Previous (k)"><ChevronLeft size={15} /></button>
                  <span className="px-1 text-xs tabular-nums text-zinc-500">{pos + 1}/{ids.length}</span>
                  <button className="p-1.5 text-zinc-500 hover:text-zinc-900 disabled:opacity-30" disabled={!nextId} onClick={() => nextId && leave(() => go(nextId))} aria-label="Next ticket" title="Next (j)"><ChevronRight size={15} /></button>
                </div>
              )}
              {!task && <button className="btn-ghost hidden p-1.5 lg:flex" onClick={togglePanel} aria-label={panel ? 'Hide ticket fields' : 'Show ticket fields'} title={panel ? 'Hide ticket fields' : 'Show ticket fields'}>
                {panel ? <PanelRightClose size={16} /> : <PanelRightOpen size={16} />}
              </button>}
            </div>
          </div>

          {/* Phones: switch between the conversation and the properties */}
          <div className="flex border-t border-zinc-100 lg:hidden" role="tablist" aria-label="Ticket sections">
            {(['conversation', 'details'] as const).map((k) => (
              <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)}
                className={`flex-1 py-2 text-sm ${tab === k ? 'border-b-2 border-brand-600 font-medium text-zinc-900' : 'text-zinc-500'}`}>
                {k === 'conversation' ? `Conversation (${messages.length})` : <>Properties{dirty && <span className="ml-1 text-amber-600">•</span>}</>}
              </button>
            ))}
          </div>
        </header>

        <PresenceBar others={others} />
        {mergedInto != null && (
          <div className="flex flex-wrap items-center gap-2 border-b border-sky-200 bg-sky-50 px-4 py-2.5 text-sm text-sky-900 md:px-6" role="status">
            <Merge size={15} className="shrink-0" />
            <span className="flex-1">This ticket was merged into <b>#{mergedInto}</b>{t.merged_at && <span className="text-sky-700" title={fullTime(t.merged_at)}> {ago(t.merged_at)}</span>}. Its conversation, time and links moved there; reply on that ticket.</span>
            <Link to={`/tickets/${mergedInto}`} className="btn-primary py-1 text-xs">Open #{mergedInto}</Link>
          </div>
        )}
        {mergedInto == null && !trashed && (detail.data?.copies.length ?? 0) > 0 && (
          <CopiesBanner t={t} copies={detail.data!.copies} canMerge={allows('merge') && !archived && t.status !== 'spam'} back={`/tickets/${t.id}`} />
        )}
        {trashed && (
          <div className="flex flex-wrap items-center gap-2 border-b border-red-200 bg-red-50 px-4 py-2.5 text-sm text-red-900 md:px-6" role="status">
            <span className="flex min-w-0 basis-full items-start gap-2 sm:basis-0 sm:flex-1">
              <Trash2 size={15} className="mt-0.5 shrink-0" />
              <span className="min-w-0">In Trash{t.deleted_by && <> · deleted by {t.deleted_by}</>} <span title={fullTime(t.deleted_at!)}>{ago(t.deleted_at!)}</span>.
              {t.purge_at && <> Deleted for good on <span title={fullTime(t.purge_at)}>{fmtDate(t.purge_at)}</span> ({daysLeft(t.purge_at)}) unless restored.</>}</span>
            </span>
            {!readOnly && <button className="btn-primary ml-6 py-1 text-xs sm:ml-0" onClick={() => restore.mutate()} disabled={restore.isPending}><RotateCcw size={13} />{restore.isPending ? 'Restoring…' : 'Restore'}</button>}
            {allows('purge_tickets') && (
              <ConfirmButton className="btn py-1 text-xs text-red-700 hover:bg-red-100" onConfirm={() => purge.mutate()} disabled={purge.isPending}
                confirmLabel="Delete forever? This cannot be undone" title="Delete the ticket, its conversation and attachments for good">
                <Trash2 size={13} />{purge.isPending ? 'Deleting…' : 'Delete forever'}
              </ConfirmButton>
            )}
          </div>
        )}
        {archived && (
          <div className="flex flex-wrap items-center gap-2 border-b border-zinc-200 bg-zinc-50 px-4 py-2.5 text-sm text-zinc-800 md:px-6" role="status" data-testid="archived-banner">
            <span className="flex min-w-0 basis-full items-start gap-2 sm:basis-0 sm:flex-1">
              <Archive size={15} className="mt-0.5 shrink-0 text-zinc-500" />
              <span className="min-w-0">Archived {t.archived_by ? <>by {t.archived_by} </> : 'automatically '}<span title={fullTime(t.archived_at!)}>{ago(t.archived_at!)}</span>. Read only until unarchived; a new email from the customer brings it back on its own.</span>
            </span>
            {!readOnly && <button className="btn-primary ml-6 py-1 text-xs sm:ml-0" onClick={() => unarchive.mutate()} disabled={unarchive.isPending}><ArchiveRestore size={13} />{unarchive.isPending ? 'Unarchiving…' : 'Unarchive'}</button>}
          </div>
        )}
        {t.status === 'spam' && !trashed && mergedInto == null && (
          <SpamBanner email={t.requester_email} readOnly={readOnly || archived} pending={update.isPending} onNotSpam={() => update.mutate({ status: 'open' })} />
        )}
        {notice?.id === id && (
          <div className="flex items-center gap-2 border-b border-emerald-200 bg-emerald-50 px-4 py-2 text-sm text-emerald-900 md:px-6" role="status">
            <Check size={14} /><span className="flex-1">{notice.text}</span>
            {!done && <button className="text-xs font-medium underline" onClick={() => { setNotice(null); closeOut.mutate({ status: 'resolved', tid: id }) }}>Resolve this ticket</button>}
            <button className="p-1" onClick={() => setNotice(null)} aria-label="Dismiss"><X size={14} /></button>
          </div>
        )}
        {ran?.id === id && (
          <div className="flex items-center gap-2 border-b border-violet-200 bg-violet-50 px-4 py-2 text-sm text-violet-900 md:px-6" role="status">
            <Wand2 size={14} /><span className="flex-1">Ran “{ran.name}”. The changes are in the ticket’s activity.</span>
            <button className="p-1" onClick={() => setRan(null)} aria-label="Dismiss"><X size={14} /></button>
          </div>
        )}
        {(update.error || closeOut.error || unsubscribe.error || markUnread.error || toIssue.error || toArticle.error || runScenario.error || trash.error || restore.error || purge.error || archive.error || unarchive.error) && (
          <div className="border-b border-red-200 px-4 py-2 md:px-6"><FormError error={update.error || closeOut.error || unsubscribe.error || markUnread.error || toIssue.error || toArticle.error || runScenario.error || trash.error || restore.error || purge.error || archive.error || unarchive.error} /></div>
        )}

        <div ref={row} className="flex min-h-0 flex-1" onClickCapture={onTaskLink}>
          {/* Conversation */}
          <div className={`${tab === 'conversation' || task ? 'flex' : 'hidden'} min-w-0 flex-1 flex-col lg:flex ${covered ? 'invisible' : ''}`}>
            <div className="flex-1 overflow-y-auto bg-white px-3 py-4 md:px-6 md:py-5">
              <nav aria-label="Breadcrumb" className="mb-2 flex items-center gap-1 text-xs text-zinc-500">
                <button className="hover:text-brand-600 hover:underline" onClick={() => leave(() => nav(back))}>{VIEW_LABEL[backView] ?? 'Tickets'}</button>
                <ChevronRight size={12} /><span className="font-mono">#{t.id}</span>
              </nav>
              <div className="flex items-start gap-3">
                <span className="mt-1 hidden h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-zinc-800 text-white sm:flex" title={`Source: ${SOURCE_LABEL[t.source] ?? 'Email'}`}><SourceIcon source={t.source ?? 'email'} className="h-4 w-4" /></span>
                <div className="min-w-0 flex-1">
                  <h1 className="text-lg font-semibold leading-snug sm:text-xl" title={t.subject}>{t.subject || '(no subject)'}</h1>
                  <div className="mt-1.5 flex flex-wrap items-center gap-2">
                    {typeField && fieldText(typeField, t.fields?.[String(typeField.id)]) && (
                      <span className="whitespace-nowrap rounded-full bg-sky-50 px-2 py-0.5 text-[11px] font-medium text-sky-800" title="Type">{fieldText(typeField, t.fields[String(typeField.id)])}</span>
                    )}
                    {/* Who this is with, without opening the contact panel. */}
                    {t.requester_email && (
                      <span className="flex min-w-0 max-w-full items-center gap-1 text-xs text-zinc-600" title={t.requester_name ? `${t.requester_name} <${t.requester_email}>` : t.requester_email} data-testid="ticket-requester">
                        <User size={12} className="shrink-0 text-zinc-400" />
                        {t.requester_name && <span className="truncate font-medium text-zinc-800">{t.requester_name}</span>}
                        <span className={`truncate text-zinc-500 ${t.requester_name ? 'hidden sm:inline' : ''}`}>{t.requester_email}</span>
                      </span>
                    )}
                    <ProjectChip name={t.project_name} color={t.project_color} keyText={t.project_key} group={t.group_name} groupColor={t.group_color} />
                    {t.category && <span className="whitespace-nowrap rounded-full bg-zinc-100 px-2 py-0.5 text-[11px] font-medium text-zinc-600" title="Gmail sorted this mail into this tab">Gmail · {TAB_LABEL[t.category] ?? t.category}</span>}
                    {t.tags.map((g) => <span key={g.id} className="whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium text-white" style={{ background: g.color }}>{g.name}</span>)}
                  </div>
                </div>
              </div>

              <div className="mt-5 space-y-4">
                {shown}
                <div className="sm:pl-11">
                {trashed
                  ? <p className="rounded-xl border border-dashed border-zinc-300 px-4 py-3 text-sm text-zinc-500">Restore this ticket to reply or add notes.</p>
                  : archived
                  ? <p className="rounded-xl border border-dashed border-zinc-300 px-4 py-3 text-sm text-zinc-500">Unarchive this ticket to reply or add notes.</p>
                  : mergedInto != null
                  ? <p className="rounded-xl border border-dashed border-zinc-300 px-4 py-3 text-sm text-zinc-500">Replies and notes go on <Link to={`/tickets/${mergedInto}`} className="font-medium text-brand-600 hover:underline">#{mergedInto}</Link>.</p>
                  : composeMode
                  ? <Composer key={id} ticket={t} messages={messages} others={others} forwardOf={compose?.id === id ? compose.fwd : undefined} bounced={detail.data.bounced ?? []} mode={composeMode}
                    onMode={(m, fwd) => setCompose({ id, mode: m, fwd: fwd ?? (compose?.id === id ? compose.fwd : undefined) })} onClose={stopCompose} onSent={refresh}
                    onResolved={() => { const next = nextAfter(id); if (next) go(next); else nav(back) }} />
                  : readOnly
                  ? <p className="rounded-xl border border-dashed border-zinc-300 px-4 py-3 text-sm text-zinc-500">Your role is read-only here.</p>
                  : !canReply
                  ? (
                    <button className="flex w-full items-center gap-2 rounded-xl border border-amber-200 bg-amber-50/60 px-4 py-4 text-left text-sm text-zinc-600 hover:border-amber-300" onClick={() => startCompose('note')}>
                      <StickyNote size={15} className="shrink-0 text-amber-700" />Add a note for the team. Your role does not reply to customers.
                    </button>
                  ) : (
                    <div className="rounded-xl border border-zinc-200 bg-white shadow-sm" aria-label="Start a reply">
                      <div className="flex items-center gap-1 px-2 pt-2">
                        <button className="btn py-1 text-brand-700 hover:bg-brand-50" onClick={() => startCompose('reply')}><CornerUpLeft size={14} />Reply</button>
                        <button className="btn py-1 text-zinc-600 hover:bg-amber-50" onClick={() => startCompose('note')} title="Add an internal note (n)"><StickyNote size={14} />Note</button>
                        <span className="ml-auto hidden pr-2 text-xs text-zinc-400 sm:inline"><kbd className="kbd">r</kbd> reply · <kbd className="kbd">n</kbd> note · <kbd className="kbd">e</kbd> resolve</span>
                      </div>
                      <button className="block w-full px-4 pb-4 pt-2 text-left text-sm text-zinc-400 hover:text-zinc-600" onClick={() => startCompose('reply')}>Type your response here…</button>
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>

          {/* Properties + context: one column under xl, two side by side from xl */}
          {/* Ticket fields + context. The fields fold away on their own (toolbar
              button); the context is one section at a time, picked from its rail. */}
          <aside aria-label="Ticket properties"
            className={`${task ? 'hidden' : `${tab === 'details' ? 'flex' : 'hidden'} lg:flex`} w-full shrink-0 flex-col overflow-y-auto border-l border-zinc-200 bg-white lg:w-auto lg:flex-row lg:overflow-hidden`}>
            <div className={`${panel ? '' : 'lg:hidden'} lg:h-full lg:w-64 lg:border-r lg:border-zinc-200 xl:w-72`}>{properties}</div>
            <div className="border-t border-zinc-200 lg:h-full lg:border-t-0">
              <TicketContext t={t} bounced={detail.data.bounced ?? []} leave={leave} onNavigate={(to) => nav(to)} />
            </div>
          </aside>
          {task && rowWidth > 0 && (
            <TaskDrawers taskKey={task} mode={taskMode} ticket={id} order={(ticketTasks.data?.items ?? []).map((i) => i.key)} onOpen={openTask} onClose={closeTask} />
          )}
        </div>
      </div>
    </div>
  )
}

function PropField({ label, htmlFor, changed, required, help, children }: { label: string; htmlFor?: string; changed?: boolean; required?: boolean; help?: ReactNode; children: ReactNode }) {
  return (
    <div className="relative">
      <label htmlFor={htmlFor} className="label flex items-center gap-1">
        {label}{required && <span className="text-red-500" aria-hidden>*</span>}{changed && <span className="h-1.5 w-1.5 rounded-full bg-amber-500" aria-label="changed" />}
        {help && <HelpTip label={label}>{help}</HelpTip>}
      </label>
      {children}
    </div>
  )
}

// MenuConfirm asks for a second tap before acting (no popups).
function MenuConfirm({ icon, children, confirm, onConfirm, danger }: { icon: ReactNode; children: ReactNode; confirm: string; onConfirm: () => void; danger?: boolean }) {
  const [armed, setArmed] = useState(false)
  return (
    <button role="menuitem" onClick={() => (armed ? onConfirm() : setArmed(true))} onBlur={() => setArmed(false)}
      className={`flex w-full items-center gap-2 rounded px-2 py-1.5 text-left ${armed ? 'bg-red-600 text-white' : danger ? 'text-red-600 hover:bg-red-50' : 'hover:bg-zinc-100'}`}>
      {icon}{armed ? confirm : children}
    </button>
  )
}

// A titled group of menu choices. Past five it gets a search box and its own
// short scrolling list, so many boards never stretch the menu off the screen.
function PickSection({ label, find, items, empty }: { label: string; find: string; items: { key: number; text: string; node: ReactNode }[]; empty?: ReactNode }) {
  const [q, setQ] = useState('')
  const many = items.length > 5
  const shown = q ? items.filter((i) => i.text.toLowerCase().includes(q.trim().toLowerCase())) : items
  return (
    <div role="group" aria-label={label}>
      <p className="mt-1 border-t border-zinc-100 px-2 pb-1 pt-2 text-[11px] font-medium uppercase tracking-wide text-zinc-400">{label}</p>
      {many && (
        <div className="relative px-1 pb-1">
          <Search size={13} className="pointer-events-none absolute left-3.5 top-[calc(50%-2px)] -translate-y-1/2 text-zinc-400" />
          <input className="input py-1 pl-7 text-sm" placeholder={find} aria-label={find} value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key !== 'Escape') e.stopPropagation() }} />
        </div>
      )}
      <div className={many ? 'max-h-44 overflow-y-auto' : ''}>
        {shown.map((i) => i.node)}
        {many && shown.length === 0 && <p className="px-2 py-1.5 text-xs text-zinc-500">Nothing matches</p>}
      </div>
      {items.length === 0 && empty}
    </div>
  )
}

function MenuItem({ icon, children, onClick, disabled }: { icon: ReactNode; children: ReactNode; onClick: () => void; disabled?: boolean }) {
  return (
    <button role="menuitem" disabled={disabled} onClick={onClick}
      className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left hover:bg-zinc-100 disabled:opacity-50">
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
        <button key={o.label} role="menuitem" className="flex w-full items-center justify-between rounded px-2 py-1.5 text-left text-sm hover:bg-zinc-100" onClick={() => onPick(o.at)}>
          {o.label}<span className="text-xs text-zinc-400">{fmtDateTime(o.at, { weekday: 'short', hour: 'numeric', minute: '2-digit' })}</span>
        </button>
      ))}
      <div className="mt-1 border-t border-zinc-100 px-2 pb-1 pt-2">
        <label htmlFor="snooze-custom" className="label">Pick a date and time</label>
        <div className="flex gap-1.5">
          <DateTimeInput id="snooze-custom" ariaLabel="Snooze until" min={ymd()} value={custom} onChange={setCustom} />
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
    case 'created': return d.blocked ? `Marked as spam on arrival: ${String(d.blocked)} is blocked` : null
    case 'automation_applied': return `Rule “${String(d.rule ?? '')}” applied`
    case 'routed': {
      const parts = [d.group && `group ${String(d.group)}`, d.priority && `${PRIORITY_LABEL[d.priority as keyof typeof PRIORITY_LABEL] ?? String(d.priority)} priority`,
        d.tags && `${String(d.tags)} tag${Number(d.tags) === 1 ? '' : 's'}`].filter(Boolean)
      return `Routing of ${String(d.address ?? '')}: ${parts.join(', ')}`
    }
    case 'scenario_applied': return `Scenario “${String(d.scenario ?? '')}” run`
    case 'updated': {
      const parts: string[] = []
      if (d.status) parts.push(`status → ${STATUS_LABEL[d.status as keyof typeof STATUS_LABEL] ?? String(d.status)}`)
      if (d.priority) parts.push(`priority → ${PRIORITY_LABEL[d.priority as keyof typeof PRIORITY_LABEL] ?? String(d.priority)}`)
      if ('project' in d) parts.push(`moved to client ${String(d.project)}`)
      if ('group' in d) parts.push(d.group ? `moved to group ${String(d.group)}` : 'removed from its group')
      if (d.fields && typeof d.fields === 'object') {
        for (const [label, v] of Object.entries(d.fields as Record<string, string>)) parts.push(v ? `${label} → ${v}` : `${label} cleared`)
      }
      if ('assignee' in d) parts.push((d.assignee ? `assigned to ${String(d.assignee)}` : 'unassigned') + (d.by_rule ? ` by rule “${String(d.by_rule)}”` : d.by_team ? ` in turn by team ${String(d.by_team)}` : d.by_routing ? ` by the routing of ${String(d.by_routing)}` : ''))
      if ('cc' in d) parts.push(d.cc ? `Cc on replies → ${String(d.cc)}` : 'Cc on replies cleared')
      if (d.snoozed_until) parts.push(`snoozed until ${fullTime(String(d.snoozed_until))}`)
      if ('due' in d) parts.push(d.due ? `due by ${fullTime(String(d.due))}` : 'due date cleared')
      if (d.source) parts.push(`source → ${SOURCE_LABEL[d.source as keyof typeof SOURCE_LABEL] ?? String(d.source)}`)
      if (d.reply_from) parts.push(`replies from → ${String(d.reply_from)}`)
      return parts.length ? parts.join(', ').replace(/^./, (c) => c.toUpperCase()) : null
    }
    case 'merged': {
      const list = Array.isArray(d.tickets) ? (d.tickets as { id: number }[]) : []
      const n = Number(d.messages ?? 0)
      return `Merged ${list.map((x) => `#${x.id}`).join(', ')} into this ticket (${n} message${n === 1 ? '' : 's'} moved)` +
        (Array.isArray(d.cc_added) && d.cc_added.length ? `; Cc ${(d.cc_added as string[]).join(', ')}` : '')
    }
    case 'merged_into': return `Merged into #${String(d.into ?? '')}`
    case 'watcher_added': return d.self ? `${String(d.user)} started watching` : `${String(d.user)} added as a watcher`
    case 'watcher_removed': return d.self ? `${String(d.user)} stopped watching` : `${String(d.user)} removed from the watchers`
    case 'forwarded': return null // shown as its own card
    case 'forward_replied': return null
    case 'tag_added': return `Tagged “${String(d.tag ?? '')}”`
    case 'tag_removed': return `Tag “${String(d.tag ?? '')}” removed`
    case 'unsubscribed': return d.method === 'link' ? 'Opened the sender’s unsubscribe page' : d.method === 'email' ? 'Unsubscribe email sent' : 'Unsubscribed from this sender'
    case 'trashed': return d.spam_days ? `Moved to Trash: spam for over ${String(d.spam_days)} days` : 'Moved to Trash'
    case 'archived': return d.auto ? `Archived automatically (closed for ${String(d.days)} days)` : 'Archived'
    case 'unarchived': return d.by_mail ? 'Unarchived: a new email arrived' : 'Unarchived'
    case 'ticket_linked': return `Linked to #${String(d.ticket ?? '')}${d.subject ? ` ${String(d.subject)}` : ''}`
    case 'ticket_unlinked': return `Unlinked from #${String(d.ticket ?? '')}`
    case 'restored_from_trash': return 'Restored from Trash'
    case 'issue_created': return 'Board task made from this ticket'
    case 'article_created': return 'Knowledge article drafted from this ticket'
    case 'follow_up_due': return 'Follow-up time reached; reopened'
    case 'snooze_ended': return 'Snooze ended; back in the queue'
    case 'notice_sent': return null // shown as its own card
    case 'delivery_failed': return null // shown as its own card
    case 'replied': return Array.isArray(d.despite_bounce) ? `Replied despite an earlier bounce (${(d.despite_bounce as string[]).join(', ')})` : null
    default: return null
  }
}

// Addresses copied on every reply (merge adds the other requesters here).
function CcField({ t, locked, onSaved }: { t: Ticket; locked: boolean; onSaved: () => void }) {
  const [adding, setAdding] = useState('')
  const save = useMutation({
    mutationFn: (emails: string[]) => put<Ticket>(`/api/tickets/${t.id}/cc`, { emails }),
    onSuccess: () => { setAdding(''); onSaved() },
  })
  const cc = t.cc_emails ?? []
  const add = () => {
    const more = adding.split(/[,\s]+/).map((x) => x.trim().toLowerCase()).filter(Boolean)
    if (more.length) save.mutate([...cc, ...more.filter((x) => !cc.includes(x))])
  }
  return (
    <div aria-label="Cc on replies" className="relative">
      <label htmlFor="prop-cc" className="label flex items-center gap-1">Cc on replies<HelpTip label="Cc on replies">Addresses added here are filled in as Cc on every reply to this ticket.</HelpTip></label>
      {cc.length > 0 && (
        <ul className="mb-1.5 flex flex-wrap gap-1.5">
          {cc.map((e) => (
            <li key={e} className="inline-flex max-w-full items-center gap-1 rounded-full border border-zinc-200 bg-zinc-50 py-0.5 pl-2 pr-1 text-xs">
              <span className="truncate" title={e}>{e}</span>
              {!locked && <button type="button" className="rounded-full p-0.5 text-zinc-400 hover:bg-zinc-200 hover:text-zinc-700" aria-label={`Stop copying ${e}`}
                disabled={save.isPending} onClick={() => save.mutate(cc.filter((x) => x !== e))}><X size={11} /></button>}
            </li>
          ))}
        </ul>
      )}
      {!locked && (
        <form className="flex gap-1.5" onSubmit={(e) => { e.preventDefault(); add() }}>
          <input id="prop-cc" className="input py-1 text-xs" placeholder={cc.length ? 'Add another address' : 'name@company.com'} value={adding}
            onChange={(e) => setAdding(e.target.value)} disabled={save.isPending} />
          <button className="btn-ghost shrink-0 border border-zinc-200 px-2 py-1 text-xs" disabled={!adding.trim() || save.isPending}>Add</button>
        </form>
      )}
      {cc.length === 0 && locked && <p className="text-xs text-zinc-500">Nobody</p>}
      {save.error && <FormError error={save.error} />}
    </div>
  )
}

// People told about this ticket. Anyone working the ticket can add a
// teammate (viewers included: they can read it) or take one off.
function WatchersField({ watchers, meId, locked, busy, onSet, error }: {
  watchers: Watcher[]; meId?: number; locked: boolean; busy: boolean; onSet: (uid: number, on: boolean) => void; error: unknown
}) {
  const team = useQuery({ queryKey: ['agents'], queryFn: () => get<{ items: Teammate[] }>('/api/agents'), staleTime: 60_000 })
  const addable = (team.data?.items ?? []).filter((p) => (p.status ?? 'active') === 'active' && !watchers.some((w) => w.id === p.id))
  return (
    <div aria-label="Watchers" className="relative">
      <label htmlFor="prop-watcher" className="label flex items-center gap-1">Watchers<HelpTip label="Watchers">Watchers hear about replies, notes, status and owner changes on this ticket.</HelpTip></label>
      {watchers.length > 0 ? (
        <ul className="mb-1.5 space-y-1">
          {watchers.map((w) => (
            <li key={w.id} className="flex items-center gap-2 text-sm">
              <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-zinc-200 text-[10px] font-semibold text-zinc-700">{(w.name || w.email).slice(0, 2).toUpperCase()}</span>
              <span className="min-w-0 flex-1 truncate" title={w.added_by ? `${w.email} · added by ${w.added_by}` : w.email}>
                {w.name}{w.id === meId && <span className="text-zinc-500"> (you)</span>}
              </span>
              {!locked && <button type="button" className="rounded p-0.5 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700" disabled={busy}
                aria-label={w.id === meId ? 'Stop watching' : `Remove ${w.name} from the watchers`} onClick={() => onSet(w.id, false)}><X size={12} /></button>}
            </li>
          ))}
        </ul>
      ) : !locked && addable.length > 0 ? null : <p className="mb-1.5 text-sm text-zinc-400">Nobody</p>}
      {!locked && addable.length > 0 && (
        <select id="prop-watcher" className="input py-1 text-xs" value="" disabled={busy} onChange={(e) => e.target.value && onSet(Number(e.target.value), true)}>
          <option value="">Add a watcher…</option>
          {addable.map((p) => <option key={p.id} value={p.id}>{p.id === meId ? `${p.name || p.email} (you)` : p.name || p.email}{p.role === 'viewer' ? ' · viewer' : ''}</option>)}
        </select>
      )}
      {error ? <FormError error={error} /> : null}
    </div>
  )
}

// A menu with sub-steps (phones: Snooze and Scenarios open inside "More").
// Popover content unmounts on close, so each opening starts at the top.
function Stepped({ children }: { children: (view: string | null, go: (v: string | null) => void) => ReactNode }) {
  const [view, setView] = useState<string | null>(null)
  return <>{children(view, setView)}</>
}
