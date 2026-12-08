import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, Bell, BookOpen, Check, Clock, MoreHorizontal, UserPlus, UserRound, CornerUpLeft, ImageOff, KanbanSquare, Paperclip, StickyNote, Tag as TagIcon, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { FormError } from '../../auth/AuthLayout'
import { LinkedItems } from '../../components/LinkedItems'
import { TimePanel } from '../../components/Timer'
import { del, get, patch, post, put, upload } from '../../lib/api'
import { bytes, fullTime, initials, slaClass, slaLabel } from '../../lib/format'
import { usePhone } from '../../lib/media'
import { renderTemplate } from '../../lib/templateVars'
import type { KBSpace, Message, Priority, Project, ReplyTemplate, Tag, Ticket, TicketDetail, TicketStatus, Upload } from '../../lib/types'
import { useNavigate } from 'react-router-dom'

const STATUSES: TicketStatus[] = ['new', 'open', 'pending', 'resolved', 'closed', 'spam']
const PRIORITIES: Priority[] = ['low', 'normal', 'high', 'urgent']

function snoozeOptions() {
  const now = new Date()
  const at = (d: Date, h: number) => { const x = new Date(d); x.setHours(h, 0, 0, 0); return x }
  const tomorrow = new Date(now); tomorrow.setDate(now.getDate() + 1)
  const nextMon = new Date(now); nextMon.setDate(now.getDate() + ((8 - now.getDay()) % 7 || 7))
  return [
    { label: 'In 3 hours', at: new Date(now.getTime() + 3 * 3600_000) },
    { label: 'Tomorrow 9 AM', at: at(tomorrow, 9) },
    { label: 'In 3 days', at: at(new Date(now.getTime() + 3 * 86400_000), 9) },
    { label: 'Next Monday 9 AM', at: at(nextMon, 9) },
  ]
}

