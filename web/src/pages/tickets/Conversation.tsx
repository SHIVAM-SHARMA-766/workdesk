import { Link } from 'react-router-dom'
import { ChevronDown, Forward, MailCheck, MailWarning, MailX, Paperclip, StickyNote, Zap } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { ago, bytes, fmtDateTime, initials } from '../../lib/format'
import type { Message, TicketSource } from '../../lib/types'
import { SOURCE_LABEL, SourceIcon } from './shared'
import { MentionText } from '../../components/Mentions'

// Conversation pieces shared by the ticket page: message cards, the
// sandboxed email frame. The reply editor lives in Composer.tsx.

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

export function MessageCard({ m, first, onForward, source }: { m: Message; first?: boolean; onForward?: (id: number) => void; source?: TicketSource }) {
  if (m.kind === 'notice') return <NoticeCard m={m} />
  if (m.kind === 'logged') return <LoggedCard m={m} source={source} />
  if (m.kind === 'bounce') return <BounceCard m={m} />
  return m.direction === 'note' ? <NoteCard m={m} /> : <MailCard m={m} first={first} onForward={onForward} />
}

// An automatic email to the customer (acknowledgement, resolved…): one quiet
// line, the email itself one click away.
function NoticeCard({ m }: { m: Message }) {
  const [open, setOpen] = useState(false)
  const to = m.to.map((a) => a.email).join(', ')
  return (
    <div className="flex gap-3" data-kind="notice">
      <span className="mt-0.5 hidden h-8 w-8 shrink-0 sm:block" />
      <div className="min-w-0 flex-1 rounded-xl border border-dashed border-zinc-300 bg-white">
        <button className="flex w-full flex-wrap items-center gap-x-1.5 gap-y-0.5 px-4 py-2 text-left text-sm" onClick={() => setOpen(!open)} aria-expanded={open}>
          <MailCheck size={14} className="text-emerald-600" />
          <span className="font-medium text-zinc-800">Automatic email sent</span>
          <span className="text-zinc-500">to {to}</span>
          <span className="order-last ml-auto pl-2"><When iso={m.sent_at} /></span>
          <span className="order-last flex items-center gap-1 pl-3 text-xs text-zinc-500">{open ? 'Hide' : 'Show email'}<ChevronDown size={13} className={open ? 'rotate-180' : ''} /></span>
        </button>
        {open && (
          <div className="border-t border-zinc-100 px-4 py-3 text-sm">
            <p className="mb-2 text-xs text-zinc-500">Subject: <span className="text-zinc-800">{m.subject}</span></p>
            <p className="whitespace-pre-wrap text-zinc-700">{m.text}</p>
            <p className="mt-3 text-[11px] text-zinc-400">Sent by workdesk (customer notifications or an automation rule). It does not count as a response for SLA.</p>
          </div>
        )}
      </div>
    </div>
  )
}

// A delivery report: what failed, to whom and why, with the raw report on demand.
function BounceCard({ m }: { m: Message }) {
  const [open, setOpen] = useState(false)
  const b = m.bounce
  const hard = b?.permanent ?? true
  const who = b?.recipients.length ? b.recipients.join(', ') : 'a recipient'
  return (
    <div className="flex gap-3" data-kind="bounce">
      <span className={`mt-1 hidden h-8 w-8 shrink-0 items-center justify-center rounded-full sm:flex ${hard ? 'bg-red-100 text-red-600' : 'bg-amber-100 text-amber-700'}`}>
        {hard ? <MailX size={15} /> : <MailWarning size={15} />}
      </span>
      <div className={`min-w-0 flex-1 overflow-hidden rounded-xl border ${hard ? 'border-red-200 bg-red-50/60' : 'border-amber-200 bg-amber-50/60'}`} role="note" aria-label={hard ? 'Delivery failed' : 'Delivery delayed'}>
        <div className="px-4 py-3">
          <p className="flex flex-wrap items-center gap-x-1.5 text-sm">
            <span className={`font-semibold ${hard ? 'text-red-700' : 'text-amber-800'}`}>{hard ? 'Delivery failed' : 'Delivery delayed'}</span>
            <span className="text-zinc-700">to <b className="font-medium">{who}</b></span>
            {b?.status && <span className="rounded bg-white px-1.5 font-mono text-[10px] text-zinc-500 ring-1 ring-zinc-200">{b.status}</span>}
            <span className="order-last ml-auto pl-2"><When iso={m.sent_at} /></span>
          </p>
          {b?.reason && <p className="mt-1 text-sm text-zinc-700">{b.reason}</p>}
          <p className="mt-1.5 text-xs text-zinc-500">
            {hard
              ? 'The address is flagged: replies to it ask before sending, and automatic emails skip it until someone marks it fixed.'
              : 'The receiving server is still trying. Nothing to do unless a failure follows.'}
          </p>
          <button className="mt-2 flex items-center gap-1 text-xs text-zinc-600 hover:text-zinc-900" onClick={() => setOpen(!open)} aria-expanded={open}>
            {open ? 'Hide the report' : 'Show the full report'}<ChevronDown size={13} className={open ? 'rotate-180' : ''} />
          </button>
        </div>
        {open && <div className="max-h-96 overflow-auto border-t border-zinc-200 bg-white px-4 py-3 font-mono text-xs leading-relaxed text-zinc-700 whitespace-pre-wrap">{m.text || '(no text)'}</div>}
      </div>
    </div>
  )
}

