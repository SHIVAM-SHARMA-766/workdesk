import { useMutation, useQuery } from '@tanstack/react-query'
import { CornerUpLeft, Paperclip, StickyNote, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { FormError } from '../../auth/AuthLayout'
import { get, patch, post, upload } from '../../lib/api'
import { bytes, fullTime, initials } from '../../lib/format'
import { usePhone } from '../../lib/media'
import { renderTemplate } from '../../lib/templateVars'
import type { Message, ReplyTemplate, Ticket, Upload } from '../../lib/types'

// Conversation pieces shared by the ticket page: message cards, the
// sandboxed email frame and the reply/note composer.

export function snoozeOptions() {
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

export function MessageCard({ m }: { m: Message }) {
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
      {m.html ? <MailFrame html={m.html} /> : <p className="whitespace-pre-wrap px-4 py-3 text-sm">{m.text}</p>}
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
  // Zoom is recomputed only when the frame width changes or content (images)
  // arrives; every other call just updates the height. Recomputing on each
  // resize let wide newsletters ping-pong between two zoom levels forever.
  const lastAvail = useRef(0)
  const measure = (force = false) => {
    const f = ref.current
    const doc = f?.contentDocument
    const b = doc?.body
    if (!f || !doc || !b) return
    const avail = f.clientWidth
    if (force || avail !== lastAvail.current) {
      lastAvail.current = avail
      b.style.zoom = '1' // measured and set in one task: observers only see the result
      const natural = doc.documentElement.scrollWidth
      b.style.zoom = natural > avail + 2 ? String(Math.max(avail / natural, 0.5)) : '1'
    }
    const z = Number(b.style.zoom) || 1
    setHeight(Math.min(Math.max(Math.ceil(b.scrollHeight * z) + 8, 60), 60000))
  }
  useEffect(() => {
    const f = ref.current
    if (!f) return
    const ro = new ResizeObserver(() => measure())
    ro.observe(f)
    return () => ro.disconnect()
  })
  // Images and web fonts arrive after "load" and grow the content: watch the
  // body itself and every image so the frame never cuts the email short.
  const onLoad = () => {
    measure(true)
    const d = ref.current?.contentDocument
    if (!d?.body) return
    new ResizeObserver(() => measure()).observe(d.body)
    const again = () => measure(true)
    d.querySelectorAll('img').forEach((img) => { if (!img.complete) { img.addEventListener('load', again); img.addEventListener('error', again) } })
    setTimeout(again, 1500)
  }
  return (
    <iframe ref={ref} title="Message" srcDoc={doc} onLoad={onLoad} style={{ height }}
      sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox" className="block w-full border-0 bg-white" />
  )
}

export function Composer({ ticket, onSent, onResolved }: { ticket: Ticket; onSent: () => void; onResolved?: () => void }) {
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
    mutationFn: async (andResolve: boolean) => {
      if (mode === 'reply') await post(`/api/tickets/${ticketId}/reply`, { body, cc: cc.split(/[,\s]+/).filter(Boolean), follow_up_days: followUp, attachment_ids: files.map((f) => f.id) })
      else await post(`/api/tickets/${ticketId}/notes`, { body })
      if (andResolve) await patch(`/api/tickets/${ticketId}`, { status: 'resolved' })
      return andResolve
    },
    onSuccess: (resolved) => { setBody(''); setCc(''); setFollowUp(0); setFiles([]); onSent(); if (resolved) onResolved?.() },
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
        onKeyDown={(e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && body.trim()) send.mutate(e.shiftKey) }} />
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
        <button className="btn-primary" disabled={!body.trim() || send.isPending} onClick={() => send.mutate(false)} title={note ? 'Ctrl+Enter' : 'Ctrl+Enter · they get a reply, ticket waits on them'}>
          {send.isPending ? 'Sending…' : note ? 'Add note' : 'Send reply'}
        </button>
        <button className="btn-ghost border border-zinc-200 dark:border-zinc-700" disabled={!body.trim() || send.isPending} onClick={() => send.mutate(true)} title="Ctrl+Shift+Enter">
          {note ? 'Add & resolve' : 'Send & resolve'}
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