export function TicketView({ id, onClose }: { id: number; onClose: () => void }) {
  const qc = useQueryClient()
  const key = ['ticket', id]
  const detail = useQuery({ queryKey: key, queryFn: () => get<TicketDetail>(`/api/tickets/${id}`) })
  const tags = useQuery({ queryKey: ['tags'], queryFn: () => get<{ items: Tag[] }>('/api/tags') })
  const refresh = () => {
    qc.invalidateQueries({ queryKey: key })
    qc.invalidateQueries({ queryKey: ['tickets'] })
    qc.invalidateQueries({ queryKey: ['ticket-counts'] })
  }
  // Opening marks the ticket read server-side; refresh list badges once.
  useEffect(() => {
    if (detail.isSuccess) {
      qc.invalidateQueries({ queryKey: ['tickets'] })
      qc.invalidateQueries({ queryKey: ['ticket-counts'] })
    }
  }, [detail.isSuccess, qc])

  const update = useMutation({
    mutationFn: (body: Record<string, unknown>) => patch(`/api/tickets/${id}`, body),
    onSuccess: refresh,
  })
  const toggleTag = useMutation({
    mutationFn: ({ tag, on }: { tag: number; on: boolean }) =>
      on ? put(`/api/tickets/${id}/tags/${tag}`) : del(`/api/tickets/${id}/tags/${tag}`),
    onSuccess: refresh,
  })
  const [showSnooze, setShowSnooze] = useState(false)
  const [moreOpen, setMoreOpen] = useState(false)
  const [showIssue, setShowIssue] = useState(false)
  const [showArticle, setShowArticle] = useState(false)
  const contact = useQuery({
    queryKey: ['contact-by-email', detail.data?.ticket.requester_email],
    queryFn: () => get<{ contact: { id: number; name: string } | null }>(`/api/contacts/by-email?email=${encodeURIComponent(detail.data!.ticket.requester_email)}`).then((r) => r.contact),
    enabled: !!detail.data?.ticket.requester_email,
  })
  const toContact = useMutation({
    mutationFn: () => post<{ contact: { id: number } }>(`/api/tickets/${id}/contact`),
    onSuccess: (r) => { qc.invalidateQueries({ queryKey: ['contact-by-email'] }); nav(`/contacts/people?contact=${r.contact.id}`) },
  })
  const kbSpaces = useQuery({ queryKey: ['kb-spaces'], queryFn: () => get<{ items: KBSpace[] }>('/api/kb/spaces'), enabled: showArticle })
  const toArticle = useMutation({
    mutationFn: (spaceId: number) => post<{ id: number }>(`/api/tickets/${id}/article`, { space_id: spaceId }),
    onSuccess: (p) => { setShowArticle(false); qc.invalidateQueries({ queryKey: ['links'] }); nav(`/kb/${p.id}?edit=1`) },
  })
  const [showWork, setShowWork] = useState(false)
  const nav = useNavigate()
  const projects = useQuery({ queryKey: ['projects'], queryFn: () => get<{ items: Project[] }>('/api/projects'), enabled: showIssue })
  const toIssue = useMutation({
    mutationFn: (projectId: number) => post<{ id: number; project_id: number; key: string }>(`/api/tickets/${id}/issue`, { project_id: projectId }),
    onSuccess: (is) => { setShowIssue(false); qc.invalidateQueries({ queryKey: ['links'] }); nav(`/boards/${is.project_id}?issue=${is.id}`) },
  })
  const [showTags, setShowTags] = useState(false)

  // e = resolve, Esc = close
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('input, textarea, select') || e.metaKey || e.ctrlKey) return
      if (e.key === 'e') update.mutate({ status: 'resolved' })
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  if (detail.isPending) return <div className="p-8 text-sm text-zinc-500">Loading…</div>
  if (detail.isError) return <div className="p-8"><FormError error={detail.error} /></div>
  const { ticket: t, messages } = detail.data
  const tagIds = new Set(t.tags.map((g) => g.id))

  return (
    <div className="flex h-full flex-col">
      <div className="border-b border-zinc-200 px-4 py-3 md:px-6 md:py-4 dark:border-zinc-800">
        <div className="flex items-start gap-2 md:gap-3">
          <button className="btn-ghost -ml-2 p-1.5 md:hidden" onClick={onClose} aria-label="Back to list"><ArrowLeft size={18} /></button>
          <div className="min-w-0 flex-1">
            <h2 className="text-lg font-semibold leading-snug">{t.subject || '(no subject)'}</h2>
            <p className="mt-0.5 text-sm text-zinc-500">
              {t.requester_name && <span className="text-zinc-700 dark:text-zinc-300">{t.requester_name} </span>}
              &lt;{t.requester_email}&gt; · via <span style={{ color: t.mailbox_color }}>{t.mailbox_email}</span>
            </p>
          </div>
          <button className="btn-ghost hidden p-1.5 md:block" onClick={onClose} aria-label="Close"><X size={16} /></button>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-1.5 text-sm md:gap-2">
          <select className="input w-auto py-1" value={t.status === 'snoozed' ? 'open' : t.status}
            onChange={(e) => update.mutate({ status: e.target.value })} aria-label="Status">
            {STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
          <button className="btn-primary py-1" onClick={() => update.mutate({ status: 'resolved' })} title="Resolve (e)">
            <Check size={14} />Resolve
          </button>
          <button className="btn-ghost px-2 py-1 md:hidden" onClick={() => setMoreOpen((v) => !v)} aria-label="More actions" aria-expanded={moreOpen}><MoreHorizontal size={16} /></button>
          <div className={`${moreOpen ? 'flex' : 'hidden'} w-full flex-wrap items-center gap-1.5 md:contents`}>
          <select className="input w-auto py-1" value={t.priority} onChange={(e) => update.mutate({ priority: e.target.value })} aria-label="Priority">
            {PRIORITIES.map((p) => <option key={p} value={p}>{p} priority</option>)}
          </select>
          <div className="relative">
            <button className="btn-ghost py-1" onClick={() => setShowSnooze((v) => !v)}><Bell size={14} />
              {t.status === 'snoozed' && t.snoozed_until ? `Until ${fullTime(t.snoozed_until)}` : 'Snooze'}
            </button>
            {showSnooze && (
              <div className="card absolute left-0 top-9 z-10 w-48 p-1 shadow-lg">
                {snoozeOptions().map((o) => (
                  <button key={o.label} className="block w-full rounded px-2 py-1.5 text-left text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800"
                    onClick={() => { setShowSnooze(false); update.mutate({ status: 'snoozed', snoozed_until: o.at.toISOString() }) }}>
                    {o.label}
                  </button>
                ))}
              </div>
            )}
          </div>
          <div className="relative">
            <button className="btn-ghost py-1" onClick={() => setShowIssue((v) => !v)}><KanbanSquare size={14} />Create issue</button>
            {showIssue && (
              <div className="card absolute left-0 top-9 z-10 w-56 p-1 shadow-lg">
                {projects.data?.items.length === 0 && <p className="p-2 text-xs text-zinc-500">Create a project in Boards first.</p>}
                {projects.data?.items.map((p) => (
                  <button key={p.id} className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800"
                    disabled={toIssue.isPending} onClick={() => toIssue.mutate(p.id)}>
                    <span className="rounded px-1 font-mono text-[10px] text-white" style={{ background: p.color }}>{p.key}</span>{p.name}
                  </button>
                ))}
              </div>
            )}
          </div>
          {contact.data
            ? <button className="btn-ghost py-1" onClick={() => nav(`/contacts/people?contact=${contact.data!.id}`)} title="Open contact"><UserRound size={14} />{contact.data.name}</button>
            : <button className="btn-ghost py-1" onClick={() => toContact.mutate()} disabled={toContact.isPending} title="Save the sender as a contact"><UserPlus size={14} />Contact</button>}
          <div className="relative">
            <button className="btn-ghost py-1" onClick={() => setShowArticle((v) => !v)}><BookOpen size={14} />Article</button>
            {showArticle && (
              <div className="card absolute left-0 top-9 z-10 w-56 p-1 shadow-lg">
                <p className="px-2 py-1 text-xs text-zinc-500">Draft a KB article from this ticket in:</p>
                {kbSpaces.data?.items.filter((s) => s.kind === 'normal').map((s) => (
                  <button key={s.id} className="flex w-full items-center gap-2 rounded px-2 py-1.5 text-left text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800"
                    disabled={toArticle.isPending} onClick={() => toArticle.mutate(s.id)}>
                    <span className="h-2 w-2 rounded-full" style={{ background: s.color }} />{s.name}
                  </button>
                ))}
              </div>
            )}
          </div>
          <button className={`btn-ghost py-1 ${showWork ? 'bg-zinc-200 dark:bg-zinc-800' : ''}`} onClick={() => setShowWork((v) => !v)}><Clock size={14} />Time &amp; links</button>
          <div className="relative">
            <button className="btn-ghost py-1" onClick={() => setShowTags((v) => !v)}><TagIcon size={14} />Tags</button>
            {showTags && (
              <div className="card absolute left-0 top-9 z-10 max-h-64 w-52 overflow-y-auto p-1 shadow-lg">
                {tags.data?.items.length === 0 && <p className="p-2 text-xs text-zinc-500">Create tags in Settings.</p>}
                {tags.data?.items.map((g) => (
                  <label key={g.id} className="flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 text-sm hover:bg-zinc-100 dark:hover:bg-zinc-800">
                    <input type="checkbox" checked={tagIds.has(g.id)} onChange={(e) => toggleTag.mutate({ tag: g.id, on: e.target.checked })} />
                    <span className="h-2.5 w-2.5 rounded-full" style={{ background: g.color }} />{g.name}
                  </label>
                ))}
              </div>
            )}
          </div>
          {t.tags.map((g) => (
            <span key={g.id} className="rounded px-1.5 py-0.5 text-xs text-white" style={{ background: g.color }}>{g.name}</span>
          ))}
          {t.sla_due_at && (() => {
            const s = slaLabel(t.sla_due_at)
            return <span className={`rounded px-1.5 py-0.5 text-xs font-medium ${slaClass[s.level]}`} title="First-response target for this priority">{s.text}</span>
          })()}
          {t.follow_up_at && (
            <span className="rounded bg-sky-100 px-1.5 py-0.5 text-xs text-sky-800 dark:bg-sky-950 dark:text-sky-200" title="Reopens if they have not replied">
              Follow up {fullTime(t.follow_up_at)}
            </span>
          )}
          </div>
        </div>
        <FormError error={update.error || toIssue.error || toArticle.error || toContact.error} />
        {showWork && (
          <div className="mt-3 grid gap-4 rounded-lg border border-zinc-200 p-3 sm:grid-cols-2 dark:border-zinc-800">
            <TimePanel type="ticket" id={id} />
            <div><p className="label">Linked</p><LinkedItems type="ticket" id={id} /></div>
          </div>
        )}
      </div>

      <div className="flex-1 space-y-4 overflow-y-auto bg-zinc-50 px-3 py-4 md:px-6 md:py-5 dark:bg-zinc-950">
        {messages.map((m) => <MessageCard key={m.id} m={m} />)}
      </div>

      <Composer ticket={t} onSent={refresh} />
    </div>
  )
}