// One time per message: "17 h ago" within a day, else "Dec 9, 2:26 PM";
// the full date is on hover.
function When({ iso }: { iso: string }) {
  const d = new Date(iso)
  const full = fmtDateTime(d, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit' })
  const short = fmtDateTime(d, { day: 'numeric', month: 'short', ...(d.getFullYear() !== new Date().getFullYear() && { year: 'numeric' }), hour: 'numeric', minute: '2-digit' })
  return (
    <time dateTime={iso} title={full} className="whitespace-nowrap text-xs text-zinc-500">
      {Date.now() - d.getTime() < 86400_000 ? ago(iso) : short}
    </time>
  )
}

function Avatar({ name, email, tone }: { name: string; email: string; tone: 'in' | 'out' | 'note' }) {
  const cls = tone === 'out' ? 'bg-brand-600 text-white' : tone === 'note' ? 'bg-amber-200 text-amber-900' : 'bg-zinc-100 text-zinc-600'
  // Nobody named (a rule or the system wrote it): an icon, not a "?".
  const who = name.trim() || email.trim()
  return <span className={`mt-1 hidden h-8 w-8 shrink-0 items-center justify-center rounded-full text-[11px] font-semibold sm:flex ${cls}`} aria-hidden>{who ? initials(name, email) : <Zap size={14} />}</span>
}

function NoteCard({ m }: { m: Message }) {
  return (
    <div className="flex gap-3">
      <Avatar name={m.author_name || m.from_name} email={m.author_name ? '' : m.from_email} tone="note" />
      <div className="min-w-0 flex-1 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm">
        <p className="mb-1.5 flex flex-wrap items-center gap-x-1.5 text-sm">
          <StickyNote size={13} className="text-amber-600" /><span className="font-medium text-amber-800">Private note</span>
          {m.author_name ? <span className="text-zinc-600">by {m.author_name}</span> : m.from_name && <span className="inline-flex items-center gap-1 text-zinc-600"><Zap size={11} className="text-amber-500" />{m.from_name}</span>}
          <span className="order-last ml-auto pl-2"><When iso={m.sent_at} /></span>
          {m.merged_from_id != null && <span className="rounded bg-sky-50 px-1.5 text-[10px] font-medium text-sky-700" title="Moved here when that ticket was merged into this one">from #{m.merged_from_id}</span>}
          {m.from_issue_key && (
            <Link to={m.from_issue_url} className="ml-auto inline-flex items-center gap-1 rounded bg-white px-1.5 py-0.5 text-[11px] font-medium text-brand-700 ring-1 ring-amber-200 hover:underline"
              title="This note is a comment from the linked task">From task {m.from_issue_key}</Link>
          )}
        </p>
        <p className="whitespace-pre-wrap"><MentionText text={m.text} /></p>
      </div>
    </div>
  )
}

const LOGGED_VERB: Partial<Record<TicketSource, string>> = { phone: 'called', chat: 'got in touch by chat', in_person: 'came in person' }

// What a customer asked on a call, chat or visit, written down by the agent
// who logged the ticket. Nothing was emailed.
function LoggedCard({ m, source }: { m: Message; source?: TicketSource }) {
  const src = source && LOGGED_VERB[source] ? source : 'other'
  return (
    <div className="flex gap-3" data-kind="logged">
      <Avatar name={m.from_name} email={m.from_email} tone="in" />
      <div className="min-w-0 flex-1 overflow-hidden rounded-xl border border-zinc-200 bg-white">
        <div className="space-y-0.5 px-4 pb-2 pt-3">
          <p className="flex flex-wrap items-center gap-x-1.5 text-sm">
            <span className="font-semibold text-brand-700" title={m.from_email}>{m.from_name || m.from_email}</span>
            <span className="text-zinc-500">{LOGGED_VERB[src] ?? 'got in touch'}</span>
            <span className="inline-flex items-center gap-1 rounded bg-zinc-100 px-1.5 text-[10px] font-medium text-zinc-600" title="Logged by hand: no email was sent or received">
              <SourceIcon source={src} className="h-2.5 w-2.5" />{SOURCE_LABEL[src]}
            </span>
            {m.author_name && <span className="text-zinc-500">· logged by {m.author_name}</span>}
            <span className="ml-auto pl-2"><When iso={m.sent_at} /></span>
          </p>
          {m.from_name && <p className="text-xs text-zinc-500">{m.from_email}</p>}
        </div>
        <div className="border-t border-zinc-100">
          {m.text ? <p className="whitespace-pre-wrap px-4 py-3 text-sm">{m.text}</p> : <p className="px-4 py-3 text-sm italic text-zinc-400">No description</p>}
        </div>
        <Files m={m} />
      </div>
    </div>
  )
}

function Files({ m }: { m: Message }) {
  const files = m.attachments.filter((a) => !a.inline)
  if (files.length === 0) return null
  return (
    <div className="flex flex-wrap gap-2 border-t border-zinc-100 px-4 py-2.5">
      {files.map((a) => (
        <a key={a.id} href={`/api/attachments/${a.id}`} target="_blank" rel="noreferrer"
          className="flex items-center gap-1.5 rounded-md border border-zinc-200 bg-white px-2 py-1 text-xs hover:bg-zinc-50">
          <Paperclip size={12} />{a.filename || 'attachment'} <span className="text-zinc-400">{bytes(a.size)}</span>
        </a>
      ))}
    </div>
  )
}

// A recipient line that shows the first two addresses and "+N more".
function Recipients({ label, list }: { label: string; list: { name: string; email: string }[] }) {
  const [all, setAll] = useState(false)
  if (list.length === 0) return null
  const shown = all ? list : list.slice(0, 2)
  return (
    <p className="text-xs text-zinc-500">
      <span className="mr-1">{label}:</span>
      {shown.map((a, i) => <span key={a.email + i} title={a.email}>{i > 0 && ', '}{a.name ? `"${a.name}" <${a.email}>` : a.email}</span>)}
      {list.length > 2 && <button className="ml-1 text-brand-600 hover:underline" onClick={() => setAll(!all)}>{all ? 'less' : `+${list.length - 2} more`}</button>}
    </p>
  )
}

function MailCard({ m, first, onForward }: { m: Message; first?: boolean; onForward?: (id: number) => void }) {
  const out = m.direction === 'out'
  const fwd = m.kind === 'forward'
  const fwdReply = m.kind === 'forward_reply'
  return (
    <div className="flex gap-3">
      <Avatar name={m.from_name} email={m.from_email} tone={out ? 'out' : 'in'} />
      <div className={`min-w-0 flex-1 overflow-hidden rounded-xl border ${fwd || fwdReply ? 'border-violet-200' : 'border-zinc-200'} ${out ? 'bg-zinc-50' : 'bg-white'}`}>
        <div className="space-y-0.5 px-4 pb-2 pt-3">
          <p className="flex flex-wrap items-center gap-x-1.5 text-sm">
            <span className="font-semibold text-brand-700" title={m.from_email}>{m.from_name || m.from_email}</span>
            <span className="text-zinc-500">{fwd ? 'forwarded' : fwdReply ? 'answered the forward' : out ? 'replied' : first ? 'reported via email' : m.merged_from_id != null ? 'wrote' : 'replied'}</span>
            {(fwd || fwdReply) && <span className="inline-flex items-center gap-1 rounded bg-violet-50 px-1.5 text-[10px] font-medium text-violet-700" title={fwd ? 'Sent on to someone outside the conversation; the customer did not get it' : 'An answer to a forward; the customer did not get it'}><Forward size={10} />{fwd ? 'Forward' : 'Forward answer'}</span>}
            {out && m.author_name && <span className="text-zinc-500">(sent by {m.author_name})</span>}
            {m.auto_submitted && <span className="rounded bg-zinc-100 px-1.5 text-[10px] text-zinc-500">automated</span>}
            {m.merged_from_id != null && <span className="rounded bg-sky-50 px-1.5 text-[10px] font-medium text-sky-700" title="Moved here when that ticket was merged into this one">from #{m.merged_from_id}</span>}
            {m.also_in && <span className="rounded bg-sky-50 px-1.5 text-[10px] font-medium text-sky-700" title="One email that reached several of your mailboxes; shown once" data-testid="also-in">also in {m.also_in.join(', ')}</span>}
            <span className="ml-auto flex items-center gap-1 pl-2"><When iso={m.sent_at} />
            {onForward && <button className="rounded p-1 text-zinc-400 hover:bg-zinc-100 hover:text-brand-700" onClick={() => onForward(m.id)} aria-label="Forward this email" title="Forward this email"><Forward size={14} /></button>}</span>
          </p>
          <Recipients label="To" list={m.to} />
          <Recipients label="Cc" list={m.cc} />
          <Recipients label="Bcc" list={m.bcc ?? []} />
        </div>
        <div className="border-t border-zinc-100">
          {m.html ? <MailFrame html={m.html} /> : <p className="whitespace-pre-wrap bg-white px-4 py-3 text-sm">{m.text}</p>}
        </div>
        <Files m={m} />
      </div>
    </div>
  )
}

// Email HTML renders in a sandboxed iframe: no scripts, no access to the app,
// links open in a new tab. The parent CSP still applies, so remote content stays blocked.
export function MailFrame({ html }: { html: string }) {
  const ref = useRef<HTMLIFrameElement>(null)
  const [height, setHeight] = useState(120)
  const doc = `<!doctype html><html><head><meta charset="utf-8"><base target="_blank"><style>
    html{overflow-x:hidden} body{margin:0;padding:12px 16px;font:14px/1.5 system-ui,sans-serif;color:#18181b;background:#fff;overflow-wrap:break-word;word-break:normal}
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