function MessageCard({ m }: { m: Message }) {
  return m.direction === 'note' ? <NoteCard m={m} /> : <MailCard m={m} />
}

function NoteCard({ m }: { m: Message }) {
  return (
    <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm dark:border-amber-900 dark:bg-amber-950/30">
      <p className="mb-1 flex items-center gap-1.5 text-xs font-medium text-amber-700 dark:text-amber-300">
        <StickyNote size={12} />Internal note · {fullTime(m.sent_at)}
      </p>
      <p className="whitespace-pre-wrap">{m.text}</p>
    </div>
  )
}

function MailCard({ m }: { m: Message }) {
  const out = m.direction === 'out'
  const files = m.attachments.filter((a) => !a.inline)
  const [withImages, setWithImages] = useState<string | null>(null)
  const loadImages = useMutation({
    mutationFn: () => get<{ html: string }>(`/api/messages/${m.id}/html?images=1`),
    onSuccess: (r) => setWithImages(r.html),
  })
  return (
    <div className={`card overflow-hidden ${out ? 'border-brand-200 md:ml-10 dark:border-brand-500/30' : 'md:mr-10'}`}>
      <div className="flex items-center gap-3 border-b border-zinc-100 px-4 py-2.5 dark:border-zinc-800">
        <span className={`flex h-7 w-7 items-center justify-center rounded-full text-[10px] font-semibold ${out ? 'bg-brand-600 text-white' : 'bg-zinc-200 dark:bg-zinc-700'}`}>
          {initials(m.from_name, m.from_email)}
        </span>
        <div className="min-w-0 flex-1 text-sm">
          <span className="font-medium">{m.from_name || m.from_email}</span>
          <span className="ml-2 text-xs text-zinc-500">
            to {m.to.map((a) => a.email).join(', ')}{m.cc.length > 0 && `, cc ${m.cc.map((a) => a.email).join(', ')}`}
          </span>
        </div>
        {m.auto_submitted && <span className="rounded bg-zinc-100 px-1.5 text-[10px] text-zinc-500 dark:bg-zinc-800">automated</span>}
        <time className="shrink-0 text-xs text-zinc-500" dateTime={m.sent_at}>{fullTime(m.sent_at)}</time>
      </div>
      {m.html ? <MailFrame html={withImages ?? m.html} /> : <p className="whitespace-pre-wrap px-4 py-3 text-sm">{m.text}</p>}
      {m.has_remote_images && !withImages && !m.images_loaded && (
        <p className="flex items-center gap-1.5 border-t border-zinc-100 px-4 py-1.5 text-xs text-zinc-500 dark:border-zinc-800">
          <ImageOff size={12} />Remote images blocked to stop tracking.
          <button className="text-brand-600 hover:underline" disabled={loadImages.isPending} onClick={() => loadImages.mutate()}>
            {loadImages.isPending ? 'Loading…' : 'Show images'}
          </button>
          <span className="text-zinc-400">(fetched by the server, so your IP stays hidden)</span>
        </p>
      )}
      {files.length > 0 && (
        <div className="flex flex-wrap gap-2 border-t border-zinc-100 px-4 py-2.5 dark:border-zinc-800">
          {files.map((a) => (
            <a key={a.id} href={`/api/attachments/${a.id}`} target="_blank" rel="noreferrer"
              className="flex items-center gap-1.5 rounded-md border border-zinc-200 px-2 py-1 text-xs hover:bg-zinc-50 dark:border-zinc-700 dark:hover:bg-zinc-800">
              <Paperclip size={12} />{a.filename || 'attachment'} <span className="text-zinc-400">{bytes(a.size)}</span>
            </a>
          ))}
        </div>
      )}
    </div>
  )
}

// Email HTML renders in a sandboxed iframe: no scripts, no access to the app,
// links open in a new tab. The parent CSP still applies, so remote content stays blocked.
function MailFrame({ html }: { html: string }) {
  const ref = useRef<HTMLIFrameElement>(null)
  const [height, setHeight] = useState(120)
  const doc = `<!doctype html><html><head><meta charset="utf-8"><base target="_blank"><style>
    html{overflow-x:hidden} body{margin:0;padding:12px 16px;font:14px/1.5 system-ui,sans-serif;color:#18181b;background:#fff;overflow-wrap:anywhere}
    img{max-width:100%;height:auto} img[data-remote-src]{display:none} table{max-width:100%}
    blockquote{margin:0 0 0 .5em;padding-left:.75em;border-left:2px solid #d4d4d8;color:#52525b}
  </style></head><body>${html}</body></html>`
  // Newsletters are usually fixed 600px tables; scale them down to the pane
  // instead of clipping the right side.
  const measure = () => {
    const f = ref.current
    const doc = f?.contentDocument
    const b = doc?.body
    if (!f || !doc || !b) return
    b.style.zoom = '1'
    const avail = f.clientWidth
    const wide = doc.documentElement.scrollWidth
    if (wide > avail + 2) b.style.zoom = String(Math.max(avail / wide, 0.5))
    const z = Number(b.style.zoom) || 1
    setHeight(Math.min(Math.max(Math.ceil(b.scrollHeight * z) + 8, 60), 6000))
  }
  useEffect(() => {
    const f = ref.current
    if (!f) return
    const ro = new ResizeObserver(() => measure())
    ro.observe(f)
    return () => ro.disconnect()
  })
  return (
    <iframe ref={ref} title="Message" srcDoc={doc} onLoad={measure} style={{ height }}
      sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox" className="block w-full border-0 bg-white" />
  )
}

function Composer({ ticket, onSent }: { ticket: Ticket; onSent: () => void }) {
  const ticketId = ticket.id
  const phone = usePhone()
  const [expanded, setExpanded] = useState(false)
  const [mode, setMode] = useState<'reply' | 'note'>('reply')
  const [body, setBody] = useState('')
  const [cc, setCc] = useState('')
  const [showCc, setShowCc] = useState(false)
  const [followUp, setFollowUp] = useState(0)
  const [files, setFiles] = useState<Upload[]>([])
  const fileRef = useRef<HTMLInputElement>(null)
  const addFiles = useMutation({
    mutationFn: async (list: FileList) => {
      const out: Upload[] = []
      for (const f of Array.from(list)) out.push(await upload<Upload>('/api/uploads', f))
      return out
    },
    onSuccess: (u) => setFiles((cur) => [...cur, ...u]),
  })
  const ref = useRef<HTMLTextAreaElement>(null)
  const templates = useQuery({ queryKey: ['reply-templates'], queryFn: () => get<{ items: ReplyTemplate[] }>('/api/reply-templates') })
  const send = useMutation({
    mutationFn: () => mode === 'reply'
      ? post(`/api/tickets/${ticketId}/reply`, { body, cc: cc.split(/[,\s]+/).filter(Boolean), follow_up_days: followUp, attachment_ids: files.map((f) => f.id) })
      : post(`/api/tickets/${ticketId}/notes`, { body }),
    onSuccess: () => { setBody(''); setCc(''); setFollowUp(0); setFiles([]); onSent() },
  })
  const insertTemplate = (id: string) => {
    const tpl = templates.data?.items.find((x) => String(x.id) === id)
    if (!tpl) return
    const text = renderTemplate(tpl.body, ticket)
    setBody((b) => (b.trim() ? `${b.trimEnd()}\n\n${text}` : text))
    ref.current?.focus()
  }
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'r' && !(e.target as HTMLElement).closest('input, textarea, select') && !e.metaKey && !e.ctrlKey) {
        e.preventDefault()
        setMode('reply')
        ref.current?.focus()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const note = mode === 'note'
  // Phones: a slim bar until the user starts a reply, so the conversation keeps the screen.
  if (phone && !expanded && !body) {
    return (
      <div className="flex gap-2 border-t border-zinc-200 px-3 py-2 pb-[max(0.5rem,env(safe-area-inset-bottom))] dark:border-zinc-800">
        <button className="btn-primary flex-1" onClick={() => { setMode('reply'); setExpanded(true); setTimeout(() => ref.current?.focus(), 50) }}><CornerUpLeft size={15} />Reply</button>
        <button className="btn-ghost border border-zinc-200 dark:border-zinc-700" onClick={() => { setMode('note'); setExpanded(true); setTimeout(() => ref.current?.focus(), 50) }}><StickyNote size={15} />Note</button>
      </div>
    )
  }
  return (
    <div className={`border-t px-3 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] md:px-6 ${note ? 'border-amber-200 bg-amber-50/60 dark:border-amber-900 dark:bg-amber-950/20' : 'border-zinc-200 dark:border-zinc-800'}`}>
      <div className="mb-2 flex items-center gap-1 text-sm">
        <button className={`btn py-1 ${!note ? 'bg-zinc-200 dark:bg-zinc-800' : 'text-zinc-500'}`} onClick={() => setMode('reply')}><CornerUpLeft size={14} />Reply</button>
        <button className={`btn py-1 ${note ? 'bg-amber-200/70 dark:bg-amber-900/50' : 'text-zinc-500'}`} onClick={() => setMode('note')}><StickyNote size={14} />Note</button>
        {!note && (templates.data?.items.length ?? 0) > 0 && (
          <select className="input ml-auto w-auto py-1 text-xs" value="" onChange={(e) => insertTemplate(e.target.value)} aria-label="Insert template">
            <option value="">Insert template…</option>
            {templates.data?.items.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
          </select>
        )}
        {!note && !showCc && <button className={`${(templates.data?.items.length ?? 0) > 0 ? '' : 'ml-auto '}text-xs text-zinc-500 hover:underline`} onClick={() => setShowCc(true)}>Add Cc</button>}
        {phone && <button className="ml-1 text-xs text-zinc-500" onClick={() => setExpanded(false)} aria-label="Collapse composer">Hide</button>}
      </div>
      {!note && showCc && <input className="input mb-2 py-1.5" placeholder="Cc (comma separated)" value={cc} onChange={(e) => setCc(e.target.value)} />}
      <textarea ref={ref} className="input min-h-24 resize-y" placeholder={note ? 'Only you can see notes…' : phone ? 'Write a reply…' : 'Write a reply…  (r to focus, Ctrl+Enter to send)'}
        value={body} onChange={(e) => setBody(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && body.trim()) send.mutate() }} />
      {!note && files.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-2">
          {files.map((f) => (
            <span key={f.id} className="flex items-center gap-1.5 rounded-md border border-zinc-200 px-2 py-1 text-xs dark:border-zinc-700">
              <Paperclip size={12} />{f.filename} <span className="text-zinc-400">{bytes(f.size)}</span>
              <button aria-label={`Remove ${f.filename}`} onClick={() => setFiles((c) => c.filter((x) => x.id !== f.id))}><X size={12} /></button>
            </span>
          ))}
        </div>
      )}
      <div className="mt-2 flex items-center gap-3">
        <button className="btn-primary" disabled={!body.trim() || send.isPending} onClick={() => send.mutate()}>
          {send.isPending ? 'Sending…' : note ? 'Add note' : 'Send reply'}
        </button>
        {!note && (
          <>
            <input ref={fileRef} type="file" multiple className="hidden" onChange={(e) => { if (e.target.files?.length) addFiles.mutate(e.target.files); e.target.value = '' }} />
            <button className="btn-ghost py-1.5" onClick={() => fileRef.current?.click()} disabled={addFiles.isPending} title="Attach files (max 20 MB total)">
              <Paperclip size={14} />{addFiles.isPending ? 'Uploading…' : 'Attach'}
            </button>
          </>
        )}
        {!note && (
          <select className="input w-auto py-1.5 text-xs" value={followUp} onChange={(e) => setFollowUp(Number(e.target.value))} aria-label="Follow up">
            <option value={0}>No follow-up</option>
            <option value={1}>Follow up in 1 day</option>
            <option value={3}>Follow up in 3 days</option>
            <option value={7}>Follow up in 1 week</option>
            <option value={14}>Follow up in 2 weeks</option>
          </select>
        )}
        <FormError error={send.error || addFiles.error} />
      </div>
    </div>
  )
}
